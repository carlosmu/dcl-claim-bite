import { engine } from '@dcl/sdk/ecs'
import { isStateSyncronized } from '@dcl/sdk/network'

import { DEFAULT_NOTIFY_OFF, isNotifyMask, NOTIFY_KIND_OF, notifyBit, NotifyKind } from '../shared/notify-prefs'
import { room } from '../shared/net/protocol'

// Which kinds of notice the player turned off on the Notifications screen. Kept by the server
// (server/prefs.ts) like the Sound settings, and sent once the player stops ticking for a moment.

const SEND_DELAY = 1.5

let offMask = DEFAULT_NOTIFY_OFF
/** Whether the player changed anything this visit: then what the server kept is older. */
let touched = false
/** Seconds left before a change goes out, or -1 with nothing to send. */
let sendIn = -1

export function isNotifyKindShown(kind: NotifyKind): boolean {
  return (offMask & notifyBit(kind)) === 0
}

/** Whether the tracker's entry `id` may be shown. One that belongs to no kind always may. */
export function isNoticeShown(id: string): boolean {
  const kind = NOTIFY_KIND_OF[id]
  return kind === undefined || isNotifyKindShown(kind)
}

export function pickNotifyKindShown(kind: NotifyKind, shown: boolean): void {
  offMask = shown ? offMask & ~notifyBit(kind) : offMask | notifyBit(kind)
  touched = true
  sendIn = SEND_DELAY
}

/** What the server kept from an earlier visit (-1: never set). A change made this visit wins. */
export function restoreNotifyPrefs(off: number): void {
  if (touched || !isNotifyMask(off)) return
  offMask = off
}

function flush(dt: number): void {
  if (sendIn < 0) return
  sendIn = Math.max(0, sendIn - dt)
  if (sendIn > 0 || !isStateSyncronized()) return
  room.send('setNotifyPrefs', { off: offMask })
  sendIn = -1
}

export function setupNotifyLink(): void {
  engine.addSystem(flush, undefined, 'client:notify-link')
}
