// The economy, now that it is the server's.
//
// Two kinds of state live here and they are kept apart on purpose:
//
//   - The ore price is ONE value for the whole town, so it stays in `shared/state/market.ts`
//     exactly as it was tuned. That module is now the authoritative copy rather than one of
//     N private ones, and its number is mirrored into a synced component for clients to read.
//   - A purse is PER PLAYER, so it cannot use the single-purse module the client mirrors.
//     Each wallet is keyed by wallet address here.
//
// Purses are persisted per player (./persistence). The one rule that keeps them safe across
// restarts: a purse is never created unless storage CONFIRMS the player is new. A failed read
// is retried, never mistaken for a first visit — or the next flush would save an empty purse
// over the real one.

import { AvatarBase, engine, PlayerIdentityData } from '@dcl/sdk/ecs'
import { syncEntity } from '@dcl/sdk/network'

import { MARKET_ENTITY_ENUM_ID, OreMarket } from '../shared/net/market-sync'
import { MULE_YARD_ENTITY_ENUM_ID, MULE_YARD_MAX_SLOTS, MuleYard } from '../shared/net/mule-yard-sync'
import { HELD_PICKS_ENTITY_ENUM_ID, HeldPicks } from '../shared/net/held-picks-sync'
import {
  lotsKindOf,
  PROPERTY_AREAS,
  PROPERTY_KINDS,
  PROPERTY_LOTS_ENTITY_ENUM_ID,
  PropertyKind,
  PropertyLots
} from '../shared/net/property-lots-sync'
import { SOCIAL_MINING_ENTITY_ENUM_ID, SocialMining } from '../shared/net/social-sync'
import { housingTier, PLAYER_TIERS_ENTITY_ENUM_ID, PlayerTiers } from '../shared/net/tiers-sync'
import { room } from '../shared/net/protocol'
import { applySale, getRate, getSettledRate, oreForCoins, quotedRate, quoteSale, restoreRate, setMarketPlayers, tickMarket } from '../shared/state/market'
import {
  loadMarketPrice,
  loadMuleYard,
  loadPropertyLots,
  loadPurse,
  saveMuleYard,
  savePropertyLots,
  savePurse,
  saveMarketPrice,
  StoredLot,
  StoredMule,
  StoredPurse,
  StoredReward,
  StoredSale,
  recordAlert,
  setWritesPaused
} from './persistence'
import {
  ORE_PER_ROCK,
  ROCK_ACTIVE_SECONDS,
  ROCK_TIME_TOLERANCE,
  SOCIAL_ACTIVE_SECONDS,
  socialBonus,
  SWING_SECONDS
} from '../shared/economy/constants'
import { DEBUG_ADD_COINS, DEBUG_ADD_ORE, DEBUG_MAX_COINS, DEBUG_RESET_PROGRESS } from '../shared/debug-flags'
import { isLocalPreview } from '../shared/local-preview'
import {
  activePick,
  bestHitsPerRock,
  buybackOffer,
  CLIENT_NEWS,
  ownsHomeAtLeast,
  SELL_HOME_NOTE_NEWS,
  carryCapacity,
  findItem,
  fuelOrder,
  muleCount,
  ownedTier,
  PICKS,
  priceOf,
  ShopItem,
  ShopItemId,
  unavailableReason,
  STARTING_ITEMS
} from '../shared/economy/catalogue'
import { addFuelGallons, fuelGallons, fuelHoursLeft, settleMule } from './mule'
import { clearNotes, deleteNote, leaveBankNote, leaveNote, sendNotes, setupNotes } from './notes'
import { likeWish, postWish, saveWishesNow, sendWishLikes, setupWishes } from './wishes'
import { SELL_HOME_NOTE_TEXT } from '../shared/notes'
import { sendPrefs, setLanguagePref, setNotifyPrefs, setSoundPrefs } from './prefs'
import { noteBalance, saveCoinLedgerNow, setupCoinLedger } from './coin-ledger'
import { releaseStock, reserveStock, saveRewardStockNow, setupRewardStock } from './reward-stock'
import { noteCoins, noteMined, noteNewOwner, noteSpentOnPurchase, noteSale, noteSlotWin, saveTitlesNow, setupTitles } from './titles'
import { noteRock, noteVisitDay, PlayerStats, restoreStats } from './player-stats'
import { isCasinoReady, saveJackpotNow, setupCasino, spin } from './casino'
import { saveCasinoStatsNow } from './casino-stats'
import { SLOT_BETS, SLOT_MIN_SECONDS_BETWEEN_SPINS } from '../shared/economy/slots'
import { TUTORIAL_ROCK_SEQS } from '../shared/net/rock-sync'
import { setsOffFireworks } from '../shared/fireworks'
import { advanceRock, getRockSeqs, getRockSpot, hasFinishedRock, isRock, isRockStarted, isUnknownRock, markFinished } from './rock'
import { requestReward } from './rewards'
import { onResponseSaved } from '../scene-feedback/lib/server/hooks'
import {
  findRewardCampaign,
  isRewardRepeatable,
  LEGACY_GIFT_CAMPAIGN_ID,
  rewardLimitReached,
  REWARD_CAMPAIGNS,
  REWARD_MINE_DAYS,
  REWARD_MINE_ROCKS,
  REWARD_SURVEY_QUESTIONS,
  RewardStepId
} from '../shared/rewards'
import { dayKeyOf } from '../shared/titles'
import { Compensation, compensationsFor } from './compensations'
import { isAdmin } from '../shared/admins'
import { getGenerationId, getNewestEntity } from './generation'
import { readSceneEntityId } from '../shared/scene-entity'
import { campaignArrive, campaignLeave, noteCampaignRock, resetCampaignProgress, sendCampaignHello, setupCreditsCampaign } from './credits-campaign'
import { loginArrive, loginLeave, loginPurseLoaded, resetLoginProgress, setupLoginCampaign } from './login-campaign'

type Purse = {
  ore: number
  coins: number
  owned: Record<string, number>
  /** Ore the rigs dug that is not in storage yet, and when they were last settled. */
  muleOre: number
  muleAt: number
  /** Fuel left in the rigs, in rig-hours (see MuleState). */
  muleFuel: number
  /** The pick chosen in the inventory; see activePick for what happens when it is not owned. */
  equipped: string
  /** Rocks each owned pick has left; a pick missing here is full (see durabilityLeft). */
  pickDurability: Record<string, number>
  /** Store purchases since the feedback asks restarted (fuel included): paces them. Stored as feedbackPurchases. */
  purchases: number
  /** The Claim Office's rewards, by campaign id: see sendRewardStatus. */
  rewards: Record<string, StoredReward>
  /** The ids of the compensations already credited: see sendCompensation. */
  compensations: string[]
  /** The news already told to this player (catalogue.ts): each is told once. */
  news: string[]
  /** The last home sold to the bank, undoable while the player can pay its coins back (handleUndoSellHome). */
  lastSale: StoredSale | null
  /** Ore the rigs put in storage since it was last reported to the titles. Not saved. */
  rigOreTally: number
  /** The MY STATS figures (player-stats.ts). */
  stats: PlayerStats
  /** Storage had no purse for this player when it was read: a first visit. Not saved. */
  fresh: boolean
}

const purses = new Map<string, Purse>()
let marketEntity = engine.RootEntity
let lastPublishedPrice = -1
let lastPublishedPlayers = -1

/** How often presence is diffed. Once a second: arrivals can wait a beat, and this walks
 * every player entity, so it has no business running at frame rate. */
const PRESENCE_CHECK_PERIOD_SECONDS = 1

/** How often the dropped-rock report is printed, so a spammer cannot flood the log too. */
const ABUSE_REPORT_PERIOD_SECONDS = 5

/**
 * How often idle rigs are settled for players who are here.
 *
 * The rig pays a whole ore a minute, so anything under that is wasted work — twenty seconds
 * is frequent enough that the number on the panel never looks stuck while someone watches it.
 * Players who are away are settled on arrival instead, from the stored timestamp.
 */
const MULE_SETTLE_PERIOD_SECONDS = 20

let sinceLastMuleSettle = 0

// Seconds since the server started, accumulated from the frame delta rather than read off
// the wall clock: it only ever needs to measure gaps, and a monotonic count cannot be
// disturbed by the host's clock moving.
let serverClock = 0

/** How often pending changes are written out. Saving on every swing would be a round trip
 * per 0.8s per player; batching turns that into one write per player per flush. */
const SAVE_PERIOD_SECONDS = 5

// Addresses whose purse is on its way from storage. A purse is only put in `purses` once it
// has actually been read, so "present in the map" means "safe to spend from".
const loading = new Set<string>()

/**
 * Purses changed since the last flush, by something the player did on this server (or a one-off
 * upgrade of an old save). Never just for having been read or for the rigs being settled: that
 * is worked out again from the stored timestamp at the next read, and a server that writes a
 * purse its player never touched is how a leftover server from an old deploy wrote hours-old
 * purses over the real ones (server/generation.ts).
 */
const dirty = new Set<string>()

let marketDirty = false
let sinceLastSave = 0

/** How long to wait before asking storage again after a read failed. */
const LOAD_RETRY_SECONDS = 5

/** When each failed purse read may be tried again, on the server clock. */
const loadRetryAt = new Map<string, number>()

// The price is only written once the stored one has been read (or confirmed absent), so a
// failed read on start can never overwrite the town's real price with the default.
let marketLoaded = false
let marketLoading = false
let marketRetryAt = 0

const lastRockAt = new Map<string, number>()

/**
 * Each player's last hit: when, and on which rock. A rock waits for the others whose last hit
 * on it is recent. TBD: like rockDone, a client could report swings it never made.
 */
const lastSwing = new Map<string, { at: number; seq: number }>()

/** Other players mining the rock `seq` right now who have not finished it yet. */
function otherMinersOnRock(address: string, seq: number): number {
  let count = 0
  for (const [other, swing] of lastSwing) {
    if (other === address || hasFinishedRock(other, seq)) continue
    if (swing.seq === seq && serverClock - swing.at <= ROCK_ACTIVE_SECONDS) count += 1
  }
  return count
}

/**
 * When each player last mined a shared rock: a swing at one, or one finished. Being in the scene
 * or standing in the area does not count, and the practice rocks by the mayor do not either.
 * Dropped on leaving the scene.
 */
const lastMinedAt = new Map<string, number>()

function noteMining(address: string): void {
  lastMinedAt.set(address, serverClock)
}

/** Players mining right now: anyone who mined a shared rock within SOCIAL_ACTIVE_SECONDS. */
function activeMiners(): number {
  let count = 0
  for (const [address, at] of lastMinedAt) {
    if (serverClock - at <= SOCIAL_ACTIVE_SECONDS) count += 1
    else lastMinedAt.delete(address)
  }
  return count
}

/**
 * Moves each rock once it is spent: someone has finished it and nobody is still working on it.
 * Runs every frame as well as on each finished bar, so a companion who walks off mid-bar does
 * not leave a rock stuck for the ones already done.
 */
function moveSpentRocks(): void {
  for (const seq of getRockSeqs()) {
    if (isRockStarted(seq) && otherMinersOnRock('', seq) === 0) advanceRock(seq)
  }
}
const droppedRocks = new Map<string, number>()
let sinceLastAbuseReport = 0

/**
 * Starts reading a purse from storage, once.
 *
 * Nothing is put in `purses` until the read comes back, which is the whole safety property
 * here: an empty purse is never invented for someone who has played before, so a slow read
 * can never be mistaken for a fresh player and then saved over their real balance.
 */
function beginLoad(address: string): void {
  if (purses.has(address) || loading.has(address)) return
  if (serverClock < (loadRetryAt.get(address) ?? 0)) return
  loading.add(address)
  loadRetryAt.delete(address)

  loadPurse(address)
    .then((stored) => {
      loading.delete(address)
      const purse: Purse = {
        ore: stored?.ore ?? 0,
        coins: stored?.coins ?? 0,
        owned: stored?.owned ?? {},
        muleOre: stored?.muleOre ?? 0,
        muleAt: stored?.muleAt ?? 0,
        muleFuel: stored?.muleFuel ?? 0,
        equipped: stored?.equipped ?? '',
        pickDurability: stored?.pickDurability ?? {},
        purchases: stored?.feedbackPurchases ?? 0,
        rewards: restoreRewards(stored),
        compensations: stored?.compensations ?? [],
        news: stored?.news ?? [],
        lastSale: stored?.lastSale ?? null,
        rigOreTally: 0,
        stats: restoreStats(stored?.stats),
        fresh: stored === null
      }
      grantStartingItems(purse)
      if (noteVisitDay(purse.stats, Date.now())) dirty.add(address)
      sentStats.delete(address)
      const owned = (id: ShopItemId) => purse.owned[id] ?? 0

      // A rig bought before fuel existed has never been filled. It gets the day every new
      // rig comes with, so the update does not greet its owner with a stalled rig.
      // Saved, so the day is given once and not again at every read.
      if (stored !== null && stored.muleFuel === undefined) {
        addFuelGallons(purse, muleCount(owned), muleCount(owned))
        dirty.add(address)
      }

      // Settled the moment it is read, so the wallet the player is about to be shown already
      // includes everything the rigs dug while they were away.
      settleArrival(address, purse)
      purses.set(address, purse)
      // The "Play 3 Days" credits campaign is for first visits only.
      loginPurseLoaded(address, stored === null)
      sendWallet(address)
      sendMuleAway(address)
      sendRewardStatus(address)
      sendCompensation(address)
      sendMaintenanceState(address)
      leaveSellHomeNote(address, purse)
      // What was read, so a wrong purse on a client can be told apart from a wrong read here.
      console.log(
        `[Server] purse ${stored === null ? 'created for' : 'restored for'} ${address}: ${purse.coins} coins, ${purse.ore} ore, pick ${activePick((id) => purse.owned[id] ?? 0, purse.equipped)?.id ?? 'none'}`
      )
    })
    .catch((error) => {
      // Nothing is put in `purses`: the player waits, and the presence check tries again.
      loading.delete(address)
      loadRetryAt.set(address, serverClock + LOAD_RETRY_SECONDS)
      console.log(`[Server] purse load failed for ${address}, retrying in ${LOAD_RETRY_SECONDS}s: ${error}`)
    })
}

/**
 * Ore the rigs put in storage while each player was away, waiting to be told. Set on arrival,
 * sent then and again on `hello` (which clears it), and dropped on departure.
 */
const muleAwayOre = new Map<string, number>()

/** Settles the rigs for the time the player was gone, and keeps what they dug for the news. */
function settleArrival(address: string, purse: Purse): void {
  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  const before = purse.ore
  settleMule(purse, muleCount(owned), carryCapacity(owned))
  const dug = purse.ore - before
  if (dug > 0) muleAwayOre.set(address, dug)
  else muleAwayOre.delete(address)
}

function sendMuleAway(address: string): void {
  const ore = muleAwayOre.get(address) ?? 0
  if (ore > 0) room.send('muleAway', { ore }, { to: [address] })
}

/** The MY STATS figures last sent to each player, so they are only sent again once they change. */
const sentStats = new Map<string, string>()

/** How often changed MY STATS figures are sent to the players who are here. */
const STATS_SEND_SECONDS = 5

/** Time in the scene marks the purse for saving no more than this often: idling writes nothing more. */
const STATS_TIME_SAVE_SECONDS = 60

let sinceStatsSend = 0

/** Sends each present player their MY STATS figures, when they changed since last sent. */
function sendStats(dt: number): void {
  sinceStatsSend += dt
  if (sinceStatsSend < STATS_SEND_SECONDS) return
  sinceStatsSend = 0
  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined) continue
    const { handOre, rigOre, seconds, rocks, streak } = purse.stats
    const message = { handOre: Math.floor(handOre), rigOre: Math.floor(rigOre), seconds: Math.floor(seconds), rocks, streak, address: address.toLowerCase() }
    const key = JSON.stringify(message)
    if (sentStats.get(address) === key) continue
    sentStats.set(address, key)
    room.send('myStats', message, { to: [address] })
  }
}

/** Gives the purse what every player owns from the start, if it lacks it — old saves included. */
function grantStartingItems(purse: Purse): void {
  for (const item of STARTING_ITEMS) if ((purse.owned[item.id] ?? 0) <= 0) purse.owned[item.id] = 1
}

/** One more store purchase gone through, told to the player so the feedback asks can pace themselves. */
function notePurchase(address: string, purse: Purse): void {
  purse.purchases += 1
  room.send('purchaseCount', { count: purse.purchases }, { to: [address] })
  noteRewardStep(address, purse, 'bought')
}

// --- The Claim Office's rewards and the Tailor Shop's sales ---
//
// One quest per campaign (shared/rewards.ts), empty for an item that is only sold; a sold item's
// price is taken with the claim. Each step is recorded in the purse, under the
// campaign's id, the first time it happens from the day the campaign is live: nothing is worked
// out from older saves. Then one claim per campaign, passed on to the Rewards service
// (rewards.ts); only its yes marks the reward claimed.

/** Claims with the Rewards service right now, as `address:campaignId`. */
const claimingReward = new Set<string>()

const claimKey = (address: string, campaignId: string) => `${address}:${campaignId}`

/**
 * The stored rewards, or the one reward of a save from before there were several: its `gift`
 * becomes the legacy campaign's entry, so nobody's progress or claim is lost in the change.
 */
function restoreRewards(stored: StoredPurse | null): Record<string, StoredReward> {
  if (stored?.rewards !== undefined) return stored.rewards
  const gift = stored?.gift
  if (gift === undefined) return {}
  return {
    [LEGACY_GIFT_CAMPAIGN_ID]: {
      steps: { sold: gift.sold === true, bought: gift.bought === true, surveyed: gift.surveyed === true },
      claimed: gift.claimed === true
    }
  }
}

/** The purse's entry for a campaign, started empty the first time it is needed. */
function rewardOf(purse: Purse, campaignId: string): StoredReward {
  let reward = purse.rewards[campaignId]
  if (reward === undefined) {
    reward = { steps: {}, claimed: false }
    purse.rewards[campaignId] = reward
  }
  return reward
}

/** Copies handed over; a save from before counts were kept has its one claim. */
function copiesOf(reward: StoredReward | undefined): number {
  return reward?.count ?? (reward?.claimed === true ? 1 : 0)
}

function sendRewardStatus(address: string): void {
  const purse = purses.get(address)
  if (purse === undefined) return
  const rewards = REWARD_CAMPAIGNS.map((campaign) => {
    const reward = purse.rewards[campaign.id]
    return {
      id: campaign.id,
      done: campaign.steps.filter((step) => reward?.steps[step] === true),
      claimed: reward?.claimed === true,
      count: copiesOf(reward),
      claiming: claimingReward.has(claimKey(address, campaign.id)),
      mineDays: Math.min(reward?.mineDays?.length ?? 0, REWARD_MINE_DAYS),
      mineRocks: reward?.mineRocks ?? 0,
      mineDay: reward?.mineDay ?? ''
    }
  })
  room.send('rewardStatus', { rewards }, { to: [address] })
}

/** Something a quest can ask for just happened: counted for every campaign that asks for it. */
function noteRewardStep(address: string, purse: Purse, step: RewardStepId): void {
  for (const campaign of REWARD_CAMPAIGNS) {
    if (!campaign.steps.includes(step)) continue
    const reward = rewardOf(purse, campaign.id)
    if (reward.steps[step] === true) continue
    reward.steps[step] = true
    dirty.add(address)
    console.log(`[Server] ${address} met "${step}" for the ${campaign.id} reward`)
  }
  // Sent even when nothing changed, so a client that missed it catches up on the next sale or buy.
  sendRewardStatus(address)
}

/**
 * One rock mined by hand, practice rocks and the M.U.L.E.'s aside: counted for today towards every
 * campaign whose quest has the `mined` step and is not met yet. The day's REWARD_MINE_ROCKS-th rock
 * makes it one of the REWARD_MINE_DAYS; the last of those meets the step. The status is sent only when
 * something shows (every rock moves the bar), and nothing is counted once the step is met.
 */
function noteRewardRock(address: string, purse: Purse): void {
  const today = dayKeyOf(Date.now())
  let changed = false
  for (const campaign of REWARD_CAMPAIGNS) {
    if (!campaign.steps.includes('mined') || campaign.comingSoon) continue
    const reward = rewardOf(purse, campaign.id)
    if (reward.steps.mined === true || reward.claimed) continue
    if (reward.mineDay !== today) {
      reward.mineDay = today
      reward.mineRocks = 0
    }
    reward.mineRocks = (reward.mineRocks ?? 0) + 1
    changed = true
    dirty.add(address)
    const days = reward.mineDays ?? []
    if (reward.mineRocks >= REWARD_MINE_ROCKS && !days.includes(today)) {
      days.push(today)
      reward.mineDays = days
      console.log(`[Server] ${address} mined day ${days.length}/${REWARD_MINE_DAYS} for the ${campaign.id} reward`)
      if (days.length >= REWARD_MINE_DAYS) {
        reward.steps.mined = true
        console.log(`[Server] ${address} met "mined" for the ${campaign.id} reward`)
      }
    }
  }
  if (changed) sendRewardStatus(address)
}

function handleClaimReward(address: string, campaignId: string): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'claimReward', false, 'still loading')
    return
  }
  const campaign = findRewardCampaign(campaignId)
  if (campaign === null) {
    sendResult(address, 'claimReward', false, 'unknown reward')
    return
  }
  if (campaign.comingSoon) {
    sendResult(address, 'claimReward', false, 'coming soon')
    return
  }
  if (campaign.soldOut === true) {
    sendResult(address, 'claimReward', false, 'sold out')
    return
  }
  const reward = rewardOf(purse, campaign.id)
  const repeatable = isRewardRepeatable(campaign)
  if (reward.claimed && !repeatable) {
    sendResult(address, 'claimReward', false, 'already claimed')
    return
  }
  if (rewardLimitReached(campaign, copiesOf(reward), ownedTier('housing', (id) => purse.owned[id] ?? 0)?.id ?? null)) {
    sendResult(address, 'claimReward', false, 'limit reached')
    return
  }
  if (!campaign.steps.every((step) => reward.steps[step] === true)) {
    sendResult(address, 'claimReward', false, 'requirements not met')
    return
  }
  if (campaign.requiresHome !== undefined && !ownsHomeAtLeast(campaign.requiresHome, (id) => purse.owned[id] ?? 0)) {
    sendResult(address, 'claimReward', false, `needs a ${campaign.requiresHome}`)
    return
  }
  const key = claimKey(address, campaign.id)
  if (claimingReward.has(key)) return
  const price = campaign.price
  if (purse.coins < price) {
    sendResult(address, 'claimReward', false, `needs ${price - purse.coins} more coins`)
    return
  }
  // A unit of the dispenser's stock is held for this claim until the service answers.
  const stock = reserveStock(campaign.id)
  if (stock === 'loading') {
    sendResult(address, 'claimReward', false, 'still loading')
    return
  }
  if (stock === 'soldOut') {
    sendResult(address, 'claimReward', false, 'sold out')
    return
  }
  claimingReward.add(key)
  // A sold item's coins are taken now, before the service answers, so they cannot be spent on
  // something else meanwhile. Given back below if the item is not handed over.
  if (price > 0) {
    purse.coins -= price
    dirty.add(address)
    sendWallet(address)
  }
  sendRewardStatus(address)

  void requestReward(address, campaign.dispenserKeyVar).then((result) => {
    claimingReward.delete(key)
    releaseStock(campaign.id, result.ok, result.outOfStock)
    // Looked up again: the player may have left while the service answered. Then the claim is
    // not recorded here, and the campaign's one-per-player limit is what stops a second one.
    const now = purses.get(address)
    // A refusal for "already got it" counts as claimed too: the wallet has its wearable, only
    // this purse had lost the record of it. Not for an item bought again and again: there it means
    // the dispenser has a limit set, and the purchase is simply turned down.
    const claimedNow = result.ok || (result.alreadyClaimed && !repeatable)
    // Paid for only what this claim handed over: a refusal, or an item the wallet already had,
    // gets its coins back.
    const refund = result.ok ? 0 : price
    if (refund > 0) {
      if (now !== undefined) {
        now.coins += refund
        dirty.add(address)
        sendWallet(address)
      } else {
        // A purse is kept while its claim is out (releasePurse), so this should not happen;
        // stored as an alert so the coins can be put right by hand if it ever does.
        recordAlert({
          kind: 'refund-lost',
          message: `Paid ${refund} coins for ${campaign.id}, not handed over (${result.detail}), and the purse was gone to refund it`,
          address,
          coins: refund
        })
      }
    }
    if (result.ok && price > 0) {
      noteCoins(0, price)
      noteSpentOnPurchase(price)
    }
    if (claimedNow && now !== undefined) {
      const stored = rewardOf(now, campaign.id)
      const before = copiesOf(stored)
      stored.claimed = true
      stored.count = result.ok ? before + 1 : Math.max(before, 1)
      dirty.add(address)
    }
    if (now !== undefined && (claimedNow || refund > 0)) flushPurse(address)
    // Held only for this answer if the player has gone meanwhile.
    releasePurse(address)
    sendResult(address, 'claimReward', claimedNow, result.ok ? result.detail : claimedNow ? 'already claimed' : result.detail)
    sendRewardStatus(address)
    console.log(`[Server] ${campaign.id} reward claim for ${address}: ${result.ok ? 'assigned' : result.detail}`)
  })
}

/** The first compensation owed to this player and not credited yet, if any. */
function pendingCompensation(purse: Purse, address: string): Compensation | null {
  return compensationsFor(address).find((entry) => !purse.compensations.includes(entry.id)) ?? null
}

/** Offers the player the next compensation owed to them. Nothing is sent when none is. */
function sendCompensation(address: string): void {
  const purse = purses.get(address)
  if (purse === undefined) return
  const entry = pendingCompensation(purse, address)
  if (entry === null) return
  room.send('compensation', { id: entry.id, coins: entry.coins, date: entry.date, kind: entry.kind ?? 'bank', claimed: false }, { to: [address] })
}

function handleClaimCompensation(address: string, id: string): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'claimCompensation', false, 'still loading')
    return
  }
  // Only an entry written for this very wallet: a client cannot claim someone else's by its id.
  const entry = compensationsFor(address).find((candidate) => candidate.id === id)
  if (entry === undefined) {
    sendResult(address, 'claimCompensation', false, 'nothing owed')
    return
  }
  if (!purse.compensations.includes(entry.id)) {
    purse.coins += entry.coins
    noteCoins(entry.coins, 0)
    purse.compensations.push(entry.id)
    dirty.add(address)
    // Written now: credited coins are exactly what must not be lost to a restart.
    flushPurse(address)
    sendWallet(address)
    console.log(`[Server] credited compensation ${entry.id} to ${address}: +${entry.coins} coins · balance ${purse.coins}`)
  }
  // Answered as credited even on a repeat, so a client that missed the first answer stops asking.
  room.send('compensation', { id: entry.id, coins: entry.coins, date: entry.date, kind: entry.kind ?? 'bank', claimed: true }, { to: [address] })
  sendResult(address, 'claimCompensation', true, `+${entry.coins} coins`)
}

/** The player's purse, or null while it is still being read. */
function purseOf(address: string): Purse | null {
  const purse = purses.get(address)
  if (purse !== undefined) return purse
  beginLoad(address)
  return null
}

/** Serialises the inventory as the `id:count` pairs the wallet message carries. */
/** Rocks a pick has left: what is stored, or full when nothing is (old saves, a pick just got). */
function durabilityLeft(purse: Purse, pick: ShopItem): number {
  return purse.pickDurability[pick.id] ?? pick.durability ?? 0
}

/** The owned picks' durability as `id:rocksLeft` pairs, for the wallet. */
function encodeDurability(purse: Purse): string {
  return PICKS.filter((pick) => (purse.owned[pick.id] ?? 0) > 0)
    .map((pick) => `${pick.id}:${durabilityLeft(purse, pick)}`)
    .join(',')
}

/** A pick just got, by the Mayor or the Store, always starts at full durability. */
function giveFreshPick(purse: Purse, pick: ShopItem): void {
  purse.owned[pick.id] = 1
  purse.pickDurability[pick.id] = pick.durability ?? 0
}

/**
 * One destroyed rock off the pick that destroyed it. At zero the pick breaks: it leaves the
 * inventory, so it can be got again — and if it was the one chosen, the best pick left takes
 * over (activePick), or none, and the Mayor hands out another. True when it broke.
 */
function wearPick(purse: Purse, pick: ShopItem): boolean {
  const left = durabilityLeft(purse, pick) - 1
  if (left > 0) {
    purse.pickDurability[pick.id] = left
    return false
  }
  delete purse.owned[pick.id]
  delete purse.pickDurability[pick.id]
  if (purse.equipped === pick.id) purse.equipped = ''
  return true
}

function encodeOwned(purse: Purse): string {
  return Object.keys(purse.owned)
    .map((id) => `${id}:${purse.owned[id]}`)
    .join(',')
}

/**
 * Tells one player what they now hold. Nobody else is told.
 *
 * Reads the map directly instead of going through purseOf: this must never be the thing
 * that triggers a load, or a message sent mid-load would race the read it started.
 */
function sendWallet(address: string): void {
  const purse = purses.get(address)
  if (purse === undefined) return
  // Whatever the player is shown, the town's ledger hears too.
  noteBalance(address, purse.coins)

  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  room.send(
    'wallet',
    {
      ore: purse.ore,
      coins: purse.coins,
      owned: encodeOwned(purse),
      capacity: carryCapacity(owned),
      hitsPerRock: activePick(owned, purse.equipped)?.hitsPerRock ?? 0,
      equipped: activePick(owned, purse.equipped)?.id ?? '',
      pickDurability: encodeDurability(purse),
      mules: muleCount(owned),
      muleFuelHours: fuelHoursLeft(purse, muleCount(owned)),
      address: address.toLowerCase(),
      fresh: purse.fresh,
      news: purse.news.join(','),
      lastSale: undoableSale(purse) === null ? '' : `${purse.lastSale!.item}:${purse.lastSale!.coins}`,
      server: getGenerationId()
    },
    { to: [address] }
  )
}

function sendResult(address: string, action: string, ok: boolean, detail: string): void {
  room.send('actionResult', { action, ok, detail }, { to: [address] })
}

/** Which of the mayor's practice rocks each player has been paid for this visit. Cleared by a
 * debug reset. */
const tutorialPaid = new Map<string, Set<number>>()

function handleRockDone(address: string, seq: number): void {
  const purse = purseOf(address)
  // Still loading: the rock is dropped rather than paid into a purse that is about to be
  // replaced. The window is a fraction of a second, right after arriving.
  if (purse === null) return

  // How many hits a rock takes comes from the pick in use, chosen only among picks the player
  // OWNS, which is server state — so the tier cannot be claimed by a client, only earned.
  // No pick, no rock.
  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  const pick = activePick(owned, purse.equipped)
  const hits = pick?.hitsPerRock ?? 0
  if (pick === null || hits <= 0) return

  // Each rock pays each player once. The client hides a rock it has finished, so this is only
  // reached by a modified client or a message racing a move — as is a rock that is not there.
  // A practice rock is nobody else's, and pays once.
  const tutorial = TUTORIAL_ROCK_SEQS.includes(seq)
  if (!tutorial && isUnknownRock(seq)) {
    askToRejoin(address, `finished rock ${seq}, which this server never put up`)
    return
  }
  if (tutorial ? tutorialPaid.get(address)?.has(seq) : !isRock(seq) || hasFinishedRock(address, seq)) return

  // Dropped silently: an honest client cannot finish a rock faster than its swings allow, and
  // answering would hand a spammer a reply for every message they send.
  const last = lastRockAt.get(address)
  if (last !== undefined && serverClock - last < hits * SWING_SECONDS * ROCK_TIME_TOLERANCE) {
    droppedRocks.set(address, (droppedRocks.get(address) ?? 0) + 1)
    return
  }
  lastRockAt.set(address, serverClock)

  // The Social Bonus: by how many players are mining anywhere in the area right now, this one
  // included (it just finished, so it counts). Each finisher gets the whole bonus; nothing is
  // split. The practice rocks pay the plain amount.
  if (!tutorial) noteMining(address)
  const bonus = tutorial ? 0 : socialBonus(activeMiners())
  if (tutorial) tutorialPaid.set(address, (tutorialPaid.get(address) ?? new Set<number>()).add(seq))
  else markFinished(address, seq)
  lastSwing.delete(address)

  // Once everyone on it is done, the rock moves; until then it waits for the rest.
  const spot = tutorial ? null : getRockSpot(seq)
  moveSpentRocks()

  // The bag is the ceiling. What does not fit is lost: the client stops swinging at capacity,
  // so reaching this means a rock slipped through.
  const space = Math.max(0, carryCapacity(owned) - purse.ore)
  const paid = Math.min(ORE_PER_ROCK + bonus, space)
  purse.ore += paid
  if (!tutorial) noteMined(address, displayNameOf(address), paid, 0)
  if (!tutorial) {
    purse.stats.handOre += paid
    const dayRocks = noteRock(purse.stats, Date.now())
    if (spot !== null && setsOffFireworks(dayRocks)) {
      room.send('fireworks', { address: address.toLowerCase(), u: spot.u, v: spot.v })
      console.log(`[Server] fireworks for ${address}: rock ${dayRocks} today`)
    }
  }
  // The Marketplace Credits campaign counts shared rocks only, whatever they paid.
  if (!tutorial) noteCampaignRock(address, displayNameOf(address))
  // So do the Claim Office's quests that ask for rocks mined.
  if (!tutorial) noteRewardRock(address, purse)

  // Durability counts destroyed rocks and nothing else: one rock, one point, whatever it paid.
  const broke = wearPick(purse, pick)

  dirty.add(address)
  sendWallet(address)
  room.send('rockPaid', { ore: paid, bonus: Math.max(0, paid - ORE_PER_ROCK) }, { to: [address] })
  if (broke) {
    sendResult(address, 'pickBroken', true, pick.id)
    console.log(`[Server] ${address}'s ${pick.label} broke`)
  }
}

function handleSell(address: string, requested: number): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'sell', false, 'still loading')
    return
  }

  // Never trust the amount: the client can ask to sell more than it has, or a fraction, or
  // a negative. Clamp to what the purse actually holds before anything is priced.
  const amount = Math.max(0, Math.min(Math.floor(requested), purse.ore))
  if (amount <= 0) {
    sendResult(address, 'sell', false, 'nothing to sell')
    return
  }

  const payout = quoteSale(amount) // priced before the sale moves the market

  // A sale that rounds down to nothing is refused rather than served: the payout floors, so
  // serving it would swallow the ore and hand back zero coins: less ore than the rate.
  if (payout <= 0) {
    sendResult(address, 'sell', false, 'too little ore to make a coin')
    return
  }

  // Only the ore that actually bought those coins is taken; the remainder stays in the bag
  // rather than being burned by the rounding.
  const spent = Math.min(amount, oreForCoins(getRate(), payout))
  noteSale(address, displayNameOf(address), spent, quotedRate(getRate()), payout)
  // The rigs are settled on both sides of the sale: before, so the time they sat paused on a
  // full storage is not paid at the new room; after, so ore waiting on them fills the room now.
  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  settleMule(purse, muleCount(owned), carryCapacity(owned))
  purse.ore -= spent
  purse.coins += payout
  settleMule(purse, muleCount(owned), carryCapacity(owned))
  applySale(spent)
  dirty.add(address)
  marketDirty = true

  sendWallet(address)
  sendResult(address, 'sell', true, `${spent} ore for ${payout} coins`)
  noteRewardStep(address, purse, 'sold')
  console.log(`[Server] ${address} sold ${spent} ore for ${payout} · rate now ${getRate().toFixed(2)} ore/coin`)
}

function handleBuy(address: string, itemId: string): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'buy', false, 'still loading')
    return
  }

  const item = findItem(itemId as ShopItemId)
  if (item === null) {
    sendResult(address, 'buy', false, 'no such item')
    return
  }

  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  if (item.line === 'fuel') {
    buyFuel(address, purse, item)
    return
  }
  // Housing is priced by the homes standing in town: before they load, every price would read as the floor.
  if (item.line === 'housing' && !lotsLoaded) {
    sendResult(address, 'buy', false, 'still loading')
    return
  }
  const price = priceOf(item, owned, standingCount)
  if (price === null) {
    sendResult(address, 'buy', false, unavailableReason(item, owned) ?? 'not for sale')
    return
  }

  if (purse.coins < price) {
    sendResult(address, 'buy', false, `needs ${price - purse.coins} more coins`)
    return
  }

  // Pay out the hours worked with the current rigs, fuel and storage before any of them changes.
  const mules = muleCount(owned)
  settleMule(purse, mules, carryCapacity(owned))

  purse.coins -= price
  noteCoins(0, price)
  noteSpentOnPurchase(price)
  if (item.line === 'pick') giveFreshPick(purse, item)
  else purse.owned[item.id] = (purse.owned[item.id] ?? 0) + 1
  // The first rig comes with a gallon, a day of running; later ones share what is in the tank.
  if (item.id === 'mule' && mules === 0) addFuelGallons(purse, 1, 1)
  // A pick just bought goes straight into the hand; the inventory can swap it back.
  if (item.hitsPerRock !== undefined) purse.equipped = item.id
  if (item.line === 'housing') noteNewOwner(address, displayNameOf(address), item.id)
  // A home bought is a new start: the last sale can no longer be undone.
  if (item.line === 'housing') purse.lastSale = null
  dirty.add(address)

  sendWallet(address)
  sendResult(address, 'buy', true, item.id)
  notePurchase(address, purse)
  console.log(`[Server] ${address} bought ${item.label} for ${price} · balance ${purse.coins}`)
}

// Fuel goes into the rigs, not the inventory, and its price depends on what is already in the
// tank, so it is bought on its own path.
function buyFuel(address: string, purse: Purse, item: ShopItem): void {
  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  const mules = muleCount(owned)
  // Settled first, so the order is priced against what is really left in the tank.
  settleMule(purse, mules, carryCapacity(owned))

  const order = fuelOrder(item, mules, fuelGallons(purse))
  if ('reason' in order) {
    sendResult(address, 'buy', false, order.reason)
    return
  }
  if (purse.coins < order.price) {
    sendResult(address, 'buy', false, `needs ${order.price - purse.coins} more coins`)
    return
  }
  if (!addFuelGallons(purse, mules, order.gallons)) {
    sendResult(address, 'buy', false, 'Tank full')
    return
  }
  purse.coins -= order.price
  noteCoins(0, order.price)
  noteSpentOnPurchase(order.price)
  dirty.add(address)

  sendWallet(address)
  sendResult(address, 'buy', true, item.id)
  notePurchase(address, purse)
  console.log(`[Server] ${address} bought ${order.gallons.toFixed(1)} gallons for ${order.price} · balance ${purse.coins}`)
}

/** When each player last spun, on the server clock. */
const lastSpinAt = new Map<string, number>()

// The bet and the win land on the purse together, so a restart can never keep one without the
// other. TBD: like a sale, the player's distance to the machine is not validated.
function handleSlotSpin(address: string, bet: number): void {
  const purse = purseOf(address)
  if (purse === null || !isCasinoReady()) {
    sendResult(address, 'slotSpin', false, 'The machine is warming up')
    return
  }
  if (!SLOT_BETS.includes(bet)) {
    sendResult(address, 'slotSpin', false, 'The machine does not take that bet')
    return
  }
  if (purse.coins < bet) {
    sendResult(address, 'slotSpin', false, `Needs ${bet - purse.coins} more coins`)
    return
  }
  const last = lastSpinAt.get(address)
  if (last !== undefined && serverClock - last < SLOT_MIN_SECONDS_BETWEEN_SPINS) {
    sendResult(address, 'slotSpin', false, 'The reels are still turning')
    return
  }
  lastSpinAt.set(address, serverClock)

  const { reels, win, jackpot } = spin(bet)
  purse.coins += win - bet
  noteCoins(win, bet)
  dirty.add(address)
  if (win > 0) noteSlotWin(address, displayNameOf(address), win)

  room.send('slotResult', { reels, bet, win, jackpot }, { to: [address] })
  sendWallet(address)
  console.log(`[Server] ${address} bet ${bet} on the slots and won ${win}${jackpot ? ' (JACKPOT)' : ''} · balance ${purse.coins}`)
}

function handleEquip(address: string, itemId: string): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'equip', false, 'still loading')
    return
  }

  const item = findItem(itemId as ShopItemId)
  if (item === null || item.hitsPerRock === undefined) {
    sendResult(address, 'equip', false, 'not a pick')
    return
  }
  if ((purse.owned[item.id] ?? 0) <= 0) {
    sendResult(address, 'equip', false, 'not owned')
    return
  }

  purse.equipped = item.id
  dirty.add(address)
  sendWallet(address)
  sendResult(address, 'equip', true, item.id)
}

// The mayor's pick: free, and only for someone who has none — so it can be asked for again after
// losing one, but never stacked. The anti-soft-lock of design/balance.md §2.
function handleClaimPick(address: string): void {
  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'claimPick', false, 'still loading')
    return
  }

  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  if (bestHitsPerRock(owned) > 0) {
    sendResult(address, 'claimPick', false, 'already has a pick')
    return
  }

  const starter = findItem('pick')
  if (starter !== null) giveFreshPick(purse, starter)
  dirty.add(address)
  sendWallet(address)
  sendResult(address, 'claimPick', true, 'pick')
  console.log(`[Server] the mayor handed a pick to ${address}`)
}

// DEBUG: coins out of nothing, for testing purchases without playing up to them. They skip the
// bank, so the market never hears about them — but nothing else in the economy is protected.
function handleDebugCoins(address: string, requested: number): void {
  if (!DEBUG_ADD_COINS || !isLocalPreview()) {
    sendResult(address, 'debugCoins', false, 'debug tools are off')
    return
  }

  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'debugCoins', false, 'still loading')
    return
  }

  const amount = Math.max(0, Math.min(Math.floor(requested), DEBUG_MAX_COINS))
  if (amount <= 0 || Number.isNaN(amount)) {
    sendResult(address, 'debugCoins', false, 'nothing to add')
    return
  }

  purse.coins += amount
  dirty.add(address)
  sendWallet(address)
  sendResult(address, 'debugCoins', true, `+${amount} coins`)
  console.log(`[Server] DEBUG granted ${amount} coins to ${address} · balance ${purse.coins}`)
}

// DEBUG: ore out of nothing, for testing the bank without mining. It lands in the bag like
// mined ore would, so the bag's capacity still holds; whatever does not fit is not granted.
function handleDebugOre(address: string, requested: number): void {
  if (!DEBUG_ADD_ORE || !isLocalPreview()) {
    sendResult(address, 'debugOre', false, 'debug tools are off')
    return
  }

  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'debugOre', false, 'still loading')
    return
  }

  const owned = (id: ShopItemId) => purse.owned[id] ?? 0
  const space = Math.max(0, carryCapacity(owned) - purse.ore)
  const amount = Math.max(0, Math.min(Math.floor(requested), space))
  if (amount <= 0 || Number.isNaN(amount)) {
    sendResult(address, 'debugOre', false, space <= 0 ? 'bag full' : 'nothing to add')
    return
  }

  purse.ore += amount
  dirty.add(address)
  sendWallet(address)
  sendResult(address, 'debugOre', true, `+${amount} ore`)
  console.log(`[Server] DEBUG granted ${amount} ore to ${address} · bag ${purse.ore}`)
}

// DEBUG: back to a first visit. The purse is emptied in place rather than replaced, so nothing
// holding it sees a stale copy, and it is saved like any other change.
function handleDebugReset(address: string): void {
  if (!DEBUG_RESET_PROGRESS || !isLocalPreview()) {
    sendResult(address, 'debugReset', false, 'debug tools are off')
    return
  }

  const purse = purseOf(address)
  if (purse === null) {
    sendResult(address, 'debugReset', false, 'still loading')
    return
  }

  purse.ore = 0
  purse.coins = 0
  purse.owned = {}
  purse.lastSale = null
  grantStartingItems(purse)
  purse.muleOre = 0
  purse.muleAt = 0
  purse.muleFuel = 0
  purse.equipped = ''
  purse.pickDurability = {}
  purse.purchases = 0
  // DEBUG only: a claimed reward stays claimed, the Rewards campaign would not give it twice anyway.
  for (const id of Object.keys(purse.rewards)) purse.rewards[id] = { steps: {}, claimed: purse.rewards[id].claimed, count: purse.rewards[id].count }
  purse.rigOreTally = 0
  purse.stats = restoreStats(undefined)
  noteVisitDay(purse.stats, Date.now())
  lastRockAt.delete(address)
  lastSwing.delete(address)
  lastMinedAt.delete(address)
  tutorialPaid.delete(address)
  resetCampaignProgress(address)
  resetLoginProgress(address)

  dirty.add(address)
  sendWallet(address)
  sendRewardStatus(address)
  sendResult(address, 'debugReset', true, 'progress wiped')
  console.log(`[Server] DEBUG wiped the progress of ${address}`)
}

// Who is in the scene right now. There is no join or leave message, so presence is read off
// the player entities and diffed against the last look.
//
// Tracking departures is not bookkeeping for its own sake: a player who leaves and comes back
// arrives with an empty client mirror, so unless their address is forgotten on the way out
// they are never greeted again and sit looking at 0 ore while the server still holds their
// purse. Arrivals alone are not enough.
const present = new Set<string>()

let sinceLastPresenceCheck = 0

function checkPresence(dt: number) {
  sinceLastPresenceCheck += dt
  if (sinceLastPresenceCheck < PRESENCE_CHECK_PERIOD_SECONDS) return
  const elapsed = sinceLastPresenceCheck
  sinceLastPresenceCheck = 0

  // MY STATS for whoever was here since the last look: time in the scene, and a new day for the
  // streak at midnight.
  const now = Date.now()
  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined) continue
    const before = Math.floor(purse.stats.seconds / STATS_TIME_SAVE_SECONDS)
    purse.stats.seconds += elapsed
    if (Math.floor(purse.stats.seconds / STATS_TIME_SAVE_SECONDS) !== before) dirty.add(address)
    if (noteVisitDay(purse.stats, now)) dirty.add(address)
  }

  const here = new Set<string>()
  for (const [, identity] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (identity.address !== '') here.add(identity.address)
  }

  for (const address of here) {
    // A purse whose read failed is asked for again (beginLoad waits out the retry delay).
    if (present.has(address)) {
      if (!purses.has(address)) beginLoad(address)
      continue
    }
    present.add(address)
    sentStats.delete(address)
    // The wallet message is sent by the load itself, once there is something true to send.
    beginLoad(address)
    campaignArrive(address)
    loginArrive(address, displayNameOf(address))
    const purse = purses.get(address)
    if (purse !== undefined) {
      // Back while the purse was still held: the rigs were not settled while they were gone.
      settleArrival(address, purse)
      sendWallet(address)
      sendMuleAway(address)
      // The returning client starts from an empty mirror, and this wallet may stop its hellos
      // before one brings the rewards' status: it goes with the wallet.
      sendRewardStatus(address)
      sendCompensation(address)
      sendMaintenanceState(address)
    }
  }

  for (const address of present) {
    if (here.has(address)) continue
    present.delete(address)
    muleAwayOre.delete(address)
    // The greeting is forgotten, so the next arrival is treated as new and gets told what it
    // holds. The purse goes too once it is saved (releasePurse), to be read afresh next time.
    lastRockAt.delete(address)
    // Gone from the scene is gone from the crowd, without waiting out the active window.
    lastMinedAt.delete(address)
    lastSwing.delete(address)
    campaignLeave(address)
    loginLeave(address)
    // Written out now rather than at the next flush: leaving is exactly when a player is
    // most likely to not come back before the server stops. Then let go (releasePurse).
    if (dirty.has(address)) flushPurse(address)
    else releasePurse(address)
    console.log(`[Server] ${address} left`)
  }
}

function flushPurse(address: string): void {
  const purse = purses.get(address)
  if (purse === undefined || !dirty.has(address)) return
  dirty.delete(address)
  noteBalance(address, purse.coins)
  const saved = savePurse(address, {
    ore: purse.ore,
    coins: purse.coins,
    owned: purse.owned,
    muleOre: purse.muleOre,
    muleAt: purse.muleAt,
    muleFuel: purse.muleFuel,
    equipped: purse.equipped,
    pickDurability: purse.pickDurability,
    feedbackPurchases: purse.purchases,
    rewards: purse.rewards,
    compensations: purse.compensations,
    news: purse.news,
    lastSale: purse.lastSale ?? undefined,
    stats: purse.stats
  })
  // A failed write puts the purse back in the queue for the next flush rather than losing it.
  saved
    .then((ok) => {
      if (!ok) dirty.add(address)
      else releasePurse(address)
    })
    .catch(() => dirty.add(address))
}

/**
 * Forgets the purse of a player who has gone, once nothing in it is unsaved, so their next visit
 * reads it from storage again. A purse kept in memory goes out of date the moment the player
 * plays on another server (a newer deploy's), and this server would then save it over the
 * newer one: kept for the length of a visit, never longer. Kept while a claim with the Rewards
 * service is still out: its answer may have coins to give back.
 */
function releasePurse(address: string): void {
  if (present.has(address) || dirty.has(address) || !purses.has(address)) return
  for (const key of claimingReward) if (key.startsWith(`${address}:`)) return
  purses.delete(address)
}

function flushSaves(dt: number) {
  sinceLastSave += dt
  if (sinceLastSave < SAVE_PERIOD_SECONDS) return
  sinceLastSave = 0

  for (const address of [...dirty]) flushPurse(address)

  if (!marketLoaded) loadMarket()
  else if (marketDirty) {
    marketDirty = false
    saveMarketPrice(getSettledRate())
  }

  if (!lotsLoaded) loadLots()
  else saveLots()

  if (!yardLoaded) loadYard()
  else saveYard()
}

let sinceLastRigReport = 0

// Rigs pay in from several places, so their ore is reported on a beat rather than at each one.
// Only present players: an absent player's rigs are settled when they come back.
function reportRigOre(dt: number) {
  sinceLastRigReport += dt
  if (sinceLastRigReport < PRESENCE_CHECK_PERIOD_SECONDS) return
  sinceLastRigReport = 0

  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined) continue
    noteMined(address, displayNameOf(address), 0, purse.rigOreTally)
    purse.rigOreTally = 0
  }
}

// Only for players actually in the scene: an absent player's rig needs no attention, because
// its output is worked out from the timestamp the moment they come back.
function settlePresentMules(dt: number) {
  sinceLastMuleSettle += dt
  if (sinceLastMuleSettle < MULE_SETTLE_PERIOD_SECONDS) return
  sinceLastMuleSettle = 0

  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined || (purse.owned['mule'] ?? 0) <= 0) continue

    const owned = (id: ShopItemId) => purse.owned[id] ?? 0
    const mules = muleCount(owned)
    const before = purse.ore
    const hoursBefore = Math.ceil(fuelHoursLeft(purse, mules))
    settleMule(purse, mules, carryCapacity(owned))
    if (purse.ore === before && Math.ceil(fuelHoursLeft(purse, mules)) === hoursBefore) continue

    // Not marked dirty: see `dirty`. It rides along with the player's next real change.
    sendWallet(address)
  }
}

// --- Mule yard ---------------------------------------------------------------------------
//
// Every rig owner is kept in the yard while they are away: the yard is stored for the whole town,
// like the property lots. A present owner's entry follows their purse — a reset takes the rig
// away — and an absent owner's is left as it was.
//
// The yard has fewer spots than owners, so only some are shown: every present owner first, each
// keeping their spot while they stay, and absent owners picked at random for the spots left over,
// picked again every YARD_ROTATE_SECONDS. The stored `slot` is no longer used.
//
// Nothing is handed out until the stored yard has been read (or confirmed absent), so a failed
// read on start can never give someone's spot away or save an empty yard over the real one.

let yardEntity = engine.RootEntity
/** One parked rig per owner, keyed by address. */
const parkedMules = new Map<string, StoredMule>()
let yardLoaded = false
let yardLoading = false
let yardRetryAt = 0
let yardDirty = false
let lastPublishedYard = ''
let sinceLastYardPublish = 0

function loadYard(): void {
  if (yardLoaded || yardLoading || serverClock < yardRetryAt) return
  yardLoading = true
  loadMuleYard()
    .then((stored) => {
      yardLoading = false
      yardLoaded = true
      for (const mule of stored ?? []) parkedMules.set(mule.address, mule)
      console.log(`[Server] ${parkedMules.size} parked mules restored`)
    })
    .catch((error) => {
      yardLoading = false
      yardRetryAt = serverClock + LOAD_RETRY_SECONDS
      console.log(`[Server] mule yard restore failed, retrying in ${LOAD_RETRY_SECONDS}s: ${error}`)
    })
}

function saveYard(): void {
  if (!yardDirty) return
  yardDirty = false
  saveMuleYard([...parkedMules.values()])
    .then((ok) => {
      if (!ok) yardDirty = true
    })
    .catch(() => (yardDirty = true))
}

/** The display name the player's avatar carries, or '' while it has none. */
function avatarNameOf(address: string): string {
  for (const [entity, identity] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (identity.address !== address) continue
    const name = AvatarBase.getOrNull(entity)?.name ?? ''
    if (name !== '') return name
  }
  return ''
}

/** The display name the player's avatar carries, or a short address while it has none. */
function displayNameOf(address: string): string {
  const name = avatarNameOf(address)
  return name !== '' ? name : `${address.slice(0, 6)}…${address.slice(-4)}`
}

/** How often the absent owners shown in the yard are picked again, in seconds. */
const YARD_ROTATE_SECONDS = 10 * 60

/** Who is shown in the yard and on which spot, keyed by address. */
const shownSlots = new Map<string, number>()
let nextYardRotateAt = 0

function freeShownSlot(): number {
  const taken = new Set(shownSlots.values())
  for (let slot = 0; slot < MULE_YARD_MAX_SLOTS; slot++) if (!taken.has(slot)) return slot
  return -1
}

function randomItem<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

/** Present owners always get a spot; absent ones fill what is left, at random. */
function updateShownMules(): void {
  for (const address of [...shownSlots.keys()]) {
    if (!parkedMules.has(address)) shownSlots.delete(address)
  }

  // Time to pick again: the absent owners give their spots up and are drawn anew below.
  if (serverClock >= nextYardRotateAt) {
    nextYardRotateAt = serverClock + YARD_ROTATE_SECONDS
    for (const address of [...shownSlots.keys()]) {
      if (!present.has(address)) shownSlots.delete(address)
    }
  }

  for (const address of present) {
    if (!parkedMules.has(address) || shownSlots.has(address)) continue
    let slot = freeShownSlot()
    if (slot < 0) {
      // Full: an absent owner makes way. With only present owners shown, this one waits.
      const absent = [...shownSlots.keys()].filter((shown) => !present.has(shown))
      if (absent.length === 0) continue
      const evicted = randomItem(absent)
      slot = shownSlots.get(evicted) ?? -1
      shownSlots.delete(evicted)
    }
    shownSlots.set(address, slot)
  }

  const waiting = [...parkedMules.keys()].filter((address) => !shownSlots.has(address))
  let slot = freeShownSlot()
  while (slot >= 0 && waiting.length > 0) {
    const pick = Math.floor(Math.random() * waiting.length)
    shownSlots.set(waiting[pick], slot)
    waiting.splice(pick, 1)
    slot = freeShownSlot()
  }
}

/** Brings a present owner's parked rig in line with their purse. */
function settleParkedMule(address: string): void {
  const purse = purses.get(address)
  if (purse === undefined) return
  const parked = parkedMules.get(address)
  const level = muleCount((id) => purse.owned[id] ?? 0)

  if (level <= 0) {
    if (parked === undefined) return
    parkedMules.delete(address)
    yardDirty = true
    return
  }

  // The avatar's name may not have arrived yet; a stored one is better than a short address.
  const name = avatarNameOf(address)
  if (parked !== undefined) {
    if (parked.level !== level) {
      parked.level = level
      yardDirty = true
    }
    if (name !== '' && name !== parked.name) {
      parked.name = name
      yardDirty = true
    }
    return
  }

  // The spot it is shown on is handed out in updateShownMules.
  parkedMules.set(address, { slot: -1, address, name: name !== '' ? name : displayNameOf(address), level })
  yardDirty = true
}

function publishYard(dt: number) {
  sinceLastYardPublish += dt
  if (sinceLastYardPublish < PRESENCE_CHECK_PERIOD_SECONDS) return
  sinceLastYardPublish = 0
  if (!yardLoaded) return

  for (const address of present) settleParkedMule(address)
  updateShownMules()

  const mules: StoredMule[] = []
  for (const [address, slot] of shownSlots) {
    const mule = parkedMules.get(address)
    if (mule !== undefined) mules.push({ ...mule, slot })
  }
  mules.sort((a, b) => a.slot - b.slot)

  // The yard's sign counts everyone, not just who is shown.
  const totalOwners = parkedMules.size
  let totalMules = 0
  for (const mule of parkedMules.values()) totalMules += mule.level

  // Only on a real change: this runs every second and the yard rarely moves.
  const encoded = JSON.stringify({ mules, totalOwners, totalMules })
  if (encoded === lastPublishedYard) return
  lastPublishedYard = encoded
  const yard = MuleYard.getMutable(yardEntity)
  yard.mules = mules.map((mule) => ({ ...mule }))
  yard.totalOwners = totalOwners
  yard.totalMules = totalMules
}

// --- Property lots -----------------------------------------------------------------------
//
// Every owner's best property stands on a lot of its area, and stays there while they are away:
// the lots are stored for the whole town, not per player. A present owner's lot follows their
// purse — an upgrade or a reset takes it down — and an absent owner's lot is left as it was.
//
// Nothing is handed out until the stored lots have been read (or confirmed absent), so a failed
// read on start can never give someone's lot away or save an empty town over the real one.

let lotsEntity = engine.RootEntity
/** One lot per owner, keyed by address. */
const standingLots = new Map<string, StoredLot>()
let lotsLoaded = false
let lotsLoading = false
let lotsRetryAt = 0
let lotsDirty = false
let lastPublishedLots = ''
let sinceLastLotsPublish = 0

/** Where lots saved without an `area` were counted, for kinds that have since moved. */
const LEGACY_LOT_AREAS: Partial<Record<PropertyKind, string>> = { 'luxury-ranch': 'Ranches_Places' }

function loadLots(): void {
  if (lotsLoaded || lotsLoading || serverClock < lotsRetryAt) return
  lotsLoading = true
  loadPropertyLots()
    .then((stored) => {
      lotsLoading = false
      lotsLoaded = true
      // A lot counted in another area than its kind's now (Luxury Ranches once stood on the Ranch lots), one the
      // area no longer has, or one already taken is dropped: settleLot hands its owner the lowest free one when
      // they are next in town.
      const taken = new Set<string>()
      for (const lot of stored ?? []) {
        const kind = PROPERTY_KINDS.find((k) => k === lot.kind)
        const key = `${lotsKindOf(lot.kind)}:${lot.lot}`
        if (kind !== undefined) {
          const savedIn = lot.area ?? LEGACY_LOT_AREAS[kind] ?? PROPERTY_AREAS[kind].areaName
          if (savedIn !== PROPERTY_AREAS[kind].areaName || lot.lot < 0 || lot.lot >= PROPERTY_AREAS[kind].maxLots || taken.has(key)) {
            lotsDirty = true
            continue
          }
          lot.area = savedIn
        }
        taken.add(key)
        standingLots.set(lot.address, lot)
      }
      console.log(`[Server] ${standingLots.size} property lots restored`)
    })
    .catch((error) => {
      lotsLoading = false
      lotsRetryAt = serverClock + LOAD_RETRY_SECONDS
      console.log(`[Server] property lots restore failed, retrying in ${LOAD_RETRY_SECONDS}s: ${error}`)
    })
}

function saveLots(): void {
  if (!lotsDirty) return
  lotsDirty = false
  savePropertyLots([...standingLots.values()])
    .then((ok) => {
      if (!ok) lotsDirty = true
    })
    .catch(() => (lotsDirty = true))
}

/**
 * Once per player who owns a home: the bank's note at their door saying it now buys homes. A
 * full mailbox or a failed read is tried again on their next visit.
 */
function leaveSellHomeNote(address: string, purse: Purse): void {
  if (purse.news.includes(SELL_HOME_NOTE_NEWS)) return
  if (buybackOffer((id) => purse.owned[id] ?? 0, standingCount) === null) return
  leaveBankNote(address, SELL_HOME_NOTE_TEXT)
    .then((left) => {
      if (!left || purse.news.includes(SELL_HOME_NOTE_NEWS)) return
      purse.news.push(SELL_HOME_NOTE_NEWS)
      dirty.add(address)
      if (present.has(address)) sendNotes(address)
      console.log(`[Server] bank note about selling homes left for ${address}`)
    })
    .catch((error) => console.log(`[Server] bank note for ${address} failed: ${error}`))
}

/** Marks news as told to this player: only what a client may mark (CLIENT_NEWS). */
function handleSeenNews(address: string, id: string): void {
  const purse = purseOf(address)
  if (purse === null || !CLIENT_NEWS.includes(id) || purse.news.includes(id)) return
  purse.news.push(id)
  dirty.add(address)
  sendWallet(address)
}

/**
 * Sells the player's home back to the bank at half of today's price; they keep the tier below.
 * `itemId` is the home the client offered to sell, so a sale never lands on a tier it did not show.
 */
function handleSellHome(address: string, itemId: string): void {
  const purse = purseOf(address)
  if (purse === null || !lotsLoaded) {
    sendResult(address, 'sellHome', false, 'still loading')
    return
  }
  const offer = buybackOffer((id) => purse.owned[id] ?? 0, standingCount)
  if (offer === null || offer.item.id !== itemId) {
    sendResult(address, 'sellHome', false, 'nothing to sell')
    return
  }

  delete purse.owned[offer.item.id]
  purse.coins += offer.coins
  noteCoins(offer.coins, 0)
  dirty.add(address)
  // Off this lot and onto a free one of the tier below; with none free, the presence check retries.
  // A tier below on the same lots (sharesLotsOf) keeps the lot it has.
  const keepsLot = lotsKindOf(offer.item.id) === lotsKindOf(offer.item.requires ?? '')
  const soldLot = standingLots.get(address)
  // Kept so the sale can be undone (handleUndoSellHome), back onto this same lot if it is still free.
  purse.lastSale = { item: offer.item.id, coins: offer.coins, lot: !keepsLot && soldLot !== undefined ? soldLot.lot : -1 }
  if (!keepsLot && standingLots.delete(address)) lotsDirty = true
  settleLot(address)

  sendWallet(address)
  sendResult(address, 'sellHome', true, `${offer.item.id}:${offer.coins}`)
  console.log(`[Server] ${address} sold ${offer.item.label} to the bank for ${offer.coins} · balance ${purse.coins}`)
}

/**
 * The last sale, if it can still be undone: the player still lives in the tier it dropped them to.
 * Coins are not checked here, so the client can show the undo and say how many coins are missing.
 */
function undoableSale(purse: Purse): StoredSale | null {
  const sale = purse.lastSale
  if (sale === null) return null
  const item = findItem(sale.item as ShopItemId)
  if (item === null || item.line !== 'housing' || (purse.owned[item.id] ?? 0) > 0) return null
  const top = ownedTier('housing', (id) => purse.owned[id] ?? 0)
  if ((top?.id ?? '') !== (item.requires ?? '')) return null
  return sale
}

/**
 * Undoes the last sale to the bank: the player pays back exactly what the bank paid and gets the
 * home again, on its old lot when that one is still free. Allowed whenever they have the coins.
 * `itemId` is the home the client offered to get back, so an undo never lands on another sale.
 */
function handleUndoSellHome(address: string, itemId: string): void {
  const purse = purseOf(address)
  if (purse === null || !lotsLoaded) {
    sendResult(address, 'undoSellHome', false, 'still loading')
    return
  }
  const sale = undoableSale(purse)
  if (sale === null || sale.item !== itemId) {
    sendResult(address, 'undoSellHome', false, 'nothing to undo')
    return
  }
  if (purse.coins < sale.coins) {
    sendResult(address, 'undoSellHome', false, `needs ${sale.coins - purse.coins} more coins`)
    return
  }

  purse.coins -= sale.coins
  noteCoins(0, sale.coins)
  purse.owned[sale.item] = 1
  purse.lastSale = null
  dirty.add(address)
  settleLot(address, sale.lot)

  sendWallet(address)
  sendResult(address, 'undoSellHome', true, `${sale.item}:${sale.coins}`)
  console.log(`[Server] ${address} undid the sale of ${sale.item}, paid back ${sale.coins} · balance ${purse.coins}`)
}

/** How many homes of this tier stand in town: what its price follows. */
function standingCount(id: ShopItemId): number {
  let count = 0
  for (const standing of standingLots.values()) if (standing.kind === id) count++
  return count
}

/** Whether this lot exists for this kind and no home stands on it. */
function isLotFree(kind: PropertyKind, lot: number): boolean {
  if (lot < 0 || lot >= PROPERTY_AREAS[kind].maxLots) return false
  for (const standing of standingLots.values()) if (lotsKindOf(standing.kind) === lotsKindOf(kind) && standing.lot === lot) return false
  return true
}

function freeLot(kind: PropertyKind): number {
  const taken = new Set<number>()
  for (const standing of standingLots.values()) if (lotsKindOf(standing.kind) === lotsKindOf(kind)) taken.add(standing.lot)
  for (let lot = 0; lot < PROPERTY_AREAS[kind].maxLots; lot++) if (!taken.has(lot)) return lot
  return -1
}

/**
 * Brings a present owner's lot in line with their purse. `preferredLot`: the lot to stand on when
 * a new one is needed and it is free (an undone sale going back to its old lot).
 */
function settleLot(address: string, preferredLot = -1): void {
  const purse = purses.get(address)
  if (purse === undefined) return
  const standing = standingLots.get(address)
  // Only the best tier stands: an upgrade moves the owner to that tier's area (or stays put when both share lots).
  const top = ownedTier('housing', (id) => purse.owned[id] ?? 0)
  const kind = PROPERTY_KINDS.find((k) => k === top?.id)

  if (kind === undefined) {
    if (standing === undefined) return
    standingLots.delete(address)
    lotsDirty = true
    return
  }

  // The avatar's name may not have arrived yet; a stored one is better than a short address.
  const name = avatarNameOf(address)
  if (standing !== undefined && standing.kind === kind) {
    if (name !== '' && name !== standing.name) {
      standing.name = name
      lotsDirty = true
    }
    return
  }

  // Upgraded on the spot when both kinds stand on the same lots.
  const sameLot = standing !== undefined && lotsKindOf(standing.kind) === lotsKindOf(kind)
  const lot = sameLot ? standing.lot : isLotFree(kind, preferredLot) ? preferredLot : freeLot(kind)
  if (lot < 0) return
  standingLots.set(address, { kind, lot, address, name: name !== '' ? name : displayNameOf(address), area: PROPERTY_AREAS[kind].areaName })
  lotsDirty = true
}

function publishLots(dt: number) {
  sinceLastLotsPublish += dt
  if (sinceLastLotsPublish < PRESENCE_CHECK_PERIOD_SECONDS) return
  sinceLastLotsPublish = 0
  if (!lotsLoaded) return

  for (const address of present) settleLot(address)

  const lots = [...standingLots.values()]
  lots.sort((a, b) => (a.kind === b.kind ? a.lot - b.lot : a.kind < b.kind ? -1 : 1))

  // Only on a real change, like the yard.
  const encoded = JSON.stringify(lots)
  if (encoded === lastPublishedLots) return
  lastPublishedLots = encoded
  PropertyLots.getMutable(lotsEntity).lots = lots.map(({ kind, lot, address, name }) => ({ kind, lot, address, name }))
}

// --- Owner cards and notes --------------------------------------------------------------
//
// Clicking a property asks who owns it. The answer is the owner's gear, never their coins or ore,
// read from their purse — straight from storage when they are away, without keeping it: only a
// present player's purse lives in `purses`, and only that one is ever saved.

/** One card per asker this often, since an away owner's costs a storage read. */
const OWNER_CARD_COOLDOWN_SECONDS = 0.5

const lastCardAt = new Map<string, number>()

function sendOwnerCard(asker: string, owner: string, lot: StoredLot | undefined, owned: Record<string, number> | null, equipped: string): void {
  const count = (id: ShopItemId) => owned?.[id] ?? 0
  room.send(
    'ownerCard',
    {
      owner,
      found: lot !== undefined,
      name: lot?.name ?? '',
      // The purse is the truth; the lot only stands in when the purse could not be read.
      property: (owned !== null ? ownedTier('housing', count)?.id : undefined) ?? lot?.kind ?? '',
      pick: owned !== null ? activePick(count, equipped)?.id ?? '' : '',
      storage: owned !== null ? ownedTier('storage', count)?.id ?? '' : '',
      mules: owned !== null ? muleCount(count) : 0,
      online: present.has(owner)
    },
    { to: [asker] }
  )
}

function handleOwnerCard(asker: string, owner: string): void {
  if (serverClock - (lastCardAt.get(asker) ?? -Infinity) < OWNER_CARD_COOLDOWN_SECONDS) return
  lastCardAt.set(asker, serverClock)

  // At their own door, the owner gets their notes again: the copy sent on arrival may never have reached them.
  if (asker.toLowerCase() === owner.toLowerCase()) sendNotes(asker)

  const lot = standingLots.get(owner)
  if (lot === undefined) {
    sendOwnerCard(asker, owner, undefined, null, '')
    return
  }
  const purse = purses.get(owner)
  if (purse !== undefined) {
    sendOwnerCard(asker, owner, lot, purse.owned, purse.equipped)
    return
  }
  loadPurse(owner)
    .then((stored) => sendOwnerCard(asker, owner, lot, stored?.owned ?? null, stored?.equipped ?? ''))
    // The card still has a name and a property to show.
    .catch(() => sendOwnerCard(asker, owner, lot, null, ''))
}

function handleLeaveNote(from: string, owner: string, text: string): void {
  // Only at a door that stands: a note to an address with no property would wait for nobody.
  if (!standingLots.has(owner)) {
    sendResult(from, 'leaveNote', false, 'nobody lives there')
    return
  }
  leaveNote(from, displayNameOf(from), owner, text)
    .then((refused) => {
      sendResult(from, 'leaveNote', refused === null, refused ?? 'note left')
      if (refused === null && present.has(owner)) sendNotes(owner)
    })
    .catch((error) => console.log(`[Server] note from ${from} to ${owner} failed: ${error}`))
}

// --- Player tiers ------------------------------------------------------------------------
//
// Each present player's best property, for the tag over their name. Same cadence as the lots:
// an upgrade shows on the tag within the second.

let tiersEntity = engine.RootEntity
let lastPublishedTiers = ''
let sinceLastTiersPublish = 0

function publishTiers(dt: number) {
  sinceLastTiersPublish += dt
  if (sinceLastTiersPublish < PRESENCE_CHECK_PERIOD_SECONDS) return
  sinceLastTiersPublish = 0

  const players: { address: string; tier: number }[] = []
  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined) continue
    players.push({ address, tier: housingTier((id) => purse.owned[id] ?? 0) })
  }
  players.sort((a, b) => (a.address < b.address ? -1 : 1))

  const encoded = JSON.stringify(players)
  if (encoded === lastPublishedTiers) return
  lastPublishedTiers = encoded
  PlayerTiers.getMutable(tiersEntity).players = players
}

// --- Held picks ---------------------------------------------------------------------------
//
// So everyone sees the pick in everyone else's hand. Same cadence as the yard: arrivals and
// purchases can wait a beat.

let heldPicksEntity = engine.RootEntity
let lastPublishedPicks = ''
let sinceLastPicksPublish = 0

function publishHeldPicks(dt: number) {
  sinceLastPicksPublish += dt
  if (sinceLastPicksPublish < PRESENCE_CHECK_PERIOD_SECONDS) return
  sinceLastPicksPublish = 0

  const picks: { address: string; pickId: string }[] = []
  for (const address of present) {
    const purse = purses.get(address)
    if (purse === undefined) continue
    const pick = activePick((id) => purse.owned[id] ?? 0, purse.equipped)
    if (pick === null) continue
    picks.push({ address, pickId: pick.id })
  }
  picks.sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0))

  const encoded = JSON.stringify(picks)
  if (encoded === lastPublishedPicks) return
  lastPublishedPicks = encoded
  HeldPicks.getMutable(heldPicksEntity).picks = picks
}

// The crowd everybody's HUD shows. Written only when it changes, like the other synced state.
let socialEntity = engine.RootEntity

function publishSocial() {
  const count = activeMiners()
  if (SocialMining.get(socialEntity).activeMiners !== count) SocialMining.getMutable(socialEntity).activeMiners = count
}

function advanceClock(dt: number) {
  serverClock += dt
}

// Rate limiting that nobody can see is rate limiting nobody can debug, so what was dropped
// gets said out loud — in one periodic line rather than one per drop.
function reportAbuse(dt: number) {
  sinceLastAbuseReport += dt
  if (sinceLastAbuseReport < ABUSE_REPORT_PERIOD_SECONDS) return
  sinceLastAbuseReport = 0
  if (droppedRocks.size === 0) return

  for (const [address, count] of droppedRocks) {
    console.log(`[Server] dropped ${count} too-fast rock(s) from ${address}`)
  }
  droppedRocks.clear()
}

function publishRate(dt: number) {
  // The crowd sets how deep the market is and how fast it heals.
  setMarketPlayers(present.size)
  tickMarket(dt)

  if (present.size !== lastPublishedPlayers) {
    lastPublishedPlayers = present.size
    OreMarket.getMutable(marketEntity).players = present.size
  }

  // Only on a real change, and only to two decimals: syncing an unchanged rate every frame
  // would be 30 writes a second of noise.
  const rate = Math.round(getRate() * 100) / 100
  if (rate === lastPublishedPrice) return
  lastPublishedPrice = rate
  marketDirty = true
  OreMarket.getMutable(marketEntity).price = rate
}

// The price is restored rather than reset so a restart does not quietly hand the town a
// fresh market. It also keeps balance playtests honest: a floored price stays floored.
function loadMarket(): void {
  if (marketLoaded || marketLoading || serverClock < marketRetryAt) return
  marketLoading = true
  loadMarketPrice()
    .then((stored) => {
      marketLoading = false
      marketLoaded = true
      if (stored === null) return
      restoreRate(stored)
      console.log(`[Server] rate restored at ${getSettledRate().toFixed(2)} ore per coin`)
    })
    .catch((error) => {
      marketLoading = false
      marketRetryAt = serverClock + LOAD_RETRY_SECONDS
      console.log(`[Server] market price restore failed, retrying in ${LOAD_RETRY_SECONDS}s: ${error}`)
    })
}

// --- Maintenance and stale clients ---
//
// A deploy does not move the players who are in the scene: their client keeps the old server's
// state (its rocks, say), so what they do afterwards is lost or never counted. Maintenance is
// the admin's way to get ready for one: everything is saved, then nothing more is written or
// accepted, and every player is asked to wait. Once the new server is up this one finds out it
// is outdated (generation.ts) and the waiting screen becomes the rejoin screen.

/** How often a running maintenance repeats its notice, for the players who arrive meanwhile. */
const MAINTENANCE_NOTICE_SECONDS = 30
/** How often maintenance saves what is still unsaved, until a pass finds nothing. */
const MAINTENANCE_DRAIN_PERIOD_SECONDS = 2
/** Writes stop once a drain pass finds nothing left to save, or after this long regardless. */
const MAINTENANCE_DRAIN_MAX_SECONDS = 20
/** A client is told to rejoin at most this often, however many stale messages it sends. */
const REJOIN_ASK_SECONDS = 30

let maintenance = false
/** Seconds draining so far, or -1 when not draining. */
let drainingFor = -1
let sinceLastDrain = 0
let sinceLastMaintenanceNotice = 0
const rejoinAskedAt = new Map<string, number>()

/** Whether actions are refused: maintenance is on, and nothing done now would be saved. */
function inMaintenance(): boolean {
  return maintenance
}

/**
 * Tells one client whether maintenance is on, on or off: a client that waited out maintenance on
 * another server and was moved here still shows its waiting screen until told otherwise.
 */
function sendMaintenanceState(address: string): void {
  // An outdated server has nothing to wait for: whoever reaches it is told to rejoin instead.
  const newest = getNewestEntity()
  if (newest !== null) {
    room.send('serverOutdated', { entity: newest }, { to: [address] })
    return
  }
  room.send('maintenance', { on: maintenance }, { to: [address] })
}

/** Tells one client its state belongs to another server, and logs why. Rate limited per address. */
function askToRejoin(address: string, reason: string): void {
  const last = rejoinAskedAt.get(address)
  if (last !== undefined && serverClock - last < REJOIN_ASK_SECONDS) return
  rejoinAskedAt.set(address, serverClock)
  console.log(`[Server] asked ${address} to rejoin: ${reason}`)
  room.send('rejoinNeeded', { reason }, { to: [address] })
}

function handleAdminMaintenance(address: string, on: boolean): void {
  if (!isAdmin(address)) {
    console.log(`[Server] maintenance ${on ? 'start' : 'end'} refused for ${address}: not an admin`)
    return
  }
  if (on === maintenance) {
    room.send('maintenance', { on }, { to: [address] })
    return
  }
  maintenance = on
  console.log(`[Server] maintenance ${on ? 'started' : 'ended'} by ${address}`)
  if (on) {
    drainingFor = 0
    sinceLastDrain = MAINTENANCE_DRAIN_PERIOD_SECONDS
  } else {
    drainingFor = -1
    setWritesPaused(false)
  }
  sinceLastMaintenanceNotice = 0
  room.send('maintenance', { on })
}

/** Starts saving everything unsaved, purses and town alike. True if there was anything. */
function saveEverythingNow(): boolean {
  let any = dirty.size > 0
  for (const address of [...dirty]) flushPurse(address)
  if (marketLoaded && marketDirty) {
    marketDirty = false
    saveMarketPrice(getSettledRate())
    any = true
  }
  if (lotsLoaded && lotsDirty) {
    saveLots()
    any = true
  }
  if (yardLoaded && yardDirty) {
    saveYard()
    any = true
  }
  if (saveJackpotNow()) any = true
  if (saveCasinoStatsNow()) any = true
  if (saveTitlesNow()) any = true
  if (saveCoinLedgerNow()) any = true
  if (saveRewardStockNow()) any = true
  if (saveWishesNow()) any = true
  return any
}

function runMaintenance(dt: number): void {
  if (!maintenance) return

  sinceLastMaintenanceNotice += dt
  if (sinceLastMaintenanceNotice >= MAINTENANCE_NOTICE_SECONDS) {
    sinceLastMaintenanceNotice = 0
    room.send('maintenance', { on: true })
  }

  if (drainingFor < 0) return
  drainingFor += dt
  sinceLastDrain += dt
  if (sinceLastDrain < MAINTENANCE_DRAIN_PERIOD_SECONDS) return
  sinceLastDrain = 0
  // A write that fails marks its data unsaved again, so a pass that saved anything is followed
  // by another: writes stop only after one that finds nothing left.
  const saved = saveEverythingNow()
  if (saved && drainingFor < MAINTENANCE_DRAIN_MAX_SECONDS) return
  drainingFor = -1
  setWritesPaused(true)
  console.log(`[Server] maintenance: ${saved ? 'gave up waiting for the last saves' : 'everything saved'}, writes stopped`)
}

export function setupEconomy(): void {
  loadMarket()
  loadLots()

  marketEntity = engine.addEntity()
  OreMarket.create(marketEntity, { price: getRate(), players: present.size })
  syncEntity(marketEntity, [OreMarket.componentId], MARKET_ENTITY_ENUM_ID)

  yardEntity = engine.addEntity()
  MuleYard.create(yardEntity, { mules: [], totalOwners: 0, totalMules: 0 })
  syncEntity(yardEntity, [MuleYard.componentId], MULE_YARD_ENTITY_ENUM_ID)

  lotsEntity = engine.addEntity()
  PropertyLots.create(lotsEntity, { lots: [] })
  syncEntity(lotsEntity, [PropertyLots.componentId], PROPERTY_LOTS_ENTITY_ENUM_ID)

  tiersEntity = engine.addEntity()
  PlayerTiers.create(tiersEntity, { players: [] })
  syncEntity(tiersEntity, [PlayerTiers.componentId], PLAYER_TIERS_ENTITY_ENUM_ID)

  heldPicksEntity = engine.addEntity()
  HeldPicks.create(heldPicksEntity, { picks: [] })
  syncEntity(heldPicksEntity, [HeldPicks.componentId], HELD_PICKS_ENTITY_ENUM_ID)

  socialEntity = engine.addEntity()
  SocialMining.create(socialEntity, { activeMiners: 0 })
  syncEntity(socialEntity, [SocialMining.componentId], SOCIAL_MINING_ENTITY_ENUM_ID)

  room.onMessage('hello', (_data, context) => {
    if (!context) return
    // purseOf starts the read if it has not happened yet; the load's own completion sends the
    // wallet in that case, so this only sends when there is already something true to send.
    if (purseOf(context.from) !== null) {
      sendWallet(context.from)
      sendRewardStatus(context.from)
      sendCompensation(context.from)
      // The arrival's copy may have gone out before this client was listening.
      sendMuleAway(context.from)
      muleAwayOre.delete(context.from)
      // Sent again at the next beat: the last copy may have gone out before this client listened.
      sentStats.delete(context.from)
    }
    // Whatever was left at their door while they were away.
    sendNotes(context.from)
    sendWishLikes(context.from)
    sendPrefs(context.from)
    sendMaintenanceState(context.from)
    sendCampaignHello(context.from)
  })

  room.onMessage('setLanguage', (data, context) => {
    if (!context || inMaintenance()) return
    setLanguagePref(context.from, data.language)
  })

  room.onMessage('setSoundPrefs', (data, context) => {
    if (!context || inMaintenance()) return
    setSoundPrefs(context.from, data.music, data.sfx, data.tracks)
  })

  room.onMessage('setNotifyPrefs', (data, context) => {
    if (!context || inMaintenance()) return
    setNotifyPrefs(context.from, data.off)
  })

  room.onMessage('clientBuild', (data, context) => {
    if (!context) return
    const from = context.from
    readSceneEntityId()
      .then((entity) => {
        // A leftover server does not chase a client that already runs the newest deploy: the
        // newest server has it, and the client ignores this server's outdated notice too.
        if (data.entity !== entity && data.entity !== getNewestEntity()) askToRejoin(from, `client runs deploy ${data.entity}, this server ${entity}`)
      })
      .catch(() => {})
  })

  room.onMessage('adminMaintenance', (data, context) => {
    if (!context) return
    handleAdminMaintenance(context.from, data.on)
  })

  room.onMessage('askOwnerCard', (data, context) => {
    if (!context) return
    handleOwnerCard(context.from, data.owner)
  })

  room.onMessage('leaveNote', (data, context) => {
    if (!context || inMaintenance()) return
    handleLeaveNote(context.from, data.owner, data.text)
  })

  room.onMessage('postWish', (data, context) => {
    if (!context || inMaintenance()) return
    const refused = postWish(context.from, displayNameOf(context.from), data.text)
    sendResult(context.from, 'postWish', refused === null, refused ?? 'wish hung')
  })

  room.onMessage('likeWish', (data, context) => {
    if (!context || inMaintenance()) return
    likeWish(context.from, data.slot, data.like)
  })

  room.onMessage('clearNotes', (_data, context) => {
    if (!context || inMaintenance()) return
    clearNotes(context.from)
  })

  room.onMessage('deleteNote', (data, context) => {
    if (!context || inMaintenance()) return
    deleteNote(context.from, data.at, data.from)
  })

  room.onMessage('claimPick', (_data, context) => {
    if (!context || inMaintenance()) return
    handleClaimPick(context.from)
  })

  room.onMessage('debugCoins', (data, context) => {
    if (!context) return
    handleDebugCoins(context.from, data.amount)
  })

  room.onMessage('debugOre', (data, context) => {
    if (!context) return
    handleDebugOre(context.from, data.amount)
  })

  room.onMessage('debugReset', (_data, context) => {
    if (!context) return
    handleDebugReset(context.from)
  })

  room.onMessage('rockDone', (data, context) => {
    if (!context || inMaintenance()) return
    handleRockDone(context.from, data.seq)
  })

  room.onMessage('swing', (data, context) => {
    if (!context) return
    lastSwing.set(context.from, { at: serverClock, seq: data.seq })
    // Only a standing shared rock makes a miner; a practice rock or a made-up seq does not.
    if (isRock(data.seq)) noteMining(context.from)
  })

  room.onMessage('sell', (data, context) => {
    if (!context || inMaintenance()) return
    handleSell(context.from, data.amount)
  })

  room.onMessage('buy', (data, context) => {
    if (!context || inMaintenance()) return
    handleBuy(context.from, data.itemId)
  })

  room.onMessage('seenNews', (data, context) => {
    if (!context) return
    handleSeenNews(context.from, data.id)
  })

  room.onMessage('sellHome', (data, context) => {
    if (!context || inMaintenance()) return
    handleSellHome(context.from, data.itemId)
  })

  room.onMessage('undoSellHome', (data, context) => {
    if (!context || inMaintenance()) return
    handleUndoSellHome(context.from, data.itemId)
  })

  room.onMessage('slotSpin', (data, context) => {
    if (!context || inMaintenance()) return
    handleSlotSpin(context.from, data.bet)
  })

  room.onMessage('equip', (data, context) => {
    if (!context || inMaintenance()) return
    handleEquip(context.from, data.itemId)
  })

  room.onMessage('claimReward', (data, context) => {
    if (!context || inMaintenance()) return
    handleClaimReward(context.from, data.id)
  })

  room.onMessage('claimCompensation', (data, context) => {
    if (!context || inMaintenance()) return
    handleClaimCompensation(context.from, data.id)
  })

  // A survey answered (not skipped) counts toward the rewards that ask for one.
  onResponseSaved((response) => {
    if (!response.answered || !REWARD_SURVEY_QUESTIONS.includes(response.questionId)) return
    const purse = purses.get(response.address)
    if (purse === undefined) return console.log(`[Server] survey answer from ${response.address} with no purse loaded, not counted for the rewards`)
    noteRewardStep(response.address, purse, 'surveyed')
  })

  // The clock goes first so everything scheduled after it reads the current frame's time.
  engine.addSystem(advanceClock, undefined, 'server:clock')
  engine.addSystem(publishRate, undefined, 'server:market-rate')
  engine.addSystem(reportAbuse, undefined, 'server:abuse-report')
  engine.addSystem(flushSaves, undefined, 'server:save')
  engine.addSystem(runMaintenance, undefined, 'server:maintenance')
  engine.addSystem(settlePresentMules, undefined, 'server:mule-settle')
  engine.addSystem(checkPresence, undefined, 'server:presence')
  engine.addSystem(publishYard, undefined, 'server:mule-yard')
  engine.addSystem(publishLots, undefined, 'server:property-lots')
  engine.addSystem(publishTiers, undefined, 'server:player-tiers')
  engine.addSystem(publishHeldPicks, undefined, 'server:held-picks')
  engine.addSystem(publishSocial, undefined, 'server:social-mining')
  engine.addSystem(reportRigOre, undefined, 'server:rig-ore-report')
  engine.addSystem(sendStats, undefined, 'server:my-stats')
  engine.addSystem(moveSpentRocks, undefined, 'server:rock-move')
  setupNotes()
  setupWishes()
  setupTitles()
  setupCoinLedger()
  setupRewardStock()
  setupCasino()
  setupCreditsCampaign()
  setupLoginCampaign()
}
