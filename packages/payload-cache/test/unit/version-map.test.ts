import type { Payload } from 'payload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isPlainObject } from '../../src/core/guards.js'
import type { PayloadCacheOptions } from '../../src/core/options.js'
import type { InvalidationBatch, Transport } from '../../src/core/types.js'
import { filterVersionTags } from '../../src/core/version-filter.js'
import type { VersionStore } from '../../src/core/version-store.js'
import { memoryVersionStore } from '../../src/core/version-store.js'
import type { CheckRouteOptions } from '../../src/next/check-route.js'
import { createCheckRoute } from '../../src/next/check-route.js'
import type { DispatcherOptions } from '../../src/plugin/dispatcher.js'
import { Dispatcher, waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { RuntimeCore } from '../../src/plugin/runtime-core.js'
import { CacheRuntime } from '../../src/plugin/runtime.js'
import { invalidationTask } from '../../src/plugin/wiring.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { SIGNATURE_HEADER, signWebhook } from '../../src/transports/webhook.js'
import { vercelRuntimeVersionStore } from '../../src/vercel/version-store.js'
import { fakeReq } from './helpers.js'

/** @description Stands in for Vercel Runtime Cache: entries expire by `ttl` on the (fake) clock. */
const runtimeCache = new Map<string, { expires: number; value: unknown }>()
vi.mock('@vercel/functions', () => ({
	getCache: ({ namespace }: { namespace: string }) => ({
		get: async (key: string) => {
			const entry = runtimeCache.get(`${namespace}/${key}`)
			return entry && entry.expires > Date.now() ? entry.value : null
		},
		set: async (key: string, value: unknown, { ttl }: { ttl: number }) => {
			runtimeCache.set(`${namespace}/${key}`, { expires: Date.now() + ttl * 1000, value })
		},
	}),
}))

const SECRET = 'a'.repeat(32)
const NOW = Date.parse('2027-01-01T00:00:00Z')
const HOUR = 3_600_000
const POSTS = 'pc:c:posts'
const POST_1 = 'pc:d:posts:1'
const HEADER = 'pc:g:header'
const ROUTE = 'http://localhost/api/payload-cache/check'

const scope = {
	base: 'pc',
	collections: new Set(['posts', 'media']),
	globals: new Set(['header']),
}
const failing: Transport = { name: 'fail', send: async () => ({ ok: false, reason: 'error' }) }

type LogFn = (msg: string, extra?: Record<string, unknown>) => void
const makeLog = () => ({
	debug: vi.fn<LogFn>(),
	error: vi.fn<LogFn>(),
	info: vi.fn<LogFn>(),
	warn: vi.fn<LogFn>(),
})

const makeDispatcher = (options: Partial<DispatcherOptions> = {}) =>
	new Dispatcher({
		fallback: 'log',
		log: makeLog(),
		profiles: { hard: { expire: 0 }, soft: 'max' },
		transport: memoryTransport(),
		...options,
	})

/** @description Run the plugin's queued-invalidation task with this job input. */
async function runJob(options: PayloadCacheOptions, input: unknown): Promise<void> {
	const { handler } = invalidationTask(new CacheRuntime(options), options)
	if (typeof handler !== 'function') {
		throw new TypeError('the task handler is expected to be a function')
	}
	await Reflect.apply(handler, undefined, [{ input, req: fakeReq({}) }])
}

const softBatch = (...soft: string[]): InvalidationBatch => ({
	events: [],
	hard: [],
	reason: 'write',
	soft,
})

interface Answer {
	stale: string[]
	versions: Record<string, number>
}

/** @description A check route's JSON answer, checked to have the documented shape. */
async function answerOf(res: Response): Promise<Answer> {
	expect(res.status).toBe(200)
	const json: unknown = await res.json()
	if (!isPlainObject(json) || !isPlainObject(json.versions)) {
		throw new Error('the check route answered without versions')
	}
	const versions: Record<string, number> = {}
	for (const [tag, version] of Object.entries(json.versions)) {
		versions[tag] = Number(version)
	}
	return { stale: Array.isArray(json.stale) ? json.stale.map(String) : [], versions }
}

/** @description POST a raw body, signed with `secret` when one is given. */
async function post(options: CheckRouteOptions, body: string, secret?: string): Promise<Response> {
	const headers: Record<string, string> =
		secret === undefined ? {} : { [SIGNATURE_HEADER]: await signWebhook(secret, body) }
	return createCheckRoute(options)(new Request(ROUTE, { body, headers, method: 'POST' }))
}

/** @description What a signed check of these client versions answers. */
const check = async (store: VersionStore, tags: Record<string, unknown>): Promise<Answer> =>
	answerOf(await post({ secret: SECRET, store }, JSON.stringify({ tags }), SECRET))

const get = async (options: CheckRouteOptions, query = ''): Promise<Response> =>
	createCheckRoute(options)(new Request(`${ROUTE}${query}`))

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
	runtimeCache.clear()
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.useRealTimers()
})

describe('version stores', () => {
	const stores = { memory: memoryVersionStore, 'vercel-runtime': vercelRuntimeVersionStore }

	// @lat: [[tests#Version map#Stores start at zero and rise with every write]]
	it.each(Object.entries(stores))('%s: starts at zero and rises', async (_name, makeStore) => {
		const store = makeStore()
		await expect(store.get([POSTS, POST_1])).resolves.toStrictEqual(
			new Map([
				[POSTS, 0],
				[POST_1, 0],
			]),
		)
		// The clock stands still, so the second write must still raise the version.
		await expect(store.increment([POSTS])).resolves.toStrictEqual(new Map([[POSTS, NOW]]))
		await expect(store.increment([POSTS])).resolves.toStrictEqual(new Map([[POSTS, NOW + 1]]))
		vi.setSystemTime(NOW + HOUR)
		await expect(store.increment([POSTS])).resolves.toStrictEqual(new Map([[POSTS, NOW + HOUR]]))
	})

	// @lat: [[tests#Version map#The full map lists only written tags]]
	it.each(Object.entries(stores))('%s: getAll lists written tags', async (_name, makeStore) => {
		const store = makeStore()
		await store.increment([POST_1])
		await store.increment([POSTS])
		await expect(store.getAll()).resolves.toStrictEqual(
			new Map([
				[POST_1, NOW],
				[POSTS, NOW],
			]),
		)
	})

	// @lat: [[tests#Version map#The Vercel manifest outlives the tags it lists]]
	it('keeps live tags in the manifest and drops expired ones', async () => {
		const store = vercelRuntimeVersionStore()
		await store.increment([POSTS, POST_1])
		vi.setSystemTime(NOW + 20 * HOUR)
		await store.increment([POSTS])
		// The first manifest would have expired by now; posts is still live, posts:1 is not.
		vi.setSystemTime(NOW + 30 * HOUR)
		await expect(store.getAll()).resolves.toStrictEqual(new Map([[POSTS, NOW + 20 * HOUR]]))
		await store.increment([HEADER])
		const manifest = runtimeCache.get('payload-cache-versions/__version_manifest__')?.value
		expect(manifest).toStrictEqual({ [HEADER]: NOW + 30 * HOUR, [POSTS]: NOW + 20 * HOUR })
	})

	// @lat: [[tests#Version map#The Vercel store ignores values it did not write]]
	it('treats malformed and older-format cache values as missing', async () => {
		const expires = NOW + HOUR
		runtimeCache.set(`payload-cache-versions/v:${POSTS}`, { expires, value: 'garbage' })
		// 0.8.0 stored the manifest as a list of tags.
		runtimeCache.set('payload-cache-versions/__version_manifest__', { expires, value: [POSTS] })
		const store = vercelRuntimeVersionStore()
		await expect(store.getAll()).resolves.toStrictEqual(new Map())
		await expect(store.increment([POSTS])).resolves.toStrictEqual(new Map([[POSTS, NOW]]))
		await expect(store.getAll()).resolves.toStrictEqual(new Map([[POSTS, NOW]]))
	})
})

describe('filterVersionTags', () => {
	// @lat: [[tests#Version map#Filter keeps coarse tags of opted-in entities]]
	it('keeps document, collection and global tags of opted-in entities', () => {
		const tags = [POST_1, POSTS, 'pc:d:media:5', HEADER, 'pc:c:users', 'pc:g:settings']
		expect(filterVersionTags(tags, scope)).toStrictEqual([POST_1, POSTS, 'pc:d:media:5', HEADER])
	})

	// @lat: [[tests#Version map#Filter drops every finer or wider tag kind]]
	it('drops field, value, membership, scope, existence, signed-in and all tags', () => {
		const tags = [
			'pc:f:posts:title',
			'pc:v:posts:status=abc',
			'pc:m:posts',
			'pc:p:posts',
			'pc:e:posts',
			'pc:a:c:posts',
			'pc:all',
			'other:c:posts',
		]
		expect(filterVersionTags(tags, scope)).toStrictEqual([])
	})

	// @lat: [[tests#Version map#Filter understands namespaces and locales]]
	it('handles namespaced and locale-suffixed tags', () => {
		const namespaced = { ...scope, base: 'pc:site' }
		expect(filterVersionTags(['pc:site:c:posts', POSTS], namespaced)).toStrictEqual([
			'pc:site:c:posts',
		])
		const localized = ['pc:d:posts:1@en', 'pc:c:posts@en', 'pc:g:header@fr']
		expect(filterVersionTags(localized, scope)).toStrictEqual(localized)
	})
})

describe('tracking writes', () => {
	// @lat: [[tests#Version map#A delivered batch raises its tracked tags]]
	it('raises soft and hard tracked tags after a successful send', async () => {
		const store = memoryVersionStore()
		await makeDispatcher({ versionMap: { scope, store } }).dispatch(
			{ ...softBatch(POST_1, 'pc:f:posts:title', 'pc:c:users'), hard: [HEADER] },
			{},
		)
		await expect(store.getAll()).resolves.toStrictEqual(
			new Map([
				[POST_1, NOW],
				[HEADER, NOW],
			]),
		)
	})

	// @lat: [[tests#Version map#A failed send leaves versions unchanged]]
	it('raises nothing when the transport and the fallback fail', async () => {
		const store = memoryVersionStore()
		const versionMap = { scope, store }
		await makeDispatcher({ transport: failing, versionMap }).dispatch(softBatch(POSTS), {})
		await makeDispatcher({ fallback: failing, transport: failing, versionMap }).dispatch(
			softBatch(POSTS),
			{},
		)
		await expect(store.getAll()).resolves.toStrictEqual(new Map())
	})

	// @lat: [[tests#Version map#A batch the fallback delivers raises versions]]
	it.each([false, true])('raises tags the fallback delivered, afterCommit: %s', async (after) => {
		const store = memoryVersionStore()
		const fallback: Transport = { ...memoryTransport(), afterCommit: after }
		const d = makeDispatcher({ fallback, transport: failing, versionMap: { scope, store } })
		await d.dispatch(softBatch(POSTS), {})
		await waitForInvalidations()
		await expect(store.getAll()).resolves.toStrictEqual(new Map([[POSTS, NOW]]))
	})

	// @lat: [[tests#Version map#The queued job raises versions when it runs]]
	it('raises tags once the queued job delivers them', async () => {
		const store = memoryVersionStore()
		const transport = memoryTransport()
		const options = { transport, versionMap: { collections: ['posts'], store } }
		const queue = vi.fn<(job: { input: unknown }) => Promise<void>>(async () => {})
		const d = makeDispatcher({ fallback: 'job', transport: failing, versionMap: { scope, store } })
		await d.dispatch(softBatch(POSTS), { jobs: { queue } })
		await expect(store.getAll()).resolves.toStrictEqual(new Map())

		await runJob(options, queue.mock.calls[0]?.[0].input)
		expect(transport.all).toStrictEqual(new Set([POSTS]))
		await expect(store.getAll()).resolves.toStrictEqual(new Map([[POSTS, NOW]]))
	})

	// @lat: [[tests#Version map#Store errors never fail the write]]
	it('logs a store error and still reports the invalidation', async () => {
		const store: VersionStore = {
			...memoryVersionStore(),
			increment: async () => {
				throw new Error('store down')
			},
		}
		const log = makeLog()
		const onInvalidate = vi.fn<NonNullable<DispatcherOptions['onInvalidate']>>()
		const d = makeDispatcher({ log, onInvalidate, versionMap: { scope, store } })
		await d.dispatch(softBatch(POSTS), {})
		expect(log.warn).toHaveBeenCalledWith('version map increment failed: Error: store down')
		expect(onInvalidate).toHaveBeenCalledTimes(1)
	})

	// @lat: [[tests#Version map#Without the option nothing is tracked]]
	it('delivers batches without a version store', async () => {
		const transport = memoryTransport()
		const log = makeLog()
		const d = makeDispatcher({ log, transport })
		await d.dispatch(softBatch(POSTS), {})
		expect(d.versionStore).toBeUndefined()
		expect(transport.all).toStrictEqual(new Set([POSTS]))
		expect(log.warn).not.toHaveBeenCalled()
	})

	// @lat: [[tests#Version map#The plugin option reaches the dispatcher]]
	it('scopes the option to the listed entities under the configured tag base', async () => {
		const store = memoryVersionStore()
		const runtime = new RuntimeCore({
			namespace: 'site',
			transport: memoryTransport(),
			versionMap: { collections: ['posts'], store },
		})
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the dispatcher only reads the logger
		const payload = {} as unknown as Payload
		await runtime
			.dispatcher(payload)
			.dispatch(softBatch('pc:site:c:posts', 'pc:site:c:media', 'pc:site:g:header', POSTS), {})
		await expect(store.getAll()).resolves.toStrictEqual(new Map([['pc:site:c:posts', NOW]]))
	})
})

describe('createCheckRoute: comparing versions', () => {
	// @lat: [[tests#Version map#Check route returns stale tags]]
	it('returns the tags whose version differs, and every current version', async () => {
		const store = memoryVersionStore()
		await store.increment([POSTS, POST_1])
		await store.increment([POST_1])
		await expect(check(store, { [HEADER]: 0, [POSTS]: NOW, [POST_1]: NOW })).resolves.toStrictEqual(
			{
				stale: [POST_1],
				versions: { [HEADER]: 0, [POSTS]: NOW, [POST_1]: NOW + 1 },
			},
		)
	})

	// @lat: [[tests#Version map#A reset store reports held versions as stale]]
	it('reports a tag the server no longer knows as stale', async () => {
		await expect(check(memoryVersionStore(), { [POSTS]: NOW })).resolves.toStrictEqual({
			stale: [POSTS],
			versions: { [POSTS]: 0 },
		})
	})

	// @lat: [[tests#Version map#A write after a reset is stale for every older client]]
	it.each([
		['one write before the reset', 1],
		['many writes before the reset', 5],
	])('never reuses a version after a reset: %s', async (_name, writes) => {
		const before = memoryVersionStore()
		for (let i = 0; i < writes; i += 1) {
			await before.increment([POSTS])
		}
		const held = await before.getAll()
		vi.setSystemTime(NOW + HOUR)
		const after = memoryVersionStore()
		await after.increment([POSTS])
		const { stale } = await check(after, Object.fromEntries(held))
		expect(stale).toStrictEqual([POSTS])
	})

	// @lat: [[tests#Version map#A Vercel version that expired and was rewritten is stale]]
	it('stays correct when a Runtime Cache version expires between writes', async () => {
		const store = vercelRuntimeVersionStore({ ttl: 60 })
		await store.increment([POSTS])
		vi.setSystemTime(NOW + HOUR)
		await store.increment([POSTS])
		await expect(check(store, { [POSTS]: NOW })).resolves.toStrictEqual({
			stale: [POSTS],
			versions: { [POSTS]: NOW + HOUR },
		})
	})

	// @lat: [[tests#Version map#A counting store behind the client is stale]]
	it('reports stale when a custom counting store is behind the client', async () => {
		const counting: VersionStore = {
			...memoryVersionStore(),
			get: async (tags) => new Map(tags.map((tag) => [tag, 1])),
		}
		const { stale } = await check(counting, { [POSTS]: 5 })
		expect(stale).toStrictEqual([POSTS])
	})

	// @lat: [[tests#Version map#A client that stores the answer becomes fresh]]
	it('goes stale on a write and fresh once the client stores the answer', async () => {
		const store = memoryVersionStore()
		const d = makeDispatcher({ versionMap: { scope, store } })
		const first = await check(store, { [POSTS]: 0, [POST_1]: 0 })
		expect(first.stale).toStrictEqual([])
		await d.dispatch(softBatch(POST_1), {})
		const second = await check(store, first.versions)
		expect(second.stale).toStrictEqual([POST_1])
		const third = await check(store, second.versions)
		expect(third.stale).toStrictEqual([])
	})
})

describe('createCheckRoute: requests', () => {
	// @lat: [[tests#Version map#Check route caps the tags of one POST]]
	it('checks at most maxTags tags', async () => {
		const body = JSON.stringify({ tags: { a: 0, b: 0, c: 0 } })
		const store = memoryVersionStore()
		const answer = await answerOf(await post({ maxTags: 2, secret: SECRET, store }, body, SECRET))
		expect(answer.versions).toStrictEqual({ a: 0, b: 0 })
	})

	// @lat: [[tests#Version map#Check route filters by tagPrefix]]
	it('ignores tags outside tagPrefix in POST and GET', async () => {
		const store = memoryVersionStore()
		await store.increment([POSTS, 'other:c:posts'])
		const body = JSON.stringify({ tags: { [POSTS]: 0, 'other:c:posts': 0 } })
		const signed = { secret: SECRET, store, tagPrefix: 'pc:' }
		await expect(answerOf(await post(signed, body, SECRET))).resolves.toStrictEqual({
			stale: [POSTS],
			versions: { [POSTS]: NOW },
		})
		const all = await answerOf(await get({ store, tagPrefix: 'pc:' }))
		expect(all.versions).toStrictEqual({ [POSTS]: NOW })
	})

	// @lat: [[tests#Version map#Check route ignores versions that are not numbers]]
	it('skips non-numeric versions and accepts an empty object', async () => {
		const store = memoryVersionStore()
		await store.increment([POSTS])
		const empty = { stale: [], versions: {} }
		await expect(check(store, { [POSTS]: 'bad', [POST_1]: null })).resolves.toStrictEqual(empty)
		await expect(check(store, {})).resolves.toStrictEqual(empty)
	})

	// @lat: [[tests#Version map#Check route answers 400 to malformed bodies]]
	it.each(['not json', '', 'null', '[]', '1', '{}', '{"tags":null}', '{"tags":[1]}'])(
		'answers 400 to %j',
		async (body) => {
			const store = memoryVersionStore()
			const signed = await post({ secret: SECRET, store }, body, SECRET)
			expect(signed.status).toBe(400)
			const open = await post({ store, tagPrefix: 'pc:' }, body)
			expect(open.status).toBe(400)
		},
	)
})

describe('createCheckRoute: access', () => {
	const EMPTY = '{"tags":{}}'

	// @lat: [[tests#Version map#Check route rejects bad signatures]]
	it('answers 401 to a missing or wrong signature', async () => {
		const options = { secret: SECRET, store: memoryVersionStore(), tagPrefix: 'pc:' }
		const statuses = await Promise.all([
			post(options, EMPTY),
			post(options, EMPTY, 'b'.repeat(32)),
			get(options),
			get(options, `?t=${Math.floor(NOW / 1000)}&sig=bad`),
		])
		expect(statuses.map((res) => res.status)).toStrictEqual([401, 401, 401, 401])
	})

	// @lat: [[tests#Version map#A signed GET returns the full map]]
	it('accepts a GET signed in the query', async () => {
		const store = memoryVersionStore()
		await store.increment([POSTS])
		const t = String(Math.floor(NOW / 1000))
		const signature = await signWebhook(SECRET, t)
		const sig = signature.split('v1=').at(-1)
		const answer = await answerOf(await get({ secret: SECRET, store }, `?t=${t}&sig=${sig}`))
		expect(answer.versions).toStrictEqual({ [POSTS]: NOW })
	})

	// @lat: [[tests#Version map#A misconfigured secret never opens the route]]
	it.each([undefined, '', 'short'])('answers 500 when secret is %j', async (secret) => {
		const store = memoryVersionStore()
		await store.increment([POSTS])
		const options = { secret, store, tagPrefix: 'pc:' }
		const answers = await Promise.all([post(options, EMPTY), get(options)])
		expect(answers.map((res) => res.status)).toStrictEqual([500, 500])
	})

	// @lat: [[tests#Version map#Public mode requires tagPrefix]]
	it('throws in public mode without a tagPrefix', () => {
		const store = memoryVersionStore()
		expect(() => createCheckRoute({ store })).toThrow('requires tagPrefix')
		expect(() => createCheckRoute({ store, tagPrefix: '' })).toThrow('requires tagPrefix')
	})

	// @lat: [[tests#Version map#Public mode skips authentication]]
	it('answers unsigned POST and GET in public mode', async () => {
		const store = memoryVersionStore()
		await store.increment([POSTS])
		const options = { store, tagPrefix: 'pc:' }
		const checked = await answerOf(await post(options, JSON.stringify({ tags: { [POSTS]: 0 } })))
		expect(checked.stale).toStrictEqual([POSTS])
		const all = await answerOf(await get(options))
		expect(all.versions).toStrictEqual({ [POSTS]: NOW })
	})

	// @lat: [[tests#Version map#GET carries CDN headers only with the cache option]]
	it('sets the CDN header of the platform, and none without cache', async () => {
		const options = { store: memoryVersionStore(), tagPrefix: 'pc:' }
		const plain = await get(options)
		expect(plain.headers.get('CDN-Cache-Control')).toBeNull()
		expect(plain.headers.get('Cache-Control')).toBeNull()

		const cache = { maxAge: 30, staleWhileRevalidate: 10 }
		vi.stubEnv('VERCEL', undefined)
		const elsewhere = await get({ ...options, cache })
		expect(elsewhere.headers.get('CDN-Cache-Control')).toBe(
			'public, max-age=30, stale-while-revalidate=10',
		)
		expect(elsewhere.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate')

		vi.stubEnv('VERCEL', '1')
		const vercel = await get({ ...options, cache: {} })
		expect(vercel.headers.get('Vercel-CDN-Cache-Control')).toBe('public, max-age=60')
		expect(vercel.headers.get('CDN-Cache-Control')).toBeNull()
	})
})
