import { afterEach, describe, expect, it, vi } from 'vitest'

import { field } from '../../src/core/guards.js'
import type { InvalidationBatch, Transport, TransportContext } from '../../src/core/types.js'
import { createRevalidateRoute } from '../../src/next/route.js'
import { storeProblem } from '../../src/next/store-check.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { combineTransports } from '../../src/transports/combine.js'
import { memoryTransport } from '../../src/transports/memory.js'
import {
	__setNextCacheModule,
	__setNextServerModule,
	isNoRequestScopeError,
	nextTransport,
} from '../../src/transports/next.js'
import {
	SIGNATURE_HEADER,
	signWebhook,
	verifyWebhook,
	webhookTransport,
} from '../../src/transports/webhook.js'
import { vercelEdgeCacheTransport, vercelTransport } from '../../src/vercel/index.js'
import { vercelRuntimeCacheTransport, vercelRuntimeStore } from '../../src/vercel/runtime-cache.js'
import { fakeReq, must } from './helpers.js'

/** @description A config whose plugin uses `transport`, as `storeProblem` reads it. */
function withTransport(transport: Transport) {
	const runtime = () => ({ options: { transport } })
	return { custom: { payloadCache: { runtime } } }
}

const runtimeExpired: string[][] = []
const runtimeTtls = new Map<string, number>()
vi.mock('@vercel/functions', () => ({
	getCache: () => ({
		expireTag: async (tags: string[]) => {
			runtimeExpired.push(tags)
		},
		get: async () => null,
		set: async (key: string, _value: unknown, options: { ttl: number }) => {
			runtimeTtls.set(key, options.ttl)
		},
	}),
}))

const revalidated: [string, unknown][] = []
vi.mock('next/cache.js', () => ({
	revalidateTag: (tag: string, profile: unknown) => {
		revalidated.push([tag, profile])
	},
}))

type LogFn = (msg: string, extra?: Record<string, unknown>) => void
const ctx: TransportContext = {
	log: {
		debug: vi.fn<LogFn>(),
		error: vi.fn<LogFn>(),
		info: vi.fn<LogFn>(),
		warn: vi.fn<LogFn>(),
	},
	payload: {},
	profiles: { hard: { expire: 0 }, soft: 'max' },
}
const batch = (over: Partial<InvalidationBatch> = {}): InvalidationBatch => ({
	events: [],
	hard: ['pc:d:posts:1'],
	reason: 'write',
	soft: ['pc:f:posts:title', 'pc:m:posts'],
	...over,
})

/** @description A `revalidateTag` that records every call. */
const record = (calls: [string, unknown][]) => (tag: string, profile: unknown) => {
	calls.push([tag, profile])
}

/** @description The URL a `fetch` call was made with. */
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
	input instanceof Request ? input.url : String(input)

/** @description The last path segment of a URL, without its query string. */
const lastSegment = (url: string): string => url.split('?')[0]?.split('/').pop() ?? ''

/** @description The JSON a `fetch` call was sent, parsed. */
const sentJson = (init: RequestInit | undefined): unknown => {
	const body = init?.body
	return JSON.parse(typeof body === 'string' ? body : '{}')
}

/** @description Throw for one specific tag, as Next.js does outside a Server Action. */
const rejectTag = (tag: string, rejected: string): void => {
	if (tag === rejected) {
		throw new Error('not in a server action')
	}
}

/** @description Captures `after()` tasks so tests can run them. */
const afterTasks: (() => Promise<void> | void)[] = []
const fakeAfter = {
	after: (task: () => Promise<void> | void) => {
		afterTasks.push(task)
	},
}

/** @description Run the first captured `after()` task. */
const runFirstAfterTask = async () => must(afterTasks[0], 'an after() task')()

afterEach(() => {
	__setNextCacheModule(undefined)
	__setNextServerModule(null)
	revalidated.length = 0
	afterTasks.length = 0
})

describe('nextTransport', () => {
	// @lat: [[tests#Transports#The next transport repeats after the race window]]
	it('repeats the invalidation after the race window (inside after())', async () => {
		// A render that started before the write and is stored after revalidateTag would count as
		// fresh (Next.js stamps ISR entries when they are stored); the repeat expires it.
		__setNextServerModule(fakeAfter)
		const calls: [string, unknown][] = []
		__setNextCacheModule({ revalidateTag: record(calls) })
		await expect(nextTransport({ raceWindowMs: 5 }).send(batch(), ctx)).resolves.toStrictEqual({
			ok: true,
		})
		expect(calls).toHaveLength(3)
		expect(afterTasks).toHaveLength(1)
		const started = Date.now()
		await runFirstAfterTask()
		expect(Date.now() - started).toBeGreaterThanOrEqual(4)
		expect(calls).toStrictEqual([
			['pc:d:posts:1', { expire: 0 }],
			['pc:f:posts:title', 'max'],
			['pc:m:posts', 'max'],
			['pc:d:posts:1', { expire: 0 }],
			['pc:f:posts:title', 'max'],
			['pc:m:posts', 'max'],
		])
	})

	// @lat: [[tests#Transports#Immediate batches repeat as immediate expiries]]
	it('repeats immediate batches as immediate expiries', async () => {
		__setNextServerModule(fakeAfter)
		const calls: [string, unknown][] = []
		__setNextCacheModule({
			revalidateTag: record(calls),
			updateTag: () => {},
		})
		await nextTransport({ raceWindowMs: 1 }).send(batch({ immediate: true }), ctx)
		expect(calls).toStrictEqual([])
		await runFirstAfterTask()
		expect(calls.map(([, p]) => p)).toStrictEqual([{ expire: 0 }, { expire: 0 }, { expire: 0 }])
	})

	// @lat: [[tests#Transports#The repeat is skipped when it cannot help]]
	it('no repeat when disabled, when the first invalidation failed, or outside a request', async () => {
		__setNextServerModule(fakeAfter)
		__setNextCacheModule({ revalidateTag: () => {} })
		await nextTransport({ raceWindowMs: 0 }).send(batch(), ctx)
		expect(afterTasks).toHaveLength(0)

		__setNextCacheModule({
			revalidateTag: () => {
				throw new Error('Invariant: static generation store missing in revalidateTag("x")')
			},
		})
		await expect(nextTransport().send(batch(), ctx)).resolves.toMatchObject({ ok: false })
		expect(afterTasks).toHaveLength(0)

		__setNextCacheModule({ revalidateTag: () => {} })
		__setNextServerModule({
			after: () => {
				throw new Error('`after` was called outside a request scope')
			},
		})
		await expect(nextTransport().send(batch(), ctx)).resolves.toStrictEqual({ ok: true })
	})

	// @lat: [[tests#Transports#Soft tags use the soft profile and hard tags expire]]
	it('soft tags use the soft profile, hard tags expire immediately', async () => {
		const calls: [string, unknown][] = []
		__setNextCacheModule({ revalidateTag: record(calls) })
		await expect(nextTransport().send(batch(), ctx)).resolves.toStrictEqual({ ok: true })
		expect(calls).toStrictEqual([
			['pc:d:posts:1', { expire: 0 }],
			['pc:f:posts:title', 'max'],
			['pc:m:posts', 'max'],
		])
	})

	// @lat: [[tests#Transports#Immediate batches use updateTag]]
	it('immediate batches use updateTag, falling back to an immediate expiry', async () => {
		const updated: string[] = []
		const expired: string[] = []
		__setNextCacheModule({
			revalidateTag: (tag) => {
				expired.push(tag)
			},
			updateTag: (tag) => {
				rejectTag(tag, 'pc:m:posts')
				updated.push(tag)
			},
		})
		await nextTransport().send(batch({ immediate: true }), ctx)
		expect(updated).toStrictEqual(['pc:d:posts:1', 'pc:f:posts:title'])
		expect(expired).toStrictEqual(['pc:m:posts'])
	})

	// @lat: [[tests#Transports#No-request-scope errors trigger the fallback]]
	it('classifies "no request scope" errors so the fallback runs', async () => {
		__setNextCacheModule({
			revalidateTag: (tag) => {
				throw new Error(`Invariant: static generation store missing in revalidateTag("${tag}")`)
			},
		})
		await expect(nextTransport().send(batch(), ctx)).resolves.toMatchObject({
			ok: false,
			reason: 'no-request-scope',
		})
		expect(
			isNoRequestScopeError(
				new Error(
					'Route "/x": `revalidateTag("a")` can\'t be called during render. Call it from a Server Action or Route Handler instead.',
				),
			),
		).toBe(true)
		expect(isNoRequestScopeError(new Error('ECONNRESET'))).toBe(false)
	})

	// @lat: [[tests#Transports#Outside a request can be ignored]]
	it('reports success outside a request when outsideRequest is ignore', async () => {
		__setNextCacheModule({
			revalidateTag: () => {
				throw new Error('Invariant: static generation store missing in revalidateTag("a")')
			},
		})
		await expect(
			nextTransport({ outsideRequest: 'ignore' }).send(batch(), ctx),
		).resolves.toStrictEqual({ ok: true })
		__setNextCacheModule({
			revalidateTag: () => {
				throw new Error('ECONNRESET')
			},
		})
		await expect(
			nextTransport({ outsideRequest: 'ignore' }).send(batch(), ctx),
		).resolves.toMatchObject({ ok: false, reason: 'error' })
	})

	// @lat: [[tests#Transports#Missing next/cache reports unavailable]]
	it('reports unavailable when next/cache cannot load', async () => {
		__setNextCacheModule(null)
		await expect(nextTransport().send(batch(), ctx)).resolves.toMatchObject({
			ok: false,
			reason: 'unavailable',
		})
	})
})

describe('webhook', () => {
	const secret = 's'.repeat(40)

	// @lat: [[tests#Transports#Webhook signatures reject tampering and staleness]]
	it('sign and verify, rejecting tampering and stale signatures', async () => {
		const sig = await signWebhook(secret, '{"a":1}')
		await expect(verifyWebhook(secret, '{"a":1}', sig)).resolves.toBe(true)
		await expect(verifyWebhook(secret, '{"a":2}', sig)).resolves.toBe(false)
		await expect(verifyWebhook('x'.repeat(40), '{"a":1}', sig)).resolves.toBe(false)
		await expect(verifyWebhook(secret, '{"a":1}', null)).resolves.toBe(false)
		const old = await signWebhook(secret, '{"a":1}', Math.floor(Date.now() / 1000) - 3600)
		await expect(verifyWebhook(secret, '{"a":1}', old)).resolves.toBe(false)
	})

	// @lat: [[tests#Transports#Webhook options are validated]]
	it('reports invalid options as a problem, and fails sends with it, without throwing', async () => {
		expect(webhookTransport({ secret, url: '' }).problem).toMatch(/url/u)
		const short = webhookTransport({ secret: 'short', url: 'https://x' })
		expect(short.problem).toMatch(/32/u)
		expect(combineTransports(memoryTransport(), short).problem).toMatch(/32/u)
		expect(webhookTransport({ secret, url: 'https://x' }).problem).toBeUndefined()
		await expect(short.send(batch(), ctx)).resolves.toMatchObject({ ok: false, reason: 'error' })
	})

	// @lat: [[tests#Transports#The webhook round-trips through the revalidate route]]
	it('end to end through createRevalidateRoute', async () => {
		const route = createRevalidateRoute({ secret })
		const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
			route(new Request('https://app/api/payload-cache', init)),
		)
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await webhookTransport({ secret, url: 'https://app/api/payload-cache' }).send(
				batch(),
				ctx,
			)
			expect(result).toStrictEqual({ ok: true })
			expect(revalidated).toStrictEqual([
				['pc:d:posts:1', { expire: 0 }],
				['pc:f:posts:title', 'max'],
				['pc:m:posts', 'max'],
			])
			const sent = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
			expect(sent.get(SIGNATURE_HEADER)).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/u)
		} finally {
			vi.unstubAllGlobals()
		}
	})

	// @lat: [[tests#Transports#The revalidate route repeats after the race window]]
	it('route repeats the invalidation after the race window', async () => {
		__setNextServerModule(fakeAfter)
		const route = createRevalidateRoute({ raceWindowMs: 1, secret })
		const body = JSON.stringify({ events: [], hard: ['pc:d:posts:1'], soft: ['pc:m:posts'], v: 1 })
		await route(
			new Request('https://x', {
				body,
				headers: { [SIGNATURE_HEADER]: await signWebhook(secret, body) },
				method: 'POST',
			}),
		)
		expect(revalidated).toHaveLength(2)
		await runFirstAfterTask()
		expect(revalidated).toStrictEqual([
			['pc:d:posts:1', { expire: 0 }],
			['pc:m:posts', 'max'],
			['pc:d:posts:1', { expire: 0 }],
			['pc:m:posts', 'max'],
		])
	})

	// @lat: [[tests#Transports#The revalidate route rejects bad signatures and foreign tags]]
	it('route rejects bad signatures, missing secrets and foreign tags', async () => {
		const route = createRevalidateRoute({ secret, tagPrefix: 'pc:' })
		const body = JSON.stringify({ events: [], hard: [], soft: ['other:tag', 'pc:m:posts'], v: 1 })
		const unsigned = await route(new Request('https://x', { body, method: 'POST' }))
		expect(unsigned.status).toBe(401)
		const ok = await route(
			new Request('https://x', {
				body,
				headers: { [SIGNATURE_HEADER]: await signWebhook(secret, body) },
				method: 'POST',
			}),
		)
		await expect(ok.json()).resolves.toMatchObject({ ok: true, soft: 1 })
		const unconfigured = await createRevalidateRoute({ secret: undefined })(
			new Request('https://x', { body, method: 'POST' }),
		)
		expect(unconfigured.status).toBe(500)
	})

	// @lat: [[tests#Transports#The webhook retries 5xx then fails]]
	it('retries 5xx then gives up with an error result', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => new Response('boom', { status: 503 }))
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await webhookTransport({ retries: 1, secret, url: 'https://x' }).send(
				batch(),
				ctx,
			)
			expect(result).toMatchObject({ ok: false, reason: 'error' })
			expect(fetchMock).toHaveBeenCalledTimes(2)
		} finally {
			vi.unstubAllGlobals()
		}
	})
})

describe('vercelTransport', () => {
	// @lat: [[tests#Transports#The Vercel transport chunks and splits by profile]]
	it('chunks tags by 16, deletes hard tags, invalidates soft ones', async () => {
		const calls: { body: unknown; url: string }[] = []
		const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
			const body = sentJson(init)
			calls.push({ body, url: urlOf(url) })
			return new Response('{}', { status: 200 })
		})
		const soft = Array.from({ length: 20 }, (_, i) => `pc:s${i}`)
		const t = vercelTransport({
			fetch: fetchMock,
			projectId: 'prj_1',
			raceWindowMs: 0,
			target: 'production',
			teamId: 'team_1',
			token: 'tok',
		})
		expect(t.afterCommit).toBe(true)
		await expect(t.send(batch({ soft }), ctx)).resolves.toStrictEqual({ ok: true })
		expect(calls.map((c) => c.url.split('?')[0])).toStrictEqual([
			'https://api.vercel.com/v1/edge-cache/dangerously-delete-by-tags',
			'https://api.vercel.com/v1/edge-cache/invalidate-by-tags',
			'https://api.vercel.com/v1/edge-cache/invalidate-by-tags',
		])
		expect(field(calls[1]?.body, 'tags')).toHaveLength(16)
		expect(field(calls[2]?.body, 'tags')).toHaveLength(4)
		expect(calls[0]?.body).toMatchObject({ revalidationDeadlineSeconds: 0, target: 'production' })
		expect(calls[0]?.url).toContain('projectIdOrName=prj_1')
		expect(calls[0]?.url).toContain('teamId=team_1')
		const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
		expect(headers.get('authorization')).toBe('Bearer tok')
	})

	// @lat: [[tests#Transports#The Vercel transport backs off on 429]]
	it('backs off on 429 and fails fast on 4xx', async () => {
		const fetch429 = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response('', { headers: { 'retry-after': '0' }, status: 429 }))
			.mockResolvedValue(new Response('{}'))
		await expect(
			vercelTransport({
				fetch: fetch429,
				projectId: 'p',
				raceWindowMs: 0,
				token: 't',
			}).send(batch({ hard: [] }), ctx),
		).resolves.toStrictEqual({ ok: true })
		expect(fetch429).toHaveBeenCalledTimes(2)
		const fetch403 = vi.fn<typeof fetch>(async () => new Response('forbidden', { status: 403 }))
		await expect(
			vercelTransport({
				fetch: fetch403,
				projectId: 'p',
				raceWindowMs: 0,
				token: 't',
			}).send(batch(), ctx),
		).resolves.toMatchObject({ ok: false })
		expect(fetch403).toHaveBeenCalledTimes(1)
	})

	// @lat: [[tests#Transports#The Vercel transport fails fast on long rate limits]]
	it('fails fast when rate limited for longer than maxRetryWaitMs', async () => {
		const limited = vi.fn<typeof fetch>(
			async () =>
				new Response('{"error":{"code":"rate_limited"}}', {
					headers: { 'retry-after': '60', 'x-ratelimit-limit': '5' },
					status: 429,
				}),
		)
		const started = Date.now()
		const result = await vercelTransport({
			fetch: limited,
			projectId: 'p',
			raceWindowMs: 0,
			token: 't',
		}).send(batch(), ctx)
		expect(result).toMatchObject({ ok: false, reason: 'error' })
		expect(String(field(result, 'error'))).toContain('rate limited (5 calls per window)')
		expect(limited).toHaveBeenCalledTimes(1)
		expect(Date.now() - started).toBeLessThan(1000)
	})

	// @lat: [[tests#Transports#The Vercel transport repeats after the race window]]
	it('repeats the purge after raceWindowMs, in the background', async () => {
		const urls: string[] = []
		const fetchMock = vi.fn<typeof fetch>(async (url) => {
			urls.push(lastSegment(urlOf(url)))
			return new Response('{}')
		})
		const t = vercelTransport({
			fetch: fetchMock,
			projectId: 'p',
			raceWindowMs: 50,
			token: 't',
		})
		const started = Date.now()
		await expect(t.send(batch({ hard: ['pc:h'], soft: ['pc:s'] }), ctx)).resolves.toStrictEqual({
			ok: true,
		})
		expect(urls).toStrictEqual(['dangerously-delete-by-tags', 'invalidate-by-tags'])
		await waitForInvalidations()
		expect(Date.now() - started).toBeGreaterThanOrEqual(45)
		expect(urls).toStrictEqual([
			'dangerously-delete-by-tags',
			'invalidate-by-tags',
			'dangerously-delete-by-tags',
			'invalidate-by-tags',
		])
	})

	// @lat: [[tests#Transports#The Vercel transport needs credentials]]
	it('is unavailable without credentials', async () => {
		const t = vercelTransport({ projectId: undefined, token: undefined })
		vi.stubEnv('VERCEL_PROJECT_ID', undefined)
		vi.stubEnv('VERCEL_TOKEN', undefined)
		try {
			await expect(vercelTransport().send(batch(), ctx)).resolves.toMatchObject({
				ok: false,
				reason: 'unavailable',
			})
			await expect(t.send(batch(), ctx)).resolves.toMatchObject({ ok: false })
		} finally {
			vi.unstubAllEnvs()
		}
	})
})

describe('vercelEdgeCacheTransport', () => {
	const contextKey = Symbol.for('@vercel/request-context')
	const withPurge = (purge: unknown) => {
		Reflect.set(globalThis, contextKey, { get: () => ({ purge }) })
	}
	afterEach(() => {
		Reflect.deleteProperty(globalThis, contextKey)
	})

	// @lat: [[tests#Transports#The edge cache transport purges through the request context]]
	it('deletes hard tags, invalidates soft ones, and repeats after raceWindowMs', async () => {
		const calls: [string, string[], unknown][] = []
		withPurge({
			dangerouslyDeleteByTag: async (tags: string[], options: unknown) => {
				calls.push(['delete', tags, options])
			},
			invalidateByTag: async (tags: string[]) => {
				calls.push(['invalidate', tags, undefined])
			},
		})
		const t = vercelEdgeCacheTransport({ raceWindowMs: 30 })
		expect(t.afterCommit).toBe(true)
		await expect(t.send(batch({ hard: ['pc:h'], soft: ['pc:s'] }), ctx)).resolves.toStrictEqual({
			ok: true,
		})
		expect(calls).toStrictEqual([
			['delete', ['pc:h'], { revalidationDeadlineSeconds: 0 }],
			['invalidate', ['pc:s'], undefined],
		])
		await waitForInvalidations()
		expect(calls).toHaveLength(4)
		calls.length = 0
		await vercelEdgeCacheTransport({ raceWindowMs: 0 }).send(
			batch({ hard: ['pc:h'], immediate: true, soft: ['pc:s'] }),
			ctx,
		)
		expect(calls).toStrictEqual([['delete', ['pc:h', 'pc:s'], { revalidationDeadlineSeconds: 0 }]])
	})

	// @lat: [[tests#Transports#The edge cache transport is unavailable off Vercel]]
	it('ignores writes off Vercel, reports them on Vercel, and reports purge API errors', async () => {
		vi.stubEnv('VERCEL', undefined)
		await expect(
			vercelEdgeCacheTransport({ raceWindowMs: 0 }).send(batch(), ctx),
		).resolves.toStrictEqual({ ok: true })
		vi.stubEnv('VERCEL', '1')
		try {
			await expect(
				vercelEdgeCacheTransport({ raceWindowMs: 0 }).send(batch(), ctx),
			).resolves.toMatchObject({ ok: false, reason: 'unavailable' })
		} finally {
			vi.unstubAllEnvs()
		}
		const t = vercelEdgeCacheTransport({ outsideRequest: 'report', raceWindowMs: 0 })
		await expect(t.send(batch({ soft: ['pc:s'] }), ctx)).resolves.toMatchObject({
			ok: false,
			reason: 'unavailable',
		})
		await expect(t.send(batch({ hard: [], soft: [] }), ctx)).resolves.toStrictEqual({ ok: true })
		withPurge({
			dangerouslyDeleteByTag: async () => {},
			invalidateByTag: async () => {
				throw new Error('boom')
			},
		})
		await expect(t.send(batch({ soft: ['pc:s'] }), ctx)).resolves.toMatchObject({
			ok: false,
			reason: 'error',
		})
	})
})

describe('Vercel Runtime Cache', () => {
	// @lat: [[tests#Transports#Runtime Cache expiry repeats after the race window]]
	it('expires the tags, then once more after raceWindowMs, in the background', async () => {
		runtimeExpired.length = 0
		const t = vercelRuntimeCacheTransport({ raceWindowMs: 30 })
		await expect(t.send(batch({ hard: ['pc:h'], soft: ['pc:s'] }), ctx)).resolves.toStrictEqual({
			ok: true,
		})
		expect(runtimeExpired).toStrictEqual([['pc:s', 'pc:h']])
		await waitForInvalidations()
		expect(runtimeExpired).toStrictEqual([
			['pc:s', 'pc:h'],
			['pc:s', 'pc:h'],
		])
	})

	// @lat: [[tests#Transports#Runtime Cache entries never outlive read.maxAge]]
	it('keeps an entry no longer than both its own ttl and the one the caller asks for', async () => {
		const store = vercelRuntimeStore({ ttl: 3600 })
		await store.set('a', 1, { tags: [], ttl: 600 })
		await store.set('b', 1, { tags: [] })
		await store.set('c', 1, { tags: [], ttl: 7200 })
		expect([...runtimeTtls.entries()]).toStrictEqual([
			['a', 600],
			['b', 3600],
			['c', 3600],
		])
	})

	// @lat: [[tests#Transports#Runtime Cache stores need a matching transport]]
	it('finds the store transport in combined transports, and reports a missing one or another namespace', () => {
		const store = vercelRuntimeStore()
		const nested = combineTransports(
			memoryTransport(),
			combineTransports(nextTransport(), vercelRuntimeCacheTransport()),
		)
		expect(storeProblem(withTransport(nested), store)).toBeNull()
		const next = withTransport(nextTransport())
		expect(storeProblem(next, store)).toContain(
			"store 'vercel-runtime-cache' is expired only by the 'vercel-runtime-cache' transport, but the plugin's transport is 'next'",
		)
		const other = vercelRuntimeCacheTransport({ namespace: 'site' })
		expect(other.name).toBe('vercel-runtime-cache:site')
		expect(storeProblem(withTransport(other), store)).toContain(
			"plugin's transport is 'vercel-runtime-cache:site'",
		)
		const siteStore = vercelRuntimeStore({ namespace: 'site' })
		expect(storeProblem(withTransport(other), siteStore)).toBeNull()
		expect(storeProblem({ custom: {} }, store)).toBeNull()
		expect(
			storeProblem(next, {
				get: store.get,
				name: 'custom',
				set: store.set,
			}),
		).toBeNull()
	})
})

describe('combineTransports', () => {
	// @lat: [[tests#Transports#Combined transports send inline members and report the first failure]]
	it('sends to all inline transports and reports the first failure', async () => {
		const a = memoryTransport()
		const b = memoryTransport({ result: { ok: false, reason: 'no-request-scope' } })
		const combined = combineTransports(a, b)
		expect(combined.name).toBe('memory+memory')
		await expect(combined.send(batch(), ctx)).resolves.toMatchObject({
			ok: false,
			reason: 'no-request-scope',
		})
		expect(a.batches).toHaveLength(1)
		expect(b.batches).toHaveLength(1)
	})

	// @lat: [[tests#Transports#Combined after-commit members run in the background]]
	it('runs after-commit members in the background', async () => {
		const inline = memoryTransport()
		const remote = { ...memoryTransport(), afterCommit: true }
		const req = fakeReq({ transactionID: 1 })
		const combined = combineTransports(inline, remote)
		expect(combined.afterCommit).toBe(false)
		await combined.send(batch(), { ...ctx, req })
		expect(inline.batches).toHaveLength(1)
		expect(remote.batches).toHaveLength(0)
		delete req.transactionID
		await waitForInvalidations()
		expect(remote.batches).toHaveLength(1)
	})

	// @lat: [[tests#Transports#Combining needs at least one transport]]
	it('requires at least one transport', () => {
		expect(() => combineTransports()).toThrow(/at least one transport/u)
	})
})
