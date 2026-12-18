import {
  AvatarEquippedData,
  Entity,
  engine,
  GltfContainer,
  InputAction,
  inputSystem,
  Material,
  MaterialTransparencyMode,
  MeshCollider,
  MeshRenderer,
  pointerEventsSystem,
  Transform,
  Tween
} from '@dcl/sdk/ecs'
import { Color3, Quaternion, Vector3 } from '@dcl/sdk/math'
import { getPlayer } from '@dcl/sdk/players'
import { movePlayerTo, stopEmote, triggerEmote } from '~system/RestrictedActions'

import { MINE_REACH_METERS, ORE_PER_ROCK, SWING_SECONDS } from '../shared/economy/constants'
import { getCarryCapacity, getHitsPerRock, sendRockDone, sendSwing } from '../net/economy-link'
import { getOre } from '../shared/state/wallet'
import { room } from '../shared/net/protocol'
import { startMineEmote, stopMineEmote, swingCutByEmote } from '../player/mine-emote'
import { playSfx } from '../world/sfx'
import { showOrePopup } from '../ui/ore-popup'
import { playHitFeedback, playRockBreak } from './pick-feel'
import { isFireworksShotPlaying } from './fireworks-camera'
import { launchFireworks, setupRockFireworks } from './rock-fireworks'
import { hoverText, t } from '../i18n'
import { ActiveRock, pickRockSpot, ROCKS_AT_ONCE, } from '../shared/net/rock-sync'

// Manual mining (design/balance.md §2, 2026-09-17). No timing bar: a handful of rocks stand at
// random spots inside `Mining_Area` — a box or plane mesh authored in the Creator Hub,
// stretched over the ground where rocks may appear, and hidden at load. Walk up to a rock and
// the swings start on their own; every swing is one hit, and when the hits the pick needs are
// in, the rock pays and moves somewhere else in the area, clear of the others.
//
// Where the rocks stand is the town's, not the player's: the server places them (ActiveRock),
// so everybody sees the same ones, and a paid rock moves for everybody. The hits are still each
// player's own. The payout is the server's too: finishing a rock only asks for it.
//
// Hiding is done by scaling to zero rather than with VisibilityComponent: an invisible model
// still collides, and a rock you cannot see should not block you.

const MINING_AREA_NAME = 'Mining_Area'

const ROCK_MODEL = 'assets/models/mining-rocks.glb'
/** How far the rock model, and the ring under it, sit above the spot. Distances still use the spot. */
const ROCK_LIFT_METERS = 0.1

const ROCK_DONE_SOUND = 'assets/sounds/match.mp3'
const ROCK_BREAK_SOUND = 'assets/sounds/destroy_rock.mp3'

// The pick striking stone, one per hit, is played by pick-feel.ts: from here rather than baked
// into the emote, because the hit lands when the swing's timer runs out, which is the moment
// this code knows about and the emote does not. Its volume, pitch and sparks follow the pick.

/** The area's world transform, read once at load. The rocks are placed on its bottom face. */
type Area = { position: Vector3; rotation: Quaternion; scale: Vector3; isPlane: boolean }

/**
 * One rock standing in the area. `hits` are this player's on it and stay if they walk off to
 * another rock and back. `finished` hides it for this player until the server moves it —
 * which, with company, waits until everyone on it is done.
 */
type Rock = {
  entity: Entity
  spot: Vector3
  u: number
  v: number
  seq: number
  hits: number
  finished: boolean
  /** Offline only: seconds before a finished rock comes back somewhere else. Negative if not. */
  reshow: number
}

/** What the HUD draws under itself while mining. Null while there is nothing to say. */
/** `practice` is a mayor's practice rock, which pays no Social Bonus. */
/** `warning` is a note under the bar that does not stop it, such as moving while mining. */
export type MiningStatus = { hits: number; needed: number; blocked: string; warning: string; practice: boolean }

let status: MiningStatus | null = null

/** The mining bar's state, for the UI. Null means draw nothing. */
export function getMiningStatus(): MiningStatus | null {
  return status
}

/**
 * Below this speed the player counts as standing still, in metres per second.
 *
 * Swings only start once they have stopped. An emote fired while the avatar is still walking is
 * cut short by the locomotion it is competing with, which is what ate the first swing of every
 * rock: ten hits, nine animations.
 */
const STANDING_SPEED = 0.3

/**
 * How long the player must have stood still before the swings (re)start, in seconds. Started
 * the frame they stop, the emote fights the locomotion still blending out and comes out broken.
 */
const STAND_SETTLE_SECONDS = 0.3

/**
 * How far the player may drift from where the swings started before they count as moved, in
 * metres. Even a nudge too slow to break STANDING_SPEED ends the emote on the explorer's side,
 * which left the avatar idle while the hits kept landing; past this the loop is stopped and,
 * once they settle again, triggered afresh.
 */
const SWING_DRIFT_METERS = 0.05

/**
 * How close to the rock the swings happen, flat, in metres. Mining starts anywhere within
 * MINE_REACH_METERS, but from the edge of it the pick lands short of the rock, so a player
 * further than this is first moved in to this distance.
 */
const SWING_DISTANCE_METERS = 1.5
/** Slack on SWING_DISTANCE_METERS, so a player already there is not moved again by a hair. */
const SWING_DISTANCE_SLACK_METERS = 0.05

/** While a move into swing distance is on its way; the swings wait for it. */
let movingIn = false
/** From that move until the swings start: the jump is ours, so it does not warn the player. */
let settlingAfterMoveIn = false

/**
 * How long "Stand still to mine" stays up after the player last moved, in seconds. Held rather
 * than shown only on the frames they move, which flickered it against the bar's own caption.
 */
const STAND_WARNING_HOLD_SECONDS = 1
let standWarningSeconds = 0

function standWarning(): string {
  return standWarningSeconds > 0 ? t('mining.standStill') : ''
}

let area: Area | null = null
let rocks: Rock[] = []

/** The mayor's practice rock and its ring, while it stands. Mined like the others. */
let tutorial: Rock | null = null
/** Called once the practice rock standing now has been mined. */
let tutorialDone: (() => void) | null = null

/** The shared rocks, then the practice rock if there is one. `mining` indexes into this. */
function allRocks(): Rock[] {
  return tutorial === null ? rocks : [...rocks, tutorial]
}
let lastPosition: Vector3 | null = null
/** Seconds the player has been standing still; 0 while moving. */
let stillSeconds = 0
/** Where the player stood when the current swing loop started; null while not swinging. */
let swingAnchor: Vector3 | null = null

/** Whether the server's rocks have been seen. Until then the rocks are this client's own. */
let synced = false

/** Seqs for rocks placed without a server: negative, so they never match a server's. */
let nextOfflineSeq = -1

/** The rock being mined, as an index into `rocks`. -1 while at none. */
let mining = -1

/**
 * Seconds before a finished rock comes back when there is no server to move it. Offline only;
 * online a rock waits for the move however long it takes.
 */
const OFFLINE_RESHOW_SECONDS = 3

/** Seconds until the swing in progress lands. Negative while not swinging. */
let swingTimer = -1

/** An entity's transform in world space, through however many parents it has. */
export function worldTransform(entity: Entity): { position: Vector3; rotation: Quaternion; scale: Vector3 } {
  const t = Transform.get(entity)
  let position = Vector3.clone(t.position)
  let rotation = Quaternion.create(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w)
  let scale = Vector3.clone(t.scale)
  let parent = t.parent
  while (parent !== undefined && parent !== engine.RootEntity) {
    const p = Transform.getOrNull(parent)
    if (p === null) break
    const pr = p.rotation ?? Quaternion.Identity()
    position = Vector3.add(p.position, Vector3.rotate(Vector3.multiply(position, p.scale), pr))
    rotation = Quaternion.multiply(pr, rotation)
    scale = Vector3.multiply(scale, p.scale)
    parent = p.parent
  }
  return { position, rotation, scale }
}

function findArea(): void {
  const entity = engine.getEntityOrNullByName(MINING_AREA_NAME)
  if (entity === null) {
    console.error(`[mine] no entity named "${MINING_AREA_NAME}" in the scene — nothing to mine`)
    return
  }

  // A plane primitive lies in its local X/Y (turned flat in the editor); a box spans X/Z.
  const mesh = MeshRenderer.getOrNull(entity)
  const isPlane = mesh?.mesh?.$case === 'plane'
  area = { ...worldTransform(entity), isPlane }

  // The area is only a marker: nothing of it is seen or collides at runtime.
  Transform.getMutable(entity).scale = Vector3.Zero()
  MeshCollider.deleteFrom(entity)

  // Placed here on their own until the server's rocks arrive (offline, they never do).
  for (let i = 0; i < ROCKS_AT_ONCE; i++) {
    const entity = engine.addEntity()
    Transform.create(entity, { scale: Vector3.Zero() })
    GltfContainer.create(entity, { src: ROCK_MODEL, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 3 })
    const rock: Rock = { entity, spot: Vector3.Zero(), u: 0, v: 0, seq: 0, hits: 0, finished: false, reshow: -1 }
    const spot = pickRockSpot(rocks)
    rocks.push(rock)
    makeRockClickable(rock)
    showRock(rock, spot.u, spot.v, Math.random() * 360, nextOfflineSeq--)
  }
}

/** A point of the area from its 0..1 fractions, on the area's bottom (the ground under it). */
function areaPoint(u: number, v: number): Vector3 {
  const a = area!
  const local = a.isPlane ? Vector3.create(u - 0.5, v - 0.5, 0) : Vector3.create(u - 0.5, -0.5, v - 0.5)
  return Vector3.add(a.position, Vector3.rotate(Vector3.multiply(local, a.scale), a.rotation))
}

function hideRock(rock: Rock): void {
  Transform.getMutable(rock.entity).scale = Vector3.Zero()
}

function showRock(rock: Rock, u: number, v: number, yaw: number, seq: number): void {
  rock.u = u
  rock.v = v
  rock.seq = seq
  rock.hits = 0
  rock.finished = false
  rock.reshow = -1
  rock.spot = areaPoint(u, v)
  const t = Transform.getMutable(rock.entity)
  t.position = Vector3.create(rock.spot.x, rock.spot.y + ROCK_LIFT_METERS, rock.spot.z)
  t.rotation = Quaternion.fromEulerDegrees(0, yaw, 0)
  t.scale = Vector3.One()
}

/** Follows the server's rocks; before it has said anything, the rocks placed at load stand in. */
function followSharedRocks(dt: number): void {
  let shared: readonly { u: number; v: number; yaw: number; seq: number }[] | null = null
  for (const [, active] of engine.getEntitiesWith(ActiveRock)) shared = active.rocks

  if (shared !== null) {
    synced = true
    for (let i = 0; i < rocks.length; i++) {
      const next = shared[i]
      if (next === undefined) {
        hideRock(rocks[i])
        rocks[i].finished = true
        continue
      }
      if (next.seq === rocks[i].seq) continue
      if (i === mining) stopSwinging()
      showRock(rocks[i], next.u, next.v, next.yaw, next.seq)
    }
    return
  }

  for (const rock of rocks) {
    if (rock.reshow < 0) continue
    rock.reshow -= dt
    if (rock.reshow < 0) {
      const spot = pickRockSpot(rocks.filter((other) => other !== rock))
      showRock(rock, spot.u, spot.v, Math.random() * 360, nextOfflineSeq--)
    }
  }
}

/** The nearest unfinished rock in the player's reach, as an index; -1 if none. */
function rockAtPlayer(): number {
  const candidates = allRocks()
  let best = -1
  let bestDistance = Infinity
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].finished) continue
    const distance = distanceIfInReach(candidates[i].spot)
    if (distance < bestDistance) {
      best = i
      bestDistance = distance
    }
  }
  return best
}

/**
 * Flat distance to `spot` if the player is in reach of it; Infinity if not. Which way they face
 * does not matter: the swings turn them to the rock (faceRock), so turning a little while
 * pressed against it no longer drops them out of mining.
 */
function distanceIfInReach(spot: Vector3): number {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return Infinity
  // Flat on the ground: a tall rock's origin can sit well above or below the player's feet.
  const dx = spot.x - player.position.x
  const dz = spot.z - player.position.z
  const distanceSquared = dx * dx + dz * dz
  if (distanceSquared > MINE_REACH_METERS * MINE_REACH_METERS) return Infinity
  return Math.sqrt(distanceSquared)
}

/**
 * Turns the avatar square to the rock, where it stands, as the swings start (and again each
 * time they restart after a nudge). Reach alone lets a player in at any angle, and from there
 * the pick would land beside the rock. The player's Transform cannot be written, so the turn goes through movePlayerTo; the camera is
 * left where it is.
 */
function faceRock(rock: Rock): void {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return
  const target = Vector3.create(rock.spot.x, player.position.y, rock.spot.z)
  movePlayerTo({ newRelativePosition: Vector3.clone(player.position), avatarTarget: target }).catch((error) => {
    console.error(`[mine] could not turn to the rock: ${error}`)
  })
}

/**
 * Moves the player in to SWING_DISTANCE_METERS from the rock, facing it, if they stand further
 * out. Returns whether it did; the swings then wait for the move to land and the player to
 * settle, as after any other step. `run` glides them there at RUN_METERS_PER_SECOND instead
 * of in one jump, for a click from across the area.
 */
function moveIntoSwingDistance(rock: Rock, run: boolean = false): boolean {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return false
  const dx = player.position.x - rock.spot.x
  const dz = player.position.z - rock.spot.z
  const distance = Math.sqrt(dx * dx + dz * dz)
  if (distance <= SWING_DISTANCE_METERS + SWING_DISTANCE_SLACK_METERS) return false

  const k = SWING_DISTANCE_METERS / distance
  const destination = Vector3.create(rock.spot.x + dx * k, player.position.y, rock.spot.z + dz * k)
  const target = Vector3.create(rock.spot.x, player.position.y, rock.spot.z)
  const duration = run ? Math.max(RUN_MIN_SECONDS, (distance - SWING_DISTANCE_METERS) / RUN_METERS_PER_SECOND) : undefined
  movingIn = true
  settlingAfterMoveIn = true
  stillSeconds = 0
  movePlayerTo({ newRelativePosition: destination, avatarTarget: target, duration })
    .catch((error) => {
      console.error(`[mine] could not move in to the rock: ${error}`)
    })
    .finally(() => {
      movingIn = false
      // Settle from the landing, not from the request: the move may land a frame later.
      stillSeconds = 0
    })
  return true
}

// --- Click to mine -------------------------------------------------------------------------
//
// Not everyone works out that walking up to a rock is what mines it, so a click on one runs the
// player to it: in to swing distance, facing it, and from there the swings start on their own.

/** How far away a rock can be clicked, in metres. */
const CLICK_REACH_METERS = 20
/** How fast the click's run covers the ground, about the avatar's own running speed. */
const RUN_METERS_PER_SECOND = 6
/** The shortest run, so a click from close by still reads as a move and not a jump. */
const RUN_MIN_SECONDS = 0.3

function makeRockClickable(rock: Rock): void {
  pointerEventsSystem.onPointerDown(
    { entity: rock.entity, opts: { button: InputAction.IA_POINTER, hoverText: hoverText(rock.entity, 'hover.mine'), maxDistance: CLICK_REACH_METERS } },
    () => {
      if (rock.finished || movingIn || isFireworksShotPlaying()) return
      // A click on the rock already being mined changes nothing: the player is already there.
      // Stopping the loop here and restarting it the next frame is what set off the endless
      // swing (see OWN_ECHO_GRACE_MS in player/mine-emote.ts).
      if (swingTimer >= 0 && allRocks()[mining] === rock) return
      stopSwinging()
      moveIntoSwingDistance(rock, true)
    }
  )
}

// --- Auto-mining -----------------------------------------------------------------------------
//
// Admin-only (ui.tsx, AUTO-MINING in the bug-report menu). While on and the player stands inside
// the mining area, a player at no rock is run to the nearest unfinished one, the same run a click
// on it does; from there the swings start on their own as usual. Any movement key takes over: the
// chase waits until they stand still again. The modes differ only in the pauses:
//   10s     a 10 second pause between rocks;
//   5s      a 5 second pause between rocks;
//   x3      the short pause after each rock, so the break's feedback plays first;
//   random  10s's pauses, and after 20 to 40 rocks an emote and a rest before mining again.
//           Shown as "10s emote20/40".

export type AutoMineMode = 'off' | '10s' | '5s' | 'x3' | 'random'
const AUTO_MINE_MODES: readonly AutoMineMode[] = ['off', '10s', '5s', 'x3', 'random']
const AUTO_MINE_LABELS: Record<AutoMineMode, string> = {
  off: 'OFF',
  '10s': '10s',
  '5s': '5s',
  x3: 'X3',
  random: '10s emote20/40'
}

let autoMineMode: AutoMineMode = 'off'
/** Auto-mining turns itself off this long after it was turned on, so it never runs unattended for long. */
const AUTO_MINE_LIMIT_SECONDS = 15 * 60
/** Seconds left before auto-mining turns itself off. */
let autoMineSecondsLeft = 0
/** Seconds still to wait before the next chase. */
let autoMineWait = 0
/** How long the player must stand still, after moving themselves, before the chase resumes. */
const AUTO_MINE_SETTLE_SECONDS = 0.5
/** The pause after a rock breaks before running to the next, in x3. */
const AUTO_MINE_PAUSE_SECONDS = 0.6
/** The same pause in 10s and random. */
const AUTO_MINE_SLOW_PAUSE_SECONDS = 10
/** The same pause in 5s. */
const AUTO_MINE_MEDIUM_PAUSE_SECONDS = 5

/** Random: how many rocks a batch has, both ends included, before the emote and the rest. */
const AUTO_MINE_BATCH_MIN = 20
const AUTO_MINE_BATCH_MAX = 40
/** Random: the rest after the emote, before the next batch. */
const AUTO_MINE_REST_SECONDS = 20
/**
 * Random: each batch ends with one of the emotes the player has equipped (the 0-9 slots of the
 * backpack, AvatarEquippedData), at random. These built-in ones stand in when none can be read.
 */
const AUTO_MINE_EMOTES = ['wave', 'fistpump', 'clap', 'handsair', 'shrug', 'disco', 'robot', 'raiseHand']

/** Random: rocks broken in this batch, and how many it takes. */
let autoMineBatchDone = 0
let autoMineBatchSize = 0
/** Random: the batch is done and its emote plays once the short pause after the rock is over. */
let autoMineEmotePending = false
/** Random: whether autoMineWait is the rest after an emote, for the button's countdown. */
let autoMineResting = false
/**
 * Whether a rock already in reach waits out autoMineWait too, rather than being mined on the spot
 * as walking up to it would. Cleared by any movement key: then the player is mining by hand.
 */
let autoMineHold = false

function newBatchSize(): number {
  return AUTO_MINE_BATCH_MIN + Math.floor(Math.random() * (AUTO_MINE_BATCH_MAX - AUTO_MINE_BATCH_MIN + 1))
}

export function getAutoMineMode(): AutoMineMode {
  return autoMineMode
}

/** The mode as the admin button shows it. */
export function getAutoMineLabel(): string {
  return AUTO_MINE_LABELS[autoMineMode]
}

/** Random only: whole seconds left of the rest after an emote; 0 while not resting. */
export function getAutoMineRestSeconds(): number {
  return autoMineMode === 'random' && autoMineResting ? Math.ceil(autoMineWait) : 0
}

/** Whole minutes left before auto-mining turns itself off; 0 while off. */
export function getAutoMineMinutesLeft(): number {
  return autoMineMode === 'off' ? 0 : Math.ceil(autoMineSecondsLeft / 60)
}

/** Off, 10s, 5s, x3, random, off again. Each tap restarts the time limit. */
export function cycleAutoMining(): void {
  setAutoMineMode(AUTO_MINE_MODES[(AUTO_MINE_MODES.indexOf(autoMineMode) + 1) % AUTO_MINE_MODES.length])
}

function setAutoMineMode(mode: AutoMineMode): void {
  autoMineMode = mode
  autoMineSecondsLeft = mode === 'off' ? 0 : AUTO_MINE_LIMIT_SECONDS
  autoMineWait = 0
  autoMineBatchDone = 0
  autoMineBatchSize = newBatchSize()
  autoMineEmotePending = false
  autoMineResting = false
  autoMineHold = false
  console.log(`[mine] auto-mining ${autoMineMode}`)
}

/** Called when a rock breaks: sets the pause before the next chase, and in random counts the batch. */
function onAutoMineRockDone(): void {
  if (autoMineMode === 'off') return
  autoMineHold = true
  if (autoMineMode === 'x3') {
    autoMineWait = AUTO_MINE_PAUSE_SECONDS
    return
  }
  if (autoMineMode === '5s') {
    autoMineWait = AUTO_MINE_MEDIUM_PAUSE_SECONDS
    return
  }
  autoMineWait = AUTO_MINE_SLOW_PAUSE_SECONDS
  if (autoMineMode !== 'random') return
  autoMineBatchDone += 1
  if (autoMineBatchDone < autoMineBatchSize) return
  // The emote waits out the short pause, so it does not fight the swing being stopped.
  autoMineWait = AUTO_MINE_PAUSE_SECONDS
  autoMineEmotePending = true
}

/** The player's equipped emotes, empty slots left out; the built-in list if there are none. */
function autoMineEmoteChoices(): readonly string[] {
  const equipped = (AvatarEquippedData.getOrNull(engine.PlayerEntity)?.emoteUrns ?? []).filter((urn) => urn !== '')
  return equipped.length > 0 ? equipped : AUTO_MINE_EMOTES
}

function playAutoMineEmote(): void {
  const choices = autoMineEmoteChoices()
  const emote = choices[Math.floor(Math.random() * choices.length)]
  console.log(`[mine] auto-mining batch of ${autoMineBatchDone} done: ${emote}, resting ${AUTO_MINE_REST_SECONDS}s`)
  try {
    triggerEmote({ predefinedEmote: emote }).catch((error) => {
      console.error(`[mine] could not play the auto-mining emote: ${error}`)
    })
  } catch (error) {
    console.error(`[mine] could not play the auto-mining emote: ${error}`)
  }
}

/** Ends the rest's emote, if it is still playing. The mobile explorer has no stopEmote. */
function endAutoMineEmote(): void {
  if (typeof stopEmote !== 'function') return
  try {
    stopEmote({}).catch((error) => {
      console.error(`[mine] could not stop the auto-mining emote: ${error}`)
    })
  } catch (error) {
    console.error(`[mine] could not stop the auto-mining emote: ${error}`)
  }
}

/** Whether `point` lies over the mining area, ignoring height. */
function insideArea(point: Vector3): boolean {
  if (area === null) return false
  const a = area
  const inverse = Quaternion.create(-a.rotation.x, -a.rotation.y, -a.rotation.z, a.rotation.w)
  const local = Vector3.rotate(Vector3.subtract(point, a.position), inverse)
  const x = local.x / (a.scale.x || 1e-6)
  const across = a.isPlane ? local.y / (a.scale.y || 1e-6) : local.z / (a.scale.z || 1e-6)
  return Math.abs(x) <= 0.5 && Math.abs(across) <= 0.5
}

/** The nearest unfinished rock, at any distance, flat; null if none. */
function nearestUnfinishedRock(): Rock | null {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return null
  let best: Rock | null = null
  let bestDistance = Infinity
  for (const rock of allRocks()) {
    if (rock.finished) continue
    const distance = Math.hypot(rock.spot.x - player.position.x, rock.spot.z - player.position.z)
    if (distance < bestDistance) {
      best = rock
      bestDistance = distance
    }
  }
  return best
}

/** Each frame: counts the pause down, and lets a movement key end the hold on rocks in reach. */
function tickAutoMine(dt: number): void {
  autoMineWait = Math.max(0, autoMineWait - dt)
  if (movementKeyHeld()) autoMineHold = false
  if (autoMineMode !== 'off') {
    autoMineSecondsLeft -= dt
    if (autoMineSecondsLeft <= 0) {
      console.log(`[mine] auto-mining time limit reached`)
      if (autoMineResting && autoMineHold) endAutoMineEmote()
      setAutoMineMode('off')
    }
  }
  if (autoMineMode === 'off' || autoMineWait > 0) return
  // A looping emote (a dance) holds until stopped, and the run to the next rock may not end it.
  // Not if the player took over meanwhile: that would stop their own swing or emote instead.
  if (autoMineResting && autoMineHold) endAutoMineEmote()
  autoMineResting = false
  // Here rather than in the chase: the emote is due even with a rock standing in reach.
  if (autoMineEmotePending) {
    autoMineEmotePending = false
    playAutoMineEmote()
    autoMineBatchDone = 0
    autoMineBatchSize = newBatchSize()
    autoMineWait = AUTO_MINE_REST_SECONDS
    autoMineResting = true
    autoMineHold = true
  }
}

/** Whether a rock in reach must not be mined yet: auto-mining is pausing and the player has not taken over. */
function autoMineHolding(): boolean {
  return autoMineMode !== 'off' && autoMineHold && (autoMineWait > 0 || autoMineEmotePending)
}

/** Called while at no rock: runs the player to the next one if auto-mining is on and nothing stops it. */
function chaseNextRock(): void {
  if (autoMineMode === 'off' || autoMineWait > 0 || movingIn) return
  if (movementKeyHeld() || stillSeconds < AUTO_MINE_SETTLE_SECONDS) return
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null || !insideArea(player.position)) return
  // Nothing to run to if the rock could not be mined on arrival.
  if (getHitsPerRock() <= 0) return
  const capacity = getCarryCapacity()
  if (capacity > 0 && getOre() >= capacity) return
  const rock = nearestUnfinishedRock()
  if (rock !== null) moveIntoSwingDistance(rock, true)
}

/** Ends the swing loop and forgets the swing in flight. The hits already on the rock stay. */
function stopSwinging(): void {
  swingTimer = -1
  swingAnchor = null
  stopMineEmote()
}

const MOVEMENT_KEYS = [
  InputAction.IA_FORWARD,
  InputAction.IA_BACKWARD,
  InputAction.IA_LEFT,
  InputAction.IA_RIGHT,
  InputAction.IA_JUMP
]

/** Whether any key that moves the avatar is down this frame. */
function movementKeyHeld(): boolean {
  for (const key of MOVEMENT_KEYS) if (inputSystem.isPressed(key)) return true
  return false
}

/** Whether the player has stopped, measured from how far they moved since the last frame. */
function trackStanding(dt: number): void {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return

  if (lastPosition !== null && dt > 0) {
    const moved = Vector3.distance(player.position, lastPosition)
    stillSeconds = moved / dt < STANDING_SPEED ? stillSeconds + dt : 0
  }
  lastPosition = Vector3.clone(player.position)

  // A drift since the loop started counts as moving, however slow it was.
  if (swingAnchor !== null && Vector3.distance(player.position, swingAnchor) > SWING_DRIFT_METERS) stillSeconds = 0

  // So does any movement key, even a tap too short to move the avatar past the drift: the
  // explorer cancels the emote on the input itself, which left the hits and sparks going on an
  // idle avatar. Counting it as a move stops the loop and triggers it afresh once they settle.
  if (movementKeyHeld()) stillSeconds = 0

  // And an emote of the player's own that cut the swing (player/mine-emote.ts): the loop is
  // stopped and, once they settle, triggered afresh, instead of hits landing on an idle avatar.
  if (swingCutByEmote()) stillSeconds = 0

  if (stillSeconds === 0 && !movingIn && !settlingAfterMoveIn) standWarningSeconds = STAND_WARNING_HOLD_SECONDS
  else standWarningSeconds = Math.max(0, standWarningSeconds - dt)
}

function update(dt: number): void {
  trackStanding(dt)
  tickAutoMine(dt)
  if (rocks.length === 0) return
  followSharedRocks(dt)

  // The fireworks' camera has the player held still: nothing is mined until it ends.
  if (isFireworksShotPlaying()) {
    stopSwinging()
    mining = -1
    status = null
    return
  }

  // Turning from one rock to another drops the swing in flight; the hits on each stay.
  const at = rockAtPlayer()
  if (at !== mining) stopSwinging()
  mining = at

  // At no rock, or only at ones this player has already mined.
  if (mining < 0) {
    status = null
    settlingAfterMoveIn = false
    chaseNextRock()
    return
  }
  const rock = allRocks()[mining]

  // Auto-mining's pause or rest covers a rock that happens to stand in reach too.
  if (autoMineHolding()) {
    stopSwinging()
    status = null
    return
  }

  const needed = getHitsPerRock()
  if (needed <= 0) {
    stopSwinging()
    status = { hits: 0, needed: 1, blocked: t('mining.needPick'), warning: '', practice: rock === tutorial }
    return
  }

  const capacity = getCarryCapacity()
  if (capacity > 0 && getOre() >= capacity) {
    stopSwinging()
    status = { hits: rock.hits, needed, blocked: t('mining.storageFull'), warning: '', practice: rock === tutorial }
    return
  }

  // Walking cancels the swing in flight rather than letting it pay for a hit that was never
  // animated; the hits already in stay on the rock.
  if (stillSeconds < STAND_SETTLE_SECONDS) {
    stopSwinging()
    // The bar stays up; moving only adds a note under it, so the two never take turns.
    status = { hits: rock.hits, needed, blocked: '', warning: standWarning(), practice: rock === tutorial }
    return
  }

  // The emote runs as one loop for as long as the player keeps mining; the timer only decides
  // when each hit lands inside it.
  if (swingTimer < 0) {
    if (movingIn || moveIntoSwingDistance(rock)) {
      status = { hits: rock.hits, needed, blocked: '', warning: '', practice: rock === tutorial }
      return
    }
    settlingAfterMoveIn = false
    faceRock(rock)
    startMineEmote()
    swingTimer = SWING_SECONDS
    swingAnchor = Vector3.clone(Transform.get(engine.PlayerEntity).position)
  }

  swingTimer -= dt
  if (swingTimer <= 0) {
    rock.hits += 1
    // Carried over rather than reset to the full swing, so the hits stay in step with a loop
    // that never restarts.
    swingTimer += SWING_SECONDS
    // But never more than one swing's worth. A frame that stalls for seconds (mobile does) left
    // the timer deep in debt, and paying it back one hit per frame finished the rock in a blink
    // — whose popup stalled the next frame, and so on until the scene errored. A stall earns
    // one hit, not several.
    if (swingTimer <= 0) swingTimer = SWING_SECONDS
    playHitFeedback(rock.spot)
    // Tells the server this player is on this rock, for the Social Bonus and for holding the rock until they finish.
    sendSwing(rock.seq)
    // Where the swing is not a loop (mobile), each hit starts the next one; elsewhere this is
    // a no-op while the loop runs.
    if (rock.hits < needed) startMineEmote()

    if (rock.hits >= needed) {
      // The rock's own state changes first, before anything that talks to the outside world:
      // if one of those throws, the rock must already be finished, or every swing after it
      // pays again.
      const finishedAfter = rock.hits
      hideRock(rock)
      rock.finished = true
      if (!synced) rock.reshow = OFFLINE_RESHOW_SECONDS
      status = null
      sendRockDone(rock.seq)
      if (rock === tutorial) removeTutorialRock()
      playSfx(ROCK_DONE_SOUND, 0.8)
      playSfx(ROCK_BREAK_SOUND, 0.5)
      playRockBreak(rock.spot)
      // Shown immediately rather than when the wallet comes back: the swing earned it, and a
      // popup a round trip late would not read as this rock's payout. The HUD is still the one
      // that only moves once the server agrees.
      showOrePopup(ORE_PER_ROCK)
      console.log(`[mine] rock done after ${finishedAfter} hits`)
      // Hidden until the server moves the rock, for everybody at once (done above).
      stopSwinging()
      onAutoMineRockDone()
      return
    }
  }

  status = { hits: rock.hits, needed, blocked: '', warning: standWarning(), practice: rock === tutorial }
}

/**
 * Sets a practice rock down at `position`; the reach ring finds it like any other rock. `seq` is one of
 * TUTORIAL_ROCK_SEQS; `onDone` runs once it has been mined. Does nothing if one is already
 * standing.
 */
export function placeTutorialRock(position: Vector3, seq: number, onDone?: () => void): void {
  if (tutorial !== null) return
  tutorialDone = onDone ?? null

  const entity = engine.addEntity()
  Transform.create(entity, { position: Vector3.create(position.x, position.y + ROCK_LIFT_METERS, position.z) })
  GltfContainer.create(entity, { src: ROCK_MODEL, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 3 })
  tutorial = {
    entity,
    spot: Vector3.clone(position),
    u: 0,
    v: 0,
    seq,
    hits: 0,
    finished: false,
    reshow: -1
  }
  makeRockClickable(tutorial)
}

/** Practice rocks mined this visit: how far into the mayor's tutorial the player is. */
let practiceRocksMined = 0

export function getPracticeRocksMined(): number {
  return practiceRocksMined
}

/** Takes the practice rock away, once mined. */
function removeTutorialRock(): void {
  if (tutorial !== null) engine.removeEntity(tutorial.entity)
  tutorial = null
  mining = -1
  practiceRocksMined += 1

  const done = tutorialDone
  tutorialDone = null
  if (done !== null) done()
}

// --- Reach ring ---------------------------------------------------------------------------
//
// One ring on the ground, never more, so a cluster of rocks does not turn into a field of
// circles. It sits under the nearest unfinished rock once the player is close, sized to the
// actual reach, so walking into it is what starts the swings:
//
//   far       nothing
//   near      the ring swells and shrinks, 1 to 1.3 and back: "come into this", with a
//             "Move closer to mine" hint where the mining panel will be
//   mining    it turns, at its own size: "you are in, and mining" (the mining bar shows too)
//
// The ring is spinner.png, gold rays on a flat plane, as wide as the reach.
//
// It reads the same state the swings do (rockAtPlayer, status), so it can never disagree with
// them. The practice rocks get it too.

/** How close the player has to be for the ring to show under a rock. */
const RING_SHOW_METERS = 5

const RING_TEXTURE = 'assets/images/spinner.png'
const RING_COLOR = Color3.create(1, 0.78, 0.25)

/** One turn of the ring while mining, in seconds. */
const RING_TURN_SECONDS = 6
/** One turn while only near: half the mining speed. */
const RING_NEAR_TURN_SECONDS = RING_TURN_SECONDS * 2

/** While near: the scale it swells to from 1, and the seconds for one 1 → max → 1 round. */
const RING_NEAR_MAX_SCALE = 1.3
const RING_NEAR_CYCLE_SECONDS = 1.2

let ring: Entity | null = null
/** The turn time the ring's tween was last set to; 0 before it first turns. */
let ringTurnSeconds = 0
let ringClock = 0
let hintCloser = false

/** Where the near ring is in its swell: 0 at its own size, 1 at the biggest. For the hint to beat with it. */
export function getRingPulse(): number {
  const phase = (ringClock % RING_NEAR_CYCLE_SECONDS) / RING_NEAR_CYCLE_SECONDS
  return 1 - Math.abs(phase * 2 - 1)
}

/** True while the ring shows still under a rock the player is not mining yet. */
export function showMoveCloserHint(): boolean {
  return hintCloser
}

/** The nearest unfinished rock, practice rock included, within RING_SHOW_METERS, flat; null if none. */
function nearestRock(): Rock | null {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null) return null
  let best: Rock | null = null
  let bestDistance = RING_SHOW_METERS
  for (const rock of allRocks()) {
    if (rock.finished) continue
    const distance = Math.hypot(rock.spot.x - player.position.x, rock.spot.z - player.position.z)
    if (distance <= bestDistance) {
      best = rock
      bestDistance = distance
    }
  }
  return best
}

function updateRing(dt: number): void {
  if (ring === null) return
  ringClock += dt
  if (isFireworksShotPlaying()) {
    hintCloser = false
    Transform.getMutable(ring).scale = Vector3.Zero()
    return
  }

  const at = mining >= 0 ? allRocks()[mining] : undefined
  const active = at !== undefined && status !== null && status.blocked === ''
  const target = active ? at : nearestRock()
  // Not while the mining panel is up instead: in reach but held back (not standing still, no
  // pick, storage full), it says why, in the same spot.
  hintCloser = !active && target !== null && status === null

  const transform = Transform.getMutable(ring)
  if (target === null || target === undefined) {
    transform.scale = Vector3.Zero()
    return
  }
  transform.position = Vector3.create(target.spot.x, target.spot.y + ROCK_LIFT_METERS + 0.02, target.spot.z)
  // Near: a zigzag, straight up to the max and straight back, turning at half speed. Mining:
  // still at 1, turning at full speed.
  const size = active ? 1 : 1 + (RING_NEAR_MAX_SCALE - 1) * getRingPulse()
  transform.scale = Vector3.create(size, 1, size)

  const turnSeconds = active ? RING_TURN_SECONDS : RING_NEAR_TURN_SECONDS
  if (turnSeconds !== ringTurnSeconds) {
    ringTurnSeconds = turnSeconds
    Tween.setRotateContinuous(ring, Quaternion.fromEulerDegrees(0, -1, 0), 360 / turnSeconds)
  }
}

function setupRing(): void {
  // The parent turns about the vertical; the plane under it lies flat on the ground, as wide as
  // the reach on either side.
  ring = engine.addEntity()
  Transform.create(ring, { scale: Vector3.Zero() })
  const plane = engine.addEntity()
  Transform.create(plane, {
    parent: ring,
    rotation: Quaternion.fromEulerDegrees(90, 0, 0),
    scale: Vector3.create(MINE_REACH_METERS * 2, MINE_REACH_METERS * 2, 1)
  })
  MeshRenderer.setPlane(plane)
  const texture = Material.Texture.Common({ src: RING_TEXTURE })
  Material.setPbrMaterial(plane, {
    texture,
    emissiveTexture: texture,
    emissiveColor: RING_COLOR,
    emissiveIntensity: 1,
    albedoColor: { r: RING_COLOR.r, g: RING_COLOR.g, b: RING_COLOR.b, a: 1 },
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    metallic: 0,
    roughness: 1,
    // A mark on the ground, not a thing standing on it.
    castShadows: false
  })
  engine.addSystem(updateRing, undefined, 'client:rock-ring')
}

/** The server says a rock set off fireworks, this player's or someone else's. */
function onFireworks(address: string, u: number, v: number): void {
  if (area === null) return
  const mine = address === (getPlayer()?.userId ?? '').toLowerCase()
  // A swing may have started on the next rock meanwhile. Stopped first: that gives the player's
  // controls back, and the shot is about to take them.
  if (mine) stopSwinging()
  launchFireworks(areaPoint(u, v), mine)
}

export function setupRocks(): void {
  findArea()
  engine.addSystem(update, undefined, 'client:rocks')
  setupRing()
  setupRockFireworks()
  room.onMessage('fireworks', (data) => onFireworks(data.address, data.u, data.v))
}
