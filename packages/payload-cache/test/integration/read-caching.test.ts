/**
 * @description Opt-in caching for reads outside `createCache`, against a real Payload instance:
 *
 * - `read.tag`: plain Local API reads inside a (fake) "use cache" scope get tags; off by default and
 *   per collection.
 * - `read.http`: `createPublicApiRoute` serves anonymous REST reads with CDN headers.
 * - `read.localApi` (experimental): page-render reads go through `unstable_cache`; reads with `req`,
 *   in server actions or in the admin are never cached.
 */
import type { Config, Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createTagger } from '../../src/core/tags.js'
import { createPublicApiRoute } from '../../src/next/public-api.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { getRuntime, payloadCache } from '../../src/plugin/index.js'
import type { WorkInfo } from '../../src/plugin/next-env.js'
import { setNextEnvForTests } from '../../src/plugin/next-env.js'
import { preflight } from '../../src/plugin/preflight.js'
import { createRemoteClient } from '../../src/remote/index.js'
import { dbKind } from '../fixtures/config.js'
import { graphqlHandler } from '../fixtures/graphql.js'
import type { TestPayload } from '../fixtures/payload.js'
import { startPayload } from '../fixtures/payload.js'
import { must } from '../unit/helpers.js'

const tg = createTagger()

let work: WorkInfo
let tagged: string[]
const unstableCalls: { key: string[]; tags: string[] }[] = []
const unstableStore = new Map<string, unknown>()

/** @description An in-memory `unstable_cache`: runs `fn` once per key and records the key and tags. */
function fakeUnstableCache<T extends (...args: unknown[]) => Promise<unknown>>(
	fn: T,
	key: string[] = [],
	options: { tags?: string[] } = {},
): T {
	const cached = async () => {
		unstableCalls.push({ key, tags: options.tags ?? [] })
		const k = key.join('|')
		if (!unstableStore.has(k)) {
			unstableStore.set(k, await fn())
		}
		return unstableStore.get(k)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake ignores arguments, so it cannot satisfy every `T` the real signature allows
	return cached as T
}

/**
 * @description The value at a path of keys in parsed JSON, or `undefined` when the path is not
 * there.
 */
function at(value: unknown, ...path: string[]): unknown {
	let current = value
	for (const key of path) {
		if (typeof current !== 'object' || current === null) {
			return undefined
		}
		current = Reflect.get(current, key)
	}
	return current
}

/** @description The `key` of every item of a list. */
function pluck(list: unknown, key: string): unknown[] {
	if (!Array.isArray(list)) {
		throw new TypeError('expected a list')
	}
	const items: unknown[] = list
	return items.map((item) => at(item, key))
}

/** @description The id of a created or fetched document. */
function idOf(doc: unknown): number | string {
	const id = at(doc, 'id')
	if (typeof id === 'string' || typeof id === 'number') {
		return id
	}
	throw new TypeError('document has no id')
}

/** @description The `Cache-Tag` header of a response, split into tags. */
function tagsOf(res: Response): string[] {
	const header = res.headers.get('Cache-Tag')
	if (header === null) {
		throw new Error('response has no Cache-Tag header')
	}
	return header.split(',')
}

/** @description The first argument of every call of a logger spy that contains `needle`. */
function loggedWith(spy: { mock: { calls: unknown[][] } }, needle: string): string[] {
	return spy.mock.calls.map((c) => String(c[0])).filter((message) => message.includes(needle))
}

/** @description The status of a response that is still pending. */
async function statusOf(pending: Promise<Response>): Promise<number> {
	const res = await pending
	return res.status
}

/** @description An id no document has, in the shape the database in use expects. */
const MISSING_ID = dbKind === 'mongo' ? '0123456789abcdef01234567' : 999_999

/** @description One aliased GraphQL read of 25 posts. */
function postsPage(n: number): string {
	return `p${n}: Posts(limit: 25, page: ${n}, sort: "slug") { docs { slug } }`
}

function fakeNext() {
	setNextEnvForTests({
		loadCache: async () => ({
			cacheTag: (...tags: string[]) => {
				if (work.kind !== 'cache-scope') {
					throw new Error('cacheTag outside scope')
				}
				tagged.push(...tags)
			},
			unstable_cache: fakeUnstableCache,
		}),
		work: async () => work,
	})
}

async function seedPost(p: Payload, slug: string, status: 'draft' | 'published' = 'published') {
	return p.create({
		collection: 'posts',
		data: { _status: status, slug, title: slug },
		locale: 'en',
		overrideAccess: true,
	})
}

function resetState() {
	work = { kind: 'none' }
	tagged = []
	unstableCalls.length = 0
	unstableStore.clear()
}

// Also before the first hook of each suite and after each test: a suite's own setup must not
// inherit the previous test's work scope.
beforeAll(resetState)
beforeEach(resetState)
afterEach(resetState)

afterAll(() => {
	setNextEnvForTests()
})

describe('read caching off by default', () => {
	let t: TestPayload
	beforeAll(async () => {
		fakeNext()
		t = await startPayload('reads_off')
		await t.reset()
		await seedPost(t.payload, 'hello')
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#Read caching is off by default]]
	it('Given no read options, when payload.find runs in a cache scope, then nothing is tagged', async () => {
		work = { kind: 'cache-scope' }
		await t.payload.find({ collection: 'posts', overrideAccess: false })
		expect(tagged).toStrictEqual([])
	})
})

describe('access control warning', () => {
	let t: TestPayload
	beforeAll(async () => {
		fakeNext()
		t = await startPayload('reads_access', {
			collections: { users: { read: { localApi: true } } },
			read: { tag: true },
		})
		await t.reset()
		await seedPost(t.payload, 'hello')
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#Overridden access on partly readable collections warns]]
	it('Given a collection anonymous visitors may only partly read, when a cache scope reads it with overrideAccess: true, then a warning says so once', async () => {
		const warn = vi.spyOn(t.payload.logger, 'warn')
		work = { kind: 'cache-scope' }
		// Explicit: Payload 3 defaults to overrideAccess: true, Payload 4 to false.
		await t.payload.find({ collection: 'posts', overrideAccess: true })
		await t.payload.find({ collection: 'posts', overrideAccess: true })
		const warnings = loggedWith(warn, 'overrideAccess: true')
		expect(warnings).toHaveLength(1)
		expect(warnings.at(0)).toContain("skips posts's read access")
		warn.mockRestore()
	})

	// @lat: [[tests#Read caching scenarios#Safe reads do not warn]]
	it('Given overrideAccess: false, or a collection anyone may read, when a cache scope reads it, then there is no warning', async () => {
		const warn = vi.spyOn(t.payload.logger, 'warn')
		work = { kind: 'cache-scope' }
		await t.payload.find({ collection: 'categories', overrideAccess: false })
		await t.payload.find({ collection: 'authors', overrideAccess: true })
		await t.payload.findGlobal({ overrideAccess: true, slug: 'header' })
		expect(loggedWith(warn, 'overrideAccess: true')).toHaveLength(0)
		warn.mockRestore()
	})

	// @lat: [[tests#Read caching scenarios#Local API caching warns about overridden access too]]
	it('Given read.localApi, when a page render caches a read with overrideAccess: true, then the same warning applies', async () => {
		const warn = vi.spyOn(t.payload.logger, 'warn')
		work = { kind: 'render', route: '/(frontend)/page' }
		await t.payload.find({ collection: 'users', overrideAccess: true })
		expect(unstableCalls).toHaveLength(1)
		const warnings = loggedWith(warn, 'overrideAccess: true')
		expect(warnings).toHaveLength(1)
		expect(warnings.at(0)).toContain("skips users's read access")
		warn.mockRestore()
	})
})

describe('read.tag per collection', () => {
	let t: TestPayload
	let postId: number | string
	beforeAll(async () => {
		fakeNext()
		t = await startPayload('reads_tag', { collections: { posts: { read: { tag: true } } } })
		await t.reset()
		postId = idOf(await seedPost(t.payload, 'hello'))
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#Opted-in reads get document and query tags]]
	it('Given posts opted in, when a post is read in a cache scope, then its document and query tags are attached', async () => {
		work = { kind: 'cache-scope' }
		await t.payload.find({
			collection: 'posts',
			overrideAccess: false,
			where: { slug: { equals: 'hello' } },
		})
		expect(tagged).toContain(tg.all())
		expect(tagged).toContain(tg.doc('posts', postId, 'en'))
	})

	// @lat: [[tests#Read caching scenarios#Collections not opted in are not tagged]]
	it('Given a collection that is not opted in, when it is read in a cache scope, then nothing is tagged', async () => {
		work = { kind: 'cache-scope' }
		await t.payload.find({ collection: 'categories', overrideAccess: false })
		expect(tagged).toStrictEqual([])
	})

	// @lat: [[tests#Read caching scenarios#Reads outside a scope are untouched]]
	it('Given a read outside a cache scope, when it runs, then nothing is tagged and the result is unchanged', async () => {
		work = { kind: 'render' }
		const res = await t.payload.find({ collection: 'posts', overrideAccess: false })
		expect(tagged).toStrictEqual([])
		expect(pluck(res.docs, 'slug')).toStrictEqual(['hello'])
	})

	// @lat: [[tests#Read caching scenarios#Uncached page renders get one notice]]
	it('Given a page render outside "use cache", when posts are read, then a notice says so once per route and collection', async () => {
		const info = vi.spyOn(t.payload.logger, 'info')
		work = { kind: 'render', route: '/(frontend)/posts/[slug]/page' }
		await t.payload.find({ collection: 'posts', overrideAccess: false })
		await t.payload.find({ collection: 'posts', overrideAccess: false })
		const notices = loggedWith(info, 'ran outside "use cache"')
		expect(notices).toHaveLength(1)
		expect(notices.at(0)).toContain('/(frontend)/posts/[slug]/page')
		info.mockRestore()
	})

	// @lat: [[tests#Read caching scenarios#Server actions and admin renders get no notice]]
	it('Given a server action or an admin render, when posts are read, then there is no notice', async () => {
		const info = vi.spyOn(t.payload.logger, 'info')
		work = { kind: 'action', route: '/(frontend)/api/like/route' }
		await t.payload.find({ collection: 'posts', overrideAccess: false })
		work = { kind: 'render', route: '/(payload)/admin/[[...segments]]/page' }
		await t.payload.find({ collection: 'posts', overrideAccess: false })
		expect(loggedWith(info, 'ran outside "use cache"')).toHaveLength(0)
		info.mockRestore()
	})

	// @lat: [[tests#Read caching scenarios#Missing documents are tagged anyway]]
	it('Given a missing document, when findByID runs in a cache scope, then the document tag is attached anyway', async () => {
		work = { kind: 'cache-scope' }
		const doc = await t.payload.findByID({
			collection: 'posts',
			disableErrors: true,
			id: MISSING_ID,
			overrideAccess: false,
		})
		expect(doc).toBeNull()
		expect(tagged).toContain(tg.doc('posts', MISSING_ID, 'en'))
	})

	// @lat: [[tests#Read caching scenarios#Globals without read options are not tagged]]
	it('Given a global without read options, when it is read in a cache scope, then nothing is tagged', async () => {
		work = { kind: 'cache-scope' }
		await t.payload.findGlobal({ slug: 'header' })
		expect(tagged).toStrictEqual([])
	})
})

describe('read.http: createPublicApiRoute', () => {
	let t: TestPayload
	let GET: ReturnType<typeof createPublicApiRoute>
	const call = async (path: string, init?: RequestInit) => {
		const [route = ''] = path.split('?')
		return GET(new Request(`http://localhost/public-api/${path}`, init), {
			params: { slug: route.split('/') },
		})
	}

	beforeAll(async () => {
		fakeNext()
		t = await startPayload('reads_http', {
			collections: {
				posts: {
					read: {
						http: {
							clientMaxAge: 30,
							clientStaleWhileRevalidate: 300,
							maxAge: 60,
							staleWhileRevalidate: 120,
						},
					},
				},
			},
			globals: { header: { read: { http: true } } },
		})
		await t.reset()
		await seedPost(t.payload, 'hello')
		await seedPost(t.payload, 'secret', 'draft')
		GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#Anonymous lists get CDN headers and tags]]
	it('Given an opted-in collection, when it is listed anonymously, then the response carries CDN cache headers and tags', async () => {
		const res = await call('posts?where[slug][equals]=hello&depth=0')
		expect(res.status).toBe(200)
		const body: unknown = await res.json()
		expect(pluck(at(body, 'docs'), 'slug')).toStrictEqual(['hello'])
		expect(res.headers.get('CDN-Cache-Control')).toBe('max-age=60, stale-while-revalidate=120')
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=30, stale-while-revalidate=300')
		const tags = tagsOf(res)
		expect(tags).toContain(tg.all())
		expect(tags.some((x) => x.startsWith(`${tg.base}:v:posts:slug=`))).toBe(true)
		expect(res.headers.get('X-Payload-Cache')).toBe('cacheable')
	})

	// @lat: [[tests#Read caching scenarios#A lifetime limits the CDN and the store entry]]
	it('Given a lifetime, when the route answers, then the CDN max-age and the store entry end with it, and 0 is not cached', async () => {
		const ttls: (number | undefined)[] = []
		const store = {
			get: async () => null,
			name: 'test',
			set: async (_key: string, _value: unknown, { ttl }: { ttl?: number }) => {
				ttls.push(ttl)
			},
		}
		const route = async (lifetime: { lifetime?: () => number } = {}) =>
			createPublicApiRoute({
				config: t.payload.config,
				payloadInstanceCacheKey: t.key,
				store,
				...lifetime,
			})(new Request('http://localhost/public-api/posts?depth=0'), {
				params: { slug: ['posts'] },
			})
		// Without one the entry lives as long as the collection's `http.maxAge`, not `read.maxAge`.
		const plain = await route()
		expect(plain.headers.get('CDN-Cache-Control')).toBe('max-age=60, stale-while-revalidate=120')
		const soon = await route({ lifetime: () => 5.9 })
		expect(soon.headers.get('CDN-Cache-Control')).toBe('max-age=5, stale-while-revalidate=0')
		const later = await route({ lifetime: () => 3600 })
		expect(later.headers.get('CDN-Cache-Control')).toBe('max-age=60, stale-while-revalidate=0')
		expect(ttls).toStrictEqual([60, 5, 60])
		const over = await route({ lifetime: () => 0 })
		expect(over.headers.get('X-Payload-Cache')).toBe('skipped; lifetime is over')
		expect(over.headers.get('Cache-Control')).toBe('private, no-store')
		expect(ttls).toHaveLength(3)
	})

	// @lat: [[tests#Read caching scenarios#The public route ignores credentials and hides drafts]]
	it('Given credentials on the request, when the route answers, then they are ignored and drafts stay hidden', async () => {
		const res = await call('posts?depth=0', {
			headers: { Authorization: 'users API-Key nope', Cookie: 'payload-token=nope' },
		})
		const body: unknown = await res.json()
		expect(pluck(at(body, 'docs'), 'slug')).toStrictEqual(['hello'])
	})

	// @lat: [[tests#Read caching scenarios#The public route refuses draft requests]]
	it('Given draft=true, when the route answers, then it is refused and not cacheable', async () => {
		const res = await call('posts?draft=true&depth=0')
		expect(res.status).toBe(400)
		expect(res.headers.get('CDN-Cache-Control')).toBeNull()
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
	})

	// @lat: [[tests#Read caching scenarios#Over-limit queries are refused before reading]]
	it('Given query parameters beyond the limits, when the route answers, then it refuses them with 400 before reading', async () => {
		const refused = [
			'nocache=123',
			'depth=3',
			'depth=x',
			'limit=101',
			'limit=0',
			'pagination=false',
			'trash=true',
		]
		const refusals: { cache: null | string; query: string; status: number }[] = []
		for (const query of refused) {
			const res = await call(`posts?${query}`)
			refusals.push({
				cache: res.headers.get('X-Payload-Cache'),
				query,
				status: res.status,
			})
		}
		expect(refusals).toStrictEqual(
			refused.map((query) => ({ cache: 'skipped; status 400', query, status: 400 })),
		)
		const allowed = [
			'depth=2&limit=100&page=1&sort=-title',
			'where[slug][equals]=hello&select[title]=true&locale=en',
		]
		const accepted: { query: string; status: number }[] = []
		for (const query of allowed) {
			const res = await call(`posts?${query}`)
			accepted.push({ query, status: res.status })
		}
		expect(accepted).toStrictEqual(allowed.map((query) => ({ query, status: 200 })))
	})

	// @lat: [[tests#Read caching scenarios#Custom limits and parameters apply]]
	it('Given custom limits and parameters, when the route answers, then they apply', async () => {
		const custom = createPublicApiRoute({
			config: t.payload.config,
			maxDepth: 3,
			maxLimit: 5,
			params: ['depth', 'limit', 'trash'],
			payloadInstanceCacheKey: t.key,
		})
		const get = async (q: string) =>
			custom(new Request(`http://localhost/public-api/posts?${q}`), { params: { slug: ['posts'] } })
		await expect(statusOf(get('depth=3'))).resolves.toBe(200)
		await expect(statusOf(get('limit=6'))).resolves.toBe(400)
		await expect(statusOf(get('trash=true'))).resolves.toBe(200)
		await expect(statusOf(get('sort=title'))).resolves.toBe(400)
	})

	// @lat: [[tests#Read caching scenarios#Collections without read.http answer 404]]
	it('Given a collection without read.http, when it is requested, then the route answers 404', async () => {
		await expect(statusOf(call('categories'))).resolves.toBe(404)
	})

	// @lat: [[tests#Read caching scenarios#Non-read endpoints answer 404]]
	it('Given a non-read endpoint under an opted-in collection, when it is requested, then the route answers 404', async () => {
		await expect(statusOf(call('posts/versions'))).resolves.toBe(404)
		await expect(statusOf(call('posts/me'))).resolves.toBe(404)
	})

	// @lat: [[tests#Read caching scenarios#Opted-in globals are cacheable over REST]]
	it('Given an opted-in global, when it is read, then it is cacheable with its global tag', async () => {
		const res = await call('globals/header')
		expect(res.status).toBe(200)
		expect(tagsOf(res)).toContain(tg.global('header', 'en'))
		// Without client options, browsers revalidate every time.
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate')
	})

	// @lat: [[tests#Read caching scenarios#Missing documents give an uncacheable 404]]
	it('Given a missing document, when it is requested, then the 404 is not cacheable', async () => {
		const res = await call(`posts/${MISSING_ID}`)
		expect(res.status).toBe(404)
		expect(res.headers.get('CDN-Cache-Control')).toBeNull()
		expect(res.headers.get('X-Payload-Cache')).toBe('skipped; status 404')
	})
})

describe('read.http: responses with too many tags', () => {
	// @lat: [[tests#Read caching scenarios#Large REST lists collapse and stay cacheable]]
	it('Given a REST list of many documents, when the route answers, then the read itself collapses to collection tags and stays cacheable', async () => {
		fakeNext()
		work = { kind: 'none' }
		const t = await startPayload('reads_http_many', { read: { http: true } })
		try {
			await t.reset()
			for (let i = 0; i < 150; i += 1) {
				await t.payload.create({
					collection: 'posts',
					context: { payloadCache: false },
					data: { _status: 'published', slug: `p-${i}`, title: `P ${i}` },
					locale: 'en',
					overrideAccess: true,
				})
			}
			const GET = createPublicApiRoute({
				config: t.payload.config,
				graphql: graphqlHandler(t.key),
				maxLimit: 200,
				payloadInstanceCacheKey: t.key,
			})
			const rest = await GET(new Request('http://localhost/public-api/posts?limit=150&depth=0'), {
				params: { slug: ['posts'] },
			})
			expect(rest.status).toBe(200)
			const restBody: unknown = await rest.json()
			expect(at(restBody, 'docs')).toHaveLength(150)
			expect(rest.headers.get('X-Payload-Cache')).toBe('cacheable')
			const restTags = tagsOf(rest)
			expect(restTags).toContain(tg.collection('posts'))
			expect(restTags.some((x) => x.startsWith(`${tg.base}:d:`))).toBe(false)

			// Six reads of 25 documents each stay under the per-read budget, but not under 128 together.
			const query = `{ ${[1, 2, 3, 4, 5, 6].map((n) => postsPage(n)).join(' ')} }`
			const res = await GET(
				new Request(`http://localhost/public-api/graphql?query=${encodeURIComponent(query)}`),
				{ params: { slug: ['graphql'] } },
			)
			expect(res.status).toBe(200)
			expect(res.headers.get('X-Payload-Cache')).toBe('cacheable; collapsed to collection tags')
			const tags = tagsOf(res)
			expect(tags.length).toBeLessThanOrEqual(128)
			expect(tags).toStrictEqual(
				expect.arrayContaining([tg.all(), tg.collection('posts'), tg.scope('posts')]),
			)
			expect(tags.some((x) => x.startsWith(`${tg.base}:d:`))).toBe(false)
			// Any post write purges it.
			t.transport.clear()
			const one = await t.payload.find({ collection: 'posts', limit: 1, overrideAccess: true })
			await t.payload.update({
				collection: 'posts',
				data: { title: 'changed' },
				id: idOf(one.docs.at(0)),
				overrideAccess: true,
			})
			await waitForInvalidations()
			expect([...t.transport.all].some((x) => tags.includes(x))).toBe(true)
		} finally {
			await t.destroy()
		}
	})
})

/** @description A plugin that adds a collection; ordered after `payloadCache()` by the test. */
const addLateCollection = (config: Config): Config => ({
	...config,
	collections: [
		...(config.collections ?? []),
		{ access: { read: () => true }, fields: [{ name: 'note', type: 'text' }], slug: 'late-notes' },
	],
})

describe('read.http: joins, untracked collections and late collections', () => {
	// @lat: [[tests#Read caching scenarios#A large list with empty joins is expired by the first joined document]]
	it('Given a list of many authors without posts, when one gets its first post, then the write sends a tag of the cached list', async () => {
		fakeNext()
		const t = await startPayload('reads_http_joins', { read: { http: true } })
		try {
			await t.reset()
			const authors = []
			for (let i = 0; i < 80; i += 1) {
				authors.push(
					await t.payload.create({
						collection: 'authors',
						context: { payloadCache: false },
						data: { name: `A ${i}`, slug: `a-${i}` },
						overrideAccess: true,
					}),
				)
			}
			const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			const res = await GET(new Request('http://localhost/public-api/authors?limit=80&depth=0'), {
				params: { slug: ['authors'] },
			})
			expect(res.status).toBe(200)
			expect(res.headers.get('X-Payload-Cache')).toMatch(/^cacheable/u)
			const tags = tagsOf(res)
			expect(tags.length).toBeLessThanOrEqual(128)
			// The joined collection is still a dependency, without one tag per author.
			expect(tags).toContain(tg.scope('posts'))
			expect(tags.filter((x) => x.startsWith(`${tg.base}:v:posts:`))).toStrictEqual([])
			t.transport.clear()
			await t.payload.create({
				collection: 'posts',
				data: { _status: 'published', author: idOf(authors.at(40)), slug: 'first', title: 'First' },
				locale: 'en',
				overrideAccess: true,
			})
			await waitForInvalidations()
			expect([...t.transport.all].some((x) => tags.includes(x))).toBe(true)
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#Populated documents of untracked collections add no tags]]
	it('Given an untracked collection, when a response populates its documents, then no tag names it and the response stays cacheable', async () => {
		fakeNext()
		const t = await startPayload('reads_http_untracked', {
			collections: { authors: false, posts: { read: { http: true } } },
		})
		try {
			await t.reset()
			const author = await t.payload.create({
				collection: 'authors',
				data: { name: 'Ada', slug: 'ada' },
				overrideAccess: true,
			})
			await t.payload.create({
				collection: 'posts',
				data: { _status: 'published', author: idOf(author), slug: 'hello', title: 'Hello' },
				locale: 'en',
				overrideAccess: true,
			})
			const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			const tagsAt = async (depth: number) => {
				const res = await GET(new Request(`http://localhost/public-api/posts?depth=${depth}`), {
					params: { slug: ['posts'] },
				})
				expect(res.headers.get('X-Payload-Cache')).toBe('cacheable')
				return tagsOf(res)
			}
			// Populated (depth 1) and as a bare id (depth 0).
			const populated = await tagsAt(1)
			const bare = await tagsAt(0)
			expect(populated.filter((x) => x.includes(':authors'))).toStrictEqual([])
			expect(bare.filter((x) => x.includes(':authors'))).toStrictEqual([])
			expect(populated).toContain(tg.scope('posts'))
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#A collection another plugin adds later is reported]]
	it('Given a plugin that adds a collection after payloadCache ran, when the app starts, then the start-up check names it', async () => {
		fakeNext()
		const options = {}
		const t = await startPayload('reads_late_collection', {
			extra: {
				plugins: [payloadCache(options), Object.assign(addLateCollection, { order: 2000 })],
			},
		})
		try {
			const warn = vi.spyOn(t.payload.logger, 'warn')
			preflight(t.payload, must(getRuntime(t.payload.config), 'the runtime'), options)
			expect(loggedWith(warn, 'added to the config after payloadCache() ran')).toStrictEqual([
				expect.stringContaining('late-notes was added'),
			])
		} finally {
			await t.destroy()
		}
	})
})

describe('read.http: GraphQL over GET', () => {
	let t: TestPayload
	let GET: ReturnType<typeof createPublicApiRoute>
	let authorId: number | string
	const gql = async (query: string, extra = '') =>
		GET(
			new Request(`http://localhost/public-api/graphql?query=${encodeURIComponent(query)}${extra}`),
			{ params: { slug: ['graphql'] } },
		)

	beforeAll(async () => {
		fakeNext()
		t = await startPayload('reads_graphql', {
			collections: { authors: { read: { http: true } }, posts: { read: { http: true } } },
			globals: { settings: { read: { http: true } } },
		})
		await t.reset()
		const author = await t.payload.create({
			collection: 'authors',
			data: { name: 'Ada', slug: 'ada' },
			overrideAccess: true,
		})
		authorId = idOf(author)
		await t.payload.create({
			collection: 'posts',
			data: { _status: 'published', author: authorId, slug: 'hello', title: 'Hello' },
			locale: 'en',
			overrideAccess: true,
		})
		await seedPost(t.payload, 'secret', 'draft')
		GET = createPublicApiRoute({
			config: t.payload.config,
			graphql: graphqlHandler(t.key),
			payloadInstanceCacheKey: t.key,
		})
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#GraphQL over GET is cacheable and purged by related edits]]
	it('Given a query of opted-in collections, when it is sent over GET, then the response is cacheable and an edit to a related document purges it', async () => {
		const res = await gql(
			'{ Posts(where: { slug: { equals: "hello" } }) { docs { title author { name } } } }',
		)
		expect(res.status).toBe(200)
		const body: unknown = await res.json()
		expect(at(body, 'data', 'Posts', 'docs')).toStrictEqual([
			{ author: { name: 'Ada' }, title: 'Hello' },
		])
		expect(res.headers.get('X-Payload-Cache')).toBe('cacheable')
		const tags = tagsOf(res)
		expect(tags.some((x) => x.startsWith(`${tg.base}:v:posts:slug=`))).toBe(true)
		t.transport.clear()
		await t.payload.update({
			collection: 'authors',
			data: { name: 'Ada L.' },
			id: authorId,
			overrideAccess: true,
		})
		await waitForInvalidations()
		expect([...t.transport.all].some((x) => tags.includes(x))).toBe(true)
	})

	// @lat: [[tests#Read caching scenarios#The remote client reads GraphQL through the route]]
	it('Given the remote client pointed at the route, when it sends a query twice, then it gets data, tags its scope and reuses the body on a 304', async () => {
		const answers: (null | string)[] = []
		const client = createRemoteClient({
			fetch: async (input, init) => {
				const request = new Request(input, init)
				const res = await GET(request, { params: { slug: ['graphql'] } })
				answers.push(`${res.status} ${res.headers.get('X-Payload-Cache')}`)
				return res
			},
			url: 'http://localhost/public-api',
		})
		const query = `query ($slug: String) {
			# one post
			Posts(where: { slug: { equals: $slug } }) { docs { title } }
		}`
		const first = await client.graphql(query, { slug: 'hello' })
		expect(at(first, 'Posts', 'docs')).toStrictEqual([{ title: 'Hello' }])
		await expect(client.graphql(query, { slug: 'hello' })).resolves.toStrictEqual(first)
		expect(answers).toStrictEqual(['200 cacheable', '304 not-modified; revalidated'])
		await expect(client.graphql('{ Nope { id } }')).rejects.toThrow(
			'answered with errors: Cannot query field',
		)
	})

	// @lat: [[tests#Read caching scenarios#GraphQL respects anonymous access]]
	it('Given anonymous access rules, when posts are queried, then drafts stay hidden', async () => {
		const res = await gql('{ Posts { docs { slug } } }')
		const body: unknown = await res.json()
		expect(pluck(at(body, 'data', 'Posts', 'docs'), 'slug')).toStrictEqual(['hello'])
	})

	// @lat: [[tests#Read caching scenarios#Opted-in globals are cacheable over GraphQL]]
	it('Given an opted-in global, when it is queried, then it is cacheable with its global tag', async () => {
		const res = await gql('{ Setting { siteName } }')
		expect(res.status).toBe(200)
		expect(tagsOf(res)).toContain(tg.global('settings'))
	})

	// @lat: [[tests#Read caching scenarios#Responses touching non-opted collections are not cacheable]]
	it('Given a query that also reads a collection without read.http, when it is sent, then the response is not cached and says why', async () => {
		const res = await gql('{ Categories { docs { title } } }')
		expect(res.status).toBe(200)
		expect(res.headers.get('Cache-Tag')).toBeNull()
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
		expect(res.headers.get('X-Payload-Cache')).toBe(
			'skipped; collection categories has no read.http',
		)
	})

	// @lat: [[tests#Read caching scenarios#GraphQL mutations over GET are refused]]
	it('Given a mutation over GET, when it is sent, then it is refused and nothing is written', async () => {
		const res = await gql(
			'mutation { createAuthor(data: { name: "Mallory", slug: "mallory" }) { id } }',
		)
		expect(res.status).not.toBe(200)
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
		const found = await t.payload.find({
			collection: 'authors',
			overrideAccess: true,
			where: { slug: { equals: 'mallory' } },
		})
		expect(found.totalDocs).toBe(0)
	})

	// @lat: [[tests#Read caching scenarios#Invalid GraphQL is not cacheable]]
	it('Given an invalid query or extra parameters, when they are sent, then the response is not cacheable', async () => {
		const invalid = await gql('{ Posts { docs { nope } } }')
		expect(invalid.headers.get('Cache-Control')).toBe('private, no-store')
		await expect(statusOf(gql('{ Posts { docs { slug } } }', '&nocache=1'))).resolves.toBe(400)
		await expect(statusOf(gql('{ Posts { docs { slug } } }', '&variables=notjson'))).resolves.toBe(
			400,
		)
	})

	// @lat: [[tests#Read caching scenarios#GraphQL is off unless configured]]
	it('Given a route without the graphql option, when /graphql is requested, then it answers 404', async () => {
		const plain = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
		const res = await plain(
			new Request('http://localhost/public-api/graphql?query=%7B__typename%7D'),
			{ params: { slug: ['graphql'] } },
		)
		expect(res.status).toBe(404)
	})
})

/**
 * @description Read access of a drafts-enabled global: signed-in users all of it, others once
 * published.
 */
const publishedOnly = ({ req }: { req: { user?: unknown } }) =>
	Boolean(req.user) || { _status: { equals: 'published' } }

describe('read.http: a global nobody may read yet', () => {
	// @lat: [[tests#Read caching scenarios#A global never published is tagged before its first publish]]
	it('Given a drafts-enabled global that was never published, when it is read anonymously, then the empty answer carries its global tag and the first publish sends it', async () => {
		fakeNext()
		const t = await startPayload('reads_http_unpublished', {
			extra: {
				globals: [
					{
						access: { read: publishedOnly },
						fields: [{ name: 'note', type: 'text' }],
						slug: 'footer',
						versions: { drafts: true },
					},
				],
			},
			read: { http: true },
		})
		try {
			const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			const res = await GET(new Request('http://localhost/public-api/globals/footer'), {
				params: { slug: ['globals', 'footer'] },
			})
			expect(res.status).toBe(200)
			expect(res.headers.get('X-Payload-Cache')).toBe('cacheable')
			const tags = tagsOf(res)
			expect(tags).toContain(tg.global('footer'))
			t.transport.clear()
			await t.payload.updateGlobal({
				data: { _status: 'published', note: 'hello' },
				overrideAccess: true,
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the global exists only in this test's config
				slug: 'footer' as 'settings',
			})
			await waitForInvalidations()
			expect([...t.transport.all].some((x) => tags.includes(x))).toBe(true)
		} finally {
			await t.destroy()
		}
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

	afterAll(async () => t.destroy())

	// @lat: [[tests#Read caching scenarios#Repeated render reads hit unstable_cache]]
	it('Given a page render, when posts are read twice, then the second read is served by unstable_cache with collection tags', async () => {
		work = { kind: 'render', route: '/(frontend)/page' }
		const a = await t.payload.find({ collection: 'posts', depth: 0 })
		const b = await t.payload.find({ collection: 'posts', depth: 0 })
		expect(b).toStrictEqual(a)
		expect(unstableCalls).toHaveLength(2)
		expect(unstableStore.size).toBe(1)
		expect(unstableCalls.at(0)?.tags).toContain(tg.collection('posts'))
	})

	// @lat: [[tests#Read caching scenarios#Reads with req bypass Local API caching]]
	it('Given a read with req, when it runs during a render, then it bypasses the cache', async () => {
		work = { kind: 'render', route: '/(frontend)/page' }
		// A partial req, as hooks pass along; Payload completes it.
		await t.payload.find({ collection: 'posts', depth: 0, req: { context: {} } })
		expect(unstableCalls).toHaveLength(0)
	})

	// @lat: [[tests#Read caching scenarios#Local API caching bypasses server actions and route handlers]]
	it('Given a server action or route handler, when posts are read, then they bypass the cache', async () => {
		work = { kind: 'action', route: '/(frontend)/api/thing/route' }
		await t.payload.find({ collection: 'posts', depth: 0 })
		expect(unstableCalls).toHaveLength(0)
	})

	// @lat: [[tests#Read caching scenarios#Admin renders bypass Local API caching]]
	it('Given an admin page render, when posts are read, then they bypass the cache', async () => {
		work = { kind: 'render', route: '/(payload)/admin/[[...segments]]/page' }
		await t.payload.find({ collection: 'posts', depth: 0 })
		expect(unstableCalls).toHaveLength(0)
	})

	// @lat: [[tests#Read caching scenarios#Collections without localApi bypass the cache]]
	it('Given a collection without localApi, when it is read during a render, then it bypasses the cache', async () => {
		work = { kind: 'render', route: '/(frontend)/page' }
		await t.payload.find({ collection: 'categories', depth: 0 })
		expect(unstableCalls).toHaveLength(0)
	})

	// @lat: [[tests#Read caching scenarios#Cache scopes tag instead of wrapping]]
	it('Given a cache scope, when posts are read, then they are tagged instead of wrapped', async () => {
		work = { kind: 'cache-scope' }
		await t.payload.find({ collection: 'posts', depth: 0 })
		expect(unstableCalls).toHaveLength(0)
		expect(tagged).toContain(tg.membership('posts'))
	})
})

describe('configuration combinations', () => {
	const posts = { collection: 'posts', overrideAccess: false } as const

	// @lat: [[tests#Read caching scenarios#Per-collection opt-out overrides plugin-wide read.tag]]
	it('Given read.tag plugin-wide with one collection opted out, when each is read in a cache scope, then only the opted-in ones are tagged', async () => {
		fakeNext()
		const t = await startPayload('reads_cfg_global', {
			collections: { categories: { read: { tag: false } } },
			read: { tag: true },
		})
		try {
			await t.reset()
			work = { kind: 'cache-scope' }
			tagged = []
			await t.payload.find(posts)
			expect(tagged).toContain(tg.membership('posts'))
			tagged = []
			await t.payload.find({ collection: 'categories', overrideAccess: false })
			expect(tagged).toStrictEqual([])
			tagged = []
			await t.payload.findGlobal({ slug: 'header' })
			expect(tagged).toContain(tg.global('header', 'en'))
			tagged = []
			const post = await seedPost(t.payload, 'distinct-a')
			await t.payload.findDistinct({
				collection: 'posts',
				field: 'slug',
				overrideAccess: false,
			})
			expect(tagged).toStrictEqual(
				expect.arrayContaining([tg.all(), tg.membership('posts'), tg.field('posts', 'slug')]),
			)
			// Changing a slug invalidates the distinct read.
			const read = new Set(tagged)
			work = { kind: 'none' }
			t.transport.clear()
			await t.payload.update({
				collection: 'posts',
				data: { slug: 'distinct-b' },
				id: idOf(post),
				overrideAccess: true,
			})
			await waitForInvalidations()
			expect([...t.transport.all].some((x) => read.has(x))).toBe(true)
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#Custom prefix and namespace reach every tag]]
	it('Given a custom prefix and namespace, when reads are tagged and served over HTTP, then every tag uses them', async () => {
		fakeNext()
		const t = await startPayload('reads_cfg_ns', {
			namespace: 'site',
			prefix: 'cms',
			read: { http: true, tag: true },
		})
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
			const res = await GET(new Request('http://localhost/public-api/posts'), {
				params: { slug: ['posts'] },
			})
			const tags = tagsOf(res)
			expect(tags).toContain(custom.all())
			expect(tags.every((x) => x.startsWith('cms:site:'))).toBe(true)
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#Public route locales scope tags]]
	it('Given a locale on the public route, when a localized collection is read, then its tags are scoped to that locale', async () => {
		fakeNext()
		const t = await startPayload('reads_cfg_locale', { read: { http: true } })
		try {
			await t.reset()
			const postId = idOf(await seedPost(t.payload, 'hello'))
			// Payload 4 tracks publish status per locale: publish the French version too.
			await t.payload.update({
				collection: 'posts',
				data: { _status: 'published', title: 'Bonjour' },
				id: postId,
				locale: 'fr',
				overrideAccess: true,
			})
			const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			const res = await GET(new Request(`http://localhost/public-api/posts/${postId}?locale=fr`), {
				params: { slug: ['posts', String(postId)] },
			})
			expect(res.status).toBe(200)
			expect(tagsOf(res)).toContain(tg.doc('posts', postId, 'fr'))
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#A disabled plugin caches no reads]]
	it('Given the plugin disabled, when read options are set, then nothing is tagged and the public route caches nothing', async () => {
		fakeNext()
		const t = await startPayload('reads_cfg_off', {
			enabled: false,
			read: { http: true, localApi: true, tag: true },
		})
		try {
			await t.reset()
			await seedPost(t.payload, 'hello')
			work = { kind: 'cache-scope' }
			tagged = []
			await t.payload.find(posts)
			expect(tagged).toStrictEqual([])
			work = { kind: 'render', route: '/(frontend)/page' }
			await t.payload.find(posts)
			expect(unstableCalls).toHaveLength(0)
			work = { kind: 'none' }
			const GET = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			const res = await GET(new Request('http://localhost/public-api/posts'), {
				params: { slug: ['posts'] },
			})
			expect(res.headers.get('CDN-Cache-Control')).toBeNull()
		} finally {
			await t.destroy()
		}
	})

	// @lat: [[tests#Read caching scenarios#All three modes coexist on one collection]]
	it('Given all three modes on one collection, when it is read each way, then each mode applies in its own context', async () => {
		fakeNext()
		const t = await startPayload('reads_cfg_all', {
			collections: { posts: { read: { http: true, localApi: true, tag: true } } },
		})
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
			const res = await GET(new Request('http://localhost/public-api/posts'), {
				params: { slug: ['posts'] },
			})
			expect(res.headers.get('Cache-Tag')).toContain(tg.membership('posts'))
		} finally {
			await t.destroy()
		}
	})
})
