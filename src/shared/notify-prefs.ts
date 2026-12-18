// The kinds of notice the Notifications screen lets a player turn off, as the server keeps them
// (server/prefs.ts). Shared so the server can tell a saved preference from junk.
//
// The turned-off kinds are kept as a bitmask: bit i set means NOTIFY_KINDS[i] is not shown. The
// first goals (talk to the mayor, mine, sell) and the news of a new feature are not on the list:
// they are always shown.

export type NotifyKind = 'price' | 'social' | 'upgrades' | 'pick' | 'storage' | 'mule' | 'notes' | 'campaigns' | 'casino' | 'tailor'

/** In the order the settings list them. Append only: a kind's place is its bit in saved masks. */
export const NOTIFY_KINDS: readonly NotifyKind[] = ['price', 'social', 'upgrades', 'pick', 'storage', 'mule', 'notes', 'campaigns', 'casino', 'tailor']

/** Which kind each of the tracker's entries (ui/objective.ts, by id) belongs to. */
export const NOTIFY_KIND_OF: Readonly<Record<string, NotifyKind>> = {
  price: 'price',
  social: 'social',
  'upgrade-pick': 'upgrades',
  'upgrade-mule': 'upgrades',
  'pick-broken': 'pick',
  'pick-low': 'pick',
  'storage-full': 'storage',
  'mule-away': 'mule',
  'mule-stopped': 'mule',
  'fuel-low': 'mule',
  note: 'notes',
  credits: 'campaigns',
  'claim-rewards': 'campaigns',
  casino: 'casino',
  tailor: 'tailor'
}

export function notifyBit(kind: NotifyKind): number {
  return 1 << NOTIFY_KINDS.indexOf(kind)
}

/** For a player who never changed them: everything on but the ore price, which moves all the time. */
export const DEFAULT_NOTIFY_OFF = notifyBit('price')

export function isNotifyMask(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < 1 << NOTIFY_KINDS.length
}
