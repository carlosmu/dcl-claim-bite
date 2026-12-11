import { ColliderLayer, engine, GltfContainer } from '@dcl/sdk/ecs'

import { focusPanel, registerPanel } from '../world/panel-focus'
import { createProximityZone, ProximityZone } from '../world/proximity-zone'
import { findRewardCampaign, isRewardRepeatable, rewardLimitReached, RewardStatus } from '../shared/rewards'
import { sendClaimReward } from '../net/economy-link'
import { getOwned } from '../shared/state/inventory'
import { ownedTier, ShopItemId } from '../shared/economy/catalogue'

// The Claim Office: where rewards are handed out, apart from anything that is sold. One card per
// campaign (shared/rewards.ts), shown in the Land Office's layout with the quest it takes to get
// it. Opens like the Land Office: walking up to the clerk, or clicking them.
//
// The quests' progress is the server's word (`rewardStatus`); this only mirrors it.

/** The clerk behind the counter in the Creator Hub scene: walking up to them or clicking them opens the office. */
const CLAIM_OFFICER_ENTITY_NAME = 'claim_officer'
export const CLAIM_OFFICE_RADIUS_METERS = 4

let zone: ProximityZone | null = null
let closed = false
/** Opened from the HUD's Rewards button: shown wherever the player is, until closed. */
let openedFromButton = false

/** Where the player stands with each campaign, by its id. Empty until the server says. */
let statuses = new Map<string, RewardStatus>()
/**
 * After an item is bought it is not sold again for this long, seconds. The Rewards service takes a
 * while to put it in the backpack, and a player who does not see it yet could think the purchase
 * failed and buy it again.
 */
export const REBUY_WAIT_SECONDS = 120
/** When each campaign was last handed over to this player (Date.now()), for REBUY_WAIT_SECONDS. */
const handedOverAt = new Map<string, number>()

/** The last refusal of a claim and the campaign it was for, shown under its button until the next try. */
let claimError = ''
let claimErrorFor = ''

export function isClaimOfficePanelOpen(): boolean {
  return openedFromButton || (zone !== null && zone.isPlayerInside() && !closed)
}

export function closeClaimOfficePanel(): void {
  openedFromButton = false
  closed = true
  zone?.release()
}

/** The HUD's Rewards button: the same panel as the office, from anywhere. Closes it if open. */
export function toggleClaimOfficeFromButton(): void {
  if (isClaimOfficePanelOpen()) {
    closeClaimOfficePanel()
    return
  }
  openedFromButton = true
  closed = false
  claimError = ''
  focusPanel('claim-office')
}

/** Where the player stands with a campaign: nothing done until the server says otherwise. */
export function getRewardStatus(campaignId: string): RewardStatus {
  return statuses.get(campaignId) ?? { id: campaignId, done: [], claimed: false, count: 0, claiming: false }
}

export function getRewardClaimError(campaignId: string): string {
  return claimErrorFor === campaignId ? claimError : ''
}

/** Seconds left before the item just handed over can be had again; 0 when it can. */
export function rebuyWaitLeft(campaignId: string): number {
  const at = handedOverAt.get(campaignId)
  if (at === undefined) return 0
  return Math.max(0, Math.ceil(REBUY_WAIT_SECONDS - (Date.now() - at) / 1000))
}

/** The best home this player owns, for limits that depend on it (copiesByHome). Null: none. */
export function playerHome(): ShopItemId | null {
  return ownedTier('housing', getOwned)?.id ?? null
}

/** Every step of the campaign's quest is done and it has not been claimed yet (or it can be had again). */
export function canClaimReward(campaignId: string): boolean {
  const campaign = findRewardCampaign(campaignId)
  if (campaign === null) return false
  const status = getRewardStatus(campaignId)
  if (rewardLimitReached(campaign, status.count, playerHome())) return false
  if (rebuyWaitLeft(campaignId) > 0) return false
  return (!status.claimed || isRewardRepeatable(campaign)) && !status.claiming && campaign.steps.every((step) => status.done.includes(step))
}

export function claimReward(campaignId: string): void {
  if (!canClaimReward(campaignId)) return
  claimError = ''
  claimErrorFor = campaignId
  sendClaimReward(campaignId)
}

/** Fed every `rewardStatus` from the economy link. */
export function applyRewardStatus(next: RewardStatus[]): void {
  // A copy more than before is one just handed over. The first status after joining only sets
  // where things stand: there is nothing before it to compare with.
  for (const status of next) {
    const before = statuses.get(status.id)
    if (before !== undefined && status.count > before.count) handedOverAt.set(status.id, Date.now())
  }
  statuses = new Map(next.map((status) => [status.id, status]))
}

/** Fed the `claimReward` action results: the answer to the last claim sent. */
export function onRewardClaimResult(ok: boolean, detail: string): void {
  claimError = ok ? '' : detail
  if (ok && claimErrorFor !== '') handedOverAt.set(claimErrorFor, Date.now())
}

export function setupClaimOffice(): void {
  const officer = engine.getEntityOrNullByName(CLAIM_OFFICER_ENTITY_NAME)
  // Their visible meshes take the pointer too: the model may have no invisible collider to click.
  const model = officer === null ? null : GltfContainer.getMutableOrNull(officer)
  if (model !== null) model.visibleMeshesCollisionMask = (model.visibleMeshesCollisionMask ?? 0) | ColliderLayer.CL_POINTER

  const open = () => {
    closed = false
    claimError = ''
    focusPanel('claim-office')
  }
  zone = createProximityZone({
    entityName: CLAIM_OFFICER_ENTITY_NAME,
    radiusMeters: CLAIM_OFFICE_RADIUS_METERS,
    click: officer !== null ? { entity: officer, hoverText: 'hover.claimOffice' } : undefined,
    onEnter: open,
    onClick: () => {
      if (closed) open()
    }
  })
  registerPanel('claim-office', closeClaimOfficePanel)
}
