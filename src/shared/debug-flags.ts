// Debug flags, all in one place. Flip to true/false to turn each tool on or off.
//
// Shared by both runtimes on purpose: a flag that guards something the server grants (like
// free coins) is checked by the server too, so hiding the button is never the only guard.
//
// Each flag is ANDed with DEBUG_ENABLED: set that to false to turn every tool off at once, or leave
// it true and flip the flags one by one.
//
// The debug panel and the grants behind it also need a local preview (shared/local-preview.ts), so
// they never reach a deployed scene. The other flags have no such check: leave them off to deploy.

/** Master switch for every debug tool, here and in scene-feedback. */
export const DEBUG_ENABLED: boolean = true

/** A "+ Coins" button that asks for an amount and grants it for free. Skips the bank, so the
 * market never moves. The server refuses the grant while this is false. */
export const DEBUG_ADD_COINS = DEBUG_ENABLED && true

/** A "Free ore" button, the same as free coins but into the bag, up to its capacity. Skips the
 * rocks. The server refuses the grant while this is false. */
export const DEBUG_ADD_ORE = DEBUG_ENABLED && true

/** A "Reset progress" button that wipes the player's purse back to a first visit: no ore, no
 * coins, nothing owned, an empty M.U.L.E. The server refuses the wipe while this is false. */
export const DEBUG_RESET_PROGRESS = DEBUG_ENABLED && true

/** The tracker's "Visit the Tailor Shop" note (ui/objective.ts) comes up on every climb past an
 * item's price, even for an item the player already has or was already told of, so it can be
 * tried on an account that owns them. Still only for items on sale. */
export const DEBUG_TAILOR_HINT_ALWAYS = DEBUG_ENABLED && false

/** Shows every M.U.L.E. panel alert at once — storage full, out of fuel, fuel low — whatever the
 * rigs are actually doing, so their wording and layout can be checked without draining a tank. */
export const DEBUG_SHOW_MULE_ALERTS = DEBUG_ENABLED && false

/** Local preview only: every spin of the slots lands three bells, the jackpot, so its celebration
 * (casino/casino.ts) can be seen. It pays the local pot like a real one. The server checks it too. */
export const DEBUG_FORCE_JACKPOT = DEBUG_ENABLED && false

/** Stacks one tracker card of every kind on screen at once — objective, news, alert, Social Bonus,
 * Marketplace Credits — whatever the game state, so their colours can be compared side by side. */
export const DEBUG_SHOW_ALL_NOTIFICATIONS = DEBUG_ENABLED && false

/** Fills every lot of every property area with a stand-in owner, on this client only, so the
 * whole neighbourhood can be seen at once. Real owners still take their own lots. */
export const DEBUG_FILL_PROPERTY_LOTS = DEBUG_ENABLED && false

/** Gives the local player the first cabin lot, on this client only, so the pin floating over
 * their own property can be seen without buying one. Skipped while they really own a property. */
export const DEBUG_OWN_CABIN = DEBUG_ENABLED && false

/** Pads the Tailor Shop with stand-in wearables, on this client only, up to DEBUG_TAILOR_WEARABLES,
 * so a full catalogue (scrolling, filters, every card state) can be seen. They copy the Drifter
 * items in turn, some on sale, some Coming Soon, some Sold Out; none can really be bought. */
export const DEBUG_FILL_TAILOR_SHOP = DEBUG_ENABLED && false

/** How many wearables the padded Tailor Shop shows, the real ones included. */
export const DEBUG_TAILOR_WEARABLES = 20

/** Pads the Christmas tree with stand-in wish cards, on this client only, up to DEBUG_WISH_TREE_CARDS
 * (real wishes included), so the tree can be seen with that many. Clicking one reads its placeholder wish. */
export const DEBUG_FILL_WISH_TREE = DEBUG_ENABLED && false

/** How many cards the padded Christmas tree shows, the real ones included (the tree holds 300 at most). */
export const DEBUG_WISH_TREE_CARDS = 60

/** Parks a stand-in M.U.L.E. on every free spot of the yard, on this client only, so the full
 * yard (and its smoke) can be seen at once. Real owners still take their own spots. */
export const DEBUG_FILL_MULE_YARD = DEBUG_ENABLED && false

/** Starts straight in the game: no title card, no welcome shot, and the player is not moved back
 * to the spawn by the mayor. The practice rocks still come with the mayor's pick. */
export const DEBUG_SKIP_INTRO = DEBUG_ENABLED && false

/** The most a single debug grant can add, so a typo cannot overflow a purse. */
export const DEBUG_MAX_COINS = 1_000_000

/** A "Deputy" button that swaps the local player's Sheriff's Deputy plate for their tier's, on
 * this client only, and back. */
export const DEBUG_HIDE_DEPUTY = DEBUG_ENABLED && true

/** The server tick readout in the debug panel, under its buttons: green and counting means the
 * authoritative server is answering. */
export const DEBUG_SERVER_STATUS = DEBUG_ENABLED && true

/** The "Play 3 Days" credits campaign (shared/login-campaign.ts) in a local preview: this client counts
 * as a phone and the sign-up dates are ignored, so "Reset progress" enrols the wallet as brand new.
 * Pair it with `testDayMinutes` in the campaign's config to get through the days quickly. */
export const DEBUG_LOGIN_CAMPAIGN = DEBUG_ENABLED && true

/** Local preview only: a wallet enrolled in the "Play 3 Days" campaign starts with this many days
 * already done (3: the whole challenge complete), to see each state. 0: off. Takes effect on the
 * next enrolment: move LOGIN_TEST_RESET_AT (shared/login-campaign.ts) to now to enrol again. */
export const DEBUG_LOGIN_DAYS_DONE: number = DEBUG_ENABLED ? 0 : 0
