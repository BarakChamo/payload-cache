/**
 * @description `payload-cache/remote`: the client a separate Next.js app reads `createApiRoute` with, and the
 * conditional-request helpers the routes share.
 */
import type { SanitizedConfig } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import {
	conditional,
	etagMatches,
	fromStore,
	requestKey,
} from '../../src/next/public-api-conditional.js'
import { applyLifetime, shortest, uncacheableFor } from '../../src/next/public-api-options.js'
import type { HttpScope } from '../../src/plugin/http-scope.js'
import type { CacheStore } from '../../src/remote/index.js'
import { compactQuery, createRemoteClient } from '../../src/remote/index.js'

/** @description An unsigned JWT that expires `seconds` from now: the client only reads `exp`. */
function jwt(seconds: number): string {
	const exp = Math.floor(Date.now() / 1000) + seconds
	const claims = btoa(JSON.stringify({ exp }))
	return `e30.${claims.replaceAll('=', '')}.sig`
}

const tagged: string[][] = []
vi.mock('next/cache.js', () => ({
	cacheTag: (...tags: string[]) => {
		tagged.push(tags)
	},
}))

/** @description A CMS that answers 304 when `If-None-Match` names the current ETag of a URL. */
function fakeCms() {
	const seen: { auth: null | string; inm: null | string; url: string }[] = []
	let version = 1
	const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
		const headers = new Headers(init?.headers)
		const url = input instanceof Request ? input.url : String(input)
		seen.push({
			auth: headers.get('authorization'),
			inm: headers.get('x-payload-if-none-match'),
			url,
		})
		if (url.endsWith('/broken')) {
			return Response.json({ errors: [{ message: 'db down' }] }, { status: 500 })
		}
		if (url.includes('/authors')) {
			return Response.json(
				{ docs: [] },
				{ headers: { 'X-Payload-Cache': 'skipped; collection authors has no read.users' } },
			)
		}
		if (url.endsWith('/many')) {
			const tags = ['pc:all', ...Array.from({ length: 130 }, (_, i) => `pc:d:posts:${i}`)].join(',')
			return Response.json({}, { headers: { ETag: '"m"', 'X-Payload-Cache-Tags': tags } })
		}
		const etag = `"v${version}"`
		if (headers.get('if-none-match') === etag) {
			return new Response(null, { headers: { ETag: etag }, status: 304 })
		}
		return Response.json(
			{ docs: [{ title: `v${version}` }] },
			{ headers: { ETag: etag, 'X-Payload-Cache-Tags': 'pc:all,pc:d:posts:1' } },
		)
	})
	return {
		bump: () => {
			version += 1
		},
		fetchMock,
		seen,
	}
}

/** @description A cacheable GraphQL answer without errors. */
const graphqlAnswer = async () =>
	Response.json(
		{ data: { Posts: { docs: [] } } },
		{ headers: { ETag: '"g"', 'X-Payload-Cache-Tags': 'pc:all,pc:m:posts' } },
	)

describe('createRemoteClient', () => {
	// @lat: [[tests#Remote client#A 304 reuses the kept body]]
	it('sends If-None-Match and reuses the kept body on a 304', async () => {
		const cms = fakeCms()
		const client = createRemoteClient({ fetch: cms.fetchMock, url: 'https://cms.test/cms-api/' })
		const first = await client.get('/posts?depth=0')
		const second = await client.get('/posts?depth=0')
		expect(second).toStrictEqual(first)
		expect(cms.seen.map((s) => s.inm)).toStrictEqual([null, '"v1"'])
		expect(cms.seen[0]?.url).toBe('https://cms.test/cms-api/posts?depth=0')
		cms.bump()
		await expect(client.get('/posts?depth=0')).resolves.toStrictEqual({ docs: [{ title: 'v2' }] })
	})

	// @lat: [[tests#Remote client#Signed-in reads are kept per token]]
	it("sends the visitor's token and keeps each token's body apart", async () => {
		const cms = fakeCms()
		const client = createRemoteClient({ fetch: cms.fetchMock, url: 'https://cms.test/cms-api' })
		await client.get('/posts')
		await client.get('/posts', { token: 'alice' })
		await client.get('/posts', { token: 'bob' })
		await client.get('/posts', { token: 'alice' })
		expect(cms.seen.map((s) => [s.auth, s.inm])).toStrictEqual([
			[null, null],
			['JWT alice', null],
			['JWT bob', null],
			['JWT alice', '"v1"'],
		])
	})

	// @lat: [[tests#Remote client#Reads tag the cache scope with the CMS tags]]
	it("tags the surrounding cache scope with the response's tags, on a 304 too", async () => {
		tagged.length = 0
		const cms = fakeCms()
		const client = createRemoteClient({ fetch: cms.fetchMock, url: 'https://cms.test/cms-api' })
		await client.get('/posts')
		await client.get('/posts')
		expect(tagged).toStrictEqual([
			['pc:all', 'pc:d:posts:1'],
			['pc:all', 'pc:d:posts:1'],
		])
	})

	// @lat: [[tests#Remote client#Errors throw]]
	it('throws on any other status', async () => {
		const cms = fakeCms()
		const client = createRemoteClient({ fetch: cms.fetchMock, url: 'https://cms.test/cms-api' })
		await expect(client.get('/broken')).rejects.toThrow('answered 500: db down')
	})

	// @lat: [[tests#Remote client#Untagged answers warn once with the CMS reason]]
	it('warns once per path and reason when the CMS answers without cache tags', async () => {
		const cms = fakeCms()
		const onWarn = vi.fn<(message: string) => void>()
		const client = createRemoteClient({
			fetch: cms.fetchMock,
			onWarn,
			url: 'https://cms.test/cms-api',
		})
		await client.get('/authors?depth=0', { token: jwt(3600) })
		await client.get('/authors?depth=1', { token: jwt(3600) })
		expect(onWarn).toHaveBeenCalledTimes(1)
		expect(onWarn).toHaveBeenCalledWith(
			expect.stringContaining(
				'GET /cms-api/authors: answered without cache tags (X-Payload-Cache: skipped; collection authors has no read.users)',
			),
		)
	})

	// @lat: [[tests#Remote client#Too many tags become collection tags]]
	it('tags per collection instead of cutting tags off, and on request', async () => {
		const cms = fakeCms()
		const onWarn = vi.fn<(message: string) => void>()
		const client = createRemoteClient({
			fetch: cms.fetchMock,
			onWarn,
			url: 'https://cms.test/cms-api',
		})
		tagged.length = 0
		// 131 tags: more than a scope holds.
		await client.get('/many')
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:c:posts', 'pc:p:posts'])
		expect(onWarn).not.toHaveBeenCalled()
		// Under the limit the CMS's tags are used as sent, unless the read asks otherwise.
		await client.get('/posts')
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:d:posts:1'])
		await client.get('/posts', { tags: 'coarse' })
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:c:posts', 'pc:p:posts'])
		await client.get('/posts', { maxTags: 1 })
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:c:posts', 'pc:p:posts'])
		const coarse = createRemoteClient({
			fetch: cms.fetchMock,
			tags: 'coarse',
			url: 'https://cms.test/cms-api',
		})
		await coarse.get('/posts')
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:c:posts', 'pc:p:posts'])
		await coarse.get('/posts', { tags: 'exact' })
		expect(tagged.at(-1)).toStrictEqual(['pc:all', 'pc:d:posts:1'])
	})

	// @lat: [[tests#Remote client#GraphQL queries go over GET and errors throw]]
	it('sends a compact GraphQL query over GET, returns data and throws on errors', async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockImplementationOnce(graphqlAnswer)
			.mockImplementationOnce(async () =>
				Response.json({ data: null, errors: [{ message: 'no such field' }] }),
			)
			.mockImplementationOnce(graphqlAnswer)
		const onWarn = vi.fn<(message: string) => void>()
		const client = createRemoteClient({ fetch: fetchMock, onWarn, url: 'https://cms.test/api' })
		const data = await client.graphql(
			`query Posts($slug: String) {
				# the latest posts
				Posts(where: { slug: { equals: $slug } }, limit: 3) { docs { title } }
			}`,
			{ slug: 'a  b' },
		)
		expect(data).toStrictEqual({ Posts: { docs: [] } })
		const sent = new URLSearchParams({
			query:
				'query Posts($slug: String) { Posts(where: { slug: { equals: $slug } } limit: 3) { docs { title } } }',
			variables: '{"slug":"a  b"}',
		})
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			`https://cms.test/api/graphql?${sent.toString()}`,
			expect.anything(),
		)
		expect(compactQuery('{ a(x: "two  spaces, kept")\n\n b }')).toBe(
			'{ a(x: "two  spaces, kept") b }',
		)
		await expect(client.graphql('{ Broken }')).rejects.toThrow(
			'answered with errors: no such field',
		)
		await client.graphql(`{ Posts { docs { ${'title '.repeat(1200)} } } }`)
		expect(onWarn).toHaveBeenCalledWith(expect.stringContaining('proxies and CDNs may refuse'))
	})

	// @lat: [[tests#Remote client#Expired tokens throw and kept bodies end with the token]]
	it('refuses an expired token and keeps a body no longer than its token lives', async () => {
		const cms = fakeCms()
		const set = vi.fn<CacheStore['set']>()
		const store: CacheStore = { get: async () => null, name: 'spy', set }
		const client = createRemoteClient({
			fetch: cms.fetchMock,
			store,
			url: 'https://cms.test/cms-api',
		})
		await expect(client.get('/posts', { token: jwt(-5) })).rejects.toThrow('the token expired')
		expect(cms.seen).toHaveLength(0)
		await client.get('/posts', { token: jwt(600) })
		await client.get('/posts', { token: 'not-a-jwt' })
		const [signedIn, unknown] = set.mock.calls.map((c) => c[2].ttl)
		// Whole seconds left, rounded down: 599 or 600.
		expect(signedIn).toBeGreaterThanOrEqual(599)
		expect(signedIn).toBeLessThanOrEqual(600)
		expect(unknown).toBe(86_400)
	})
})

/** @description An HTTP scope with the given CDN options, as the route hands it to `applyLifetime`. */
const httpScope = (http: HttpScope['http']): HttpScope => ({
	allowUsers: true,
	cacheable: true,
	http,
	reasons: [],
	tags: new Set(),
})

describe('conditional requests', () => {
	// @lat: [[tests#Remote client#A lifetime bounds per-caller answers too]]
	it('applies a lifetime to 200 answers only, with or without CDN options', () => {
		const request = new Request('http://localhost/cms-api/posts')
		const options = {
			config: Promise.reject<SanitizedConfig>(new Error('unused')),
			lifetime: () => 30.7,
		}
		options.config.catch(() => {})
		// `createApiRoute` answers have no CDN options: only the store entry is bounded.
		const perCaller = httpScope(null)
		const ok = { body: '{}', request, response: new Response('{}') }
		expect(applyLifetime(options, perCaller, ok)).toBe(30.7)
		expect(perCaller.http).toBeNull()
		expect(shortest(86_400, undefined, 30.7)).toBe(30)
		expect(shortest(null, undefined)).toBeNull()
		const cdn = httpScope({
			clientMaxAge: 45,
			clientStaleWhileRevalidate: 300,
			headers: { cacheControl: 'CDN-Cache-Control', tags: 'Cache-Tag' },
			maxAge: 60,
			staleWhileRevalidate: 120,
		})
		expect(applyLifetime(options, cdn, ok)).toBe(30.7)
		expect(cdn.http).toMatchObject({
			clientMaxAge: 30,
			clientStaleWhileRevalidate: 0,
			maxAge: 30,
			staleWhileRevalidate: 0,
		})
		const missing = { ...ok, response: new Response('{}', { status: 404 }) }
		expect(applyLifetime(options, httpScope(null), missing)).toBeUndefined()
		expect(uncacheableFor(undefined, 0)).toStrictEqual({ uncacheable: 'lifetime is over' })
		expect(uncacheableFor('the GraphQL response has errors', 30)).toStrictEqual({
			uncacheable: 'the GraphQL response has errors',
		})
		expect(uncacheableFor(undefined, 30)).toStrictEqual({})
	})

	// @lat: [[tests#Remote client#ETags compare weakly]]
	it('compares ETags weakly, in lists and with *', () => {
		expect(etagMatches('W/"abc"', '"abc"')).toBe(true)
		expect(etagMatches('"x", "abc"', '"abc"')).toBe(true)
		expect(etagMatches('*', '"abc"')).toBe(true)
		expect(etagMatches('"abd"', '"abc"')).toBe(false)
		expect(etagMatches(null, '"abc"')).toBe(false)
	})

	// @lat: [[tests#Remote client#Request keys ignore query order and separate callers]]
	it('keys requests by path, query (in any order) and caller', async () => {
		const a = await requestKey('pc', new URL('http://x/api/posts?b=2&a=1'), 'anonymous')
		const b = await requestKey('pc', new URL('http://x/api/posts?a=1&b=2'), 'anonymous')
		const c = await requestKey('pc', new URL('http://x/api/posts?a=1&b=2'), 'users:1')
		expect(a).toBe(b)
		expect(c).not.toBe(a)
		expect(a.startsWith('pc:etag:')).toBe(true)
	})

	// @lat: [[tests#Remote client#304s say whether the query ran]]
	it('marks store 304s and revalidated 304s apart', async () => {
		const entries = new Map<string, unknown>()
		const store: CacheStore = {
			get: async (key) => entries.get(key),
			name: 'memory',
			set: async (key, value) => {
				entries.set(key, value)
			},
		}
		const first = await conditional({
			body: '{"a":1}',
			ifNoneMatch: null,
			key: 'k',
			maxAge: null,
			response: new Response('{"a":1}'),
			store,
			tags: [],
		})
		const etag = first.headers.get('ETag')
		const revalidated = await conditional({
			body: '{"a":1}',
			ifNoneMatch: etag,
			key: 'k',
			maxAge: null,
			response: new Response('{"a":1}'),
			store,
			tags: [],
		})
		expect(revalidated.status).toBe(304)
		expect(revalidated.headers.get('X-Payload-Cache')).toBe('not-modified; revalidated')
		const stored = await fromStore(store, 'k', etag)
		expect(stored?.status).toBe(304)
		expect(stored?.headers.get('X-Payload-Cache')).toBe('not-modified; store')
	})
})
