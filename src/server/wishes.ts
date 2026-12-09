// The Christmas wish tree.
//
// Anyone in town may hang one wish on the tree, and rewrite it as often as they like (with a short
// cooldown); the card keeps its spot and its colour. Every card is its own synced entity
// (shared/net/wish-tree-sync.ts), so everybody sees the same tree. The whole tree is kept under one
// scene-wide key (./persistence), written out in batches like the notes are.
//
// Like the purses, nothing is taken before the stored tree has been read (or confirmed absent): a
// failed read is never taken for a bare tree, or the next write would wipe every wish.

import { engine, Entity } from '@dcl/sdk/ecs'
import { syncEntity } from '@dcl/sdk/network'

import { WISH_CARD_ENTITY_ENUM_BASE, WishCard } from '../shared/net/wish-tree-sync'
import { cleanWishText, WISH_COLORS, WISH_SLOT_COUNT, WISH_TOO_SOON } from '../shared/wishes'
import { loadWishes, saveWishes, StoredWish } from './persistence'

/** One wish (or rewrite) per wallet this often, so the tree cannot be spammed. */
const WISH_COOLDOWN_MS = 10 * 1000

/** How often a changed tree is written out, and how long a failed read waits to try again. */
const SAVE_PERIOD_SECONDS = 5
const LOAD_RETRY_SECONDS = 10

/** Each wallet's wish, keyed by lower-case address. */
const wishes = new Map<string, StoredWish>()

/** Each slot's synced card entity, once made. */
const cardEntities = new Map<number, Entity>()

/** When each wallet last wrote a wish. */
const lastWishAt = new Map<string, number>()

let loaded = false
let loading = false
let retryIn = 0
let dirty = false
let saving = false
let sinceLastSave = 0

/** Draws a wish on its card, making the card's synced entity the first time its slot is used. */
function publish(wish: StoredWish): void {
  let entity = cardEntities.get(wish.slot)
  if (entity === undefined) {
    entity = engine.addEntity()
    cardEntities.set(wish.slot, entity)
    WishCard.create(entity, { slot: wish.slot, address: wish.address, name: wish.name, text: wish.text, color: wish.color })
    syncEntity(entity, [WishCard.componentId], WISH_CARD_ENTITY_ENUM_BASE + wish.slot)
    return
  }
  const card = WishCard.getMutable(entity)
  card.address = wish.address
  card.name = wish.name
  card.text = wish.text
  card.color = wish.color
}

function load(): void {
  if (loading || loaded) return
  loading = true
  loadWishes()
    .then((stored) => {
      loading = false
      loaded = true
      for (const wish of stored ?? []) {
        // A record from a layout with more spots than today's would hang off the tree.
        if (wish.slot < 0 || wish.slot >= WISH_SLOT_COUNT) continue
        const address = wish.address.toLowerCase()
        wishes.set(address, { ...wish, address })
        publish(wishes.get(address)!)
      }
      console.log(`[Server] wish tree restored: ${wishes.size} wishes`)
    })
    .catch((error) => {
      loading = false
      retryIn = LOAD_RETRY_SECONDS
      console.log(`[Server] wish tree restore failed, retrying in ${LOAD_RETRY_SECONDS}s: ${error}`)
    })
}

/** A free spot, picked at random so the first wishes spread over the tree; -1 when it is full. */
function freeSlot(): number {
  const taken = new Set<number>()
  for (const wish of wishes.values()) taken.add(wish.slot)
  const free: number[] = []
  for (let slot = 0; slot < WISH_SLOT_COUNT; slot++) if (!taken.has(slot)) free.push(slot)
  return free.length === 0 ? -1 : free[Math.floor(Math.random() * free.length)]
}

/**
 * Hangs `from`'s wish on the tree, or rewrites the one they already have. Returns why it was
 * refused, or null once it is hung.
 */
export function postWish(from: string, fromName: string, text: string): string | null {
  from = from.toLowerCase()
  if (!loaded) return 'the tree is not ready, try again'
  const clean = cleanWishText(text)
  if (clean === '') return 'the wish is empty'

  const now = Date.now()
  if (now - (lastWishAt.get(from) ?? -Infinity) < WISH_COOLDOWN_MS) return WISH_TOO_SOON

  const existing = wishes.get(from)
  if (existing !== undefined) {
    existing.text = clean
    existing.name = fromName
    existing.at = now
    publish(existing)
  } else {
    const slot = freeSlot()
    if (slot < 0) return 'the tree is full'
    const wish: StoredWish = { slot, address: from, name: fromName, text: clean, color: Math.floor(Math.random() * WISH_COLORS.length), at: now }
    wishes.set(from, wish)
    publish(wish)
  }
  lastWishAt.set(from, now)
  dirty = true
  return null
}

function save(): void {
  if (!dirty || saving) return
  dirty = false
  saving = true
  saveWishes([...wishes.values()].map((wish) => ({ ...wish })))
    .then((ok) => {
      saving = false
      if (!ok) dirty = true
    })
    .catch(() => {
      saving = false
      dirty = true
    })
}

/** Saves the tree now if it changed (maintenance, see economy.ts). True if there was something to save. */
export function saveWishesNow(): boolean {
  const had = dirty
  save()
  return had
}

function tick(dt: number): void {
  if (!loaded) {
    retryIn -= dt
    if (retryIn <= 0) load()
    return
  }
  sinceLastSave += dt
  if (sinceLastSave < SAVE_PERIOD_SECONDS) return
  sinceLastSave = 0
  save()
}

export function setupWishes(): void {
  engine.addSystem(tick, undefined, 'server:wishes')
  load()
}
