// The client's end of the economy: asks, then believes what it is told.
//
// Nothing here changes a balance on its own. A swing, a sale and a purchase are all requests
// sent to the server, and the numbers on screen move when the `wallet` message comes back.
// That round trip is the whole point — it is what makes the HUD show a balance that cannot
// be edited by the player holding it.

import { engine } from '@dcl/sdk/ecs'
import { getPlayer } from '@dcl/sdk/players'
import { triggerEmote } from '~system/RestrictedActions'
import { isStateSyncronized } from '@dcl/sdk/network'

import { room } from '../shared/net/protocol'
import { OreMarket } from '../shared/net/market-sync'
import { showSocialBonus } from '../ui/ore-popup'
import { showPickBroken } from '../ui/pick-broken-popup'
import { findItem, ShopItemId } from '../shared/economy/catalogue'
import { itemName, t } from '../i18n'
import { applyServerWallet } from '../shared/state/wallet'
import { applyServerDurability, applyServerEquipped, applyServerOwned } from '../shared/state/inventory'
import { RATE_BASE } from '../shared/economy/constants'
import { quoteSaleAt } from '../shared/state/market'
import { playSfx } from '../world/sfx'
import { equipPick, unequipPick } from '../player/held-pick'
import { onMayorPickGiven } from '../mayor/mayor'
import { onNoteResult } from '../land-office/owner-card'
import { onWishLikes, onWishResult } from '../world/wish-tree'
import { onSlotRefused, onSlotResult } from '../casino/casino'
import { notePurchaseCount } from '../playtest'
import { applyRewardStatus, onRewardClaimResult } from '../claim-office/claim-office'
import { applyCompensation, onCompensationRefused } from '../ui/compensation'
import { noteMaintenance, noteRejoinNeeded, noteServerOutdated } from '../ui/server-outdated'
import { readSceneEntityId } from '../shared/scene-entity'

const BANK_SOUND_CLIP = 'assets/sounds/bank.mp3'
const BUY_SOUND_CLIP = 'assets/sounds/buy.mp3'
const SOUND_VOLUME = 0.8

// Falls back to the base price only until the first sync lands, so the panel never has to
// render an empty slot.
let price = RATE_BASE
let marketPlayers = 0

// The rates this session has seen, oldest first, for the bank's chart. A new entry lands
// only when the rate moves by the smallest step the panel shows, so the slow recovery
// does not fill it with near-duplicates.
const RATE_HISTORY_LENGTH = 30
const RATE_HISTORY_STEP = 0.1
const rateHistory: number[] = []

/** How often the client re-announces itself while it still has no purse. */
const HELLO_RETRY_SECONDS = 1

let capacity = 0
let hitsPerRock = 0
let muleCount = 0
let muleFuelHours = 0
let walletReceived = false
/** Whose purse the last wallet was: if the player's identity changes, it no longer counts. */
let walletAddress = ''
/** Whether the last wallet was a first visit's, and which server sent it (generation id). */
let walletFresh = false
/** The news already told to this player, as the server keeps it plus what this client just marked. */
const seenNews = new Set<string>()
/** The last home sold to the bank that can still be undone, as the server last said. */
let undoableSale: { item: ShopItemId; coins: number } | null = null
let walletServer = ''
/** Wallets received this visit, for the title card's status line. */
let walletCount = 0
/** Wallets dropped because they were not this player's. */
let ignoredWallets = 0
/** The last few wallets received, as `server:coins` (`+p` with a pick), for the title card. */
let walletTrail: string[] = []
const WALLET_TRAIL_LENGTH = 4
/**
 * When this client last told the server which deploy it runs (clientBuild in protocol.ts). Told
 * again every so often, not once: after a deploy the client can be moved to the new server, which
 * has never heard it, and that is exactly when the answer matters.
 */
let buildSentAt = -Infinity
const BUILD_RESEND_MS = 20 * 1000
/** The id of the last pick that broke, and how many have broken this visit (so a repeat is news). */
let brokenPick = ''
let brokenPickCount = 0
let sinceLastHello = HELLO_RETRY_SECONDS
/** Ore the rigs dug while the player was away, and how many times that news has arrived. */
let muleAwayOre = 0
let muleAwayCount = 0
/** The purse as the server last sent it, and the coins of it the HUD is not to show yet. */
let serverOre = 0
let serverCoins = 0
let heldBackCoins = 0

/**
 * Keeps a slot win off the HUD while the reels are still turning, so the balance does not give
 * away how the spin ends. Only the display waits: the server has already paid it.
 */
export function holdBackCoins(coins: number): void {
  heldBackCoins = coins
}

/** The reels stopped: the HUD can show the whole purse. */
export function releaseHeldCoins(): void {
  heldBackCoins = 0
  applyServerWallet(serverOre, serverCoins)
}

/** The town's rate as the server last published it, in ore per coin. */
/** The last pick that broke this visit, with a count that goes up each time one does. */
/** This player's figures for the Town Board's MY STATS page, as the server last sent them. */
export type MyStats = { handOre: number; rigOre: number; seconds: number; rocks: number; streak: number }

let myStats: MyStats | null = null

/** Null until the server has sent them. */
export function getMyStats(): MyStats | null {
  return myStats
}

export function getBrokenPick(): { id: string; count: number } {
  return { id: brokenPick, count: brokenPickCount }
}

export function getSyncedRate(): number {
  return price
}

/** Players in the scene, as the server's market counts them. */
export function getMarketPlayers(): number {
  return marketPlayers
}

/** The rates seen this session, oldest first, each rounded to the panel's 0.1 step. */
export function getRateHistory(): readonly number[] {
  return rateHistory
}

/** How much ore the bag holds, as the server computed it from what the player owns. */
export function getCarryCapacity(): number {
  return capacity
}

/** Hits a rock takes with the player's pick in use. Zero means they own none. */
export function getHitsPerRock(): number {
  return hitsPerRock
}

/** How many rigs the player owns. They dig straight into storage. */
export function getMuleCount(): number {
  return muleCount
}

/** Hours the rigs keep running on their fuel. Zero means they have stopped. */
export function getMuleFuelHours(): number {
  return muleFuelHours
}

/** What the rigs dug while the player was away, with a count that goes up each time new news lands. */
export function getMuleAway(): { ore: number; count: number } {
  return { ore: muleAwayOre, count: muleAwayCount }
}

/** How many wallets arrived this visit, and the coins in the last: for the title card's status line. */
export function getWalletDebug(): { count: number; coins: number; ignored: number; server: string; fresh: boolean; address: string; trail: string } {
  return { count: walletCount, coins: serverCoins, ignored: ignoredWallets, server: walletServer, fresh: walletFresh, address: walletAddress, trail: walletTrail.join(' ') }
}

/** Whether the purse that arrived has nothing in it: no coins, no ore, no pick, no rigs. */
export function isWalletEmpty(): boolean {
  return walletReceived && serverCoins === 0 && serverOre === 0 && hitsPerRock <= 0 && muleCount === 0
}

/** Whether the server said this purse is a first visit's (nothing in storage). */
export function isWalletFresh(): boolean {
  return walletFresh
}

/** Whether this news was already told to the player. False until their purse arrives. */
export function hasSeenNews(id: string): boolean {
  return seenNews.has(id)
}

/** Marks news as told, here at once and on the server so it is not told again next visit. */
export function sendSeenNews(id: string): void {
  if (seenNews.has(id) || !isStateSyncronized()) return
  seenNews.add(id)
  room.send('seenNews', { id })
}

/** Whether the server has sent this player's purse yet. Until then every figure above is a placeholder. */
export function hasWallet(): boolean {
  return walletReceived
}

/** What selling `amount` would pay at the synced price — for display only. */
export function quoteSaleForDisplay(amount: number): number {
  return quoteSaleAt(price, amount)
}

export function sendRockDone(seq: number): void {
  if (!isStateSyncronized()) return
  room.send('rockDone', { seq })
}

export function sendSwing(seq: number): void {
  if (!isStateSyncronized()) return
  room.send('swing', { seq })
}

export function sendSell(amount: number): void {
  if (!isStateSyncronized()) return
  room.send('sell', { amount })
}

export function sendBuy(itemId: string): void {
  if (!isStateSyncronized()) return
  room.send('buy', { itemId })
}

/** Asks the bank to buy back this home, the one the player lives in. */
export function sendSellHome(itemId: string): void {
  if (!isStateSyncronized()) return
  room.send('sellHome', { itemId })
}

/** The last home sold to the bank, if the server still lets it be undone. Coins may still be short. */
export function getUndoableSale(): { item: ShopItemId; coins: number } | null {
  return undoableSale
}

/** Asks to undo the last sale: pay the bank back and get the home again. */
export function sendUndoSellHome(itemId: string): void {
  if (!isStateSyncronized()) return
  room.send('undoSellHome', { itemId })
}

/** Asks to spin the slot machine for this bet. */
export function sendSlotSpin(bet: number): void {
  if (!isStateSyncronized()) return
  room.send('slotSpin', { bet })
}

/** Asks to use a pick the player already owns. */
export function sendEquip(itemId: string): void {
  if (!isStateSyncronized()) return
  room.send('equip', { itemId })
}

/** Asks for a Claim Office reward, by its campaign id. The server checks the quest and asks the Rewards service. */
export function sendClaimReward(campaignId: string): void {
  if (!isStateSyncronized()) return
  room.send('claimReward', { id: campaignId })
}

/** Asks the server to credit a compensation it offered, by its id. */
/** ADMIN: starts or ends maintenance before a deploy. The server refuses anyone not in shared/admins.ts. */
export function sendAdminMaintenance(on: boolean): void {
  if (!isStateSyncronized()) return
  room.send('adminMaintenance', { on })
}

export function sendClaimCompensation(id: string): void {
  if (!isStateSyncronized()) return
  room.send('claimCompensation', { id })
}

/** Asks the mayor's free pick. The server only grants it to a player with none. */
export function sendClaimPick(): void {
  if (!isStateSyncronized()) return
  room.send('claimPick', { ready: true })
}

/** DEBUG: asks the server for free coins. */
export function sendDebugCoins(amount: number): void {
  if (!isStateSyncronized()) return
  room.send('debugCoins', { amount })
}

/** DEBUG: asks the server for free ore. */
export function sendDebugOre(amount: number): void {
  if (!isStateSyncronized()) return
  room.send('debugOre', { amount })
}

/** DEBUG: asks the server to wipe this player's progress. */
export function sendDebugReset(): void {
  if (!isStateSyncronized()) return
  room.send('debugReset', { ready: true })
}

/**
 * Asks the server for this player's purse, and keeps asking until one arrives.
 *
 * Retrying is what makes this reliable rather than another guess: the first ask can be too
 * early, the answer can be lost, or the server can have restarted underneath a client that
 * never disconnected. All three look the same from here — no wallet yet — and all three are
 * fixed by asking again a second later. It stops the moment a wallet lands.
 */
function announce(dt: number) {
  // The explorer can present the player under one address and switch to their real one a few
  // seconds later: a wallet for the first is not theirs, so it is asked for again.
  if (walletReceived && (getPlayer()?.userId ?? '').toLowerCase() !== walletAddress) {
    walletReceived = false
    sinceLastHello = HELLO_RETRY_SECONDS
  }
  if (walletReceived || !isStateSyncronized()) return

  sinceLastHello += dt
  if (sinceLastHello < HELLO_RETRY_SECONDS) return
  sinceLastHello = 0
  room.send('hello', { ready: true })
}

function readPrice() {
  for (const [, market] of engine.getEntitiesWith(OreMarket)) {
    price = market.price
    marketPlayers = market.players
    recordRate(price)
    return
  }
}

function recordRate(rate: number): void {
  const rounded = Math.round(rate / RATE_HISTORY_STEP) * RATE_HISTORY_STEP
  const last = rateHistory[rateHistory.length - 1]
  if (last !== undefined && Math.abs(rounded - last) < RATE_HISTORY_STEP / 2) return
  rateHistory.push(rounded)
  if (rateHistory.length > RATE_HISTORY_LENGTH) rateHistory.shift()
}

export function setupEconomyLink(): void {
  room.onMessage('wallet', (data) => {
    // Every wallet that arrives, kept or not, by the server that sent it: every server still
    // running in the room speaks as the same peer, so this is how a stray one shows itself.
    walletTrail = [...walletTrail, `${data.server.slice(0, 8)}:${data.coins}c${data.hitsPerRock > 0 ? '+p' : ''}`].slice(-WALLET_TRAIL_LENGTH)
    // Only this player's own purse: anything else would be shown as theirs (see protocol.ts).
    const me = (getPlayer()?.userId ?? '').toLowerCase()
    if (me === '' || data.address !== me) {
      ignoredWallets += 1
      return
    }
    walletReceived = true
    walletAddress = me
    walletFresh = data.fresh
    for (const id of data.news.split(',')) if (id !== '') seenNews.add(id)
    const [saleItem, saleCoins] = data.lastSale.split(':')
    const soldItem = saleItem !== undefined && saleItem !== '' ? findItem(saleItem as ShopItemId) : null
    undoableSale = soldItem !== null && Number(saleCoins) > 0 ? { item: soldItem.id, coins: Number(saleCoins) } : null
    walletServer = data.server
    walletCount += 1
    capacity = data.capacity
    hitsPerRock = data.hitsPerRock
    muleCount = data.mules
    muleFuelHours = data.muleFuelHours
    serverOre = data.ore
    serverCoins = data.coins
    applyServerWallet(data.ore, data.coins - heldBackCoins)
    applyServerOwned(data.owned)
    applyServerDurability(data.pickDurability)
    applyServerEquipped(data.equipped)

    // Gear follows what is OWNED, not the moment of purchase. After a reload the purchase is
    // history but the pick is still theirs, so it has to be put back in their hand here —
    // this is the only message that runs on arrival. equipPick() is idempotent, and swaps the
    // model when another pick is bought or chosen in the inventory.
    if (data.equipped !== '') equipPick(data.equipped)
    // No pick left at all (a debug reset): nothing in the hand either.
    else if (data.hitsPerRock <= 0) unequipPick()

    console.log(
      `[economy] wallet from server: ${data.ore}/${data.capacity} ore, ${data.coins} coins, ` +
        `${data.hitsPerRock} hits per rock, owned "${data.owned}"`
    )

    // Once the server is answering: tells it which deploy this client runs, so a client left on
    // an old one is asked to rejoin. Last, and guarded: a throw here used to cut the handler short
    // before the coins and the pick were applied, leaving a player with saved progress at 0.
    if (Date.now() - buildSentAt >= BUILD_RESEND_MS) {
      buildSentAt = Date.now()
      try {
        readSceneEntityId()
          .then((entity) => {
            room.send('clientBuild', { entity })
            console.log(`[economy] told the server this client runs ${entity}`)
          })
          .catch((error) => {
            buildSentAt = -Infinity
            console.log(`[economy] could not read this deploy's id: ${error}`)
          })
      } catch (error) {
        buildSentAt = -Infinity
        console.log(`[economy] could not send clientBuild: ${error}`)
      }
    }
  })

  room.onMessage('slotResult', (data) => {
    onSlotResult({ reels: [...data.reels], bet: data.bet, win: data.win, jackpot: data.jackpot })
  })

  // Paces the feedback asks; only a purchase that went through is counted.
  room.onMessage('purchaseCount', (data) => notePurchaseCount(data.count))

  room.onMessage('compensation', (data) => applyCompensation({ id: data.id, coins: data.coins, date: data.date, kind: data.kind === 'casino' || data.kind === 'homeSale' ? data.kind : 'bank', claimed: data.claimed }))

  room.onMessage('serverOutdated', (data) => noteServerOutdated(data.entity))
  room.onMessage('rejoinNeeded', () => noteRejoinNeeded())
  room.onMessage('maintenance', (data) => noteMaintenance(data.on))

  room.onMessage('rewardStatus', (data) => applyRewardStatus(data.rewards.map((reward) => ({ ...reward, done: [...reward.done] }))))

  // The server may send the same arrival twice (on arrival and on hello): the same figure is
  // the same news, so it is not shown again.
  room.onMessage('myStats', (data) => {
    // Only this player's own, like the wallet.
    const me = (getPlayer()?.userId ?? '').toLowerCase()
    if (me === '' || data.address !== me) return
    myStats = { handOre: data.handOre, rigOre: data.rigOre, seconds: data.seconds, rocks: data.rocks, streak: data.streak }
  })

  room.onMessage('muleAway', (data) => {
    if (data.ore === muleAwayOre) return
    muleAwayOre = data.ore
    muleAwayCount += 1
  })

  // The payout's Social Bonus part, added under the "+10 Ore" that went up when the bar filled.
  room.onMessage('rockPaid', (data) => {
    if (data.bonus > 0) showSocialBonus(data.bonus)
  })

  // The feedback for an action fires here rather than at the button, because only now is it
  // known whether it actually happened. A refused purchase makes no sound.
  /** The mayor's pick in hand: a fist pump. Needs ALLOW_TO_TRIGGER_AVATAR_EMOTE, as mining does. */
  function celebratePick(): void {
    try {
      triggerEmote({ predefinedEmote: 'fistpump' }).catch((error) => {
        console.error(`[player] could not play the fist pump: ${error}`)
      })
    } catch (error) {
      console.error(`[player] could not play the fist pump: ${error}`)
    }
  }

  /**
   * A pick just broke: the avatar cries, so the break reads on the avatar and not only in the UI.
   * It breaks on the hit that finishes a rock, so the swing has already stopped by now.
   */
  function mournPick(): void {
    try {
      triggerEmote({ predefinedEmote: 'cry' }).catch((error) => {
        console.error(`[player] could not play the cry: ${error}`)
      })
    } catch (error) {
      console.error(`[player] could not play the cry: ${error}`)
    }
  }

  room.onMessage('wishLikes', (data) => onWishLikes([...data.slots]))

  room.onMessage('actionResult', (data) => {
    // Refused or not, the card says what became of the note.
    if (data.action === 'leaveNote') onNoteResult(data.ok, data.detail)
    if (data.action === 'postWish') onWishResult(data.ok, data.detail)
    if (data.action === 'slotSpin' && !data.ok) onSlotRefused(data.detail)
    if (data.action === 'claimReward') onRewardClaimResult(data.ok, data.detail)
    if (data.action === 'claimCompensation') {
      if (data.ok) playSfx(BANK_SOUND_CLIP, SOUND_VOLUME)
      else onCompensationRefused()
    }
    if (!data.ok) {
      console.log(`[economy] ${data.action} refused: ${data.detail}`)
      return
    }

    if (data.action === 'sell' || data.action === 'sellHome') playSfx(BANK_SOUND_CLIP, SOUND_VOLUME)
    if (data.action === 'buy' || data.action === 'claimPick' || data.action === 'equip' || data.action === 'undoSellHome') playSfx(BUY_SOUND_CLIP, SOUND_VOLUME)
    if (data.action === 'claimPick') {
      celebratePick()
      onMayorPickGiven()
    }
    if (data.action === 'pickBroken') {
      brokenPick = data.detail
      brokenPickCount += 1
      showPickBroken(itemName(findItem(data.detail as ShopItemId), t('obj.yourPick')))
      mournPick()
    }
    console.log(`[economy] ${data.action}: ${data.detail}`)
  })

  engine.addSystem(readPrice, undefined, 'client:market-price')
  engine.addSystem(announce, undefined, 'client:announce')
}
