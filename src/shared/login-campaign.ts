// The second Marketplace Credits campaign: "Play 3 Days, Get Paid!". Shared by both halves: the
// server counts and decides, the client only shows what it is told.
//
// For NEW players on MOBILE only. A player is enrolled the first time they are seen during the
// sign-up window (`start` to `enrolEnd`) if their purse did not exist yet (a first visit) and their
// client says it is a phone. From that moment they have LOGIN_WINDOW_DAYS to be in the scene, on
// mobile, for LOGIN_SECONDS_PER_DAY on LOGIN_DAYS_NEEDED different game days (turning over at
// DAY_START_HOUR_UTC, shared/titles.ts). The first visit's day counts.
//
// The credits are not paid by the scene: the owner delivers them by hand during the week, read from
// the Storage panel (scene key `<LOGIN_CAMPAIGN_ID>-entries`, the rows with `completedAt`).
//
// The dates live in the scene key `<LOGIN_CAMPAIGN_ID>-config`, editable live at
// decentraland.org/storage (server/login-campaign.ts). The defaults below are written there the
// first time, so the campaign runs without touching the panel.

/** Part of every storage key. Never change it while the campaign is live: everyone would start over. */
export const LOGIN_CAMPAIGN_ID = 'credits-2'

/** Marketplace Credits each winner gets, as the screen says it. */
export const LOGIN_REWARD_CREDITS = 10

/** Different days to play on. */
export const LOGIN_DAYS_NEEDED = 3

/** Days from the first visit to get them in. */
export const LOGIN_WINDOW_DAYS = 7

/** Time in the scene, on mobile, that makes a day count. */
export const LOGIN_SECONDS_PER_DAY = 300

/** First moment a new player can be enrolled (8 Dec, UTC). */
export const LOGIN_DEFAULT_START = '2026-12-08T00:00:00Z'

/** No one is enrolled from then on: the end of 17 Dec in Argentina (UTC-3). Whoever is in still has their 7 days. */
export const LOGIN_DEFAULT_ENROL_END = '2026-12-18T03:00:00Z'

/**
 * Test wallets, lowercase: in a LOCAL PREVIEW only, always enrolled as if new and on mobile, so the
 * campaign can be seen without a fresh account. Deployed, they are players like any others (not new,
 * so never enrolled).
 */
export const LOGIN_TEST_WALLETS: readonly string[] = ['0x4b538e1e044922aec2f428ec7e17a99f44205ff9']

/**
 * A test wallet enrolled before this moment (ISO, UTC) starts the campaign over on its next visit:
 * 0 days, 0 seconds. Only the campaign: the purse is not touched. Set it to now to reset again.
 */
export const LOGIN_TEST_RESET_AT = '2026-12-09T01:15:00Z'

export function isLoginTestWallet(address: string): boolean {
  return LOGIN_TEST_WALLETS.includes(address.toLowerCase())
}

/**
 * Where a player stands, as the server tells it:
 *   off      not enrolled (not new, not mobile, or outside the window): nothing shown
 *   active   enrolled and counting: today's seconds, the days done
 *   done     all the days in: the credits go out during the week
 *   expired  the window ran out first
 */
export type LoginPhase = 'off' | 'active' | 'done' | 'expired'

export const LOGIN_PHASES: readonly LoginPhase[] = ['off', 'active', 'done', 'expired']
