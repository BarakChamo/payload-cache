import { AsyncLocalStorage } from 'node:async_hooks'

import type { SanitizedConfig } from 'payload'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { field } from '../../src/core/guards.js'
import { createTagger } from '../../src/core/tags.js'
import { probe } from '../../src/next/reader-support.js'
import type { CacheStore, ReaderInternals, ReadInfo } from '../../src/next/reader.js'
import { createCache } from '../../src/next/reader.js'
import { nextEnv, setNextEnvForTests } from '../../src/plugin/next-env.js'
import { makeConfig } from '../fixtures/config.js'
import { must } from './helpers.js'

const t = createTagger()
let config: SanitizedConfig

beforeAll(async () => {
	// Next.js's server runtime installs this global; its work-unit storage needs it to load.
	Object.assign(globalThis, { AsyncLocalStorage })
	// `cms.as()` needs read.users on somewhere.
	config = await makeConfig({
		collections: { posts: { read: { users: true } } },
		name: 'unit_reader',
	})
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

	// @lat: [[tests#Reader#Caller context reaches Payload and keys the cache]]
	it('forwards a caller context to Payload, keeps the read marker, and caches it apart', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'outside' })
		const map = new Map<string, unknown>()
		const store = {
			get: async (k: string) => map.get(k),
			name: 'map',
			set: async (k: string, v: unknown) => {
				map.set(k, v)
			},
		}
		const cms = createCache({ payload, store }, m.internals)
		await cms.find({ collection: 'posts', context: { payloadCacheRead: 'x', skipKV: true } })
		await cms.findByID({ collection: 'posts', context: { skipKV: true }, id: 1 })
		await cms.findGlobal({ context: { skipKV: true }, slug: 'header' })
		for (const call of calls) {
			expect(field(call.args, 'context')).toStrictEqual({
				payloadCacheRead: 'reader',
				skipKV: true,
			})
		}
		await cms.find({ collection: 'posts' })
		await cms.find({ collection: 'posts', context: { payloadCacheRead: 'x', skipKV: true } })
		// The read without context is a new entry; the repeat with context is a store hit.
		expect(calls).toHaveLength(4)
		expect(field(calls[3]?.args, 'context')).toStrictEqual({ payloadCacheRead: 'reader' })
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

	// @lat: [[tests#Reader#A store no transport expires is not used]]
	it('reads uncached, with a warning, when the plugin transport does not expire the store', async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'outside' })
		const set = vi.fn<CacheStore['set']>()
		const store = { expiredBy: 'vercel-runtime-cache', get: async () => null, name: 'rc', set }
		const cms = createCache({ payload, store }, m.internals)
		await cms.find({ collection: 'posts' })
		await cms.find({ collection: 'posts' })
		expect(calls).toHaveLength(2)
		expect(set).not.toHaveBeenCalled()
		expect(payload.logger.warn).toHaveBeenCalledTimes(1)
		expect(payload.logger.warn).toHaveBeenCalledWith(
			expect.stringContaining(
				"createCache: store 'rc' is expired only by the 'vercel-runtime-cache' transport, but the plugin's transport is 'next'",
			),
		)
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

describe('cms.as(user)', () => {
	// @lat: [[tests#Reader#Reading as a user applies that user's access and tags]]
	it("reads with the user's access, loaded fresh, and adds the user's and signed-in tags", async () => {
		const { calls, payload } = fakePayload()
		const m = scopeModules({ mode: 'scope' })
		const cms = createCache({ access: 'override', payload }, m.internals)
		await cms.as({ collection: 'users', id: 5 }).find({ collection: 'posts', depth: 1 })
		expect(calls[0]).toMatchObject({
			args: { collection: 'users', depth: 0, id: 5, overrideAccess: true },
			method: 'findByID',
		})
		expect(calls[1]?.method).toBe('find')
		expect(field(calls[1]?.args, 'overrideAccess')).toBe(false)
		expect(field(field(calls[1]?.args, 'user'), 'collection')).toBe('users')
		expect(m.tagged).toStrictEqual(
			expect.arrayContaining([
				t.doc('posts', 1, 'en'),
				t.doc('users', 5),
				t.signedIn('collection', 'posts'),
				t.signedIn('collection', 'authors'),
			]),
		)
	})

	// @lat: [[tests#Reader#Reading as a user keys caches by user]]
	it('keeps store and unstable_cache entries apart per user', async () => {
		const { payload } = fakePayload()
		const m = scopeModules({ mode: 'disabled' })
		const keys: string[] = []
		const store = {
			get: async () => null,
			name: 'map',
			set: async (k: string) => {
				keys.push(k)
			},
		}
		const cms = createCache({ payload, store }, m.internals)
		await cms.find({ collection: 'posts' })
		await cms.as({ collection: 'users', id: 5 }).find({ collection: 'posts' })
		await cms.as({ collection: 'users', id: 6 }).find({ collection: 'posts' })
		expect(new Set(keys).size).toBe(3)
		const unstable = createCache({ payload }, m.internals)
		await unstable.as({ collection: 'users', id: 5 }).find({ collection: 'posts' })
		const [key] = must(m.unstable.mock.calls[0], 'the unstable_cache call')
		expect(key?.join('|')).toContain('users:5')
	})

	// @lat: [[tests#Reader#Reading as a non-auth collection is refused]]
	it('refuses a collection without auth', async () => {
		const { payload } = fakePayload()
		const cms = createCache({ payload }, scopeModules({ mode: 'scope' }).internals)
		await expect(
			cms.as({ collection: 'posts', id: 1 }).find({ collection: 'posts' }),
		).rejects.toThrow(/not an auth collection/u)
	})

	// @lat: [[tests#Reader#Reading as a user needs read.users]]
	it('refuses to read as a user when the plugin has read.users off everywhere', async () => {
		const { payload } = fakePayload()
		const custom = { payloadCache: { signedInReads: false } }
		const cms = createCache(
			{ payload: { ...payload, config: { ...config, custom } } },
			scopeModules({ mode: 'scope' }).internals,
		)
		await expect(
			cms.as({ collection: 'users', id: 5 }).find({ collection: 'posts' }),
		).rejects.toThrow(/read\.users/u)
	})
})

describe('read.maxAge', () => {
	afterEach(() => {
		setNextEnvForTests()
	})

	// @lat: [[tests#Reader#Reads never outlive read.maxAge]]
	it('lowers a longer cache scope, caps unstable_cache and store entries, and leaves shorter scopes alone', async () => {
		const { payload } = fakePayload()
		const cacheLife = vi.fn<(p: { revalidate?: number }) => void>()
		const m = scopeModules({ mode: 'scope' })
		const internals = {
			...m.internals,
			loadNextCache: async () => ({ ...(await m.internals.loadNextCache?.()), cacheLife }),
		}
		let revalidate = 2_592_000
		setNextEnvForTests({ scopeRevalidate: async () => revalidate })
		const cms = createCache({ payload }, internals)
		await cms.find({ collection: 'posts' })
		expect(cacheLife).toHaveBeenCalledExactlyOnceWith({ revalidate: 86_400 })
		revalidate = 900
		await cms.find({ collection: 'posts' })
		expect(cacheLife).toHaveBeenCalledTimes(1)

		const disabled = scopeModules({ mode: 'disabled' })
		await createCache({ payload }, disabled.internals).find({ collection: 'posts' })
		expect(must(disabled.unstable.mock.calls[0], 'the unstable_cache call')[1]?.revalidate).toBe(
			86_400,
		)

		const set = vi.fn<CacheStore['set']>(async () => {})
		const store = { get: async () => null, name: 'map', set }
		await createCache({ payload, store }, scopeModules({ mode: 'outside' }).internals).find({
			collection: 'posts',
		})
		expect(must(set.mock.calls[0], 'the store write')[2].ttl).toBe(86_400)
	})

	// @lat: [[tests#Reader#An unreadable scope lifetime warns once]]
	it('warns once, and does not call cacheLife, when the scope revalidate cannot be read', async () => {
		const { payload } = fakePayload()
		const cacheLife = vi.fn<(p: { revalidate?: number }) => void>()
		const m = scopeModules({ mode: 'scope' })
		const internals = {
			...m.internals,
			loadNextCache: async () => ({ ...(await m.internals.loadNextCache?.()), cacheLife }),
		}
		setNextEnvForTests({ scopeRevalidate: async () => null })
		const cms = createCache({ payload }, internals)
		await cms.find({ collection: 'posts' })
		await cms.find({ collection: 'posts' })
		expect(cacheLife).not.toHaveBeenCalled()
		const warnings = payload.logger.warn.mock.calls.filter(([msg]) => msg.includes('read.maxAge'))
		expect(warnings).toHaveLength(1)
	})
})

describe('probe against the installed Next.js', () => {
	// @lat: [[tests#Reader#Scope lifetime reads what the installed Next.js writes]]
	it('reads the revalidate that the real cacheLife() records on a cache scope', async () => {
		const { cacheLife } = await import('next/cache.js')
		const { workUnitAsyncStorage } =
			await import('next/dist/server/app-render/work-unit-async-storage.external.js')
		// The fields Next.js 16.5 creates a "use cache" store with (use-cache-wrapper.js).
		const store = { explicitRevalidate: undefined, revalidate: 900, type: 'cache' }
		const scope = async () => {
			const before = await nextEnv().scopeRevalidate()
			cacheLife({ revalidate: 2_592_000 })
			return [before, await nextEnv().scopeRevalidate()]
		}
		vi.stubEnv('__NEXT_USE_CACHE', 'true')
		try {
			const read = await workUnitAsyncStorage.run(
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields cacheLife() and the plugin read
				store as never,
				scope,
			)
			expect(read).toStrictEqual([900, 2_592_000])
		} finally {
			vi.unstubAllEnvs()
		}
	})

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
