/**
 * @description Caching for signed-in users (`read.users`), against a real Payload instance:
 * `createApiRoute` answers each caller with their own access, privately, with ETags and 304s from a
 * tagged store; writes expire signed-in answers through the signed-in tag; `cms.as(user)` reads
 * with a user's access.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createTagger } from '../../src/core/tags.js'
import { createApiRoute } from '../../src/next/public-api.js'
import type { CacheStore } from '../../src/next/reader.js'
import { createCache } from '../../src/next/reader.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { graphqlHandler } from '../fixtures/graphql.js'
import type { TestPayload } from '../fixtures/payload.js'
import { startPayload } from '../fixtures/payload.js'

const tg = createTagger()

/** @description A `CacheStore` in memory whose entries expire by tag, like Runtime Cache. */
function tagStore() {
	const entries = new Map<string, { tags: string[]; value: unknown }>()
	const store: CacheStore = {
		get: async (key) => entries.get(key)?.value,
		name: 'test',
		set: async (key, value, { tags }) => {
			entries.set(key, { tags, value })
		},
	}
	return {
		expire(tags: Iterable<string>) {
			const gone = new Set(tags)
			for (const [key, entry] of entries) {
				if (entry.tags.some((t) => gone.has(t))) {
					entries.delete(key)
				}
			}
		},
		store,
	}
}

function field(value: unknown, key: string): unknown {
	return typeof value === 'object' && value !== null ? Reflect.get(value, key) : null
}

function slugsOf(docs: unknown[]): string[] {
	return docs.map((d) => String(field(d, 'slug')))
}

async function slugs(res: Response): Promise<string[]> {
	const docs = field(await res.json(), 'docs')
	return Array.isArray(docs) ? slugsOf(docs) : []
}

/** @description A response header, or '' when it is missing. */
function header(res: Response, name: string): string {
	return res.headers.get(name) ?? ''
}

/** @description An id no user has, in the database adapter's id format. */
function missingId(id: number | string): number | string {
	return typeof id === 'number' ? 999_999 : '0123456789abcdef01234567'
}

function idOf(doc: unknown): number | string {
	const id = field(doc, 'id')
	if (typeof id === 'string' || typeof id === 'number') {
		return id
	}
	throw new TypeError('document has no id')
}

describe('read.users: createApiRoute', () => {
	let t: TestPayload
	let GET: ReturnType<typeof createApiRoute>
	let token: string
	let userId: number | string
	let secretId: number | string
	const kept = tagStore()
	const call = async (path: string, headers: Record<string, string> = {}) => {
		const [route = ''] = path.split('?')
		return GET(new Request(`http://localhost/cms-api/${path}`, { headers }), {
			params: { slug: route.split('/') },
		})
	}
	const signedIn = (extra: Record<string, string> = {}) => ({
		Authorization: `JWT ${token}`,
		...extra,
	})

	beforeAll(async () => {
		t = await startPayload('reads_users', {
			collections: {
				authors: { read: { http: true } },
				posts: { read: { http: true, users: true } },
			},
			globals: { settings: { read: { users: true } } },
		})
		await t.reset()
		await t.payload.create({
			collection: 'posts',
			data: { _status: 'published', slug: 'hello', title: 'hello' },
			locale: 'en',
			overrideAccess: true,
		})
		const secret = await t.payload.create({
			collection: 'posts',
			data: { _status: 'draft', slug: 'secret', title: 'secret' },
			draft: true,
			locale: 'en',
			overrideAccess: true,
		})
		secretId = idOf(secret)
		const user = await t.payload.create({
			collection: 'users',
			data: { email: 'editor@example.com', password: 'password' },
			overrideAccess: true,
		})
		userId = idOf(user)
		const login = await t.payload.login({
			collection: 'users',
			data: { email: 'editor@example.com', password: 'password' },
		})
		token = String(login.token)
		await waitForInvalidations()
		t.transport.clear()
		GET = createApiRoute({
			config: t.payload.config,
			graphql: graphqlHandler(t.key),
			payloadInstanceCacheKey: t.key,
			store: kept.store,
		})
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Signed-in reads#Visitors and signed-in callers get their own private answers]]
	it('Given a visitor and a signed-in editor, when both list posts, then each gets their own private, tagged answer', async () => {
		const anon = await call('posts?depth=0&sort=slug')
		expect(anon.status).toBe(200)
		expect(anon.headers.get('Cache-Control')).toBe('private, no-cache')
		expect(anon.headers.get('Vary')).toBe('Cookie, Authorization')
		expect(anon.headers.get('CDN-Cache-Control')).toBeNull()
		expect(anon.headers.get('X-Payload-Cache')).toBe('cacheable; per caller')
		expect(anon.headers.get('ETag')).toMatch(/^"[0-9a-f]{32}"$/u)
		await expect(slugs(anon)).resolves.toStrictEqual(['hello'])

		const mine = await call('posts?depth=0&sort=slug', signedIn())
		expect(mine.headers.get('X-Payload-Cache')).toBe('cacheable; per caller')
		expect(mine.headers.get('ETag')).not.toBe(anon.headers.get('ETag'))
		const tags = header(mine, 'X-Payload-Cache-Tags').split(',')
		expect(tags).toContain(tg.signedIn('collection', 'posts'))
		expect(tags).toContain(tg.doc('users', userId))
		await expect(slugs(mine)).resolves.toStrictEqual(['hello', 'secret'])
	})

	// @lat: [[tests#Signed-in reads#A matching If-None-Match answers 304 from the store without querying]]
	it('Given a kept ETag, when the same caller asks again with If-None-Match, then the route answers 304 without querying', async () => {
		const first = await call('posts?depth=0&sort=-slug', signedIn())
		const etag = header(first, 'ETag')
		const find = vi.spyOn(t.payload.db, 'find')
		try {
			const again = await call(
				'posts?depth=0&sort=-slug',
				signedIn({ 'X-Payload-If-None-Match': `W/${etag}` }),
			)
			expect(again.status).toBe(304)
			expect(again.headers.get('X-Payload-Cache')).toBe('not-modified; store')
			expect(again.headers.get('Cache-Control')).toBe('private, no-cache')
			expect(again.headers.get('ETag')).toBe(etag)
			expect(find).not.toHaveBeenCalled()
		} finally {
			find.mockRestore()
		}
	})

	// @lat: [[tests#Signed-in reads#A visitor's ETag does not answer a signed-in request]]
	it("Given a visitor's ETag, when a signed-in caller sends it, then the route answers in full", async () => {
		const anon = await call('posts?depth=0&limit=5')
		const crossed = await call(
			'posts?depth=0&limit=5',
			signedIn({ 'If-None-Match': header(anon, 'ETag') }),
		)
		expect(crossed.status).toBe(200)
	})

	// @lat: [[tests#Signed-in reads#A draft-only edit expires signed-in answers and keeps visitors']]
	it("Given a draft-only edit, when it is written, then signed-in answers expire and visitors' do not", async () => {
		const path = 'posts?depth=0&limit=10'
		const anon = await call(path)
		const mine = await call(path, signedIn())
		// Still a draft: nothing a visitor can see changes.
		await t.payload.update({
			collection: 'posts',
			data: { _status: 'draft', title: 'secret, edited' },
			id: secretId,
			locale: 'en',
			overrideAccess: true,
		})
		await waitForInvalidations()
		expect(t.transport.hard).toContain(tg.signedIn('collection', 'posts'))
		kept.expire(t.transport.all)

		const anonAgain = await call(path, { 'If-None-Match': header(anon, 'ETag') })
		expect(anonAgain.status).toBe(304)
		const mineAgain = await call(path, signedIn({ 'If-None-Match': header(mine, 'ETag') }))
		expect(mineAgain.status).toBe(200)
		await expect(mineAgain.text()).resolves.toContain('secret, edited')
	})

	// @lat: [[tests#Signed-in reads#Signed-in reads of collections without read.users are not cached]]
	it('Given a collection with read.http only, when a signed-in caller reads it, then the answer is not cached', async () => {
		const res = await call('authors?depth=0', signedIn())
		expect(res.status).toBe(200)
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
		expect(res.headers.get('X-Payload-Cache')).toBe('skipped; collection authors has no read.users')
		expect(res.headers.get('ETag')).toBeNull()
	})

	// @lat: [[tests#Signed-in reads#Collections without read.users or read.http answer 404]]
	it('Given a collection without read.users or read.http, when it is requested, then the route answers 404', async () => {
		const users = await call('users', signedIn())
		expect(users.status).toBe(404)
		expect(header(users, 'X-Payload-Cache')).toBe(
			'skipped; collection users has no read.http or read.users',
		)
		const missing = await call('nothing-here')
		expect(header(missing, 'X-Payload-Cache')).toBe('skipped; no such collection or global')
		await expect(call('categories')).resolves.toHaveProperty('status', 404)
	})

	// @lat: [[tests#Signed-in reads#A store no transport expires is not used for 304s]]
	it('Given a store expired by a transport the plugin lacks, when a caller asks twice, then the route queries both times and says why', async () => {
		const unexpired = tagStore()
		const set = vi.spyOn(unexpired.store, 'set')
		const route = createApiRoute({
			config: t.payload.config,
			payloadInstanceCacheKey: t.key,
			store: { ...unexpired.store, expiredBy: 'vercel-runtime-cache' },
		})
		const ask = async (headers: Record<string, string> = {}) =>
			route(new Request('http://localhost/cms-api/posts?depth=0', { headers }), {
				params: { slug: ['posts'] },
			})
		const first = await ask()
		expect(first.headers.get('X-Payload-Cache')).toBe(
			'cacheable; per caller; store unused: no transport expires it',
		)
		const find = vi.spyOn(t.payload.db, 'find')
		try {
			const again = await ask({ 'If-None-Match': header(first, 'ETag') })
			expect(again.status).toBe(304)
			expect(find).toHaveBeenCalledWith(expect.anything())
			expect(set).not.toHaveBeenCalled()
		} finally {
			find.mockRestore()
		}
	})

	// @lat: [[tests#Signed-in reads#Signed-in GraphQL queries are cached per caller]]
	it('Given a signed-in GraphQL query, when it is sent, then drafts are included and the answer is cached per caller', async () => {
		const query = encodeURIComponent('{ Posts(sort: "slug") { docs { slug } } }')
		const res = await GET(
			new Request(`http://localhost/cms-api/graphql?query=${query}`, { headers: signedIn() }),
			{ params: { slug: ['graphql'] } },
		)
		expect(res.headers.get('X-Payload-Cache')).toBe('cacheable; per caller')
		await expect(res.text()).resolves.toContain('secret')
	})
})

describe('read.users: cms.as(user)', () => {
	let t: TestPayload
	let userId: number | string

	beforeAll(async () => {
		t = await startPayload('reads_as', { collections: { posts: { read: { users: true } } } })
		await t.reset()
		await t.payload.create({
			collection: 'posts',
			data: { _status: 'published', slug: 'hello', title: 'hello' },
			locale: 'en',
			overrideAccess: true,
		})
		await t.payload.create({
			collection: 'posts',
			data: { _status: 'draft', slug: 'secret', title: 'secret' },
			draft: true,
			locale: 'en',
			overrideAccess: true,
		})
		const user = await t.payload.create({
			collection: 'users',
			data: { email: 'reader@example.com', password: 'password' },
			overrideAccess: true,
		})
		userId = idOf(user)
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Signed-in reads#cms.as reads with the user's access]]
	it("Given a signed-in user, when cms.as reads posts, then the user's access applies and an unknown user reads as a visitor", async () => {
		const tagged: string[] = []
		const cms = createCache(
			{ payload: t.payload },
			{
				loadNextCache: async () => ({
					cacheTag: (...tags: string[]) => {
						tagged.push(...tags)
					},
				}),
			},
		)
		const mine = await cms.as({ collection: 'users', id: userId }).find({
			collection: 'posts',
			depth: 0,
			sort: 'slug',
		})
		expect(slugsOf(mine.docs)).toStrictEqual(['hello', 'secret'])
		expect(tagged).toContain(tg.signedIn('collection', 'posts'))
		expect(tagged).toContain(tg.doc('users', userId))
		const missing = missingId(userId)
		const visitor = await cms.as({ collection: 'users', id: missing }).find({
			collection: 'posts',
			depth: 0,
		})
		expect(slugsOf(visitor.docs)).toStrictEqual(['hello'])
	})

	// @lat: [[tests#Signed-in reads#Writes expire signed-in tags only when read.users is on]]
	it('Given read.users on posts only, when an author changes, then its signed-in tag is expired too (populated reads carry it)', async () => {
		t.transport.clear()
		await t.payload.create({
			collection: 'authors',
			data: { name: 'Ada', slug: 'ada' },
			overrideAccess: true,
		})
		await waitForInvalidations()
		expect(t.transport.hard).toContain(tg.signedIn('collection', 'authors'))
	})
})

describe('without read.users', () => {
	let t: TestPayload

	beforeAll(async () => {
		t = await startPayload('reads_no_users', { collections: { posts: { read: { http: true } } } })
		await t.reset()
	})

	afterAll(async () => t.destroy())

	// @lat: [[tests#Signed-in reads#Without read.users writes carry no signed-in tags]]
	it('Given no read.users anywhere, when a post is written, then no signed-in tag is expired', async () => {
		await t.payload.create({
			collection: 'posts',
			data: { _status: 'published', slug: 'plain', title: 'plain' },
			locale: 'en',
			overrideAccess: true,
		})
		await waitForInvalidations()
		expect([...t.transport.all].some((tag) => tag.startsWith(`${tg.base}:a:`))).toBe(false)
	})
})
