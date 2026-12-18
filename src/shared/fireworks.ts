// When a player's mining sets off fireworks over the rock they just broke. The server counts each
// player's rocks of the day (the practice rocks aside) and tells everyone; the player who broke it
// also gets the camera shot and the greeting (mining/rock-fireworks.ts).

/** The rocks of the day that set off the first ones. */
const FIRST_ROCKS: readonly number[] = [10, 50]
/** And then one in every this many: the 100th, 200th, 300th... */
const ROCKS_BETWEEN = 100

/** Whether a player's rock number `dayRocks` of the day (1 is the first) sets off fireworks. */
export function setsOffFireworks(dayRocks: number): boolean {
  return FIRST_ROCKS.includes(dayRocks) || (dayRocks > 0 && dayRocks % ROCKS_BETWEEN === 0)
}
