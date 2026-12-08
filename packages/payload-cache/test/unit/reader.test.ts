import type { SanitizedConfig } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { field } from '../../src/core/guards.js'
import { createTagger } from '../../src/core/tags.js'
import { probe } from '../../src/next/reader-support.js'
import type { CacheStore, ReaderInternals, ReadInfo } from '../../src/next/reader.js'
import { createCache } from '../../src/next/reader.js'
import { makeConfig } from '../fixtures/config.js'
import { must } from './helpers.js'

const t = createTagger()
let config: SanitizedConfig

beforeAll(async () => {
	config = await makeConfig({ name: 'unit_reader' })
})

type LogFn = (msg: string) => void

const post = (id: number) => ({ author: { id: 100 + id, name: 'a' }, id, slug: `s${id}` })

function fakePayload() {
	const calls: { args: object; method: string }[] = []
	return {
		calls,
		payload: {
			config,
			count: async (args: object) => {
				calls.push({ args, method: 'count' })
				return { totalDocs: 2 }
			},
			find: async (args: object) => {
				calls.push({ args, method: 'find' })
				return { docs: [post(1), post(2)], totalDocs: 2 }
			},
			findByID: async (args: object) => {
				calls.push({ args, method: 'findByID' })
				const id = field(args, 'id')
				return id === 404 ? null : post(Number(id))
			},
			findGlobal: async (args: object) => {
				calls.push({ args, method: 'findGlobal' })
				return { nav: [] }
			},
			logger: { error: vi.fn<LogFn>(), info: vi.fn<LogFn>(), warn: vi.fn<LogFn>() },
		},
	}
}

/** @description What `unstable_cache` was asked to wrap: the key parts and the options. */
type UnstableCall = (
	key: string[] | undefined,
	options: { revalidate?: false | number; tags?: string[] } | undefined,
) => void

function scopeModules(opts: { draft?: boolean; mode: 'disabled' | 'outside' | 'scope' }) {
	const tagged: string[] = []
	const unstable = vi.fn<UnstableCall>()
	const internals: ReaderInternals = {
		loadNextCache: async () => ({
			cacheTag: (...tags: string[]) => {
				if (opts.mode === 'disabled') {
					throw new Error('`cacheTag()` is only available with the `cacheComponents` config.')
				}
				if (opts.mode === 'outside') {
					throw new Error(
						'Route "/": `cacheTag()` can only be called inside a "use cache" or "use cache: private" function.',
					)
				}
				tagged.push(...tags)
			},
			unstable_cache: <T>(
				fn: () => Promise<T>,
				key?: string[],
				o?: { revalidate?: false | number; tags?: string[] },
			) => {
				unstable(key, o)
				return async () => fn()
			},
		}),
		loadNextHeaders: async () => ({
			draftMode: async () => ({ isEnabled: Boolean(opts.draft) }),
		}),
	}
	return { internals, tagged, unstable }
}

describe('createCache', () => {
	// @lat: [[tests#Reader#The reader needs config or payload]]
	it('requires config or payload', () => {
		expect(() => createCache({})).toThrow(/config/u)
	})

	// @lat: [[tests#Reader#Cache-scope reads run anonymously and tag exactly]]
	it('inside a cache scope: reads as an anonymous visitor and tags exactly', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const reads: ReadInfo[] = []
		const cms = createCache(
			{ payload },
			{
				...m.internals,
				onRead: (i) => {
					reads.push(i)
				},
			},
		)
		const doc = await cms.findOne({
			collection: 'posts',
			depth: 1,
			where: { slug: { equals: 's1' } },
		})
		expect(doc).toMatchObject({ id: 1 })
		expect(calls[0]).toMatchObject({
			args: { depth: 1, draft: false, limit: 1, overrideAccess: false, pagination: false },
			method: 'find',
		})
		expect(m.tagged).toStrictEqual(
			expect.arrayContaining([
				t.all(),
				t.value('posts', 'slug', 's1'),
				t.doc('posts', 1, 'en'),
				t.doc('authors', 101),
			]),
		)
		// FindOne only tags the returned document
		expect(m.tagged).not.toContain(t.doc('posts', 2, 'en'))
		expect(reads[0]?.mode).toBe('scope')
	})

	// @lat: [[tests#Reader#Access can be overridden globally or per call]]
	it('access: override and per-call overrideAccess', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const cms = createCache({ access: 'override', payload }, m.internals)
		await cms.find({ collection: 'posts' })
		await cms.find({ collection: 'posts', overrideAccess: false })
		expect(calls.map((c) => field(c.args, 'overrideAccess'))).toStrictEqual([true, false])
	})

	// @lat: [[tests#Reader#Draft mode reads attach no tags]]
	it('draft mode reads drafts with access override and attaches no tags', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ draft: true, mode: 'scope' })
		const cms = createCache({ payload }, m.internals)
		await cms.findByID({ collection: 'posts', id: 1 })
		expect(calls[0]?.args).toMatchObject({ draft: true, overrideAccess: true })
		// Only the probe
		expect(m.tagged).toStrictEqual([t.all()])
	})

	// @lat: [[tests#Reader#draftMode false ignores draft mode]]
	it('draftMode: false ignores draft mode', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ draft: true, mode: 'scope' })
		const cms = createCache({ draftMode: false, payload }, m.internals)
		await cms.findByID({ collection: 'posts', id: 1 })
		expect(field(calls[0]?.args, 'draft')).toBe(false)
	})

	// @lat: [[tests#Reader#Without Cache Components reads use unstable_cache]]
	it('without Cache Components: wraps in unstable_cache with up-front tags', async () => {
		const { payload } = fakePayload()
		const m = scopeModules({ mode: 'disabled' })
		const reads: ReadInfo[] = []
		const cms = createCache(
			{ payload, revalidate: 60 },
			{
				...m.internals,
				onRead: (i) => {
					reads.push(i)
				},
			},
		)
		await cms.findByID({ collection: 'posts', depth: 1, id: 1 })
		expect(m.unstable).toHaveBeenCalledTimes(1)
		const [key, opts] = must(m.unstable.mock.calls[0], 'the unstable_cache call')
		expect(key?.[0]).toBe('pc')
		expect(opts?.revalidate).toBe(60)
		expect(opts?.tags).toStrictEqual(
			expect.arrayContaining([t.doc('posts', 1, 'en'), t.collection('authors'), t.scope('posts')]),
		)
		expect(reads[0]?.mode).toBe('unstable_cache')
		// One-time notice about Cache Components
		expect(payload.logger.info).toHaveBeenCalledWith(expect.stringContaining('Cache Components'))
	})

	// @lat: [[tests#Reader#Reads outside a cache scope warn once]]
	it('outside a cache scope: plain read plus a one-time warning', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'outside' })
		const cms = createCache({ payload }, m.internals)
		const res = await cms.count({ collection: 'posts' })
		expect(res.totalDocs).toBe(2)
		expect(calls).toHaveLength(1)
		expect(m.unstable).not.toHaveBeenCalled()
	})

	// @lat: [[tests#Reader#Missing documents still tag their id]]
	it('findByID returns null when not found and still tags the id', async () => {
		const { payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const cms = createCache({ payload }, m.internals)
		await expect(cms.findByID({ collection: 'posts', id: 404 })).resolves.toBeNull()
		expect(m.tagged).toContain(t.doc('posts', 404, 'en'))
	})

	// @lat: [[tests#Reader#Store misses write tagged entries and hits skip Payload]]
	it('store backend: miss writes value with tags, hit skips Payload', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'outside' })
		const map = new Map<string, unknown>()
		const store = {
			get: async (k: string) => map.get(k),
			name: 'map',
			set: vi.fn<CacheStore['set']>(async (k, v) => {
				map.set(k, v)
			}),
		}
		const reads: ReadInfo[] = []
		const cms = createCache(
			{ payload, store },
			{
				...m.internals,
				onRead: (i) => {
					reads.push(i)
				},
			},
		)
		const a = await cms.find({ collection: 'posts', where: { featured: { equals: true } } })
		const b = await cms.find({ collection: 'posts', where: { featured: { equals: true } } })
		expect(b).toStrictEqual(a)
		expect(calls).toHaveLength(1)
		expect(must(store.set.mock.calls[0], 'the store write')[2].tags).toStrictEqual(
			expect.arrayContaining([t.value('posts', 'featured', 'true'), t.doc('posts', 1, 'en')]),
		)
		expect(reads.map((r) => r.mode)).toStrictEqual(['store-miss', 'store-hit'])
		// Different arguments, different key
		await cms.find({ collection: 'posts', where: { featured: { equals: false } } })
		expect(calls).toHaveLength(2)
	})

	// @lat: [[tests#Reader#Store hits in a cache scope re-attach their tags]]
	it('store hit inside a cache scope re-attaches the stored tags', async () => {
		const { payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const map = new Map<string, unknown>()
		const store = {
			get: async (k: string) => map.get(k),
			name: 'map',
			set: async (k: string, v: unknown) => {
				map.set(k, v)
			},
		}
		const cms = createCache({ payload, store }, m.internals)
		await cms.findByID({ collection: 'posts', id: 1 })
		m.tagged.length = 0
		await cms.findByID({ collection: 'posts', id: 1 })
		expect(m.tagged).toContain(t.doc('posts', 1, 'en'))
	})

	// @lat: [[tests#Reader#A failing store never breaks reads]]
	it('a failing store never breaks reads', async () => {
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
		const found = await cms.find({ collection: 'posts' })
		expect(found.docs).toHaveLength(2)
		expect(payload.logger.warn).toHaveBeenCalledWith(expect.stringContaining('store broken'))
	})

	// @lat: [[tests#Reader#The reader works without Next.js]]
	it('works without Next.js at all', async () => {
		const { payload } = fakePayload()
		const cms = createCache(
			{ payload },
			{ loadNextCache: async () => null, loadNextHeaders: async () => null },
		)
		const header = await cms.findGlobal({ slug: 'header' })
		expect(header.nav).toStrictEqual([])
	})

	// @lat: [[tests#Reader#Tag helpers attach custom tags]]
	it('tags() and tag() helpers', async () => {
		const { payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const cms = createCache({ payload }, m.internals)
		const tags = await cms.tags()
		await cms.tag(tags.custom('navigation'))
		expect(m.tagged).toContain('pc:x:navigation')
	})
})

describe('probe against the installed Next.js', () => {
	// @lat: [[tests#Reader#Scope detection matches the installed Next.js]]
	it('classifies the real cacheTag errors: Cache Components off, and outside a cache scope', async () => {
		const mod = await import('next/cache.js')
		// Next.js reads this flag on every cacheTag() call to know whether Cache Components is on.
		const flag = '__NEXT_USE_CACHE'
		try {
			vi.stubEnv(flag, undefined)
			expect(probe(mod, 'pc:all')).toBe('disabled')
			vi.stubEnv(flag, 'true')
			expect(probe(mod, 'pc:all')).toBe('outside')
		} finally {
			vi.unstubAllEnvs()
		}
	})
})
