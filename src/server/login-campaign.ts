// The "Play 3 Days" credits campaign, server side (shared/login-campaign.ts says what it is).
//
// Server-only. Enrols new mobile players during the sign-up window, counts their time in the scene
// per game day while their client says it is a phone, and keeps the scene-wide list the owner pays
// the winners from.
//
// LIVE CONTROL, without a deploy: decentraland.org/storage → Scene → `<LOGIN_CAMPAIGN_ID>-config`:
//   { "start": "2026-12-08T00:00:00Z", "enrolEnd": "2026-12-18T03:00:00Z", "testDayMinutes": 0 }
// Read again every CONFIG_POLL_SECONDS. If the key does not exist the server writes the defaults.
// Empty start or enrolEnd: nobody new is enrolled (whoever is in keeps counting until their deadline).
// `testDayMinutes` makes a day (and so the 7-day window) that many minutes long, in a local preview only.
//
// THE WINNERS: Scene → `<LOGIN_CAMPAIGN_ID>-entries`, one row per enrolled wallet; the winners are
// the rows with `completedAt`.

import { engine } from '@dcl/sdk/ecs'

import { room } from '../shared/net/protocol'
import { isAdmin } from '../shared/admins'
import { isLocalPreview } from '../shared/local-preview'
import { DEBUG_LOGIN_CAMPAIGN, DEBUG_LOGIN_DAYS_DONE } from '../shared/debug-flags'
import { readSceneEntityId } from '../shared/scene-entity'
import { DAY_START_HOUR_UTC, dayKeyOf, dayOf } from '../shared/titles'
import {
  LOGIN_CAMPAIGN_ID,
  LOGIN_DAYS_NEEDED,
  LOGIN_DEFAULT_ENROL_END,
  LOGIN_DEFAULT_START,
  LOGIN_REWARD_CREDITS,
  LOGIN_SECONDS_PER_DAY,
  LOGIN_WINDOW_DAYS,
  LoginPhase,
  isLoginTestWallet,
  LOGIN_TEST_RESET_AT
} from '../shared/login-campaign'
import {
  loadLoginConfig,
  loadLoginEntries,
  loadLoginProgress,
  mergeLoginEntries,
  saveLoginConfig,
  saveLoginProgress,
  StoredLoginConfig,
  StoredLoginEntry,
  StoredLoginProgress
} from './persistence'

/** How often the owner's settings are read again. */
const CONFIG_POLL_SECONDS = 60

/** How long to wait before asking storage again after a read failed. */
const RETRY_SECONDS = 5

/** How often changed progress is written. A finished day is written at once. */
const SAVE_PERIOD_SECONDS = 10

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000

/** What the server writes when there is no config yet: the campaign's real dates. */
const CONFIG_TEMPLATE: StoredLoginConfig = {
  start: LOGIN_DEFAULT_START,
  enrolEnd: LOGIN_DEFAULT_ENROL_END,
  testDayMinutes: 0,
  help: 'ISO dates in UTC. New mobile players are enrolled from start until enrolEnd; each then has 7 days. Empty start or enrolEnd: nobody new is enrolled. testDayMinutes works in a local preview only.'
}

let clock = 0
let previewScene = false
let config: StoredLoginConfig | null = null
let configRetryAt = 0
let configLoading = false
let sincePoll = CONFIG_POLL_SECONDS
let sinceSave = 0
/** The day last seen, so everyone is told when a new one starts. */
let lastDay = ''

/** The scene-wide list, once read. */
let entries: Record<string, StoredLoginEntry> | null = null
let entriesRetryAt = 0
let entriesLoading = false
const entriesPending: Record<string, StoredLoginEntry> = {}
const entriesRemoved = new Set<string>()
let entriesWriting = false

/** Each present player's record: null once read and found absent (not enrolled). Missing: not read yet. */
const progress = new Map<string, StoredLoginProgress | null>()
const loading = new Set<string>()
const loadRetryAt = new Map<string, number>()
const dirty = new Set<string>()
const present = new Set<string>()
const names = new Map<string, string>()
/** Whether their purse was created on this visit (a first visit), once the purse is read. */
const freshPurse = new Map<string, boolean>()
/** What their client last said about being a phone. Missing: not said yet. */
const mobile = new Map<string, boolean>()
/** The phase each player was last told, so a change is sent once. */
const lastPhase = new Map<string, LoginPhase>()

// --- Time ---------------------------------------------------------------------------------

function parseTime(text: string | undefined): number {
  if (text === undefined || text === '') return NaN
  return Date.parse(text)
}

function isEnrolling(now: number): boolean {
  if (DEBUG_LOGIN_CAMPAIGN && (isLocalPreview() || previewScene)) return true
  const start = parseTime(config?.start)
  const end = parseTime(config?.enrolEnd)
  return Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end
}

function testDayMs(): number {
  const minutes = config?.testDayMinutes ?? 0
  return minutes > 0 && (isLocalPreview() || previewScene) ? minutes * 60 * 1000 : 0
}

/** The day this moment falls in: the game day, or a short test day in a local preview. */
function dayKey(now: number): string {
  const test = testDayMs()
  if (test > 0) return `test-${Math.floor(now / test)}`
  return dayKeyOf(now)
}

function nextDayAt(now: number): number {
  const test = testDayMs()
  if (test > 0) return (Math.floor(now / test) + 1) * test
  return (dayOf(now) + 1) * MILLISECONDS_PER_DAY + DAY_START_HOUR_UTC * 60 * 60 * 1000
}

// --- Where a player stands ----------------------------------------------------------------

function phaseOf(record: StoredLoginProgress | null | undefined, now: number): LoginPhase {
  if (record === null || record === undefined) return 'off'
  if (record.completedAt !== undefined) return now < record.deadlineAt + MILLISECONDS_PER_DAY ? 'done' : 'off'
  if (now >= record.deadlineAt) return now < record.deadlineAt + MILLISECONDS_PER_DAY ? 'expired' : 'off'
  return 'active'
}

function sendStatus(address: string): void {
  if (!progress.has(address)) return
  const record = progress.get(address)
  const now = Date.now()
  const phase = phaseOf(record, now)
  lastPhase.set(address, phase)
  const today = dayKey(now)
  const todayDone = record?.days.includes(today) === true
  room.send(
    'loginCampaignStatus',
    {
      phase,
      days: record?.days.length ?? 0,
      needed: LOGIN_DAYS_NEEDED,
      todayDone,
      seconds: record !== null && record !== undefined && record.day === today ? Math.min(record.seconds, LOGIN_SECONDS_PER_DAY) : 0,
      goalSeconds: LOGIN_SECONDS_PER_DAY,
      credits: LOGIN_REWARD_CREDITS,
      msToDeadline: record ? Math.max(0, record.deadlineAt - now) : 0,
      msToNextDay: Math.max(0, nextDayAt(now) - now)
    },
    { to: [address] }
  )
}

// --- Enrolling and counting ---------------------------------------------------------------

/** A test wallet (shared/login-campaign.ts), in a local preview only: deployed, it is a player like any other. */
function isTestWalletHere(address: string): boolean {
  return isLoginTestWallet(address) && (isLocalPreview() || previewScene)
}

/** Whether their time counts: a phone, or a test wallet on whatever it runs (once its client has spoken). */
function isMobileHere(address: string): boolean {
  if (isTestWalletHere(address)) return mobile.has(address)
  return mobile.get(address) === true
}

function setEntry(address: string, entry: StoredLoginEntry): void {
  if (entries !== null) entries[address] = entry
  entriesPending[address] = entry
  entriesRemoved.delete(address)
  writeEntries()
}

/** A new mobile player seen during the sign-up window: their 7 days start now. */
function tryEnrol(address: string, now: number): void {
  if (progress.get(address) !== null) return
  // DEBUG, local preview only: any wallet counts as new, so it shows without a reset.
  const debugNew = DEBUG_LOGIN_CAMPAIGN && (isLocalPreview() || previewScene)
  // Test wallets (shared/login-campaign.ts): new, on mobile and inside the dates, always.
  if (isTestWalletHere(address)) {
    if (!isMobileHere(address)) return
  } else if ((!debugNew && freshPurse.get(address) !== true) || mobile.get(address) !== true || !isEnrolling(now)) return
  const day = testDayMs() > 0 ? testDayMs() : MILLISECONDS_PER_DAY
  const record: StoredLoginProgress = { enrolledAt: now, deadlineAt: now + LOGIN_WINDOW_DAYS * day, days: [], day: dayKey(now), seconds: 0 }
  // DEBUG, local preview only: some days already done, to see how each state looks.
  const preset = isLocalPreview() || previewScene ? Math.min(LOGIN_DAYS_NEEDED, Math.max(0, DEBUG_LOGIN_DAYS_DONE)) : 0
  for (let index = 1; index <= preset; index++) record.days.push(`debug-${index}`)
  if (preset >= LOGIN_DAYS_NEEDED) record.completedAt = now
  progress.set(address, record)
  // Only once: a later visit's purse is not fresh any more anyway.
  freshPurse.delete(address)
  dirty.add(address)
  flushProgress(address)
  setEntry(address, {
    name: names.get(address) ?? '',
    enrolledAt: new Date(now).toISOString(),
    days: [...record.days],
    ...(record.completedAt !== undefined ? { completedAt: new Date(now).toISOString() } : {})
  })
  console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: ${address} enrolled, deadline ${new Date(record.deadlineAt).toISOString()}`)
  sendStatus(address)
}

function count(address: string, record: StoredLoginProgress, seconds: number, now: number): void {
  if (phaseOf(record, now) !== 'active') return
  const today = dayKey(now)
  if (record.days.includes(today)) return
  if (record.day !== today) {
    record.day = today
    record.seconds = 0
  }
  record.seconds += seconds
  dirty.add(address)
  if (record.seconds < LOGIN_SECONDS_PER_DAY) return

  record.days.push(today)
  const at = new Date(now).toISOString()
  const old = entries?.[address] ?? entriesPending[address]
  const entry: StoredLoginEntry = {
    name: names.get(address) || old?.name || '',
    enrolledAt: old?.enrolledAt ?? new Date(record.enrolledAt).toISOString(),
    days: [...record.days]
  }
  if (record.days.length >= LOGIN_DAYS_NEEDED) {
    record.completedAt = now
    entry.completedAt = at
    console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: ${address} (${entry.name}) COMPLETED, ${LOGIN_REWARD_CREDITS} credits owed`)
  } else {
    console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: ${address} day ${record.days.length}/${LOGIN_DAYS_NEEDED} done (${today})`)
  }
  setEntry(address, entry)
  flushProgress(address)
  sendStatus(address)
}

// --- Loading and saving -------------------------------------------------------------------

function beginLoad(address: string): void {
  if (progress.has(address) || loading.has(address)) return
  if (clock < (loadRetryAt.get(address) ?? 0)) return
  loading.add(address)
  loadLoginProgress(LOGIN_CAMPAIGN_ID, address)
    .then((stored) => {
      loading.delete(address)
      // A test wallet from before the last test reset starts over (enrolled again at once).
      const reset = stored !== null && isTestWalletHere(address) && stored.enrolledAt < Date.parse(LOGIN_TEST_RESET_AT)
      if (reset) console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: test wallet ${address} reset`)
      progress.set(address, reset ? null : stored)
      if (present.has(address)) sendStatus(address)
      else release(address)
    })
    .catch((error) => {
      loading.delete(address)
      loadRetryAt.set(address, clock + RETRY_SECONDS)
      console.log(`[Server] ${LOGIN_CAMPAIGN_ID} progress load failed for ${address}, retrying: ${error}`)
    })
}

function flushProgress(address: string): void {
  const record = progress.get(address)
  if (record === null || record === undefined || !dirty.has(address)) return
  dirty.delete(address)
  saveLoginProgress(LOGIN_CAMPAIGN_ID, address, { ...record, days: [...record.days] })
    .then((ok) => {
      if (!ok) dirty.add(address)
      else release(address)
    })
    .catch(() => dirty.add(address))
}

/** Forgets a player who has left once nothing of theirs is unsaved. */
function release(address: string): void {
  if (present.has(address) || dirty.has(address) || loading.has(address)) return
  progress.delete(address)
  names.delete(address)
  freshPurse.delete(address)
  mobile.delete(address)
  lastPhase.delete(address)
}

function writeEntries(): void {
  if (entriesWriting) return
  const rows = { ...entriesPending }
  const removed = [...entriesRemoved]
  if (Object.keys(rows).length === 0 && removed.length === 0) return
  for (const address of Object.keys(rows)) delete entriesPending[address]
  entriesRemoved.clear()
  entriesWriting = true
  mergeLoginEntries(LOGIN_CAMPAIGN_ID, rows, removed)
    .then((merged) => {
      entriesWriting = false
      if (merged === null) {
        for (const [address, entry] of Object.entries(rows)) entriesPending[address] ??= entry
        for (const address of removed) entriesRemoved.add(address)
        return
      }
      entries = { ...merged, ...entriesPending }
      for (const address of entriesRemoved) delete entries[address]
      sendAdminsEverywhere()
      writeEntries()
    })
    .catch(() => {
      entriesWriting = false
    })
}

function loadConfig(): void {
  if (configLoading || clock < configRetryAt) return
  configLoading = true
  loadLoginConfig(LOGIN_CAMPAIGN_ID)
    .then((stored) => {
      configLoading = false
      if (stored === null) {
        config = { ...CONFIG_TEMPLATE }
        void saveLoginConfig(LOGIN_CAMPAIGN_ID, CONFIG_TEMPLATE)
        console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: no config, wrote the defaults`)
      } else {
        const changed = JSON.stringify(stored) !== JSON.stringify(config)
        config = stored
        if (changed) console.log(`[Server] ${LOGIN_CAMPAIGN_ID} config: ${JSON.stringify(stored)}`)
      }
    })
    .catch((error) => {
      configLoading = false
      configRetryAt = clock + RETRY_SECONDS
      console.log(`[Server] ${LOGIN_CAMPAIGN_ID} config load failed, retrying: ${error}`)
    })
}

function loadEntries(): void {
  if (entries !== null || entriesLoading || clock < entriesRetryAt) return
  entriesLoading = true
  loadLoginEntries(LOGIN_CAMPAIGN_ID)
    .then((stored) => {
      entriesLoading = false
      entries = { ...(stored ?? {}), ...entriesPending }
      for (const address of entriesRemoved) delete entries[address]
      sendAdminsEverywhere()
    })
    .catch((error) => {
      entriesLoading = false
      entriesRetryAt = clock + RETRY_SECONDS
      console.log(`[Server] ${LOGIN_CAMPAIGN_ID} entries load failed, retrying: ${error}`)
    })
}

// --- Admins -------------------------------------------------------------------------------

/** The CSV goes in parts of at most this many characters, well under the 13 KB message cap. */
const WINNERS_PART_CHARS = 8000

function sendAdmin(address: string): void {
  if (!isAdmin(address)) return
  let enrolled = 0
  let completed = 0
  for (const entry of Object.values(entries ?? {})) {
    enrolled += 1
    if (entry.completedAt !== undefined) completed += 1
  }
  room.send(
    'loginCampaignAdmin',
    { open: isEnrolling(Date.now()), enrolled: entries === null ? -1 : enrolled, completed: entries === null ? -1 : completed },
    { to: [address] }
  )
}

function sendAdminsEverywhere(): void {
  for (const address of present) sendAdmin(address)
}

function csvField(text: string): string {
  // Quoted, and a leading formula character defused, so a name cannot run in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

/** The winners as CSV, in the same message as the first campaign's: the client copies it to the clipboard. */
function sendWinners(address: string): void {
  if (!isAdmin(address)) return
  const rows = Object.entries(entries ?? {})
    .filter(([, entry]) => entry.completedAt !== undefined)
    .sort(([, a], [, b]) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''))
    .map(([wallet, entry]) => [wallet, entry.name, entry.enrolledAt, entry.days.join(' '), entry.completedAt ?? ''].map(csvField).join(','))
  const lines = ['address,name,enrolledAt,days,completedAt', ...rows]
  const parts: string[] = []
  let current = ''
  for (const line of lines) {
    if (current.length + line.length + 1 > WINNERS_PART_CHARS && current !== '') {
      parts.push(current)
      current = ''
    }
    current += `${line}\n`
  }
  parts.push(current)
  parts.forEach((csv, part) => room.send('campaignWinners', { part, parts: parts.length, csv }, { to: [address] }))
  console.log(`[Server] ${LOGIN_CAMPAIGN_ID}: sent ${rows.length} winners to admin ${address}`)
}

// --- Called by economy.ts -----------------------------------------------------------------

export function loginArrive(address: string, name: string): void {
  present.add(address)
  if (name !== '') names.set(address, name)
  if (progress.has(address)) sendStatus(address)
  else beginLoad(address)
  sendAdmin(address)
}

export function loginLeave(address: string): void {
  present.delete(address)
  // Not kept for the next visit: by then the purse is no longer a first visit's.
  freshPurse.delete(address)
  if (dirty.has(address)) flushProgress(address)
  else release(address)
}

/** The player's purse was read: `fresh` when it did not exist yet (their first visit). */
export function loginPurseLoaded(address: string, fresh: boolean): void {
  if (fresh && present.has(address)) freshPurse.set(address, true)
}

/** DEBUG reset (economy.ts, local preview only): this wallet counts as brand new for the campaign. */
export function resetLoginProgress(address: string): void {
  progress.set(address, null)
  dirty.delete(address)
  freshPurse.set(address, true)
  if (entries !== null) delete entries[address]
  delete entriesPending[address]
  entriesRemoved.add(address)
  writeEntries()
  sendStatus(address)
}

// --- Systems ------------------------------------------------------------------------------

function update(dt: number): void {
  clock += dt

  sincePoll += dt
  if (sincePoll >= CONFIG_POLL_SECONDS || config === null) {
    sincePoll = 0
    loadConfig()
  }
  loadEntries()

  const now = Date.now()
  const today = dayKey(now)
  const newDay = today !== lastDay
  lastDay = today
  for (const address of present) {
    if (!progress.has(address)) {
      beginLoad(address)
      continue
    }
    const record = progress.get(address)
    if (record === null) {
      if (config !== null) tryEnrol(address, now)
      continue
    }
    if (record === undefined) continue
    // Only time on a phone counts.
    if (isMobileHere(address)) count(address, record, dt, now)
    // A deadline passed, or a new day started: told at once.
    const phase = phaseOf(record, now)
    if (newDay || phase !== lastPhase.get(address)) sendStatus(address)
  }

  sinceSave += dt
  if (sinceSave >= SAVE_PERIOD_SECONDS) {
    sinceSave = 0
    for (const address of [...dirty]) flushProgress(address)
    writeEntries()
  }
}

export function setupLoginCampaign(): void {
  readSceneEntityId()
    .then((entity) => {
      previewScene = entity.startsWith('b64-')
    })
    .catch(() => {})
  room.onMessage('loginCampaignPlatform', (data, context) => {
    if (!context) return
    mobile.set(context.from, data.mobile === true)
    sendStatus(context.from)
    // Also the hello an admin's figures wait for: the arrival's copy may have gone out too early.
    sendAdmin(context.from)
  })
  room.onMessage('adminLoginWinners', (_data, context) => {
    if (!context) return
    if (!isAdmin(context.from)) {
      console.log(`[Server] ${context.from} asked for the login campaign winners and is not an admin`)
      return
    }
    sendWinners(context.from)
  })
  engine.addSystem(update, undefined, 'server:login-campaign')
}
