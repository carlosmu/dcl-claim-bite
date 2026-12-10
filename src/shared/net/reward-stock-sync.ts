// The Tailor Shop's items that have run out, as the one copy everybody sees. The server counts
// what each dispenser has handed over (server/reward-stock.ts) and lists here the ones with none left.

import { engine, Schemas } from '@dcl/sdk/ecs'
import { AUTH_SERVER_PEER_ID } from '@dcl/sdk/network/message-bus-sync'

/** Pairs the server's stock entity with its client-side counterpart. */
export const REWARD_STOCK_ENTITY_ENUM_ID = 11

export const RewardStock = engine.defineComponent('claimbite:RewardStock', {
  /** The ids (shared/rewards.ts) of the items with none left to sell. */
  soldOut: Schemas.Array(Schemas.String)
})

// Only the server says what is sold out.
RewardStock.validateBeforeChange((value) => value.senderAddress === AUTH_SERVER_PEER_ID)

/**
 * How many of each stocked item are left to sell, on the same entity. A component of its own rather
 * than a field of RewardStock, so the one already synced keeps its layout.
 */
export const RewardStockLeft = engine.defineComponent('claimbite:RewardStockLeft', {
  items: Schemas.Array(Schemas.Map({ id: Schemas.String, left: Schemas.Int }))
})

RewardStockLeft.validateBeforeChange((value) => value.senderAddress === AUTH_SERVER_PEER_ID)

/** Whether the server has said this item has none left. */
export function isRewardOutOfStock(id: string): boolean {
  for (const [, stock] of engine.getEntitiesWith(RewardStock)) return stock.soldOut.includes(id)
  return false
}

/** How many of this item are left to sell, as the server last said. Undefined: not counted, or not told yet. */
export function rewardStockLeft(id: string): number | undefined {
  for (const [, stock] of engine.getEntitiesWith(RewardStockLeft)) return stock.items.find((item) => item.id === id)?.left
  return undefined
}
