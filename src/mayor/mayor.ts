import { AudioSource, EasingFunction, engine, Entity, Transform, Tween } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'

import { createProximityZone, ProximityZone } from '../world/proximity-zone'
import { getHitsPerRock, sendClaimPick } from '../net/economy-link'
import { placeTutorialRock, worldTransform } from '../mining/rocks'
import { TUTORIAL_ROCK_SEQS } from '../shared/net/rock-sync'
import { playSubtitles } from '../world/subtitles'
import { sfxVolume } from '../world/volume'
import { getIntroChoice, isWelcomePlaying } from '../world/intro-state'
import { t } from '../i18n'

// The town mayor, standing at spawn. Walking up to him with no pick gets you one — free, and
// as often as it takes (design/balance.md §2: pick tier 0 is the anti-soft-lock fallback).
//
// The server decides: this only asks. The pick appears in the hand when the wallet comes back
// saying it is owned (economy-link equips on every wallet).
//
// TBD: no hand-over animation yet, and the server does not check the player is at the mayor.

export const MAYOR_ENTITY_NAME = 'Town Mayor'
export const MAYOR_RADIUS_METERS = 3

/** Seconds between asks while standing there pickless. Covers a purse still loading on arrival
 * and a lost message, without spamming the server every frame. */
const ASK_RETRY_SECONDS = 2

// After the pick: the mayor sets a practice rock down beside himself and tells you to mine it.
const MINING_LINE = 'assets/sounds/mayor_mining.mp3'
const MINING_LINE_SUBTITLES = [
  { at: 0, get text() { return t('mayor.wellDone') } },
  { at: 2, get text() { return t('mayor.headToRock') } }
]
// How long the subtitles stay up. Set to the clip's length once it is final.
const MINING_LINE_SECONDS = 6
// On his right, this far out.
const PRACTICE_ROCK_OFFSET = 3
// Once the first is mined, a second one this much further out on the same side.
const SECOND_PRACTICE_ROCK_EXTRA = 2.5
// The third and fourth, each this far along world X from the one before.
const LATER_PRACTICE_ROCK_STEP = Vector3.create(-2, 0, 0)
// Seconds after the pick lands, so the fist pump plays out first.
const PRACTICE_ROCK_DELAY_SECONDS = 1.5
// On the line that sends you to the rock, he turns this far to his right to face it.
const TURN_TO_ROCK_DEGREES = 90
const TURN_TO_ROCK_SECONDS = 0.6

let zone: ProximityZone | null = null
let practiceTimer = -1
let line: Entity | null = null
let sinceLastAsk = ASK_RETRY_SECONDS
let turnTimer = -1
/** How he stands in the scene, read once: the rocks go on THIS right, whichever way he faces now. */
let homeRotation: Quaternion.MutableQuaternion | null = null

function askForPick(dt: number): void {
  sinceLastAsk += dt
  if (zone === null || !zone.isPlayerInside()) return
  // Not while the title card is up, nor over his own greeting: the pick (and the line that
  // comes with it) waits for the opening to be over.
  if (getIntroChoice() === 'pending' || isWelcomePlaying()) return
  if (getHitsPerRock() > 0) return
  if (sinceLastAsk < ASK_RETRY_SECONDS) return

  sinceLastAsk = 0
  sendClaimPick()
}

/** Called when the mayor's pick has been handed over. Starts the practice rock's countdown. */
export function onMayorPickGiven(): void {
  practiceTimer = PRACTICE_ROCK_DELAY_SECONDS
}

function showPracticeRock(dt: number): void {
  if (practiceTimer < 0) return
  practiceTimer -= dt
  if (practiceTimer >= 0) return

  const mayor = engine.getEntityOrNullByName(MAYOR_ENTITY_NAME)
  if (mayor === null || !Transform.has(mayor)) return
  // In world space: he stands under the scene's offset parent, which need not sit at the origin.
  const at = worldTransform(mayor)
  if (homeRotation === null) homeRotation = Quaternion.create(at.rotation.x, at.rotation.y, at.rotation.z, at.rotation.w)
  const right = Vector3.rotate(Vector3.Right(), homeRotation)
  const [firstSeq, secondSeq, thirdSeq, fourthSeq] = TUTORIAL_ROCK_SEQS
  const first = Vector3.add(at.position, Vector3.scale(right, PRACTICE_ROCK_OFFSET))
  const second = Vector3.add(first, Vector3.scale(right, SECOND_PRACTICE_ROCK_EXTRA))
  const third = Vector3.add(second, LATER_PRACTICE_ROCK_STEP)
  const fourth = Vector3.add(third, LATER_PRACTICE_ROCK_STEP)
  // Each one is set down once the one before has been mined.
  placeTutorialRock(first, firstSeq, () =>
    placeTutorialRock(second, secondSeq, () => placeTutorialRock(third, thirdSeq, () => placeTutorialRock(fourth, fourthSeq)))
  )

  // He only speaks to a player who chose Start Game. Skipping the intro skips his lines too;
  // the practice rock is still there.
  if (getIntroChoice() !== 'start') return

  // Heard the same wherever the player stands (global), like the welcome. A new entity each
  // time, so a second pick replays the line.
  if (line !== null) engine.removeEntity(line)
  line = engine.addEntity()
  Transform.create(line, { position: Vector3.add(at.position, Vector3.create(0, 1.6, 0)) })
  AudioSource.create(line, { audioClipUrl: MINING_LINE, playing: true, loop: false, volume: sfxVolume(), global: true })
  playSubtitles(MINING_LINE_SUBTITLES, MINING_LINE_SECONDS)
  turnTimer = MINING_LINE_SUBTITLES[1].at
}

// Timed to the second subtitle, the one that points at the rock.
function turnToRock(dt: number): void {
  if (turnTimer < 0) return
  turnTimer -= dt
  if (turnTimer >= 0) return

  const mayor = engine.getEntityOrNullByName(MAYOR_ENTITY_NAME)
  if (mayor === null || homeRotation === null) return
  const facing = Quaternion.multiply(homeRotation, Quaternion.fromEulerDegrees(0, TURN_TO_ROCK_DEGREES, 0))
  Tween.createOrReplace(mayor, {
    mode: Tween.Mode.Rotate({ start: Transform.get(mayor).rotation, end: facing }),
    duration: TURN_TO_ROCK_SECONDS * 1000,
    easingFunction: EasingFunction.EF_EASESINE
  })
}

export function setupMayor(): void {
  zone = createProximityZone({ entityName: MAYOR_ENTITY_NAME, radiusMeters: MAYOR_RADIUS_METERS })
  engine.addSystem(askForPick, undefined, 'client:mayor')
  engine.addSystem(showPracticeRock, undefined, 'client:mayor-practice')
  engine.addSystem(turnToRock, undefined, 'client:mayor-turn')
}
