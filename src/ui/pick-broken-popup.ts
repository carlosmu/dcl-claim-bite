import { engine } from '@dcl/sdk/ecs'

// The "Expert Pick broke!" badge, centred where the "+10 Ore" shows, right under it.
//
// The tracker's PICK BROKEN alert alone went unseen: two players reported a lost Master Pick (now the Expert Pick)
// (2026-11-18, 2026-11-27) that had only worn out. A pick breaks on the hit that finishes a rock,
// so this shows with that rock's ore popup, and stays a while after it.
//
// State only — the drawing is in ui.tsx, next to the ore popup.

const FADE_IN_SECONDS = 0.15
const HOLD_SECONDS = 5
/** For this long from the start, the banner's border flashes, once every BLINK_SECONDS. */
const BLINK_FOR_SECONDS = 1.6
const BLINK_SECONDS = 0.2
const FADE_SECONDS = 0.35
const DURATION_SECONDS = FADE_IN_SECONDS + HOLD_SECONDS + FADE_SECONDS

let pick = ''
let elapsed = DURATION_SECONDS

export type PickBrokenPopup = {
  /** The broken pick's display name. */
  pick: string
  /** Opacity: up from 0 over the fade-in, 1 through the hold, then down to 0 over the fade. */
  fade: number
  /** True on the flashes of the first moments: the border is drawn bright. */
  flash: boolean
}

/** The badge to draw, or null when there is none. */
export function getPickBrokenPopup(): PickBrokenPopup | null {
  if (elapsed >= DURATION_SECONDS) return null
  const flash = elapsed < BLINK_FOR_SECONDS && Math.floor(elapsed / BLINK_SECONDS) % 2 === 0
  return { pick, fade: Math.min(1, elapsed / FADE_IN_SECONDS, (DURATION_SECONDS - elapsed) / FADE_SECONDS), flash }
}

/** Shows the badge for a pick that just broke. */
export function showPickBroken(name: string): void {
  pick = name
  elapsed = 0
}

function update(dt: number): void {
  if (elapsed < DURATION_SECONDS) elapsed += dt
}

export function setupPickBrokenPopup(): void {
  engine.addSystem(update, undefined, 'client:pick-broken-popup')
}
