import {
  AvatarAnchorPointType,
  AvatarAttach,
  AvatarEmoteCommand,
  ColliderLayer,
  Entity,
  engine,
  GltfContainer,
  PlayerIdentityData,
  Transform,
  VisibilityComponent
} from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { getPlayer } from '@dcl/sdk/players'

import { HeldPicks } from '../shared/net/held-picks-sync'
import { isSwingUrn } from './mine-emote'

// The pick the player carries once they own one.
//
// Two entities, not one: the renderer drives the Transform of anything carrying AvatarAttach,
// so an offset written there would be overwritten every frame. The anchor entity holds only
// the attachment; the model hangs off it as a child, and the child's Transform is what places
// the pick in the hand.
//
// TBD: the three numbers below are guesses — the pick has to be lined up by eye in the
// preview. Rotation is the one that usually needs the most work.

// One model per pick tier, by catalogue id.
const PICK_MODELS: Record<string, string> = {
  pick: 'assets/models/pick-0.gltf',
  'steel-pick': 'assets/models/pick-1.gltf',
  'miners-pick': 'assets/models/pick-2.gltf'
}

const HELD_POSITION = Vector3.create(0.05, 0.1, 0)
const HELD_ROTATION = Quaternion.fromEulerDegrees(0.15, 80, 75)
const HELD_SCALE = Vector3.create(1, 1, 1)

let anchor: Entity | null = null
let model: Entity | null = null
let heldSrc = ''

/** Takes the pick out of the player's hand, if there is one. */
export function unequipPick(): void {
  if (anchor !== null) engine.removeEntity(anchor)
  if (model !== null) engine.removeEntity(model)
  anchor = null
  model = null
  heldSrc = ''
}

/**
 * Puts the given pick in the player's right hand. Swaps the model if a different pick is
 * already there; does nothing if it is the same one.
 */
export function equipPick(pickId: string): void {
  const src = PICK_MODELS[pickId] ?? PICK_MODELS.pick
  if (src === heldSrc) return
  heldSrc = src

  if (model !== null) {
    GltfContainer.getMutable(model).src = src
    console.log(`[player] pick swapped to ${pickId}`)
    return
  }

  const held = hang(src)
  anchor = held.anchor
  model = held.model

  console.log('[player] pick equipped to the right hand')
}

/** Builds the anchor + model pair. No avatarId means the local player. */
function hang(src: string, avatarId?: string): { anchor: Entity; model: Entity } {
  const anchor = engine.addEntity()
  AvatarAttach.create(anchor, { avatarId, anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND })

  const model = engine.addEntity()
  Transform.create(model, {
    position: HELD_POSITION,
    rotation: HELD_ROTATION,
    scale: HELD_SCALE,
    parent: anchor
  })
  // A pick in a hand should never block anyone's movement or eat a pointer click.
  GltfContainer.create(model, {
    src,
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })
  return { anchor, model }
}

// --- Other players' picks ------------------------------------------------------------------
//
// The server lists who holds what (HeldPicks); this mirrors that list onto the other avatars.
// Our own entry is skipped — the wallet already put our pick in our hand, without the wait.

type OtherPick = { anchor: Entity; model: Entity; src: string }
const others = new Map<string, OtherPick>()
let myAddress = ''

function syncOtherPicks(): void {
  if (myAddress === '') myAddress = (getPlayer()?.userId ?? '').toLowerCase()
  if (myAddress === '') return

  let entries: readonly { address: string; pickId: string }[] = []
  for (const [, held] of engine.getEntitiesWith(HeldPicks)) entries = held.picks

  const seen = new Set<string>()
  for (const entry of entries) {
    const address = entry.address.toLowerCase()
    if (address === myAddress) continue
    seen.add(address)

    const src = PICK_MODELS[entry.pickId] ?? PICK_MODELS.pick
    const current = others.get(address)
    if (current === undefined) {
      others.set(address, { ...hang(src, entry.address), src })
    } else if (current.src !== src) {
      GltfContainer.getMutable(current.model).src = src
      current.src = src
    }
  }

  for (const [address, held] of others) {
    if (seen.has(address)) continue
    engine.removeEntity(held.anchor)
    engine.removeEntity(held.model)
    others.delete(address)
  }
}

// --- Hidden while emoting --------------------------------------------------------------------
//
// A pick floating in the hand looks wrong in a dance or a wave, so it is put away while the
// avatar plays any emote but the mining swing, and comes back when that emote ends (finished or
// interrupted). Explorers too old to report an emote's state never say when one ends, so they
// never hide the pick: better a pick in a dance than one gone for good.

// AvatarEmoteCommand's states: ES_STARTED 0, ES_FINISHED 1, ES_INTERRUPTED 2.
const EMOTE_STARTED = 0

// TEMP: logs each new emote report, to see what the explorer sends. Remove once settled.
const lastLogged = new Map<Entity, string>()

/**
 * Whether the avatar is playing an emote other than the swing right now. Worked out afresh each
 * frame from the reports in the order they were appended, ignoring their timestamps, so nothing
 * from an earlier emote can get stuck. An end only counts for the emote that is playing: the
 * interruption of the one it replaced can arrive after the new one's start.
 */
function emoting(avatar: Entity): boolean {
  if (!AvatarEmoteCommand.has(avatar)) return false
  let playing: string | null = null
  let newest = ''
  for (const command of AvatarEmoteCommand.get(avatar)) {
    newest = `${command.timestamp}|${command.state}|${command.emoteUrn}`
    if (command.state === undefined) continue
    if (command.state === EMOTE_STARTED) {
      playing = isSwingUrn(command.emoteUrn) ? null : command.emoteUrn
    } else if (command.emoteUrn === playing) {
      playing = null
    }
  }

  if (lastLogged.get(avatar) !== newest) {
    lastLogged.set(avatar, newest)
    console.log(`[held-pick] emote avatar=${avatar} newest=${newest} hidden=${playing !== null}`)
  }
  return playing !== null
}

function showPick(pick: Entity, visible: boolean): void {
  const current = VisibilityComponent.getOrNull(pick)
  if (current !== null && current.visible === visible) return
  if (current === null && visible) return
  VisibilityComponent.createOrReplace(pick, { visible })
}

function hidePicksWhileEmoting(): void {
  if (model !== null) showPick(model, !emoting(engine.PlayerEntity))

  if (others.size === 0) return
  for (const [avatar, identity] of engine.getEntitiesWith(PlayerIdentityData)) {
    const held = others.get(identity.address.toLowerCase())
    if (held !== undefined) showPick(held.model, !emoting(avatar))
  }
  for (const avatar of lastLogged.keys()) {
    if (avatar !== engine.PlayerEntity && PlayerIdentityData.getOrNull(avatar) === null) lastLogged.delete(avatar)
  }
}

export function setupHeldPicks(): void {
  engine.addSystem(syncOtherPicks, undefined, 'client:held-picks')
  engine.addSystem(hidePicksWhileEmoting, undefined, 'client:held-picks-emotes')
}
