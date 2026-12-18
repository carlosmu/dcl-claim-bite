import { engine, Entity, InputModifier, MainCamera, Transform, VirtualCamera } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'

import { t } from '../i18n'

// The shot that goes with the fireworks (rock-fireworks.ts): the camera swings part of a circle
// around the broken rock, always on the fireworks. Only for the player who broke the rock. They
// are held still while it lasts, and the mining waits for it (rocks.ts).

// --- Dials -------------------------------------------------------------------------------
// From the rock, flat, to the camera.
const CAMERA_DISTANCE = 15
// Above the rock's spot. High enough for the whole circle to clear the walls and towers around
// the mining area and the bank's roof by 2 m or more, from any rock; at 9 it skims the bank, and
// lower it goes through the walls.
const CAMERA_HEIGHT = 11
// What the camera looks at, above the rock's spot: the middle of the fireworks.
const TARGET_HEIGHT = 9
// How far around the rock it goes.
const TURN_DEGREES = 90
// The blend from the player's camera into the shot. The way back is the explorer's own.
const BLEND_IN_SECONDS = 1
const FOV_DEGREES = 60
// The greeting over the shot (ui/fireworks-message.tsx): when it starts to show, once the rock's
// own popup is gone, and how long it takes to fade in, and out as the shot ends.
const MESSAGE_DELAY_SECONDS = 1.8
const MESSAGE_FADE_SECONDS = 0.5
// -----------------------------------------------------------------------------------------

/** The card over a shot: two lines, as functions so they follow the language. */
export type FireworksCard = { title: () => string; line: () => string }

/** The season's greeting, signed by the team: the card unless a shot asks for another. */
const GREETING_CARD: FireworksCard = { title: () => t('fireworks.greeting'), line: () => t('fireworks.signature') }

let card = GREETING_CARD

/** Kept between shots: removed as a shot ends, the blend back would have nothing to start from. */
let camera: Entity | null = null
let center = Vector3.Zero()
let startDegrees = 0
let totalSeconds = 0
/** Seconds into the shot; -1 while none is playing. */
let elapsed = -1

export function isFireworksShotPlaying(): boolean {
  return elapsed >= 0
}

/** What the card over the playing shot says. */
export function getFireworksCard(): FireworksCard {
  return card
}

/** How visible the greeting is, 0..1. Zero while no shot is playing. */
export function getFireworksMessageFade(): number {
  if (elapsed < 0) return 0
  return Math.max(0, Math.min(1, (elapsed - MESSAGE_DELAY_SECONDS) / MESSAGE_FADE_SECONDS, (totalSeconds - elapsed) / MESSAGE_FADE_SECONDS))
}

function placeCamera(): void {
  if (camera === null) return
  const radians = ((startDegrees + TURN_DEGREES * Math.min(1, elapsed / totalSeconds)) * Math.PI) / 180
  const position = Vector3.create(
    center.x + Math.sin(radians) * CAMERA_DISTANCE,
    center.y + CAMERA_HEIGHT,
    center.z + Math.cos(radians) * CAMERA_DISTANCE
  )
  const transform = Transform.getMutable(camera)
  transform.position = position
  transform.rotation = Quaternion.fromLookAt(position, Vector3.create(center.x, center.y + TARGET_HEIGHT, center.z))
}

/** Plays the shot around `spot` for `seconds`, with `shotCard` over it. Does nothing if one is already playing. */
export function playFireworksShot(spot: Vector3, seconds: number, shotCard: FireworksCard = GREETING_CARD): void {
  if (camera === null || elapsed >= 0) return
  card = shotCard
  center = Vector3.clone(spot)
  totalSeconds = seconds
  elapsed = 0

  // From the side the player is already looking from, so the blend in does not cross the rock.
  const from = Transform.getOrNull(engine.CameraEntity)?.position
  startDegrees = from === undefined ? 0 : (Math.atan2(from.x - spot.x, from.z - spot.z) * 180) / Math.PI
  placeCamera()

  MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: camera })
  InputModifier.createOrReplace(engine.PlayerEntity, { mode: InputModifier.Mode.Standard({ disableAll: true }) })
}

function update(dt: number): void {
  if (elapsed < 0) return
  elapsed += dt
  if (elapsed < totalSeconds) {
    placeCamera()
    return
  }
  elapsed = -1
  MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: undefined })
  InputModifier.deleteFrom(engine.PlayerEntity)
}

export function setupFireworksCamera(): void {
  camera = engine.addEntity()
  Transform.create(camera, {})
  VirtualCamera.create(camera, { fov: FOV_DEGREES, defaultTransition: { transitionMode: VirtualCamera.Transition.Time(BLEND_IN_SECONDS) } })
  engine.addSystem(update, undefined, 'client:fireworks-camera')
}
