import { Animator, AudioSource, engine, Entity, GltfContainer, Transform } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'

import { playSfx } from '../world/sfx'
import { sfxVolume } from '../world/volume'
import { FireworksCard, playFireworksShot, setupFireworksCamera } from './fireworks-camera'

// Fireworks over a broken rock. The server says when (shared/fireworks.ts) and everyone sees them;
// the camera shot and the greeting are only for the player who broke the rock.

/** Other players' fireworks in the air at once: past this, the next ones are left out, to go easy on phones. */
const MAX_OTHERS_IN_THE_AIR = 3

const FIREWORKS_MODEL = 'assets/models/fireworks_2.glb'
const FIREWORKS_CLIP = 'Animation'
/** How long the model's clip runs, in seconds; it is removed after it. */
const FIREWORKS_SECONDS = 7.97
/** The model is about 40 m tall at 1. */
const FIREWORKS_SCALE = 0.3
/** How far above the rock's spot they go off, in metres. */
const FIREWORKS_LIFT_METERS = 2

const FIREWORKS_SOUND = 'assets/sounds/fireworks_2.mp3'
const FIREWORKS_VOLUME = 0.8

/** The fireworks in the air, each with the seconds it has left. */
const inTheAir: { entity: Entity; mine: boolean; secondsLeft: number }[] = []

function addModel(position: Vector3, scale: number, playing: boolean): Entity {
  const entity = engine.addEntity()
  Transform.create(entity, { position, scale: Vector3.create(scale, scale, scale) })
  // Only to look at: nothing of it collides or takes a click.
  GltfContainer.create(entity, { src: FIREWORKS_MODEL, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  Animator.create(entity, { states: [{ clip: FIREWORKS_CLIP, playing, loop: false }] })
  return entity
}

/**
 * Sets off the fireworks over a rock broken at `spot`. `mine`: this player broke it, so they get the
 * camera shot too, and hear it at full volume. Someone else's sound comes from where it goes off.
 * `card`: what the shot's card says, if not the season's greeting.
 */
export function launchFireworks(spot: Vector3, mine: boolean, card?: FireworksCard): void {
  if (!mine && inTheAir.filter((other) => !other.mine).length >= MAX_OTHERS_IN_THE_AIR) return

  // A new entity each time, born playing: the clip starts with every spark at scale zero, so one
  // kept around and not restarted would show nothing.
  const entity = addModel(Vector3.create(spot.x, spot.y + FIREWORKS_LIFT_METERS, spot.z), FIREWORKS_SCALE, true)
  inTheAir.push({ entity, mine, secondsLeft: FIREWORKS_SECONDS })
  console.log(`[fireworks] ${mine ? 'mine' : 'someone else’s'}, at ${spot.x.toFixed(1)}, ${spot.y.toFixed(1)}, ${spot.z.toFixed(1)}`)
  if (!mine) {
    AudioSource.create(entity, { audioClipUrl: FIREWORKS_SOUND, playing: true, loop: false, global: false, volume: FIREWORKS_VOLUME * sfxVolume() })
    return
  }
  playSfx(FIREWORKS_SOUND, FIREWORKS_VOLUME)
  playFireworksShot(spot, FIREWORKS_SECONDS, card)
}

function update(dt: number): void {
  for (let i = inTheAir.length - 1; i >= 0; i--) {
    inTheAir[i].secondsLeft -= dt
    if (inTheAir[i].secondsLeft > 0) continue
    engine.removeEntity(inTheAir[i].entity)
    inTheAir.splice(i, 1)
  }
}

export function setupRockFireworks(): void {
  // Never seen: it has the model loaded by the time the first firework needs it.
  addModel(Vector3.Zero(), 0, false)
  setupFireworksCamera()
  engine.addSystem(update, undefined, 'client:rock-fireworks')
}
