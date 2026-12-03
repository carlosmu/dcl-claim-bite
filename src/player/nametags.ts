import { AvatarNametag, engine, Entity, PlayerIdentityData } from '@dcl/sdk/ecs'
import { Color3 } from '@dcl/sdk/math'

import { PlayerTiers } from '../shared/net/tiers-sync'
import { getLanguage, StringKey, t } from '../i18n'

// Every avatar's tag shows its tier: the best property its player owns. The tiers come from the
// server (PlayerTiers); plates are drawn client-side only, so every client tags the avatars
// around it itself, and retags one when its owner upgrades.

type TierStyle = { title: StringKey; background: Color3; text: Color3; stars: number; border: Color3 }

const hex = (value: string) => Color3.fromHexString(value)

// Numbered as housingTier counts them.
// Nothing sold gives tier 5 yet: its plate is ready for when something does.
const TIERS: Record<number, TierStyle> = {
  0: { title: 'tier.drifter', background: hex('#FFFFFF'), text: hex('#000000'), stars: 0, border: hex('#9A9A9A') },
  1: { title: 'tier.cabinOwner', background: hex('#E8D5B0'), text: hex('#594023'), stars: 1, border: hex('#A67C45') },
  2: { title: 'tier.homeowner', background: hex('#B87938'), text: hex('#FFFFFF'), stars: 2, border: hex('#5E3410') },
  3: { title: 'tier.ranchOwner', background: hex('#8B3A1E'), text: hex('#FFFFFF'), stars: 3, border: hex('#F0B060') },
  4: { title: 'tier.luxuryRanchOwner', background: hex('#59401C'), text: hex('#F5D078'), stars: 4, border: hex('#C9962E') },
  5: { title: 'tier.goldenRanchOwner', background: hex('#FFD700'), text: hex('#382000'), stars: 5, border: hex('#96600A') }
}

/** The stars on a line of their own above the title. AvatarNametag has no alignment option. */
function tierLabel(style: TierStyle): string {
  const title = t(style.title)
  return style.stars > 0 ? `${'★'.repeat(style.stars)}\n${title}` : title
}

// Staff wear a fixed plate that replaces their tier, whatever they own. The label is the same in
// every language. Addresses are lowercase.
type StaffStyle = { label: string; labelColor: Color3; background: Color3; border: Color3 }

const STAFF_PLATE: StaffStyle = {
  label: "★ Sheriff's Deputy",
  labelColor: Color3.create(1, 0.82, 0.3),
  background: Color3.create(0.35, 0.2, 0.08),
  border: Color3.create(1, 0.82, 0.3)
}

const STAFF: Record<string, StaffStyle> = {
  '0x4b538e1e044922aec2f428ec7e17a99f44205ff9': STAFF_PLATE,
  '0xe339ebc7ec708bf42eed1b54a4df852312db2c5b': STAFF_PLATE,
  '0xc723cf4771b5373e4a2f5cfd1d773a61c9d6e18d': STAFF_PLATE
}

/** Debug: the local player wears their tier's plate instead of the staff one (DEBUG_HIDE_DEPUTY). */
let ownStaffHidden = false

export function isOwnStaffPlateHidden(): boolean {
  return ownStaffHidden
}

export function toggleOwnStaffPlate(): void {
  ownStaffHidden = !ownStaffHidden
}

/** The tier (and language) each avatar was last tagged with, so a plate is only rewritten when either changes. */
const tagged = new Map<Entity, string>()

function tagPlayers(): void {
  const tiers = new Map<string, number>()
  for (const [, players] of engine.getEntitiesWith(PlayerTiers)) {
    for (const player of players.players) tiers.set(player.address.toLowerCase(), player.tier)
  }

  for (const [entity, identity] of engine.getEntitiesWith(PlayerIdentityData)) {
    const staffHidden = ownStaffHidden && entity === engine.PlayerEntity
    const staff = staffHidden ? undefined : STAFF[identity.address.toLowerCase()]
    if (staff !== undefined) {
      if (tagged.get(entity) === staff.label) continue
      tagged.set(entity, staff.label)
      AvatarNametag.createOrReplace(entity, {
        label: staff.label,
        labelColor: staff.labelColor,
        backgroundColor: staff.background,
        borderColor: staff.border
      })
      continue
    }

    // Until the server has read their purse there is nothing true to show.
    const tier = tiers.get(identity.address.toLowerCase())
    const style = tier !== undefined ? TIERS[tier] : undefined
    const tag = `${tier}|${getLanguage()}`
    if (tier === undefined || style === undefined || tagged.get(entity) === tag) continue
    tagged.set(entity, tag)
    AvatarNametag.createOrReplace(entity, {
      label: tierLabel(style),
      labelColor: style.text,
      backgroundColor: style.background,
      borderColor: style.border
    })
  }

  // Avatars that left: their entity may come back for someone else.
  for (const entity of tagged.keys()) {
    if (PlayerIdentityData.getOrNull(entity) === null) tagged.delete(entity)
  }
}

export function setupNametags() {
  engine.addSystem(tagPlayers, undefined, 'client:nametags')
}
