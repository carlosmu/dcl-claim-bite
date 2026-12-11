// The wishes hung on the Christmas tree, one synced entity per card so no single update grows past
// the transport's size limit. The server decides all of it (server/wishes.ts); clients only draw it.

import { engine, Schemas } from '@dcl/sdk/ecs'
import { AUTH_SERVER_PEER_ID } from '@dcl/sdk/network/message-bus-sync'

/** Card entities are paired with their client-side counterparts as this plus the card's slot. */
export const WISH_CARD_ENTITY_ENUM_BASE = 100

export const WishCard = engine.defineComponent('claimbite:WishCard', {
  /** Where on the tree (an index into WISH_SLOTS). */
  slot: Schemas.Int,
  /** Whose wish it is, lower case. */
  address: Schemas.String,
  /** Their display name when they last wrote it. */
  name: Schemas.String,
  text: Schemas.String,
  /** An index into WISH_COLORS. */
  color: Schemas.Int,
  /** How many wallets liked it. Who they are stays on the server; each player is told their own (`wishLikes`). */
  likes: Schemas.Int
})

// Only the server hangs wishes. Otherwise a client could write on someone else's card.
WishCard.validateBeforeChange((value) => value.senderAddress === AUTH_SERVER_PEER_ID)
