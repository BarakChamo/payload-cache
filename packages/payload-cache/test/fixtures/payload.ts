import type { CollectionConfig, Payload } from 'payload'

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { getPayload } from 'payload'

import type { PayloadCacheOptions } from '../../src/core/options.js'
import type { MemoryTransport } from '../../src/transports/memory.js'

import { memoryTransport } from '../../src/transports/memory.js'
import { dbKind, makeConfig } from './config.js'

export interface TestPayload {
  payload: Payload
  /** The `getPayload` key of this instance (for `handleEndpoints`). */
  key: string
  transport: MemoryTransport
  /** Delete all documents (keeps the schema). */
  reset(): Promise<void>
  destroy(): Promise<void>
}

/** Major version of the Payload under test (3 or 4), to keep their databases apart. */
export const payloadMajor: string = (() => {
  let dir = path.dirname(createRequire(import.meta.url).resolve('payload'))
  while (!fs.existsSync(path.join(dir, 'package.json')) || JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name !== 'payload') {
    dir = path.dirname(dir)
  }
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version.split('.')[0]
})()

const RESET_ORDER = ['pages', 'posts', 'categories', 'authors', 'media', 'users']
const BASE = new Set(RESET_ORDER)

export async function startPayload(
  name: string,
  options: PayloadCacheOptions & { extraCollections?: CollectionConfig[]; localized?: boolean } = {},
): Promise<TestPayload> {
  const transport = memoryTransport()
  const config = await makeConfig({ name: `${name}_v${payloadMajor}_${dbKind}`, transport, ...options })
  // getPayload caches by config identity; each call builds a fresh config object.
  const key = `${name}-${Date.now()}-${Math.random()}`
  const payload = await getPayload({ config, key } as never)
  if (dbKind === 'mongo') {
    // Fresh databases build indexes in the background; transactions cannot lock a collection
    // whose index build is in progress. Wait for every model to finish.
    const db = payload.db as any
    const models = [
      ...Object.values(db.collections ?? {}),
      ...Object.values(db.versions ?? {}),
      ...(db.globals ? [db.globals] : []),
    ] as Array<{ init?: () => Promise<unknown> }>
    await Promise.all(models.map((m) => m.init?.().catch(() => undefined)))
  }

  const reset = async () => {
    const extraSlugs = (options.extraCollections ?? []).map((c) => c.slug).filter((s) => !BASE.has(s))
    for (const collection of [...extraSlugs, ...RESET_ORDER]) {
      await payload.delete({ overrideAccess: true,
        collection: collection as never,
        context: { payloadCache: false },
        trash: true,
        where: { id: { exists: true } },
      } as never)
    }
    for (const slug of ['header', 'settings']) {
      await payload.updateGlobal({ overrideAccess: true, context: { payloadCache: false }, data: {}, slug: slug as never } as never)
    }
    transport.clear()
  }

  return {
    async destroy() {
      try {
        await payload.db?.destroy?.()
      } catch {
        // ignore
      }
    },
    key,
    payload,
    reset,
    transport,
  }
}
