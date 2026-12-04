/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Opt-in caching for reads outside `createCache`, against a real Payload instance:
 * - `read.tag`: plain Local API reads inside a (fake) "use cache" scope get tags; off by default
 *   and per collection.
 * - `read.http`: `createPublicApiRoute` serves anonymous REST reads with CDN headers.
 * - `read.localApi` (experimental): page-render reads go through `unstable_cache`; reads with
 *   `req`, in server actions or in the admin are never cached.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { WorkInfo } from '../../src/plugin/next-env.js'
import type { TestPayload } from '../fixtures/payload.js'

import { createTagger } from '../../src/core/tags.js'
import { createPublicApiRoute } from '../../src/next/public-api.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { setNextEnvForTests } from '../../src/plugin/next-env.js'
import { dbKind } from '../fixtures/config.js'
import { startPayload } from '../fixtures/payload.js'

const tg = createTagger()

let work: WorkInfo = { kind: 'none' }
let tagged: string[] = []
const unstableCalls: Array<{ key: string[]; tags: string[] }> = []
const unstableStore = new Map<string, unknown>()

function fakeNext() {
  setNextEnvForTests({
    loadCache: async () => ({
      cacheTag: (...tags: string[]) => {
        if (work.kind !== 'cache-scope') throw new Error('cacheTag outside scope')
        tagged.push(...tags)
      },
      unstable_cache: ((fn: () => Promise<any>, key: string[], o: { tags: string[] }) => async () => {
        unstableCalls.push({ key, tags: o.tags })
        const k = key.join('|')
        if (!unstableStore.has(k)) unstableStore.set(k, await fn())
        return unstableStore.get(k)
      }) as any,
    }),
    work: async () => work,
  })
}

async function seedPost(p: any, slug: string, status: 'draft' | 'published' = 'published') {
  return p.create({ collection: 'posts', data: { _status: status, slug, title: slug }, locale: 'en', overrideAccess: true })
}

beforeEach(() => {
  work = { kind: 'none' }
  tagged = []
  unstableCalls.length = 0
  unstableStore.clear()
})

afterAll(() => setNextEnvForTests())

describe('read caching off by default', () => {
  let t: TestPayload
  beforeAll(async () => {
    fakeNext()
    t = await startPayload('reads_off')
    await t.reset()
    await seedPost(t.payload, 'hello')
  })
  afterAll(async () => t?.destroy())

  test('Given no read options, when payload.find runs in a cache scope, then nothing is tagged', async () => {
    work = { kind: 'cache-scope' }
    await t.payload.find({ collection: 'posts', overrideAccess: false })
    expect(tagged).toEqual([])
  })
})

describe('read.tag per collection', () => {
  let t: TestPayload
  let postId: number | string
  beforeAll(async () => {
    fakeNext()
    t = await startPayload('reads_tag', { collections: { posts: { read: { tag: true } } } })
    await t.reset()
    postId = (await seedPost(t.payload, 'hello')).id
  })
  afterAll(async () => t?.destroy())

  test('Given posts opted in, when a post is read in a cache scope, then its document and query tags are attached', async () => {
    work = { kind: 'cache-scope' }
    await t.payload.find({ collection: 'posts', overrideAccess: false, where: { slug: { equals: 'hello' } } })
    expect(tagged).toContain(tg.all())
    expect(tagged).toContain(tg.doc('posts', postId, 'en'))
  })

  test('Given a collection that is not opted in, when it is read in a cache scope, then nothing is tagged', async () => {
    work = { kind: 'cache-scope' }
    await t.payload.find({ collection: 'categories', overrideAccess: false })
    expect(tagged).toEqual([])
  })

  test('Given a read outside a cache scope, when it runs, then nothing is tagged and the result is unchanged', async () => {
    work = { kind: 'render' }
    const res = await t.payload.find({ collection: 'posts', overrideAccess: false })
    expect(tagged).toEqual([])
    expect(res.docs.map((d: any) => d.slug)).toEqual(['hello'])
  })

  test('Given a page render outside "use cache", when posts are read, then a notice says so once per route and collection', async () => {
    const info = vi.spyOn(t.payload.logger, 'info')
    work = { kind: 'render', route: '/(frontend)/posts/[slug]/page' }
    await t.payload.find({ collection: 'posts', overrideAccess: false })
    await t.payload.find({ collection: 'posts', overrideAccess: false })
    const notices = info.mock.calls.filter((c) => String(c[0]).includes('ran outside "use cache"'))
    expect(notices).toHaveLength(1)
    expect(String(notices[0]![0])).toContain('/(frontend)/posts/[slug]/page')
    info.mockRestore()
  })

  test('Given a server action or an admin render, when posts are read, then there is no notice', async () => {
    const info = vi.spyOn(t.payload.logger, 'info')
    work = { kind: 'action', route: '/(frontend)/api/like/route' }
    await t.payload.find({ collection: 'posts', overrideAccess: false })
    work = { kind: 'render', route: '/(payload)/admin/[[...segments]]/page' }
    await t.payload.find({ collection: 'posts', overrideAccess: false })
    expect(info.mock.calls.filter((c) => String(c[0]).includes('ran outside "use cache"'))).toHaveLength(0)
    info.mockRestore()
  })

  test('Given a missing document, when findByID runs in a cache scope, then the document tag is attached anyway', async () => {
    work = { kind: 'cache-scope' }
    const missing = dbKind === 'mongo' ? '0123456789abcdef01234567' : 999999
    const doc = await t.payload.findByID({ collection: 'posts', disableErrors: true, id: missing, overrideAccess: false })
    expect(doc).toBeNull()
    expect(tagged).toContain(tg.doc('posts', missing, 'en'))
  })

  test('Given a global without read options, when it is read in a cache scope, then nothing is tagged', async () => {
    work = { kind: 'cache-scope' }
    await t.payload.findGlobal({ slug: 'header' })
    expect(tagged).toEqual([])
  })
})

describe('read.http: createPublicApiRoute', () => {
  let t: TestPayload
  let GET: ReturnType<typeof createPublicApiRoute>
  const call = (path: string, init?: RequestInit) =>
    GET(new Request(`http://localhost/public-api/${path}`, init), {
      params: { slug: path.split('?')[0]!.split('/') },
    })

  beforeAll(async () => {
    fakeNext()
    t = await startPayload('reads_http', {
      collections: { posts: { read: { http: { maxAge: 60, staleWhileRevalidate: 120 } } } },
      globals: { header: { read: { http: true } } },
    })
    await t.reset()
    await seedPost(t.payload, 'hello')
    await seedPost(t.payload, 'secret', 'draft')
    GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
  })
  afterAll(async () => t?.destroy())

  test('Given an opted-in collection, when it is listed anonymously, then the response carries CDN cache headers and tags', async () => {
    const res = await call('posts?where[slug][equals]=hello&depth=0')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.docs.map((d: any) => d.slug)).toEqual(['hello'])
    expect(res.headers.get('CDN-Cache-Control')).toBe('max-age=60, stale-while-revalidate=120')
    const tags = (res.headers.get('Cache-Tag') ?? '').split(',')
    expect(tags).toContain(tg.all())
    expect(tags.some((x) => x.startsWith(`${tg.base}:v:posts:slug=`))).toBe(true)
  })

  test('Given credentials on the request, when the route answers, then they are ignored and drafts stay hidden', async () => {
    const res = await call('posts?depth=0', { headers: { Authorization: 'users API-Key nope', Cookie: 'payload-token=nope' } })
    const body = await res.json()
    expect(body.docs.map((d: any) => d.slug)).toEqual(['hello'])
  })

  test('Given draft=true, when the route answers, then the response is not cacheable', async () => {
    const res = await call('posts?draft=true&depth=0')
    expect(res.headers.get('CDN-Cache-Control')).toBeNull()
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
  })

  test('Given a collection without read.http, when it is requested, then the route answers 404', async () => {
    expect((await call('categories')).status).toBe(404)
  })

  test('Given a non-read endpoint under an opted-in collection, when it is requested, then the route answers 404', async () => {
    expect((await call('posts/versions')).status).toBe(404)
    expect((await call('posts/me')).status).toBe(404)
  })

  test('Given an opted-in global, when it is read, then it is cacheable with its global tag', async () => {
    const res = await call('globals/header')
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Tag')?.split(',')).toContain(tg.global('header', 'en'))
  })

  test('Given a missing document, when it is requested, then the 404 is not cacheable', async () => {
    const res = await call(dbKind === 'mongo' ? 'posts/0123456789abcdef01234567' : 'posts/999999')
    expect(res.status).toBe(404)
    expect(res.headers.get('CDN-Cache-Control')).toBeNull()
  })
})

describe('read.localApi (experimental)', () => {
  let t: TestPayload
  beforeAll(async () => {
    fakeNext()
    t = await startPayload('reads_local', { collections: { posts: { read: { localApi: true } } } })
    await t.reset()
    await seedPost(t.payload, 'hello')
  })
  afterAll(async () => t?.destroy())

  test('Given a page render, when posts are read twice, then the second read is served by unstable_cache with collection tags', async () => {
    work = { kind: 'render', route: '/(frontend)/page' }
    const a = await t.payload.find({ collection: 'posts', depth: 0 })
    const b = await t.payload.find({ collection: 'posts', depth: 0 })
    expect(b).toEqual(a)
    expect(unstableCalls).toHaveLength(2)
    expect(unstableStore.size).toBe(1)
    expect(unstableCalls[0]!.tags).toContain(tg.collection('posts'))
  })

  test('Given a read with req, when it runs during a render, then it bypasses the cache', async () => {
    work = { kind: 'render', route: '/(frontend)/page' }
    // A partial req, as hooks pass along; Payload completes it.
    await t.payload.find({ collection: 'posts', depth: 0, req: { context: {} } as any })
    expect(unstableCalls).toHaveLength(0)
  })

  test('Given a server action or route handler, when posts are read, then they bypass the cache', async () => {
    work = { kind: 'action', route: '/(frontend)/api/thing/route' }
    await t.payload.find({ collection: 'posts', depth: 0 })
    expect(unstableCalls).toHaveLength(0)
  })

  test('Given an admin page render, when posts are read, then they bypass the cache', async () => {
    work = { kind: 'render', route: '/(payload)/admin/[[...segments]]/page' }
    await t.payload.find({ collection: 'posts', depth: 0 })
    expect(unstableCalls).toHaveLength(0)
  })

  test('Given a collection without localApi, when it is read during a render, then it bypasses the cache', async () => {
    work = { kind: 'render', route: '/(frontend)/page' }
    await t.payload.find({ collection: 'categories', depth: 0 })
    expect(unstableCalls).toHaveLength(0)
  })

  test('Given a cache scope, when posts are read, then they are tagged instead of wrapped', async () => {
    work = { kind: 'cache-scope' }
    await t.payload.find({ collection: 'posts', depth: 0 })
    expect(unstableCalls).toHaveLength(0)
    expect(tagged).toContain(tg.membership('posts'))
  })
})

describe('configuration combinations', () => {
  const posts = { collection: 'posts', overrideAccess: false } as const

  test('Given read.tag plugin-wide with one collection opted out, when each is read in a cache scope, then only the opted-in ones are tagged', async () => {
    fakeNext()
    const t = await startPayload('reads_cfg_global', { collections: { categories: { read: { tag: false } } }, read: { tag: true } })
    try {
      await t.reset()
      work = { kind: 'cache-scope' }
      tagged = []
      await t.payload.find(posts)
      expect(tagged).toContain(tg.membership('posts'))
      tagged = []
      await t.payload.find({ collection: 'categories', overrideAccess: false })
      expect(tagged).toEqual([])
      tagged = []
      await t.payload.findGlobal({ slug: 'header' })
      expect(tagged).toContain(tg.global('header', 'en'))
      tagged = []
      const post = await seedPost(t.payload, 'distinct-a')
      await t.payload.findDistinct({ collection: 'posts', field: 'slug', overrideAccess: false } as any)
      expect(tagged).toEqual(expect.arrayContaining([tg.all(), tg.membership('posts'), tg.field('posts', 'slug')]))
      // Changing a slug invalidates the distinct read.
      const read = new Set(tagged)
      work = { kind: 'none' }
      t.transport.clear()
      await t.payload.update({ collection: 'posts', data: { slug: 'distinct-b' }, id: post.id, overrideAccess: true })
      await waitForInvalidations()
      expect([...t.transport.all].some((x) => read.has(x))).toBe(true)
    } finally {
      await t.destroy()
    }
  })

  test('Given a custom prefix and namespace, when reads are tagged and served over HTTP, then every tag uses them', async () => {
    fakeNext()
    const t = await startPayload('reads_cfg_ns', { namespace: 'site', prefix: 'cms', read: { http: true, tag: true } })
    try {
      await t.reset()
      await seedPost(t.payload, 'hello')
      const custom = createTagger({ namespace: 'site', prefix: 'cms' })
      work = { kind: 'cache-scope' }
      tagged = []
      await t.payload.find(posts)
      expect(tagged.length).toBeGreaterThan(0)
      expect(tagged.every((x) => x.startsWith('cms:site:'))).toBe(true)
      work = { kind: 'none' }
      const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
      const res = await GET(new Request('http://localhost/public-api/posts'), { params: { slug: ['posts'] } })
      const tags = res.headers.get('Cache-Tag')!.split(',')
      expect(tags).toContain(custom.all())
      expect(tags.every((x) => x.startsWith('cms:site:'))).toBe(true)
    } finally {
      await t.destroy()
    }
  })

  test('Given a locale on the public route, when a localized collection is read, then its tags are scoped to that locale', async () => {
    fakeNext()
    const t = await startPayload('reads_cfg_locale', { read: { http: true } })
    try {
      await t.reset()
      const post = await seedPost(t.payload, 'hello')
      // Payload 4 tracks publish status per locale: publish the French version too.
      await t.payload.update({ collection: 'posts', data: { _status: 'published', title: 'Bonjour' }, id: post.id, locale: 'fr', overrideAccess: true })
      const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
      const res = await GET(new Request(`http://localhost/public-api/posts/${post.id}?locale=fr`), { params: { slug: ['posts', String(post.id)] } })
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Tag')!.split(',')).toContain(tg.doc('posts', post.id, 'fr'))
    } finally {
      await t.destroy()
    }
  })

  test('Given the plugin disabled, when read options are set, then nothing is tagged and the public route caches nothing', async () => {
    fakeNext()
    const t = await startPayload('reads_cfg_off', { enabled: false, read: { http: true, localApi: true, tag: true } })
    try {
      await t.reset()
      await seedPost(t.payload, 'hello')
      work = { kind: 'cache-scope' }
      tagged = []
      await t.payload.find(posts)
      expect(tagged).toEqual([])
      work = { kind: 'render', route: '/(frontend)/page' }
      await t.payload.find(posts)
      expect(unstableCalls).toHaveLength(0)
      work = { kind: 'none' }
      const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
      const res = await GET(new Request('http://localhost/public-api/posts'), { params: { slug: ['posts'] } })
      expect(res.headers.get('CDN-Cache-Control')).toBeNull()
    } finally {
      await t.destroy()
    }
  })

  test('Given all three modes on one collection, when it is read each way, then each mode applies in its own context', async () => {
    fakeNext()
    const t = await startPayload('reads_cfg_all', { collections: { posts: { read: { http: true, localApi: true, tag: true } } } })
    try {
      await t.reset()
      await seedPost(t.payload, 'hello')
      work = { kind: 'cache-scope' }
      tagged = []
      await t.payload.find(posts)
      expect(tagged).toContain(tg.membership('posts'))
      expect(unstableCalls).toHaveLength(0)
      work = { kind: 'render', route: '/(frontend)/page' }
      await t.payload.find(posts)
      expect(unstableCalls).toHaveLength(1)
      work = { kind: 'action', route: '/(frontend)/api/x/route' }
      await t.payload.find(posts)
      expect(unstableCalls).toHaveLength(1)
      work = { kind: 'none' }
      const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
      const res = await GET(new Request('http://localhost/public-api/posts'), { params: { slug: ['posts'] } })
      expect(res.headers.get('Cache-Tag')).toContain(tg.membership('posts'))
    } finally {
      await t.destroy()
    }
  })
})
