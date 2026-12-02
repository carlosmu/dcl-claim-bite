// Which server is the newest: the guard against a leftover server from an old deploy.
//
// A player who is in the scene during a deploy is not moved to the new version: their client and
// its server keep running the old one, both servers see every player, and the old one's purses,
// read hours ago, were written over the real ones (the incidents of 2026-11-11 and 2026-11-13).
//
// So each server writes itself into storage when it starts (GENERATION_KEY in persistence.ts) and
// keeps reading it back. The one that finds a newer server there stops saving for good and tells
// its players a new version is out. Newer means a newer deploy (the entity's deploy timestamp),
// and only between two servers of the same deploy the later start: on 2026-12-02 the platform
// started a server for a two-week-old deploy, and ranking by start time alone made the current
// server stop saving in its favour. Nothing here can stop a server deployed before this file
// existed: those still need shutting down by hand.

import { engine, executeTask } from '@dcl/sdk/ecs'

import { room } from '../shared/net/protocol'
import { readSceneDeployedAt, readSceneEntityId } from '../shared/scene-entity'
import { loadGeneration, saveGeneration, StoredGeneration, stopWrites } from './persistence'

/** How often the record is read back, and how often an outdated server repeats its notice. */
const GENERATION_CHECK_PERIOD_SECONDS = 30
/** Tries at finding this deploy's timestamp (one per check) before going on without it, as 0. */
const DEPLOY_LOOKUP_ATTEMPTS = 5

let mine: StoredGeneration | null = null
/** The newest deploy's entity id, once this server has found out it is not the newest. */
let newestEntity: string | null = null
let checking = false
let sinceLastCheck = 0
let deployLookups = 0

/** This server's generation id ('' until it is known), for the wallet's `server` field. */
export function getGenerationId(): string {
  return mine?.id ?? ''
}

/** The newest deploy's entity id once this server knows it is outdated, else null. */
export function getNewestEntity(): string | null {
  return newestEntity
}

export function setupGeneration(): void {
  startGeneration()
  engine.addSystem(checkGeneration, undefined, 'server:generation')
}

/** Finds out which deploy this server runs and when it was made, then writes it in as the newest. */
function startGeneration(): void {
  checking = true
  executeTask(async () => {
    try {
      const entity = await readSceneEntityId()
      let deployedAt = await readSceneDeployedAt()
      if (deployedAt === null) {
        deployLookups++
        if (deployLookups < DEPLOY_LOOKUP_ATTEMPTS) {
          console.log(`[Server] could not read the deploy time of ${entity}, trying again later`)
          return
        }
        console.log(`[Server] no deploy time for ${entity} after ${deployLookups} tries: ranked as the oldest deploy`)
        deployedAt = 0
      }
      const startedAt = Date.now()
      mine = { id: `${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`, entity, startedAt, deployedAt }
      console.log(`[Server] generation ${mine.id} for ${entity}, deployed ${new Date(deployedAt).toISOString()}`)
      await claimNewest()
    } catch (error) {
      console.log(`[Server] could not start the server generation: ${error}`)
    } finally {
      checking = false
    }
  })
}

/** Whether `a` is a newer server than `b`: a newer deploy, or the same deploy started later. */
function isNewer(a: StoredGeneration, b: StoredGeneration): boolean {
  const aDeployed = a.deployedAt ?? 0
  const bDeployed = b.deployedAt ?? 0
  if (aDeployed !== bDeployed) return aDeployed > bDeployed
  return a.startedAt > b.startedAt
}

/** Writes this server in as the newest. A failed write is tried again at the next check. */
async function claimNewest(): Promise<void> {
  if (mine === null) return
  if (!(await saveGeneration(mine))) console.log('[Server] could not write the server generation, trying again later')
}

function checkGeneration(dt: number): void {
  sinceLastCheck += dt
  if (sinceLastCheck < GENERATION_CHECK_PERIOD_SECONDS) return
  sinceLastCheck = 0

  // Repeated while it lasts, for the players who arrive after the first one.
  if (newestEntity !== null) {
    room.send('serverOutdated', { entity: newestEntity })
    return
  }
  if (checking) return
  if (mine === null) {
    startGeneration()
    return
  }
  checking = true
  executeTask(async () => {
    try {
      const stored = await loadGeneration()
      if (mine === null) return
      // Missing, or an older server's (ours did not land, or an older deploy wrote over it): this
      // one is the newest. A record without a deploy time is from an older deploy's code.
      if (stored === null || (stored.id !== mine.id && isNewer(mine, stored))) {
        await claimNewest()
        return
      }
      // A server in maintenance has stopped writing too, and must still find out it is outdated.
      if (stored.id === mine.id || newestEntity !== null) return
      stopWrites()
      newestEntity = stored.entity
      console.log(`[Server] OUTDATED: server ${stored.id} (${stored.entity}) is newer than this one (${mine.id}, ${mine.entity}); saving stopped`)
      room.send('serverOutdated', { entity: stored.entity })
    } catch (error) {
      // An unreadable record proves nothing either way: asked again at the next check.
      console.log(`[Server] could not read the server generation: ${error}`)
    } finally {
      checking = false
    }
  })
}
