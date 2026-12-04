/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * End-to-end behaviour of the plugin inside a real Payload instance: request context flags,
 * custom tags, the purge endpoint, transaction ordering and every fallback path.
 */
import type { CollectionConfig } from 'payload'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import type { InvalidationBatch, Transport } from '../../src/core/types.js'
import type { TestPayload } from '../fixtures/payload.js'

import { purgeCache } from '../../src/index.js'
import { createCache } from '../../src/next/reader.js'
import { JOB_TASK_SLUG, waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { nextTransport } from '../../src/transports/next.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { startPayload } from '../fixtures/payload.js'

const Notes: CollectionConfig = {
  access: { read: () => true },
  custom: { cache: { dependsOn: ['site-config'] } },
  fields: [
    { name: 'title', type: 'text' },
    { name: 'fail', type: 'checkbox' },
  ],
  hooks: {
    afterChange: [
      ({ doc }) => {
        if (doc.fail) throw new Error('hook failure')
        return doc
      },
    ],
  },
  slug: 'notes',
}

const started: TestPayload[] = []
async function start(name: string, options: Parameters<typeof startPayload>[1] = {}) {
  const t = await startPayload(name, { extraCollections: [Notes], localized: false, ...options })
  started.push(t)
  await t.reset()
  return t
}

afterAll(async () => {
  await waitForInvalidations()
  for (const t of started) await t.destroy()
})

describe('request context', () => {
  let t: TestPayload
  beforeAll(async () => {
    t = await start('ctx', { collections: { notes: { extraTags: ({ doc }: any) => [`note-${doc.title}`] } } })
  })

  test('context.payloadCache.immediate marks the batch', async () => {
    await t.payload.create({ overrideAccess: true, collection: 'notes', context: { payloadCache: { immediate: true } }, data: { title: 'a' } })
    expect(t.transport.batches.at(-1)?.immediate).toBe(true)
    t.transport.clear()
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'b' } })
    expect(t.transport.batches.at(-1)?.immediate).toBeUndefined()
  })

  test('context.payloadCache false or { skip } disables invalidation', async () => {
    t.transport.clear()
    await t.payload.create({ overrideAccess: true, collection: 'notes', context: { payloadCache: false }, data: { title: 'c' } })
    await t.payload.create({ overrideAccess: true, collection: 'notes', context: { payloadCache: { skip: true } }, data: { title: 'd' } })
    expect(t.transport.batches).toHaveLength(0)
  })

  test('extraTags adds custom tags to writes', async () => {
    t.transport.clear()
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'hello' } })
    expect(t.transport.all.has('pc:x:note-hello')).toBe(true)
  })

  test('custom.cache.dependsOn adds tags to reads', async () => {
    const tagged: string[] = []
    const cms = createCache(
      { payload: t.payload },
      { loadNextCache: async () => ({ cacheTag: (...tags: string[]) => void tagged.push(...tags) }) as any, loadNextHeaders: async () => null },
    )
    await cms.find({ collection: 'notes' as any })
    expect(tagged).toContain('pc:x:site-config')
  })

  test('a write that fails in a later hook sends nothing', async () => {
    t.transport.clear()
    await expect(t.payload.create({ overrideAccess: true, collection: 'notes', data: { fail: true, title: 'x' } })).rejects.toThrow('hook failure')
    expect(t.transport.batches).toHaveLength(0)
  })

  test('bulk updates send one batch', async () => {
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'bulk' } })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'bulk' } })
    t.transport.clear()
    const res = await t.payload.update({ overrideAccess: true, collection: 'notes', data: { title: 'bulk2' }, where: { title: { equals: 'bulk' } } })
    expect(res.docs).toHaveLength(2)
    expect(t.transport.batches).toHaveLength(1)
    expect(t.transport.batches[0]!.events).toHaveLength(2)
  })
})

describe('collection options', () => {
  test('immediate: true sends every tag of that collection with the hard profile', async () => {
    const t = await start('immediatecol', { collections: { notes: { extraTags: ['notes-feed'], immediate: true } } })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'now' } })
    expect(t.transport.soft.size).toBe(0)
    expect(t.transport.hard.has('pc:m:notes')).toBe(true)
    expect(t.transport.hard.has('pc:x:notes-feed')).toBe(true)
    t.transport.clear()
    // other collections keep the soft profile
    await t.payload.create({ overrideAccess: true, collection: 'authors', data: { name: 'n', slug: 'n' } })
    expect(t.transport.soft.has('pc:m:authors')).toBe(true)
  })

  test('collections: { slug: false } stops tracking it', async () => {
    const t = await start('untracked', { collections: { notes: false } })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'quiet' } })
    expect(t.transport.batches).toHaveLength(0)
  })
})

describe('purge endpoint and purgeCache()', () => {
  let t: TestPayload
  let handler: (req: any) => Promise<Response>
  const req = (body: unknown, { headers, ...over }: Record<string, any> = {}) => ({
    headers: new Headers({ host: 'cms.test', ...(headers ?? {}) }),
    json: async () => body,
    payload: t.payload,
    user: { collection: 'users', id: 1 },
    ...over,
  })

  beforeAll(async () => {
    t = await start('purge')
    handler = (t.payload.config.endpoints as any[]).find((e) => e.path === '/payload-cache/purge').handler
  })

  test('requires an admin user', async () => {
    expect((await handler(req({ all: true }, { user: null }))).status).toBe(403)
    expect((await handler(req({ all: true }, { user: { collection: 'customers' } }))).status).toBe(403)
    expect(t.transport.batches).toHaveLength(0)
  })

  test('rejects cross-origin requests and bad bodies', async () => {
    expect((await handler(req({ all: true }, { headers: { origin: 'https://evil.test' } }))).status).toBe(403)
    expect((await handler(req({ nope: 1 }))).status).toBe(400)
  })

  test('purges each scope', async () => {
    const cases: Array<[unknown, string[], boolean]> = [
      [{ all: true }, ['pc:all'], false],
      [{ collection: 'posts' }, ['pc:p:posts'], false],
      [{ collection: 'posts', id: 7 }, ['pc:d:posts:7'], false],
      [{ global: 'header', hard: true }, ['pc:g:header'], true],
      [{ tags: ['pc:x:menu', 'foreign:tag'] }, ['pc:x:menu'], false],
    ]
    for (const [body, tags, hard] of cases) {
      t.transport.clear()
      const res = await handler(req(body, { headers: { origin: 'https://cms.test' } }))
      expect(await res.json()).toMatchObject({ hard, ok: true, tags })
      expect(hard ? t.transport.hard : t.transport.soft).toEqual(new Set(tags))
    }
  })

  test('purgeCache() from server code', async () => {
    t.transport.clear()
    expect(await purgeCache(t.payload, { collection: 'authors' }, { hard: true })).toEqual(['pc:p:authors'])
    expect(t.transport.hard.has('pc:p:authors')).toBe(true)
  })

  test('status endpoint', async () => {
    const status = (t.payload.config.endpoints as any[]).find((e) => e.path === '/payload-cache/status').handler
    const res = await status(req(undefined))
    expect(await res.json()).toMatchObject({ prefix: 'pc', transport: 'memory' })
    expect((await status(req(undefined, { user: null }))).status).toBe(403)
  })
})

describe('transports and fallbacks', () => {
  test('after-commit transports send only once the transaction has committed', async () => {
    const seen: Array<{ inTransaction: boolean }> = []
    const remote: Transport = {
      afterCommit: true,
      name: 'remote',
      send: async (_b, ctx) => {
        const id = (ctx.req as any)?.transactionID
        // A leftover Promise means no transaction was ever started (SQLite).
        seen.push({ inTransaction: Boolean(id) && !(id instanceof Promise) })
        return { ok: true }
      },
    }
    const t = await start('aftercommit', { transport: remote })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'committed' } })
    await waitForInvalidations()
    expect(seen).toEqual([{ inTransaction: false }])
  })

  test('the real next/cache outside a request falls back', async () => {
    const fallback = memoryTransport()
    const t = await start('nextfallback', { fallback, transport: nextTransport() })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'outside' } })
    await waitForInvalidations()
    expect(fallback.batches).toHaveLength(1)
    expect(fallback.all.has('pc:m:notes')).toBe(true)
  })

  test("fallback 'job' queues a job that later invalidates", async () => {
    const sent: InvalidationBatch[] = []
    let inRequest = false
    const transport: Transport = {
      name: 'flaky',
      send: async (batch) => {
        if (!inRequest) return { ok: false, reason: 'no-request-scope' }
        sent.push(batch)
        return { ok: true }
      },
    }
    const t = await start('jobfallback', { fallback: 'job', transport })
    await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'queued' } })
    const jobs = await t.payload.find({ collection: 'payload-jobs' as any, overrideAccess: true, where: { taskSlug: { equals: JOB_TASK_SLUG } } })
    expect(jobs.docs).toHaveLength(1)
    inRequest = true
    await t.payload.jobs.run({ overrideAccess: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.soft).toContain('pc:m:notes')
  })
})
