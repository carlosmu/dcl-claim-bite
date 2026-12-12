// The Christmas wish tree, as both halves of the scene see it: one wish per wallet, hung on the
// tree's cone. The server keeps the wishes in the order they came (their slot) and picks each one's
// colour; the client works out where they hang from how many there are (wishLayout).

/** The longest wish the server keeps; the field stops taking letters here too. */
export const WISH_MAX_CHARS = 140

/** The server's refusal for a wish sent too soon after the last; the client writes it in its own language. */
export const WISH_TOO_SOON = 'too soon after your last wish'

/**
 * The tree's cone, in metres from the model's origin, as xmas_tree.glb really is: a 1 m trunk, then
 * a 16-sided cone from 1 m up to its tip at 12 m. The cards hang on a wider cone than the model's
 * (whose radius to its corners is 4.62 m), so they stand apart from each other and off the branches.
 */
export const WISH_TREE_HEIGHT = 12
export const WISH_TREE_CONE_BOTTOM = 1
export const WISH_TREE_BASE_RADIUS = 4.9

/** A card at full size, before the tree starts shrinking them to fit more. */
export const WISH_CARD_WIDTH = 1.04
export const WISH_CARD_HEIGHT = 0.8

/**
 * How the tree makes room as it fills: while few wishes hang, cards are full size and far apart (up
 * to WISH_GAP_FEW); as more come, the space closes down to WISH_GAP_START, and then the cards and the
 * space shrink together, step by step, down to the smallest below. The tree takes no more than
 * WISH_MAX_WISHES, which the smallest layout holds.
 */
const WISH_GAP_FEW = 1.2
const WISH_GAP_STEP = 0.05
const WISH_GAP_START = 0.25
const WISH_SCALE_MIN = 0.7
const WISH_GAP_MIN = 0.1
const WISH_SHRINK_STEPS = 30

/** How many wishes the tree holds; once full, no more are taken. */
export const WISH_MAX_WISHES = 300

/** Nothing hangs below this height: the first metre is the trunk. */
const WISH_CLEAR_BELOW = 1

/**
 * How far the cards stray from their place in the rings, so the tree looks hung by hand rather than
 * in rows: each card moves around its ring and up or down by up to this share of the room it has
 * (never into a neighbour), and turns on itself by up to WISH_ROLL_MAX (radians).
 */
const WISH_SCATTER = 0.9
const WISH_ROLL_MAX = (15 * Math.PI) / 180

/**
 * One spot on the cone: its height (the card's centre), its angle around the trunk (radians, 0 = +Z),
 * and how far the card is turned on itself (radians).
 */
export type WishSpot = { height: number; angle: number; roll: number }

/** Where `count` cards hang, and how big they are (1 = full size). */
export type WishLayout = { scale: number; spots: WishSpot[] }

const CONE_COS = Math.cos(Math.atan2(WISH_TREE_BASE_RADIUS, WISH_TREE_HEIGHT - WISH_TREE_CONE_BOTTOM))

/**
 * The rings that fit cards of this size with this gap, bottom to top: each ring's height and how
 * many flat cards fit around it without touching (their edges, not their centres, set the limit).
 */
function ringsFor(scale: number, gap: number): { height: number; count: number }[] {
  const width = WISH_CARD_WIDTH * scale
  const height = WISH_CARD_HEIGHT * scale
  const rings: { height: number; count: number }[] = []
  // The card leans on the slope, so its lower edge sits half its height (times the slope) below its centre.
  let y = Math.max(WISH_CLEAR_BELOW, WISH_TREE_CONE_BOTTOM) + (height / 2) * CONE_COS + 0.03
  for (;;) {
    const radius = (WISH_TREE_BASE_RADIUS * (WISH_TREE_HEIGHT - y)) / (WISH_TREE_HEIGHT - WISH_TREE_CONE_BOTTOM)
    let count = 2
    while (2 * radius * Math.sin(Math.PI / (count + 1)) >= width + gap) count++
    if (count < 3 || radius <= 0) break
    rings.push({ height: y, count })
    y += (height + gap) * CONE_COS
  }
  return rings
}

const layouts = new Map<number, WishLayout>()

/** A number in [0, 1) that is always the same for the same seed, so every client scatters the cards alike. */
function random(seed: number): number {
  let t = (seed + 0x6d2b79f5) | 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * Where `count` cards hang. The biggest cards (and widest gaps) that leave room for all of them;
 * then the cards are shared out over the rings by their size and spread evenly around each, so a
 * half-empty tree looks evenly dressed rather than full at the bottom and bare at the top; and last,
 * each card strays a little from its place (WISH_SCATTER), so they do not read as rows.
 */
export function wishLayout(count: number): WishLayout {
  const kept = layouts.get(count)
  if (kept !== undefined) return kept

  // Every size and gap to try, roomiest first: full-size cards with the gap closing, then both shrinking.
  const tries: { scale: number; gap: number }[] = []
  for (let gap = WISH_GAP_FEW; gap > WISH_GAP_START + 1e-6; gap -= WISH_GAP_STEP) tries.push({ scale: 1, gap })
  for (let step = 0; step <= WISH_SHRINK_STEPS; step++) {
    const t = step / WISH_SHRINK_STEPS
    tries.push({ scale: 1 + (WISH_SCALE_MIN - 1) * t, gap: WISH_GAP_START + (WISH_GAP_MIN - WISH_GAP_START) * t })
  }
  let scale = WISH_SCALE_MIN
  let gap = WISH_GAP_MIN
  let rings = ringsFor(scale, gap)
  for (const attempt of tries) {
    const tryRings = ringsFor(attempt.scale, attempt.gap)
    if (tryRings.reduce((sum, ring) => sum + ring.count, 0) >= count) {
      scale = attempt.scale
      gap = attempt.gap
      rings = tryRings
      break
    }
  }

  // Largest remainder: each ring's share of the cards, by how many it holds.
  const capacity = Math.max(1, rings.reduce((sum, ring) => sum + ring.count, 0))
  const shown = Math.min(count, capacity)
  const shares = rings.map((ring) => (ring.count * shown) / capacity)
  const taken = shares.map((share) => Math.floor(share))
  let left = shown - taken.reduce((sum, n) => sum + n, 0)
  const byRemainder = shares.map((share, index) => ({ index, rest: share - Math.floor(share) })).sort((a, b) => b.rest - a.rest)
  for (const { index } of byRemainder) {
    if (left <= 0) break
    taken[index] += 1
    left -= 1
  }

  const width = WISH_CARD_WIDTH * scale
  const height = WISH_CARD_HEIGHT * scale
  // Each ring owns the band halfway to its neighbours; a card never leaves its ring's band. A turned
  // card is taller, so it may turn only as far as the gap between rows allows.
  const band = (height + gap) * CONE_COS
  const rowRoll = Math.min(WISH_ROLL_MAX, Math.asin(Math.min(1, (gap * 0.8) / width)))
  const reachHeight = height * Math.cos(rowRoll) + width * Math.sin(rowRoll)
  const rise = Math.max(0, (band - reachHeight * CONE_COS) / 2) * WISH_SCATTER

  const spots: WishSpot[] = []
  rings.forEach((ring, index) => {
    const here = taken[index]
    if (here === 0) return
    const radius = (WISH_TREE_BASE_RADIUS * (WISH_TREE_HEIGHT - ring.height)) / (WISH_TREE_HEIGHT - WISH_TREE_CONE_BOTTOM)
    const step = (Math.PI * 2) / here
    // The angle a card takes up around the ring (with a sliver to spare), straight and turned.
    const angleFor = (reach: number) => 2 * Math.asin(Math.min(1, (reach + WISH_GAP_MIN * scale) / (2 * radius)))
    // A turned card is wider too: it turns only as far as its share of the ring allows.
    let roll = rowRoll
    while (roll > 0 && angleFor(width * Math.cos(roll) + height * Math.sin(roll)) > step) roll = Math.max(0, roll - Math.PI / 180)
    // Two neighbours, each moved by at most half the room left, never touch.
    const sway = Math.max(0, step - angleFor(width * Math.cos(roll) + height * Math.sin(roll))) / 2
    // Each ring turned by its own amount, so cards do not stack in columns.
    const offset = random(index * 7919 + 1) * step
    // The bottom ring only strays upwards, and by enough that a turned corner stays off the trunk.
    const lift = index === 0 ? ((reachHeight - height) / 2) * CONE_COS : 0
    for (let i = 0; i < here; i++) {
      const seed = index * 1000 + i
      const shift = random(seed * 3 + 11)
      spots.push({
        height: ring.height + (index === 0 ? lift + shift * Math.max(0, rise - lift) : (shift * 2 - 1) * rise),
        angle: offset + i * step + (random(seed * 3 + 12) * 2 - 1) * sway * WISH_SCATTER,
        roll: (random(seed * 3 + 13) * 2 - 1) * roll
      })
    }
  })
  const layout = { scale, spots }
  layouts.set(count, layout)
  return layout
}

/** The card colours, as hex; the server keeps an index into this list. */
export const WISH_COLORS: string[] = [
  '#C62828FF', // red
  '#2E7D32FF', // green
  '#F9A825FF', // gold
  '#1565C0FF', // blue
  '#6A1B9AFF', // purple
  '#EF6C00FF', // orange
  '#AD1457FF', // pink
  '#00838FFF', // teal
  '#ECEFF1FF' // snow
]

/** A wish as the server keeps it: trimmed, on one line, no longer than allowed. */
export function cleanWishText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, WISH_MAX_CHARS)
}
