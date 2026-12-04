import { engine, Transform } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'

// Keeps the player inside the scene. On mobile a player could walk past the edge of the town
// (reported from the mining area, 2026-11-19) and was then left in the empty World outside.
// Anyone who gets close to the edge is sent back to the spawn point.
//
// The check fires a little inside the edge, not past it: movePlayerTo only works while the
// player is still in the scene, so once they are out it is too late to bring them back.

/**
 * The scene's extent in scene coordinates: parcels -8..7 on both axes around the base parcel
 * 0,0 (scene.json), 16 m each, so -128..128 m.
 */
const SCENE_MIN = -128
const SCENE_MAX = 128

/** How far inside the edge the player is sent back, in metres. */
const EDGE_MARGIN_METERS = 1

/** The centre of SpawnArea1 and its camera target, from scene.json. */
const SPAWN_POSITION = Vector3.create(0, 0, -70)
const SPAWN_LOOK_AT = Vector3.create(-3.28, 1, -67.37)

/** After a send-back, how long before another may be asked for, so one move is not asked for every frame. */
const RETURN_COOLDOWN_SECONDS = 2
let cooldown = 0

function nearEdge(position: Vector3): boolean {
  const min = SCENE_MIN + EDGE_MARGIN_METERS
  const max = SCENE_MAX - EDGE_MARGIN_METERS
  return position.x < min || position.x > max || position.z < min || position.z > max
}

function update(dt: number): void {
  if (cooldown > 0) {
    cooldown -= dt
    return
  }
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (player === null || !nearEdge(player.position)) return

  cooldown = RETURN_COOLDOWN_SECONDS
  console.log(`[bounds] player at the scene edge (${player.position.x.toFixed(1)}, ${player.position.z.toFixed(1)}), back to spawn`)
  movePlayerTo({ newRelativePosition: SPAWN_POSITION, cameraTarget: SPAWN_LOOK_AT, avatarTarget: SPAWN_LOOK_AT }).catch((error) => {
    console.error(`[bounds] could not send the player back to spawn: ${error}`)
  })
}

export function setupSceneBounds(): void {
  engine.addSystem(update, undefined, 'client:scene-bounds')
}
