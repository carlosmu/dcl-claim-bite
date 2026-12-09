import { ColliderLayer, engine, Entity, GltfContainer, InputAction, Material, MeshCollider, MeshRenderer, pointerEventsSystem, Transform } from '@dcl/sdk/ecs'
import { Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { getPlayer } from '@dcl/sdk/players'

import { room } from '../shared/net/protocol'
import { WishCard } from '../shared/net/wish-tree-sync'
import { cleanWishText, WISH_COLORS, WISH_MAX_CHARS, WISH_SLOTS, WISH_TOO_SOON, WISH_TREE_BASE_RADIUS, WISH_TREE_HEIGHT } from '../shared/wishes'
import { ownerHasFace } from '../land-office/properties'
import { focusPanel, registerPanel } from './panel-focus'
import { hoverText, t } from '../i18n'

// The Christmas wish tree: clicking the tree opens a card to write a wish on; each wish hangs on
// the tree as a coloured card with its writer's picture, and clicking a card reads it (or, on
// your own, lets you rewrite it). The server keeps the wishes (server/wishes.ts); this draws them.

/** The tree's entity in the composite. */
const TREE_ENTITY_NAME = 'xmas_tree.glb'

/** A card: the coloured plane, and the writer's picture on one side of it. */
const CARD_WIDTH_METERS = 1.3
const CARD_HEIGHT_METERS = 0.8
const CARD_PHOTO_METERS = 0.62
/** How far the picture sits in from the card's side edge, and in front of the card. */
const CARD_PHOTO_INSET_METERS = 0.09
const CARD_PHOTO_FRONT_METERS = 0.02
/** How far out from the cone's surface the cards hang, so the tree's mesh never covers them. */
const CARD_LIFT_METERS = 0.2

/** How far away the tree and its cards take a click, and how far the player may walk before the panel closes. */
const WISH_REACH_METERS = 25
const WISH_KEEP_METERS = 30

/** The whole picture, the right way round on both faces (as on the property signs). */
const PHOTO_UVS = [0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0]
const PHOTO_FALLBACK = 'assets/images/fallback_profile_pic.png'

/** The cone's slope, from the vertical: the cards lean back by this much to lie on it. */
const CONE_TILT = Math.atan2(WISH_TREE_BASE_RADIUS, WISH_TREE_HEIGHT)

/** `name` is null until the card's click (and its hover text, which carries the name) is set. */
type CardVisual = { root: Entity; back: Entity; photo: Entity; address: string; name: string | null; color: number; face: boolean }

/** Each slot's drawn card, by slot. */
const visuals = new Map<number, CardVisual>()

let tree: Entity | null = null

export type WishMode = 'write' | 'read'

let mode: WishMode | null = null
/** Whose card is open in 'read' mode (lower case). */
let openAddress = ''
let openAt = Vector3.Zero()

let draft = ''
let sending = false
let status: { ok: boolean; text: string } | null = null

let myAddress = ''

function me(): string {
  if (myAddress === '') myAddress = (getPlayer()?.userId ?? '').toLowerCase()
  return myAddress
}

/** The wish as the server last said, for a writer; null when they have none on the tree. */
export type Wish = { slot: number; address: string; name: string; text: string; color: number }

function wishOf(address: string): Wish | null {
  if (address === '') return null
  for (const [, card] of engine.getEntitiesWith(WishCard)) {
    if (card.address === address) return { slot: card.slot, address: card.address, name: card.name, text: card.text, color: card.color }
  }
  return null
}

/** The card colour for a WISH_COLORS index. */
export function wishColor(index: number): Color4 {
  return Color4.fromHexString(WISH_COLORS[index] ?? WISH_COLORS[0])
}

export function isWishPanelOpen(): boolean {
  return mode !== null
}

export function getWishMode(): WishMode | null {
  return mode
}

/** The card open for reading; null while it is on its way (just hung) or in 'write' mode. */
export function getOpenWish(): Wish | null {
  return mode === 'read' ? wishOf(openAddress) : null
}

/** Whether the card open for reading is the player's own. */
export function isOwnWish(): boolean {
  return mode === 'read' && openAddress === me()
}

/** Whether the player already has a wish on the tree (so writing rewrites it). */
export function hasOwnWish(): boolean {
  return wishOf(me()) !== null
}

function open(next: WishMode, address: string): void {
  mode = next
  openAddress = address
  openAt = Vector3.clone(Transform.getOrNull(engine.PlayerEntity)?.position ?? Vector3.Zero())
  focusPanel('wish-tree')
}

/** The tree was clicked: a new wish, or the player's own card if they already hung one. */
function openFromTree(): void {
  status = null
  if (hasOwnWish()) {
    open('read', me())
    return
  }
  draft = ''
  open('write', '')
}

function openCard(address: string): void {
  status = null
  open('read', address)
}

/** The Edit button on the player's own card: the field, filled with what it says now. */
export function startEditWish(): void {
  draft = wishOf(me())?.text ?? draft
  status = null
  open('write', '')
}

export function closeWishPanel(): void {
  mode = null
  openAddress = ''
}

export function getWishDraft(): string {
  return draft
}

export function setWishDraft(value: string): void {
  draft = value.slice(0, WISH_MAX_CHARS)
  status = null
}

export function canPostWish(): boolean {
  return !sending && cleanWishText(draft) !== ''
}

/** What became of the last wish sent, or null when there is nothing to say. */
export function getWishStatus(): { ok: boolean; text: string } | null {
  return status
}

export function postWishDraft(): void {
  if (mode !== 'write' || !canPostWish()) return
  sending = true
  status = { ok: true, text: t('wish.sending') }
  room.send('postWish', { text: cleanWishText(draft) })
}

/** The server's answer to a wish, from the economy link's action results. */
export function onWishResult(ok: boolean, detail: string): void {
  sending = false
  if (!ok) {
    status = { ok: false, text: detail === WISH_TOO_SOON ? t('wish.tooSoon') : t('wish.notSent', { detail }) }
    return
  }
  status = { ok: true, text: t('wish.hung') }
  draft = ''
  // The card the player just wrote, open to read (and to edit again) once it is on the tree.
  if (mode !== null) open('read', me())
}

// --- The cards on the tree -----------------------------------------------------------------

/** Where a slot's card hangs and how it is turned, relative to the tree. */
function slotTransform(slot: number): { position: Vector3; rotation: Quaternion } {
  const spot = WISH_SLOTS[slot]
  const radius = WISH_TREE_BASE_RADIUS * (1 - spot.height / WISH_TREE_HEIGHT)
  const outward = Vector3.create(Math.sin(spot.angle), 0, Math.cos(spot.angle))
  // The cone's outward normal: horizontal outward, leaning up by the slope.
  const normal = Vector3.create(outward.x * Math.cos(CONE_TILT), Math.sin(CONE_TILT), outward.z * Math.cos(CONE_TILT))
  const surface = Vector3.create(outward.x * radius, spot.height, outward.z * radius)
  const position = Vector3.add(surface, Vector3.scale(normal, CARD_LIFT_METERS))
  // Faced outward (local +Z along `outward`), then leaned back onto the slope.
  const yaw = Quaternion.fromEulerDegrees(0, (spot.angle * 180) / Math.PI, 0)
  const tilt = Quaternion.fromEulerDegrees((-CONE_TILT * 180) / Math.PI, 0, 0)
  return { position, rotation: Quaternion.multiply(yaw, tilt) }
}

function buildCard(slot: number, address: string): CardVisual {
  const { position, rotation } = slotTransform(slot)
  const root = engine.addEntity()
  Transform.create(root, { parent: tree ?? undefined, position, rotation })

  const back = engine.addEntity()
  Transform.create(back, { parent: root, scale: Vector3.create(CARD_WIDTH_METERS, CARD_HEIGHT_METERS, 1) })
  MeshRenderer.setPlane(back)
  MeshCollider.setPlane(back, ColliderLayer.CL_POINTER)

  const photo = engine.addEntity()
  Transform.create(photo, {
    parent: root,
    position: Vector3.create(-CARD_WIDTH_METERS / 2 + CARD_PHOTO_INSET_METERS + CARD_PHOTO_METERS / 2, 0, CARD_PHOTO_FRONT_METERS),
    scale: Vector3.create(CARD_PHOTO_METERS, CARD_PHOTO_METERS, 1)
  })
  MeshRenderer.setPlane(photo, PHOTO_UVS)

  // The click comes with the name, in syncCards.
  return { root, back, photo, address, name: null, color: -1, face: false }
}

function setPhoto(visual: CardVisual): void {
  visual.face = ownerHasFace(visual.address)
  Material.setBasicMaterial(visual.photo, {
    texture: visual.face ? Material.Texture.Avatar({ userId: visual.address }) : Material.Texture.Common({ src: PHOTO_FALLBACK })
  })
}

function removeCard(slot: number, visual: CardVisual): void {
  pointerEventsSystem.removeOnPointerDown(visual.back)
  engine.removeEntityWithChildren(visual.root)
  visuals.delete(slot)
}

/** Keeps the drawn cards in step with the server's. Cheap: only a changed card is touched. */
function syncCards(): void {
  const seen = new Set<number>()
  for (const [, card] of engine.getEntitiesWith(WishCard)) {
    if (card.slot < 0 || card.slot >= WISH_SLOTS.length) continue
    seen.add(card.slot)
    let visual = visuals.get(card.slot)
    if (visual === undefined) {
      visual = buildCard(card.slot, card.address)
      visuals.set(card.slot, visual)
      setPhoto(visual)
    }
    if (visual.address !== card.address) {
      visual.address = card.address
      setPhoto(visual)
    } else if (!visual.face && ownerHasFace(visual.address)) {
      // The writer's profile turned out to have a face since the fallback went up.
      setPhoto(visual)
    }
    if (visual.color !== card.color) {
      visual.color = card.color
      Material.setBasicMaterial(visual.back, { diffuseColor: wishColor(card.color) })
    }
    if (visual.name !== card.name) {
      visual.name = card.name
      const slot = card.slot
      pointerEventsSystem.removeOnPointerDown(visual.back)
      pointerEventsSystem.onPointerDown(
        { entity: visual.back, opts: { button: InputAction.IA_POINTER, hoverText: hoverText(visual.back, 'hover.wishCard', { name: card.name }), maxDistance: WISH_REACH_METERS } },
        () => {
          const shown = visuals.get(slot)
          if (shown !== undefined) openCard(shown.address)
        }
      )
    }
  }
  for (const [slot, visual] of visuals) if (!seen.has(slot)) removeCard(slot, visual)
}

function keepPanelInReach(): void {
  if (mode === null) return
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player !== null && Vector3.distance(player.position, openAt) > WISH_KEEP_METERS) closeWishPanel()
}

export function setupWishTree(): void {
  registerPanel('wish-tree', closeWishPanel)

  tree = engine.getEntityOrNullByName(TREE_ENTITY_NAME)
  if (tree === null) {
    console.log(`[wish-tree] no "${TREE_ENTITY_NAME}" entity in the scene: the cards hang from the scene origin`)
  } else {
    // The model has no invisible collider, so its visible cone takes the pointer.
    const model = GltfContainer.getMutableOrNull(tree)
    if (model !== null) model.visibleMeshesCollisionMask = (model.visibleMeshesCollisionMask ?? 0) | ColliderLayer.CL_POINTER
    pointerEventsSystem.onPointerDown(
      { entity: tree, opts: { button: InputAction.IA_POINTER, hoverText: hoverText(tree, 'hover.wishTree'), maxDistance: WISH_REACH_METERS } },
      openFromTree
    )
  }

  engine.addSystem(syncCards, undefined, 'client:wish-tree-cards')
  engine.addSystem(keepPanelInReach, undefined, 'client:wish-tree-reach')
}
