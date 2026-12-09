// The Christmas wish tree, as both halves of the scene see it: one wish per wallet, hung on a
// spot (slot) of the tree's cone. The server picks the spot and the colour; the client draws them.

/** The longest wish the server keeps; the field stops taking letters here too. */
export const WISH_MAX_CHARS = 140

/** The server's refusal for a wish sent too soon after the last; the client writes it in its own language. */
export const WISH_TOO_SOON = 'too soon after your last wish'

/** The tree's cone, in metres from the model's origin: its height and the radius at its base. */
export const WISH_TREE_HEIGHT = 12
export const WISH_TREE_BASE_RADIUS = 5

/**
 * The rings of spots, bottom to top: each ring's height on the cone, and how many cards fit
 * around it. Alternate rings are turned half a step, so cards do not stack in columns.
 */
const WISH_RINGS: { height: number; count: number }[] = [
  { height: 1.2, count: 14 },
  { height: 2.3, count: 12 },
  { height: 3.4, count: 11 },
  { height: 4.5, count: 9 },
  { height: 5.6, count: 8 },
  { height: 6.7, count: 6 },
  { height: 7.8, count: 5 },
  { height: 8.9, count: 3 }
]

/** One spot on the cone: its height and its angle around the trunk (radians, 0 = +Z). */
export type WishSlot = { height: number; angle: number }

export const WISH_SLOTS: WishSlot[] = WISH_RINGS.flatMap((ring, index) =>
  Array.from({ length: ring.count }, (_, i) => ({
    height: ring.height,
    angle: ((i + (index % 2 === 0 ? 0 : 0.5)) / ring.count) * Math.PI * 2
  }))
)

/** How many wishes the tree holds; once full, no more are taken. */
export const WISH_SLOT_COUNT = WISH_SLOTS.length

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
