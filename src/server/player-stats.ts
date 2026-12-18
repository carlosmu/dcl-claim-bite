// Each player's own figures for the MY STATS page of the Town Board: ore mined by hand and dug by
// the rigs, time spent in the scene, rocks broken, and the run of days in a row they came by.
//
// They live in the purse and are counted from the day this shipped (2026-12-06): nothing from
// before then is estimated, and the page says so.

import { dayOf } from '../shared/titles'

export type PlayerStats = {
  handOre: number
  rigOre: number
  /** Time in the scene, in seconds. */
  seconds: number
  rocks: number
  /** Days in a row with a visit, today included, and the last such day (dayOf). */
  streak: number
  lastDay: number
  /** Rocks broken on the day `rocksDay` (dayOf), for the fireworks (shared/fireworks.ts). Not shown. */
  dayRocks: number
  rocksDay: number
}

/** As saved in the purse. Missing: a purse from before stats existed, or from before that figure did. */
export type StoredStats = Partial<PlayerStats>

export function restoreStats(stored: StoredStats | undefined): PlayerStats {
  return {
    handOre: stored?.handOre ?? 0,
    rigOre: stored?.rigOre ?? 0,
    seconds: stored?.seconds ?? 0,
    rocks: stored?.rocks ?? 0,
    streak: stored?.streak ?? 0,
    lastDay: stored?.lastDay ?? 0,
    dayRocks: stored?.dayRocks ?? 0,
    rocksDay: stored?.rocksDay ?? 0
  }
}

/** Counts one rock broken by hand. Returns how many that makes today. */
export function noteRock(stats: PlayerStats, now: number): number {
  const day = dayOf(now)
  if (stats.rocksDay !== day) {
    stats.rocksDay = day
    stats.dayRocks = 0
  }
  stats.rocks += 1
  stats.dayRocks += 1
  return stats.dayRocks
}

/** Counts today as a day with a visit. True when that changed anything. */
export function noteVisitDay(stats: PlayerStats, now: number): boolean {
  const day = dayOf(now)
  if (stats.lastDay === day) return false
  stats.streak = stats.lastDay === day - 1 ? stats.streak + 1 : 1
  stats.lastDay = day
  return true
}
