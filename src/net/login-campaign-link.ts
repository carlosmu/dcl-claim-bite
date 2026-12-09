// The client's side of the "Play 3 Days" credits campaign (shared/login-campaign.ts): tells the
// server whether this is a phone, and keeps what the server last said. Client only. Nothing here
// decides anything: the server counts the time and says where the player stands.

import { engine } from '@dcl/sdk/ecs'
import { isStateSyncronized } from '@dcl/sdk/network'
import { getPlatform, isMobile } from '@dcl/sdk/platform'

import { room } from '../shared/net/protocol'
import { isLocalPreview } from '../shared/local-preview'
import { DEBUG_LOGIN_CAMPAIGN } from '../shared/debug-flags'
import { LOGIN_PHASES, LoginPhase } from '../shared/login-campaign'

/**
 * How often the platform is said again. The server keeps it in memory only, so a restarted server
 * learns it again within this long; until then the time is not counted.
 */
const PLATFORM_EVERY_SECONDS = 20

export type LoginStatus = {
  phase: LoginPhase
  days: number
  needed: number
  todayDone: boolean
  /** Today's seconds, counted on here between the server's messages (shown only; the server's count is the one that matters). */
  seconds: number
  goalSeconds: number
  credits: number
  /** Wall-clock ms on this client: the player's deadline, and the next game day. */
  deadlineAt: number
  nextDayAt: number
}

let status: LoginStatus | null = null

export type LoginAdmin = { open: boolean; enrolled: number; completed: number }

/** The admin's figures, or null for everyone else (and until the server sends them). */
let admin: LoginAdmin | null = null

export function getLoginAdmin(): LoginAdmin | null {
  return admin
}

/** ADMIN: asks for the winners; they land on the clipboard as CSV (net/campaign-link.ts copies them). */
export function sendAdminLoginWinners(): void {
  if (!isStateSyncronized()) return
  room.send('adminLoginWinners', { ready: true })
}
/** Date.now() when the status arrived, to count today's seconds on from there. */
let receivedAt = 0
let sincePlatform = PLATFORM_EVERY_SECONDS

let onMilestone: (() => void) | null = null

/** What to do when a day is completed here and now (ui.tsx opens the Credits tab). */
export function onLoginMilestone(callback: () => void): void {
  onMilestone = callback
}

function isPhone(): boolean {
  return isMobile() || (DEBUG_LOGIN_CAMPAIGN && isLocalPreview())
}

/**
 * Where the player stands, with the day rolled over on this side. Null: nothing to show (not
 * enrolled, or not heard yet).
 */
export function getLoginStatus(): LoginStatus | null {
  if (status === null || status.phase === 'off') return null
  const now = Date.now()
  if (status.phase !== 'active') return status
  if (now >= status.deadlineAt) return { ...status, phase: 'expired' }
  if (now >= status.nextDayAt) return { ...status, todayDone: false, seconds: 0 }
  if (status.todayDone) return status
  // Counted on while here, so the bar moves; capped short of the goal until the server says it is done.
  const seconds = Math.min(status.goalSeconds - 1, status.seconds + (now - receivedAt) / 1000)
  return { ...status, seconds: Math.max(status.seconds, seconds) }
}

/** "2:05": seconds as minutes and seconds, for the daily timer. */
export function formatLoginClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function setupLoginCampaignLink(): void {
  room.onMessage('loginCampaignStatus', (data) => {
    const now = Date.now()
    const phase = LOGIN_PHASES.includes(data.phase as LoginPhase) ? (data.phase as LoginPhase) : 'off'
    // Only a change seen arriving counts: a status that is already done on arrival is old news.
    const before = status
    const milestone =
      before !== null && before.phase === 'active' && ((phase === 'active' && data.todayDone && !before.todayDone) || phase === 'done')
    status = {
      phase,
      days: data.days,
      needed: data.needed,
      todayDone: data.todayDone,
      seconds: data.seconds,
      goalSeconds: data.goalSeconds,
      credits: data.credits,
      deadlineAt: now + data.msToDeadline,
      nextDayAt: now + data.msToNextDay
    }
    receivedAt = now
    if (milestone) onMilestone?.()
  })

  room.onMessage('loginCampaignAdmin', (data) => {
    admin = { ...data }
  })

  engine.addSystem((dt) => {
    sincePlatform += dt
    // Until the explorer answers, the platform is unknown: not said yet, rather than said wrong.
    if (sincePlatform < PLATFORM_EVERY_SECONDS || !isStateSyncronized()) return
    if (getPlatform() === undefined && !(DEBUG_LOGIN_CAMPAIGN && isLocalPreview())) return
    sincePlatform = 0
    room.send('loginCampaignPlatform', { mobile: isPhone() })
  }, undefined, 'client:login-campaign')
}
