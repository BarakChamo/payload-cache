/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, test, vi } from 'vitest'

import type { ReadInfo } from '../../src/next/reader.js'

import { createTagger } from '../../src/core/tags.js'
import { createCache } from '../../src/next/reader.js'
import { makeConfig } from '../fixtures/config.js'

const t = createTagger()
let config: any

beforeAll(async () => {
  config = await makeConfig({ name: 'unit_reader' })
})

function fakePayload() {
  const calls: Array<{ args: any; method: string }> = []
  const post = (id: number) => ({ author: { id: 100 + id, name: 'a' }, id, slug: `s${id}` })
  return {
    calls,
    payload: {
      config,
      count: async (args: any) => (calls.push({ args, method: 'count' }), { totalDocs: 2 }),
      find: async (args: any) => (calls.push({ args, method: 'find' }), { docs: [post(1), post(2)], totalDocs: 2 }),
      findByID: async (args: any) => (calls.push({ args, method: 'findByID' }), args.id === 404 ? null : post(Number(args.id))),
      findGlobal: async (args: any) => (calls.push({ args, method: 'findGlobal' }), { nav: [] }),
      logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    },
  }
}

function scopeModules(opts: { draft?: boolean; mode: 'disabled' | 'outside' | 'scope' }) {
  const tagged: string[] = []
  const unstable = vi.fn((fn: () => Promise<any>, key: string[], o: any) => {
    const wrapped = async () => fn()
    ;(wrapped as any).meta = { key, ...o }
    return wrapped
  })
  return {
    internals: {
      loadNextCache: async () => ({
        cacheTag: (...tags: string[]) => {
          if (opts.mode === 'disabled') throw new Error('`cacheTag()` is only available with the `cacheComponents` config.')
          if (opts.mode === 'outside') throw new Error('Route "/": `cacheTag()` can only be called inside a "use cache" or "use cache: private" function.')
          tagged.push(...tags)
        },
        unstable_cache: unstable as any,
      }),
      loadNextHeaders: async () => ({ draftMode: async () => ({ isEnabled: Boolean(opts.draft) }) }),
    },
    tagged,
    unstable,
  }
}

describe('createCache', () => {
  test('requires config or payload', () => {
    expect(() => createCache({} as any)).toThrow(/config/)
  })

  test('inside a cache scope: reads as an anonymous visitor and tags exactly', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ mode: 'scope' })
    const reads: ReadInfo[] = []
    const cms = createCache({ payload }, { ...m.internals, onRead: (i) => reads.push(i) })
    const doc = await cms.findOne({ collection: 'posts', depth: 1, where: { slug: { equals: 's1' } } })
    expect(doc).toMatchObject({ id: 1 })
    expect(calls[0]).toMatchObject({ args: { depth: 1, draft: false, limit: 1, overrideAccess: false, pagination: false }, method: 'find' })
    expect(m.tagged).toEqual(expect.arrayContaining([t.all(), t.value('posts', 'slug', 's1'), t.doc('posts', 1, 'en'), t.doc('authors', 101)]))
    // findOne only tags the returned document
    expect(m.tagged).not.toContain(t.doc('posts', 2, 'en'))
    expect(reads[0]?.mode).toBe('scope')
  })

  test('access: override and per-call overrideAccess', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ mode: 'scope' })
    const cms = createCache({ access: 'override', payload }, m.internals)
    await cms.find({ collection: 'posts' })
    await cms.find({ collection: 'posts', overrideAccess: false })
    expect(calls.map((c) => c.args.overrideAccess)).toEqual([true, false])
  })

  test('draft mode reads drafts with access override and attaches no tags', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ draft: true, mode: 'scope' })
    const cms = createCache({ payload }, m.internals)
    await cms.findByID({ collection: 'posts', id: 1 })
    expect(calls[0]?.args).toMatchObject({ draft: true, overrideAccess: true })
    expect(m.tagged).toEqual([t.all()]) // only the probe
  })

  test('draftMode: false ignores draft mode', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ draft: true, mode: 'scope' })
    const cms = createCache({ draftMode: false, payload }, m.internals)
    await cms.findByID({ collection: 'posts', id: 1 })
    expect(calls[0]?.args.draft).toBe(false)
  })

  test('without Cache Components: wraps in unstable_cache with up-front tags', async () => {
    const { payload } = fakePayload()
    const m = scopeModules({ mode: 'disabled' })
    const reads: ReadInfo[] = []
    const cms = createCache({ payload, revalidate: 60 }, { ...m.internals, onRead: (i) => reads.push(i) })
    await cms.findByID({ collection: 'posts', depth: 1, id: 1 })
    expect(m.unstable).toHaveBeenCalledTimes(1)
    const [, key, opts] = m.unstable.mock.calls[0]!
    expect(key[0]).toBe('pc')
    expect(opts.revalidate).toBe(60)
    expect(opts.tags).toEqual(expect.arrayContaining([t.doc('posts', 1, 'en'), t.collection('authors'), t.scope('posts')]))
    expect(reads[0]?.mode).toBe('unstable_cache')
    expect(payload.logger.info).toHaveBeenCalled() // one-time notice about Cache Components
  })

  test('outside a cache scope: plain read plus a one-time warning', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ mode: 'outside' })
    const cms = createCache({ payload }, m.internals)
    const res = await cms.count({ collection: 'posts' })
    expect(res.totalDocs).toBe(2)
    expect(calls).toHaveLength(1)
    expect(m.unstable).not.toHaveBeenCalled()
  })

  test('findByID returns null when not found and still tags the id', async () => {
    const { payload } = fakePayload()
    const m = scopeModules({ mode: 'scope' })
    const cms = createCache({ payload }, m.internals)
    expect(await cms.findByID({ collection: 'posts', id: 404 })).toBeNull()
    expect(m.tagged).toContain(t.doc('posts', 404, 'en'))
  })

  test('store backend: miss writes value with tags, hit skips Payload', async () => {
    const { calls, payload } = fakePayload()
    const m = scopeModules({ mode: 'outside' })
    const map = new Map<string, any>()
    const store = {
      get: async (k: string) => map.get(k),
      name: 'map',
      set: vi.fn(async (k: string, v: any, _o: { tags: string[] }) => void map.set(k, v)),
    }
    const reads: ReadInfo[] = []
    const cms = createCache({ payload, store }, { ...m.internals, onRead: (i) => reads.push(i) })
    const a = await cms.find({ collection: 'posts', where: { featured: { equals: true } } })
    const b = await cms.find({ collection: 'posts', where: { featured: { equals: true } } })
    expect(b).toEqual(a)
    expect(calls).toHaveLength(1)
    expect(store.set.mock.calls[0]![2]!.tags).toEqual(expect.arrayContaining([t.value('posts', 'featured', 'true'), t.doc('posts', 1, 'en')]))
    expect(reads.map((r) => r.mode)).toEqual(['store-miss', 'store-hit'])
    // different arguments, different key
    await cms.find({ collection: 'posts', where: { featured: { equals: false } } })
    expect(calls).toHaveLength(2)
  })

  test('store hit inside a cache scope re-attaches the stored tags', async () => {
    const { payload } = fakePayload()
    const m = scopeModules({ mode: 'scope' })
    const map = new Map<string, any>()
    const store = { get: async (k: string) => map.get(k), name: 'map', set: async (k: string, v: any) => void map.set(k, v) }
    const cms = createCache({ payload, store }, m.internals)
    await cms.findByID({ collection: 'posts', id: 1 })
    m.tagged.length = 0
    await cms.findByID({ collection: 'posts', id: 1 })
    expect(m.tagged).toContain(t.doc('posts', 1, 'en'))
  })

  test('a failing store never breaks reads', async () => {
    const { payload } = fakePayload()
    const m = scopeModules({ mode: 'outside' })
    const store = {
      get: async () => {
        throw new Error('down')
      },
      name: 'broken',
      set: async () => {
        throw new Error('down')
      },
    }
    const cms = createCache({ payload, store }, m.internals)
    expect((await cms.find({ collection: 'posts' })).docs).toHaveLength(2)
    expect(payload.logger.warn).toHaveBeenCalled()
  })

  test('works without Next.js at all', async () => {
    const { payload } = fakePayload()
    const cms = createCache({ payload }, { loadNextCache: async () => null, loadNextHeaders: async () => null })
    expect((await cms.findGlobal({ slug: 'header' })).nav).toEqual([])
  })

  test('tags() and tag() helpers', async () => {
    const { payload } = fakePayload()
    const m = scopeModules({ mode: 'scope' })
    const cms = createCache({ payload }, m.internals)
    const tags = await cms.tags()
    await cms.tag(tags.custom('navigation'))
    expect(m.tagged).toContain('pc:x:navigation')
  })
})
