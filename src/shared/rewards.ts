// The items handed out through Decentraland Rewards campaigns: the Claim Office's free wearables,
// given to players who complete a short quest, and the Tailor Shop's, sold for coins. Shared by
// both halves: the server checks the steps (or takes the coins) and asks the Rewards service, the
// client shows them.
//
// One entry of REWARD_CAMPAIGNS per item. To add one: add an entry here, create its campaign at
// rewards.decentraland.org and put the campaign's dispenser key in the environment variable the
// entry names (decentraland.org/storage → Environment, or `.env` in a local preview).
//
// Which item the player gets is the Rewards campaign's business, not this file's: the server only
// sends the campaign's dispenser key and the player's address. What is here is the quest and how
// the Claim Office presents it.

import { DEBUG_FILL_TAILOR_SHOP, DEBUG_TAILOR_WEARABLES } from './debug-flags'
import type { ShopItemId } from './economy/catalogue'

/**
 * The things a quest can ask for, each noticed by the server when it happens:
 *   sold      sold ore at the Bank
 *   bought    bought something at the General Store
 *   surveyed  answered one of REWARD_SURVEY_QUESTIONS
 *   mined     mined REWARD_MINE_ROCKS rocks by hand (no M.U.L.E., no practice rocks) on
 *             REWARD_MINE_DAYS different game days, in a row or not (server: noteRewardRock)
 * A new kind of step needs its name here, its line below and a noteRewardStep call in the server.
 */
export type RewardStepId = 'sold' | 'bought' | 'surveyed' | 'mined'

/** The `mined` step: rocks mined by hand in one game day that make the day count. */
export const REWARD_MINE_ROCKS = 30

/** The `mined` step: different game days (turning over at DAY_START_HOUR_UTC, shared/titles.ts) it takes. */
export const REWARD_MINE_DAYS = 3

/** How each step reads in the quest's checklist. */
export const REWARD_STEP_LABELS: Record<RewardStepId, string> = {
  sold: 'Sell ore at the Bank',
  bought: 'Buy at the General Store',
  surveyed: 'Answer a feedback survey',
  mined: `Mine ${REWARD_MINE_ROCKS} rocks on ${REWARD_MINE_DAYS} days`
}

/** Where an item is handed out: the Claim Office for quests, the Tailor Shop for sales. */
export type RewardVenue = 'claim' | 'tailor'

/** What a Tailor Shop item is: its tab. */
export type TailorKind = 'wearables' | 'emotes'

/** The Tailor Shop's tabs, in the order they are drawn: everything first, then each kind. All is the one it opens on. */
export type TailorTab = 'all' | TailorKind
export const TAILOR_TABS: readonly TailorTab[] = ['all', 'wearables', 'emotes']

/**
 * The tabs that wear a NEW!! badge until the player opens them, by the news id (catalogue.ts,
 * CLIENT_NEWS) that remembers they did. To announce a tab again later, give it a new id.
 */
export const TAILOR_NEW_TABS: Partial<Record<TailorTab, string>> = { emotes: 'tailor-new-emotes-2' }

/** Where a wearable goes on the avatar, in the order the Body Part filter lists them (after All). */
export type TailorBodyPart = 'head' | 'upperBody' | 'lowerBody' | 'feet'
export const TAILOR_BODY_PARTS: readonly TailorBodyPart[] = ['head', 'upperBody', 'lowerBody', 'feet']

/**
 * The Tailor Shop's collections, in the order the filter lists them (after All Collections). A new
 * collection is one line here and its id on its items; the shop's UI picks it up by itself.
 */
export const TAILOR_COLLECTIONS: readonly { id: string; name: string }[] = [
  { id: 'drifter', name: 'Drifter' },
  { id: 'pickaxe-emotes', name: 'Pickaxe Emotes' }
]

/** Decentraland's rarities, commonest first. Each item's tag in the Tailor Shop (colours in ui.tsx, RARITY_COLORS). */
export type RewardRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary' | 'exotic' | 'mythic' | 'unique'

export const RARITY_NAMES: Record<RewardRarity, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  rare: 'Rare',
  epic: 'Epic',
  legendary: 'Legendary',
  exotic: 'Exotic',
  mythic: 'Mythic',
  unique: 'Unique'
}

export type RewardCampaign = {
  /**
   * The key the player's progress is stored under. Never change it once the campaign is live:
   * everybody's progress and claims would be forgotten.
   */
  id: string
  /** The card in the list: short, the full name is in the detail. */
  cardTitle: string
  name: string
  description: string
  /** The item's picture, the whole image (a scene path or a URL). Empty: an icon from the UI atlas instead (ui.tsx, REWARD_ICONS, else the gift). */
  thumbnail: string
  venue: RewardVenue
  /** The quest, in the order it is listed. Each step counts from the day the campaign went live. Empty for an item that is only sold. */
  steps: readonly RewardStepId[]
  /**
   * Coins taken when it is claimed, on top of the quest. Taken before the Rewards service is
   * asked and given back if it says no, so a failed claim costs nothing. 0: free.
   */
  price: number
  /** Shown but not claimable yet: the card says Coming Soon and the server turns claims down. */
  comingSoon: boolean
  /** No more to sell: the card says Sold Out and the server turns claims down. Unset: on sale. */
  soldOut?: boolean
  /**
   * How many its dispenser holds in all. Once that many have been handed over (server/reward-stock.ts)
   * it is sold out for everyone. Unset: not counted.
   */
  stock?: number
  /** The Tailor Shop tab it is on. Unset: the Claim Office's items, never in the shop. */
  kind?: TailorKind
  /** A wearable's place on the avatar. Unset: shown under All body parts only. */
  bodyPart?: TailorBodyPart
  /** The id of its collection in TAILOR_COLLECTIONS. Unset: in none, shown under All Collections only. */
  collection?: string
  /**
   * The home tier (catalogue.ts, housing) the player must own, or better, to buy it. Checked by the
   * server; the shop says so on the button. Unset: no home needed.
   */
  requiresHome?: ShopItemId
  /**
   * How many copies one player can buy, by the home they own (the best one). Overrides the rarity's
   * limit; a home not listed falls back to it. Unset: its rarity's (COPIES_BY_HOME_BY_RARITY), if any.
   */
  copiesByHome?: Partial<Record<ShopItemId, number>>
  /** How many copies one player can buy, whatever their home, when copiesByHome does not say. Overrides the rarity's limits, by-home ones included. */
  maxCopies?: number
  /** Its rarity: the tag on its card and how many one player can buy (MAX_COPIES_BY_RARITY). Unset: no tag. */
  rarity?: RewardRarity
  /** The server environment variable that holds the campaign's dispenser key. The key itself is a secret and never here. */
  dispenserKeyVar: string
}

export const REWARD_CAMPAIGNS: readonly RewardCampaign[] = [
  // First: the Claim Office opens on it.
  {
    // The Drifter Pickaxe Swing, free for the `mined` quest: one per player, its own dispenser
    // (REWARDS_DRIFTER_EMOTE, 500), apart from the Tailor Shop's. Icon: Collectibles.png E1 (ui.tsx, REWARD_ICONS).
    id: 'drifter-swing-quest',
    cardTitle: 'Drifter Swing',
    name: 'Drifter Swing',
    description: 'Grab your pickaxe and strike gold, Claim Bite style!',
    thumbnail: '',
    venue: 'claim',
    steps: ['mined'],
    price: 0,
    comingSoon: false,
    stock: 500,
    dispenserKeyVar: 'REWARDS_DRIFTER_EMOTE'
  },
  {
    id: 'bug-catcher',
    cardTitle: 'Jacket',
    name: 'Bug Catcher Gear',
    description: 'Suit up, catch bugs, and make games better!',
    thumbnail: 'assets/images/wearable.png',
    venue: 'claim',
    steps: ['sold', 'bought', 'surveyed'],
    price: 0,
    comingSoon: false,
    dispenserKeyVar: 'REWARDS_DISPENSER_KEY'
  },
  // The Pickaxe Emotes: the Tailor Shop's emotes, one dispenser each (SHOP_CLAIMBITE_*). Icons: Collectibles.png E1, F1, G1 (ui.tsx, REWARD_ICONS).
  {
    id: 'drifter-swing',
    cardTitle: 'Drifter Swing',
    name: 'Drifter Swing',
    description: 'Grab your pickaxe and strike gold, Claim Bite style!',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 300,
    comingSoon: false,
    kind: 'emotes',
    collection: 'pickaxe-emotes',
    rarity: 'epic',
    stock: 500,
    maxCopies: 3,
    dispenserKeyVar: 'SHOP_CLAIMBITE_DRIFTER'
  },
  {
    id: 'miner-swing',
    cardTitle: 'Miner Swing',
    name: 'Miner Swing',
    description: 'Grab your pickaxe and strike gold, Claim Bite style!',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 1000,
    comingSoon: false,
    kind: 'emotes',
    requiresHome: 'ranch',
    collection: 'pickaxe-emotes',
    rarity: 'legendary',
    stock: 100,
    maxCopies: 1,
    dispenserKeyVar: 'SHOP_CLAIMBITE_MINER'
  },
  {
    id: 'expert-swing',
    cardTitle: 'Expert Swing',
    name: 'Expert Swing',
    description: 'Grab your pickaxe and strike gold, Claim Bite style!',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 1500,
    comingSoon: false,
    kind: 'emotes',
    requiresHome: 'luxury-ranch',
    collection: 'pickaxe-emotes',
    rarity: 'exotic',
    stock: 50,
    maxCopies: 1,
    dispenserKeyVar: 'SHOP_CLAIMBITE_EXPERT'
  },
  // The Drifter set: the Tailor Shop campaign, one dispenser each (SHOP_DRIFTER_*). Icons from Collectibles.png (ui.tsx, REWARD_ICONS).
  {
    id: 'drifter-boots',
    cardTitle: 'Boots',
    name: 'The Drifter Boots',
    description: 'Sturdy leather boots made for dusty trails.',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 300,
    comingSoon: false,
    kind: 'wearables',
    bodyPart: 'feet',
    collection: 'drifter',
    rarity: 'epic',
    stock: 900,
    dispenserKeyVar: 'SHOP_DRIFTER_BOOTS'
  },
  {
    id: 'drifter-hat',
    cardTitle: 'Hat',
    name: 'The Drifter Hat',
    description: 'A weathered cowboy hat for a true wanderer.',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 600,
    comingSoon: false,
    kind: 'wearables',
    bodyPart: 'head',
    collection: 'drifter',
    rarity: 'epic',
    stock: 900,
    dispenserKeyVar: 'SHOP_DRIFTER_HAT'
  },
  {
    id: 'drifter-pants',
    cardTitle: 'Pants',
    name: 'The Drifter Pants',
    description: 'Rugged pants patched for the toughest adventures.',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 1200,
    comingSoon: false,
    kind: 'wearables',
    bodyPart: 'lowerBody',
    collection: 'drifter',
    rarity: 'epic',
    stock: 900,
    dispenserKeyVar: 'SHOP_DRIFTER_PANTS'
  },
  {
    id: 'drifter-gear',
    cardTitle: 'Gear',
    name: 'The Drifter Gear',
    description: 'Worn shirt and backpack for life on the frontier.',
    thumbnail: '',
    venue: 'tailor',
    steps: [],
    price: 900,
    comingSoon: false,
    kind: 'wearables',
    bodyPart: 'upperBody',
    collection: 'drifter',
    rarity: 'epic',
    stock: 900,
    dispenserKeyVar: 'SHOP_DRIFTER_GEAR'
  }
]

/** The items one place hands out, in the order they are listed. */
/** The news id (catalogue.ts, CLIENT_NEWS) that says a player was told this Tailor Shop item is within their coins. */
export function tailorNewsId(id: string): string {
  return `tailor:${id}`
}

export function rewardCampaignsAt(venue: RewardVenue): RewardCampaign[] {
  const campaigns = REWARD_CAMPAIGNS.filter((campaign) => campaign.venue === venue)
  return venue === 'tailor' && DEBUG_FILL_TAILOR_SHOP ? padWithStandIns(campaigns) : campaigns
}

/** Suffix of a stand-in's id (DEBUG_FILL_TAILOR_SHOP); the UI strips it to find the real item's icon. */
export const DEBUG_STAND_IN_SUFFIX = /-debug-\d+$/

/** DEBUG_FILL_TAILOR_SHOP: copies of the real wearables, in turn, up to DEBUG_TAILOR_WEARABLES. */
function padWithStandIns(campaigns: RewardCampaign[]): RewardCampaign[] {
  const wearables = campaigns.filter((campaign) => campaign.kind === 'wearables')
  if (wearables.length === 0) return campaigns
  const standIns: RewardCampaign[] = []
  for (let n = wearables.length; n < DEBUG_TAILOR_WEARABLES; n++) {
    const source = wearables[n % wearables.length]
    standIns.push({
      ...source,
      id: `${source.id}-debug-${n}`,
      cardTitle: `${source.cardTitle} ${n + 1}`,
      // One on sale, one Coming Soon, one Sold Out, in turn: every card state at once.
      comingSoon: n % 3 === 1,
      soldOut: n % 3 === 2
    })
  }
  return [...campaigns, ...standIns]
}

/**
 * Sold items can be bought again and again: each copy costs its coins, and the hours they take
 * to earn are the limit. The Claim Office's free gifts stay one per player: they take minutes.
 */
export function isRewardRepeatable(campaign: RewardCampaign): boolean {
  return campaign.venue === 'tailor'
}

/**
 * The most copies of one sold item a player can buy, so nobody can empty a campaign's stock and
 * leave the rest of the town without it. For an item without a rarity.
 */
export const MAX_COPIES_PER_PLAYER = 5

/** The most copies of one sold item a player can buy, by its rarity. */
export const MAX_COPIES_BY_RARITY: Record<RewardRarity, number> = {
  common: 5,
  uncommon: 5,
  rare: 5,
  epic: 5,
  legendary: 1,
  exotic: 1,
  mythic: 1,
  unique: 1
}

/** A rarity whose copies go by the buyer's best home, unless the item sets its own (copiesByHome). */
export const COPIES_BY_HOME_BY_RARITY: Partial<Record<RewardRarity, Partial<Record<ShopItemId, number>>>> = {
  legendary: { house: 1, ranch: 2, 'luxury-ranch': 2 }
}

/** The item's limit by home: its own, else its rarity's. Undefined: the same limit whatever the home. */
export function copiesByHomeOf(campaign: RewardCampaign): Partial<Record<ShopItemId, number>> | undefined {
  if (campaign.copiesByHome !== undefined) return campaign.copiesByHome
  // Its own flat limit wins over the rarity's by-home one.
  if (campaign.maxCopies !== undefined) return undefined
  return campaign.rarity !== undefined ? COPIES_BY_HOME_BY_RARITY[campaign.rarity] : undefined
}

/** How many copies of this sold item one player can buy, given the best home they own (null: none known). */
export function maxCopiesPerPlayer(campaign: RewardCampaign, home: ShopItemId | null): number {
  const byHome = home !== null ? copiesByHomeOf(campaign)?.[home] : undefined
  if (byHome !== undefined) return byHome
  if (campaign.maxCopies !== undefined) return campaign.maxCopies
  return campaign.rarity !== undefined ? MAX_COPIES_BY_RARITY[campaign.rarity] : MAX_COPIES_PER_PLAYER
}

/** Whether this player already has as many copies of a sold item as they are allowed. */
export function rewardLimitReached(campaign: RewardCampaign, copies: number, home: ShopItemId | null): boolean {
  return isRewardRepeatable(campaign) && copies >= maxCopiesPerPlayer(campaign, home)
}

/** The campaign that saves from before there were several (the purse's old `gift`) belong to. */
export const LEGACY_GIFT_CAMPAIGN_ID = 'bug-catcher'

export function findRewardCampaign(id: string): RewardCampaign | null {
  return REWARD_CAMPAIGNS.find((campaign) => campaign.id === id) ?? null
}

/**
 * The questions whose answer counts as completing a survey: the first purchase's onboarding
 * set, the one repeated every few purchases and the Feedback button's. Not the bug report.
 */
export const REWARD_SURVEY_QUESTIONS: readonly string[] = ['startMining', 'sellingOre', 'playMore', 'generalFeedback']

/** Where the player stands with one campaign, as the server tells it. */
export type RewardStatus = {
  /** The campaign's id. */
  id: string
  /** The steps of its quest already met. */
  done: string[]
  claimed: boolean
  /** Copies handed over: 0 or 1 for a gift, any number for a sold item (isRewardRepeatable). */
  count: number
  /** A claim sent to the Rewards service and not answered yet. */
  claiming: boolean
  /** The `mined` step: different game days already met (REWARD_MINE_ROCKS each), up to REWARD_MINE_DAYS. */
  mineDays: number
  /** The `mined` step: rocks mined by hand on the game day `mineDay`. */
  mineRocks: number
  /** The game day (shared/titles.ts, dayKeyOf) `mineRocks` belongs to; any other day has 0 so far. Empty: none yet. */
  mineDay: string
}
