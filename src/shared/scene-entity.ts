// Which deploy this code belongs to: the entity id in the scene's urn. The same on a deploy's
// server and its clients, different on every deploy, so it tells an old version from the current one.

import { getSceneInformation } from '~system/Runtime'

let cached: Promise<string> | undefined

/** The deployed entity id, or the whole urn when it holds no recognisable id (a local preview). */
export function readSceneEntityId(): Promise<string> {
  // Through Promise.resolve: the client's runtime has answered with the value itself rather than a
  // promise of it (2026-12-17), and `.then` on that threw. A failed read is not kept, so it is asked again.
  cached ??= Promise.resolve()
    .then(() => getSceneInformation({}))
    .then((scene) => scene.urn.match(/^(?:urn:decentraland:entity:)?([^?]+)/)?.[1] ?? scene.urn)
    .catch((error) => {
      cached = undefined
      throw error
    })
  return cached
}

/**
 * When this deploy was made: the `timestamp` of the entity file on the content server. Tells
 * which of two deploys is the newer one, which a server's start time does not: the platform can
 * start a server for an old deploy long after a newer one is up (2026-12-02). Null if the lookup
 * failed (worth asking again); never cached, so a retry asks again.
 */
export async function readSceneDeployedAt(): Promise<number | null> {
  try {
    const scene = await getSceneInformation({})
    const entity = await readSceneEntityId()
    const response = await fetch(`${scene.baseUrl}${entity}`)
    if (!response.ok) return null
    const json = await response.json()
    return typeof json.timestamp === 'number' ? json.timestamp : null
  } catch {
    return null
  }
}
