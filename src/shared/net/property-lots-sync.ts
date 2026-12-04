// Who has a property standing in town, and on which lot, as the one copy everybody sees.
//
// Each kind of property has its own area, a plane in the scene split into a grid of lots. The
// server hands the lots out (it has no scene, so it only deals in lot numbers); each client
// maps a lot onto the area, the same way the M.U.L.E. yard does.

import { engine, Schemas } from '@dcl/sdk/ecs'
import { AUTH_SERVER_PEER_ID } from '@dcl/sdk/network/message-bus-sync'

/** Pairs the server's lots entity with its client-side counterpart. */
export const PROPERTY_LOTS_ENTITY_ENUM_ID = 7

/** The housing tiers that stand in the world. The wagon has no lot. */
export type PropertyKind = 'cabin' | 'house' | 'ranch' | 'luxury-ranch'

type PropertyArea = {
  /**
   * The plane in the scene the lots are laid over. With `placeholderPrefix`, instead the parent
   * of one placeholder per lot, named `<prefix><n>`: lot 0 is the lowest n, and so on up. The
   * prefix without its trailing `_` and no number (the Creator Hub's first copy) counts as n = 1.
   */
  areaName: string
  placeholderPrefix?: string
  /**
   * A lot's width (X) and depth (Z) in metres, the street in front included: the model brings
   * its own half of the street, so lots sit edge to edge.
   */
  spacingX: number
  spacingZ: number
  /**
   * How many lots the server may hand out. Matches the area at the spacing above; a client
   * drops any lot its own grid has no room for.
   */
  maxLots: number
  /** The kind whose lots this one stands on too: a lot taken by either is taken for both. */
  sharesLotsOf?: PropertyKind
}

export const PROPERTY_AREAS: Record<PropertyKind, PropertyArea> = {
  // One placeholder per lot under Cabin_Places (Cabin_1 … Cabin_64); spacing unused.
  cabin: { areaName: 'Cabin_Places', placeholderPrefix: 'Cabin_', spacingX: 6, spacingZ: 8, maxLots: 64 },
  // One placeholder per lot under Houses_Places (House_1 … House_48); spacing unused.
  house: { areaName: 'Houses_Places', placeholderPrefix: 'House_', spacingX: 8, spacingZ: 10, maxLots: 48 },
  // One placeholder per lot under Ranches_Places (Ranch_1 … Ranch_48); spacing unused.
  ranch: { areaName: 'Ranches_Places', placeholderPrefix: 'Ranch_', spacingX: 16, spacingZ: 16, maxLots: 48 },
  // One placeholder per lot under Luxury_Ranches (LuxRanch_Placeholder, LuxRanch_Placeholder_2 … _14); spacing unused.
  'luxury-ranch': { areaName: 'Luxury_Ranches', placeholderPrefix: 'LuxRanch_Placeholder_', spacingX: 16, spacingZ: 16, maxLots: 14 }
}

export const PROPERTY_KINDS = Object.keys(PROPERTY_AREAS) as PropertyKind[]

/** The kind whose lots a property stands on: its own, unless it shares another's. */
export function lotsKindOf(kind: string): string {
  return PROPERTY_KINDS.find((k) => k === kind) === undefined ? kind : PROPERTY_AREAS[kind as PropertyKind].sharesLotsOf ?? kind
}

// One entry per standing property. `lot` counts across its area's grid row by row; `name` is
// the owner's display name as the server saw it.
export const PropertyLots = engine.defineComponent('claimbite:PropertyLots', {
  lots: Schemas.Array(
    Schemas.Map({
      kind: Schemas.String,
      lot: Schemas.Int,
      address: Schemas.String,
      name: Schemas.String
    })
  )
})

// Only the server hands out lots. Otherwise a client could build on someone else's.
PropertyLots.validateBeforeChange((value) => value.senderAddress === AUTH_SERVER_PEER_ID)
