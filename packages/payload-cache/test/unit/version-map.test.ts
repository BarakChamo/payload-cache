import { describe, expect, it, vi } from 'vitest'

import { filterVersionTags } from '../../src/core/version-filter.js'
import { memoryVersionStore } from '../../src/core/version-store.js'
import type { VersionStore } from '../../src/core/version-store.js'
import type { InvalidationBatch, Transport } from '../../src/core/types.js'
import { Dispatcher } from '../../src/plugin/dispatcher.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { createCheckRoute } from '../../src/next/check-route.js'
import { signWebhook, SIGNATURE_HEADER } from '../../src/transports/webhook.js'
import { payloadCache } from '../../src/plugin/index.js'
import { applyPlugin } from './helpers.js'

type LogFn = (msg: string, extra?: Record<string, unknown>) => void
const log = () => ({
	debug: vi.fn<LogFn>(),
	error: vi.fn<LogFn>(),
	info: vi.fn<LogFn>(),
	warn: vi.fn<LogFn>(),
})
const profiles = { hard: { expire: 0 }, soft: 'max' }

describe('memoryVersionStore', () => {
	// @lat: [[tests#Version map#Memory store starts at zero and increments]]
	it('starts tags at version 0', async () => {
		const store = memoryVersionStore()
		const result = await store.get(['pc:d:posts:1', 'pc:c:posts'])
		expect(result.get('pc:d:posts:1')).toBe(0)
		expect(result.get('pc:c:posts')).toBe(0)
	})

	it('increments and returns new versions', async () => {
		const store = memoryVersionStore()
		const r1 = await store.increment(['pc:d:posts:1'])
		expect(r1.get('pc:d:posts:1')).toBe(1)
		const r2 = await store.increment(['pc:d:posts:1', 'pc:c:posts'])
		expect(r2.get('pc:d:posts:1')).toBe(2)
		expect(r2.get('pc:c:posts')).toBe(1)
	})

	it('getAll returns only incremented tags', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:d:posts:1'])
		await store.increment(['pc:c:media'])
		const all = await store.getAll()
		expect(all.size).toBe(2)
		expect(all.get('pc:d:posts:1')).toBe(1)
		expect(all.get('pc:c:media')).toBe(1)
	})
})

describe('filterVersionTags', () => {
	// @lat: [[tests#Version map#Filter keeps only coarse tags of opted-in collections and globals]]
	const scope = {
		base: 'pc',
		collections: new Set(['posts', 'media']),
		globals: new Set(['nav']),
	}

	it('keeps document and collection tags for opted-in collections', () => {
		const tags = ['pc:d:posts:1', 'pc:c:posts', 'pc:d:media:5', 'pc:c:users']
		expect(filterVersionTags(tags, scope)).toEqual(['pc:d:posts:1', 'pc:c:posts', 'pc:d:media:5'])
	})

	it('keeps global tags for opted-in globals', () => {
		const tags = ['pc:g:nav', 'pc:g:settings']
		expect(filterVersionTags(tags, scope)).toEqual(['pc:g:nav'])
	})

	it('filters out field, value, membership, scope, existence and signed-in tags', () => {
		const tags = [
			'pc:f:posts:title',
			'pc:v:posts:status=abc',
			'pc:m:posts',
			'pc:p:posts',
			'pc:e:posts',
			'pc:a:c:posts',
			'pc:all',
		]
		expect(filterVersionTags(tags, scope)).toEqual([])
	})

	it('handles namespaced tags', () => {
		const nsScope = { base: 'pc:myns', collections: new Set(['posts']), globals: new Set<string>() }
		const tags = ['pc:myns:d:posts:1', 'pc:myns:c:posts', 'pc:myns:f:posts:title']
		expect(filterVersionTags(tags, nsScope)).toEqual(['pc:myns:d:posts:1', 'pc:myns:c:posts'])
	})

	it('handles locale-suffixed tags', () => {
		const tags = ['pc:d:posts:1@en', 'pc:g:nav@fr']
		expect(filterVersionTags(tags, scope)).toEqual(['pc:d:posts:1@en', 'pc:g:nav@fr'])
	})
})

describe('Dispatcher version map integration', () => {
	// @lat: [[tests#Version map#Dispatcher increments on success, not on failure]]
	it('increments version store on successful send', async () => {
		const store = memoryVersionStore()
		const scope = { base: 'pc', collections: new Set(['posts']), globals: new Set<string>() }
		const batch: InvalidationBatch = {
			events: [],
			hard: [],
			reason: 'write',
			soft: ['pc:c:posts', 'pc:d:posts:1', 'pc:f:posts:title', 'pc:m:posts'],
		}
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: memoryTransport(),
			versionMap: { scope, store },
		})
		await d.dispatch(batch, {})
		const versions = await store.get(['pc:c:posts', 'pc:d:posts:1', 'pc:f:posts:title'])
		expect(versions.get('pc:c:posts')).toBe(1)
		expect(versions.get('pc:d:posts:1')).toBe(1)
		// field tag not tracked
		expect(versions.get('pc:f:posts:title')).toBe(0)
	})

	it('does not increment on failed send', async () => {
		const store = memoryVersionStore()
		const scope = { base: 'pc', collections: new Set(['posts']), globals: new Set<string>() }
		const batch: InvalidationBatch = {
			events: [],
			hard: ['pc:c:posts'],
			reason: 'write',
			soft: [],
		}
		const failing: Transport = { name: 'fail', send: async () => ({ ok: false, reason: 'error' }) }
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: failing,
			versionMap: { scope, store },
		})
		await d.dispatch(batch, {})
		const versions = await store.get(['pc:c:posts'])
		expect(versions.get('pc:c:posts')).toBe(0)
	})
})

describe('createCheckRoute', () => {
	// @lat: [[tests#Version map#Check route returns stale tags]]
	const SECRET = 'a'.repeat(32)

	async function makeRequest(
		store: VersionStore,
		body: unknown,
		method = 'POST',
	): Promise<Response> {
		const handler = createCheckRoute({ secret: SECRET, store })
		const raw = JSON.stringify(body)
		const sig = await signWebhook(SECRET, raw)
		return handler(
			new Request('http://localhost/api/payload-cache/check', {
				method,
				headers: {
					'Content-Type': 'application/json',
					[SIGNATURE_HEADER]: sig,
				},
				body: raw,
			}),
		)
	}

	it('returns stale tags when server version is higher', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:d:posts:1', 'pc:c:posts'])
		await store.increment(['pc:d:posts:1'])

		const res = await makeRequest(store, {
			tags: { 'pc:d:posts:1': 1, 'pc:c:posts': 1 },
		})
		expect(res.status).toBe(200)
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:d:posts:1'])
		expect(json.versions['pc:d:posts:1']).toBe(2)
		expect(json.versions['pc:c:posts']).toBe(1)
	})

	it('returns empty stale when client is up to date', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])

		const res = await makeRequest(store, { tags: { 'pc:c:posts': 1 } })
		const json = (await res.json()) as { stale: string[] }
		expect(json.stale).toEqual([])
	})

	// @lat: [[tests#Version map#Store reset marks tags as stale]]
	it('treats server=0, client>0 as stale (store reset)', async () => {
		const store = memoryVersionStore()
		// Server has never seen this tag (version 0), but client has version 5
		const res = await makeRequest(store, { tags: { 'pc:c:posts': 5 } })
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:c:posts'])
		expect(json.versions['pc:c:posts']).toBe(0)
	})

	it('caps tags at maxTags', async () => {
		const store = memoryVersionStore()
		await store.increment(['a', 'b', 'c', 'd', 'e'])
		const handler = createCheckRoute({ secret: SECRET, store, maxTags: 3 })
		const tags: Record<string, number> = { a: 0, b: 0, c: 0, d: 0, e: 0 }
		const raw = JSON.stringify({ tags })
		const sig = await signWebhook(SECRET, raw)
		const res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(Object.keys(json.versions).length).toBe(3)
	})

	// @lat: [[tests#Version map#Check route rejects bad signatures]]
	it('rejects invalid signature', async () => {
		const store = memoryVersionStore()
		const handler = createCheckRoute({ secret: SECRET, store })
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					[SIGNATURE_HEADER]: 'bad',
				},
				body: '{}',
			}),
		)
		expect(res.status).toBe(401)
	})

	it('public mode (no secret) requires tagPrefix', () => {
		const store = memoryVersionStore()
		expect(() => createCheckRoute({ store })).toThrow('tagPrefix')
	})

	// @lat: [[tests#Version map#Public mode skips authentication]]
	it('public mode skips HMAC verification', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])
		const handler = createCheckRoute({ store, tagPrefix: 'pc:' })
		// POST without any signature header
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ tags: { 'pc:c:posts': 0 } }),
			}),
		)
		expect(res.status).toBe(200)
		const json = (await res.json()) as { stale: string[] }
		expect(json.stale).toEqual(['pc:c:posts'])
	})

	it('public GET returns full map without signature', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])
		const handler = createCheckRoute({ store, tagPrefix: 'pc:' })
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', { method: 'GET' }),
		)
		expect(res.status).toBe(200)
		const json = (await res.json()) as { versions: Record<string, number> }
		expect(json.versions['pc:c:posts']).toBe(1)
	})

	it('public mode still filters by tagPrefix', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts', 'other:c:posts'])
		const handler = createCheckRoute({ store, tagPrefix: 'pc:' })
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ tags: { 'pc:c:posts': 0, 'other:c:posts': 0 } }),
			}),
		)
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:c:posts'])
		expect(json.versions).not.toHaveProperty('other:c:posts')
	})

	it('GET with cache option adds CDN-Cache-Control header', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])
		const handler = createCheckRoute({ store, tagPrefix: 'pc:', cache: { maxAge: 30, staleWhileRevalidate: 10 } })
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', { method: 'GET' }),
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('CDN-Cache-Control')).toBe('public, max-age=30, stale-while-revalidate=10')
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate')
	})

	it('GET without cache option has no CDN-Cache-Control header', async () => {
		const store = memoryVersionStore()
		const handler = createCheckRoute({ store, tagPrefix: 'pc:' })
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', { method: 'GET' }),
		)
		expect(res.headers.get('CDN-Cache-Control')).toBeNull()
	})

	// @lat: [[tests#Version map#Check route filters by tagPrefix]]
	it('filters by tagPrefix', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts', 'other:c:posts'])
		const handler = createCheckRoute({ secret: SECRET, store, tagPrefix: 'pc:' })
		const raw = JSON.stringify({ tags: { 'pc:c:posts': 0, 'other:c:posts': 0 } })
		const sig = await signWebhook(SECRET, raw)
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		// Only pc: tags returned
		expect(json.stale).toEqual(['pc:c:posts'])
		expect(json.versions).not.toHaveProperty('other:c:posts')
	})

	it('handles empty tags object', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])
		const res = await makeRequest(store, { tags: {} })
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual([])
		expect(json.versions).toEqual({})
	})

	it('ignores non-numeric version values in client tags', async () => {
		const store = memoryVersionStore()
		await store.increment(['pc:c:posts'])
		const res = await makeRequest(store, { tags: { 'pc:c:posts': 'bad', 'pc:c:media': null } })
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual([])
		expect(json.versions).toEqual({})
	})

	it('returns invalid JSON as 400', async () => {
		const store = memoryVersionStore()
		const handler = createCheckRoute({ secret: SECRET, store })
		const body = 'not json'
		const sig = await signWebhook(SECRET, body)
		const res = await handler(
			new Request('http://localhost/api/payload-cache/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body,
			}),
		)
		expect(res.status).toBe(400)
	})

	it('returns missing tags field as 400', async () => {
		const store = memoryVersionStore()
		const res = await makeRequest(store, { notags: true })
		expect(res.status).toBe(400)
	})
})

describe('opt-in behavior', () => {
	const base = () => ({
		collections: [
			{ fields: [], slug: 'posts' },
			{ fields: [], slug: 'payload-preferences' },
		],
		globals: [{ fields: [], slug: 'header' }],
	})

	it('without versionMap, dispatcher has no versionStore', () => {
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: memoryTransport(),
		})
		expect(d.versionStore).toBeUndefined()
	})

	it('without versionMap, dispatching does not throw or track', async () => {
		const batch: InvalidationBatch = {
			events: [],
			hard: ['pc:c:posts'],
			reason: 'write',
			soft: ['pc:d:posts:1'],
		}
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: memoryTransport(),
		})
		// Should complete without error and without any version tracking
		await d.dispatch(batch, {})
	})

	it('plugin config without versionMap does not alter behavior', () => {
		const config = applyPlugin(payloadCache(), base())
		// Plugin should still work, endpoints registered, etc.
		expect(config.endpoints?.map((e) => `${e.method} ${e.path}`)).toContain(
			'post /payload-cache/purge',
		)
	})

	it('plugin config with versionMap wires it into the runtime', () => {
		const store = memoryVersionStore()
		const config = applyPlugin(
			payloadCache({
				versionMap: { collections: ['posts'], globals: ['header'], store },
			}),
			base(),
		)
		// Plugin should still work
		expect(config.endpoints?.map((e) => `${e.method} ${e.path}`)).toContain(
			'post /payload-cache/purge',
		)
	})
})

describe('end-to-end: dispatcher \u2192 version store \u2192 check route', () => {
	const SECRET = 'b'.repeat(32)

	it('write increments versions that the check route then reports as stale', async () => {
		const store = memoryVersionStore()
		const scope = {
			base: 'pc',
			collections: new Set(['posts', 'media']),
			globals: new Set(['header']),
		}
		const transport = memoryTransport()
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport,
			versionMap: { scope, store },
		})

		// Client starts with version 0 for everything (first visit)
		const clientVersions: Record<string, number> = {
			'pc:c:posts': 0,
			'pc:d:posts:1': 0,
			'pc:d:media:5': 0,
			'pc:g:header': 0,
		}

		// First check: nothing stale (server also at 0)
		const handler = createCheckRoute({ secret: SECRET, store })
		let raw = JSON.stringify({ tags: clientVersions })
		let sig = await signWebhook(SECRET, raw)
		let res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		let json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual([])

		// Simulate a write that invalidates posts:1 and the posts list
		await d.dispatch(
			{
				events: [],
				hard: [],
				reason: 'write',
				soft: [
					'pc:c:posts',
					'pc:d:posts:1',
					'pc:f:posts:title',
					'pc:m:posts',
					'pc:p:posts',
				],
			},
			{},
		)

		// Second check: posts:1 and posts list are stale
		raw = JSON.stringify({ tags: clientVersions })
		sig = await signWebhook(SECRET, raw)
		res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:c:posts', 'pc:d:posts:1'])
		expect(json.versions['pc:c:posts']).toBe(1)
		expect(json.versions['pc:d:posts:1']).toBe(1)
		expect(json.versions['pc:d:media:5']).toBe(0)
		expect(json.versions['pc:g:header']).toBe(0)

		// Client updates its local versions
		for (const [tag, v] of Object.entries(json.versions)) {
			clientVersions[tag] = v
		}

		// Third check: nothing stale anymore
		raw = JSON.stringify({ tags: clientVersions })
		sig = await signWebhook(SECRET, raw)
		res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual([])

		// Simulate a global update
		await d.dispatch(
			{ events: [], hard: ['pc:g:header'], reason: 'write', soft: [] },
			{},
		)

		// Fourth check: only header is stale
		raw = JSON.stringify({ tags: clientVersions })
		sig = await signWebhook(SECRET, raw)
		res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:g:header'])
		expect(json.versions['pc:g:header']).toBe(1)
	})

	it('collections not in scope are never tracked', async () => {
		const store = memoryVersionStore()
		// Only posts opted in, not media
		const scope = {
			base: 'pc',
			collections: new Set(['posts']),
			globals: new Set<string>(),
		}
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: memoryTransport(),
			versionMap: { scope, store },
		})

		await d.dispatch(
			{
				events: [],
				hard: [],
				reason: 'write',
				soft: ['pc:c:posts', 'pc:d:posts:1', 'pc:c:media', 'pc:d:media:5'],
			},
			{},
		)

		const versions = await store.getAll()
		expect(versions.has('pc:c:posts')).toBe(true)
		expect(versions.has('pc:d:posts:1')).toBe(true)
		expect(versions.has('pc:c:media')).toBe(false)
		expect(versions.has('pc:d:media:5')).toBe(false)
	})

	it('version store errors do not fail the dispatch', async () => {
		const failingStore: VersionStore = {
			async increment() {
				throw new Error('store down')
			},
			async get(tags) {
				return new Map(tags.map((t) => [t, 0]))
			},
			async getAll() {
				return new Map()
			},
		}
		const scope = { base: 'pc', collections: new Set(['posts']), globals: new Set<string>() }
		const l = log()
		const d = new Dispatcher({
			fallback: 'log',
			log: l,
			profiles,
			transport: memoryTransport(),
			versionMap: { scope, store: failingStore },
		})

		// Should not throw
		await d.dispatch(
			{ events: [], hard: [], reason: 'write', soft: ['pc:c:posts'] },
			{},
		)
		// Should have warned
		expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('version map increment failed'))
	})

	it('multiple writes accumulate versions correctly', async () => {
		const store = memoryVersionStore()
		const scope = { base: 'pc', collections: new Set(['posts']), globals: new Set<string>() }
		const d = new Dispatcher({
			fallback: 'log',
			log: log(),
			profiles,
			transport: memoryTransport(),
			versionMap: { scope, store },
		})

		// 3 writes to posts:1
		for (let i = 0; i < 3; i++) {
			await d.dispatch(
				{ events: [], hard: [], reason: 'write', soft: ['pc:c:posts', 'pc:d:posts:1'] },
				{},
			)
		}

		const versions = await store.get(['pc:c:posts', 'pc:d:posts:1'])
		expect(versions.get('pc:c:posts')).toBe(3)
		expect(versions.get('pc:d:posts:1')).toBe(3)

		// Client at version 2 sees stale
		const handler = createCheckRoute({ secret: SECRET, store })
		const raw = JSON.stringify({ tags: { 'pc:c:posts': 2, 'pc:d:posts:1': 2 } })
		const sig = await signWebhook(SECRET, raw)
		const res = await handler(
			new Request('http://localhost/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sig },
				body: raw,
			}),
		)
		const json = (await res.json()) as { stale: string[]; versions: Record<string, number> }
		expect(json.stale).toEqual(['pc:c:posts', 'pc:d:posts:1'])
		expect(json.versions['pc:c:posts']).toBe(3)
	})
})
