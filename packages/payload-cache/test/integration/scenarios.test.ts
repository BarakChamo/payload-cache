/**
 * @description End-to-end behaviour of the plugin inside a real Payload instance: request context flags,
 * custom tags, the purge endpoint, transaction ordering and every fallback path.
 */
import type {
	CollectionAfterChangeHook,
	CollectionConfig,
	Payload,
	PayloadHandler,
	PayloadRequest,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { InvalidationBatch, Transport } from '../../src/core/types.js'
import { purgeCache } from '../../src/index.js'
import { createCache } from '../../src/next/reader.js'
import { JOB_TASK_SLUG, waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { nextTransport } from '../../src/transports/next.js'
import type { TestPayload } from '../fixtures/payload.js'
import { startPayload } from '../fixtures/payload.js'

const failWhenFlagged: CollectionAfterChangeHook = ({
	doc,
}: {
	doc: { fail?: boolean | null }
}) => {
	if (doc.fail === true) {
		throw new Error('hook failure')
	}
	return doc
}

const Notes: CollectionConfig = {
	access: { read: () => true },
	custom: { cache: { dependsOn: ['site-config'] } },
	fields: [
		{ name: 'title', type: 'text' },
		{ name: 'fail', type: 'checkbox' },
	],
	hooks: {
		afterChange: [failWhenFlagged],
	},
	slug: 'notes',
}

const started: TestPayload[] = []
async function start(name: string, options: Parameters<typeof startPayload>[1] = {}) {
	const t = await startPayload(name, { extraCollections: [Notes], localized: false, ...options })
	started.push(t)
	await t.reset()
	return t
}

afterAll(async () => {
	await waitForInvalidations()
	for (const t of started) {
		await t.destroy()
	}
})

describe('request context', () => {
	let t: TestPayload
	beforeAll(async () => {
		t = await start('ctx', {
			collections: { notes: { extraTags: ({ doc }) => [`note-${String(doc?.title)}`] } },
		})
	})

	// @lat: [[tests#Write scenarios#Immediate context marks the batch]]
	it('context.payloadCache.immediate marks the batch', async () => {
		await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			context: { payloadCache: { immediate: true } },
			data: { title: 'a' },
		})
		expect(t.transport.batches.at(-1)?.immediate).toBe(true)
		t.transport.clear()
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'b' } })
		expect(t.transport.batches.at(-1)?.immediate).toBeUndefined()
	})

	// @lat: [[tests#Write scenarios#Skip context disables invalidation]]
	it('context.payloadCache false or { skip } disables invalidation', async () => {
		t.transport.clear()
		await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			context: { payloadCache: false },
			data: { title: 'c' },
		})
		await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			context: { payloadCache: { skip: true } },
			data: { title: 'd' },
		})
		expect(t.transport.batches).toHaveLength(0)
	})

	// @lat: [[tests#Write scenarios#extraTags adds custom tags to writes]]
	it('extraTags adds custom tags to writes', async () => {
		t.transport.clear()
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'hello' } })
		expect(t.transport.all.has('pc:x:note-hello')).toBe(true)
	})

	// @lat: [[tests#Write scenarios#dependsOn adds custom tags to reads]]
	it('custom.cache.dependsOn adds tags to reads', async () => {
		const tagged: string[] = []
		const cms = createCache(
			{ payload: t.payload },
			{
				loadNextCache: async () => ({
					cacheTag: (...tags: string[]) => {
						tagged.push(...tags)
					},
				}),
				loadNextHeaders: async () => null,
			},
		)
		await cms.find({ collection: 'notes' })
		expect(tagged).toContain('pc:x:site-config')
	})

	// @lat: [[tests#Write scenarios#A write that fails in a later hook sends nothing]]
	it('a write that fails in a later hook sends nothing', async () => {
		t.transport.clear()
		await expect(
			t.payload.create({
				overrideAccess: true,
				collection: 'notes',
				data: { fail: true, title: 'x' },
			}),
		).rejects.toThrow('hook failure')
		expect(t.transport.batches).toHaveLength(0)
	})

	// @lat: [[tests#Write scenarios#Bulk updates send one batch]]
	it('bulk updates send one batch', async () => {
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'bulk' } })
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'bulk' } })
		t.transport.clear()
		const res = await t.payload.update({
			overrideAccess: true,
			collection: 'notes',
			data: { title: 'bulk2' },
			where: { title: { equals: 'bulk' } },
		})
		expect(res.docs).toHaveLength(2)
		expect(t.transport.batches).toHaveLength(1)
		expect(t.transport.batches.at(0)?.events).toHaveLength(2)
	})

	// @lat: [[tests#Write scenarios#A failed bulk operation does not defer later writes]]
	it('a bulk operation that throws before its documents does not hold back later writes on the same request', async () => {
		const note = await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			data: { title: 'kept' },
		})
		// One request object for both calls: the Local API builds its request on it in place.
		const req: Partial<PayloadRequest> = {}
		// Anonymous bulk update: access throws after beforeOperation, so afterOperation never runs.
		await expect(
			t.payload.update({
				collection: 'notes',
				data: { title: 'denied' },
				overrideAccess: false,
				req,
				where: { title: { equals: 'kept' } },
			}),
		).rejects.toThrow(/not allowed/iu)
		t.transport.clear()
		await t.payload.update({
			collection: 'notes',
			data: { title: 'edited' },
			id: note.id,
			overrideAccess: true,
			req,
		})
		expect(t.transport.batches).toHaveLength(1)
	})

	// @lat: [[tests#Write scenarios#A failed autosave does not hide later edits]]
	it('an autosave that throws does not hide a later edit to that collection on the same request', async () => {
		const post = await t.payload.create({
			overrideAccess: true,
			collection: 'posts',
			data: { _status: 'published', slug: 'autosave-leak', title: 'before' },
		})
		// A real id of a deleted post: "not found" on every database adapter.
		const gone = await t.payload.create({
			overrideAccess: true,
			collection: 'posts',
			data: { slug: 'autosave-gone', title: 'gone' },
		})
		await t.payload.delete({ collection: 'posts', id: gone.id, overrideAccess: true })
		// One request object for both calls: the Local API builds its request on it in place.
		const req: Partial<PayloadRequest> = {}
		await expect(
			t.payload.update({
				autosave: true,
				collection: 'posts',
				data: { title: 'draft' },
				draft: true,
				id: gone.id,
				overrideAccess: true,
				req,
			}),
		).rejects.toThrow(/not found/iu)
		t.transport.clear()
		await t.payload.update({
			collection: 'posts',
			data: { title: 'after' },
			id: post.id,
			overrideAccess: true,
			req,
		})
		expect(t.transport.batches).toHaveLength(1)
	})
})

describe('collection options', () => {
	// @lat: [[tests#Write scenarios#Immediate collections send every tag hard]]
	it('immediate: true sends every tag of that collection with the hard profile', async () => {
		const t = await start('immediatecol', {
			collections: { notes: { extraTags: ['notes-feed'], immediate: true } },
		})
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'now' } })
		expect(t.transport.soft.size).toBe(0)
		expect(t.transport.hard.has('pc:m:notes')).toBe(true)
		expect(t.transport.hard.has('pc:x:notes-feed')).toBe(true)
		t.transport.clear()
		// Other collections keep the soft profile
		await t.payload.create({
			overrideAccess: true,
			collection: 'authors',
			data: { name: 'n', slug: 'n' },
		})
		expect(t.transport.soft.has('pc:m:authors')).toBe(true)
	})

	// @lat: [[tests#Write scenarios#Untracked collections send nothing]]
	it('collections: { slug: false } stops tracking it', async () => {
		const t = await start('untracked', { collections: { notes: false } })
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'quiet' } })
		expect(t.transport.batches).toHaveLength(0)
	})
})

/** @description The pieces of a Payload request that the plugin's endpoints read. */
interface FakeRequest {
	headers: Headers
	json: () => Promise<unknown>
	payload: Payload
	user: null | { collection: string; id?: number }
}

/**
 * @description Builds the hand-made request the endpoint tests send. It is a partial
 * `PayloadRequest`; this is the one place it is converted to the full type.
 */
function buildRequest(
	payload: Payload,
	body: unknown,
	{ headers, user }: { headers?: Record<string, string>; user?: FakeRequest['user'] } = {},
): PayloadRequest {
	const partial: FakeRequest = {
		headers: new Headers({ host: 'cms.test', ...headers }),
		json: async () => body,
		payload,
		user: user === undefined ? { collection: 'users', id: 1 } : user,
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the endpoints read only these four members; a full PayloadRequest cannot be built outside a server
	return partial as unknown as PayloadRequest
}

function endpointHandler(payload: Payload, path: string): PayloadHandler {
	const found = payload.config.endpoints.find((e) => e.path === path)
	if (!found) {
		throw new Error(`endpoint ${path} is not registered`)
	}
	return found.handler
}

async function statusOf(run: PayloadHandler, request: PayloadRequest) {
	const res = await run(request)
	return res.status
}

describe('purge endpoint and purgeCache()', () => {
	let t: TestPayload
	let handler: PayloadHandler
	const req = (body: unknown, over: Parameters<typeof buildRequest>[2] = {}) =>
		buildRequest(t.payload, body, over)

	beforeAll(async () => {
		t = await start('purge')
		handler = endpointHandler(t.payload, '/payload-cache/purge')
	})

	// @lat: [[tests#Write scenarios#The purge endpoint requires an admin user]]
	it('requires an admin user', async () => {
		await expect(statusOf(handler, req({ all: true }, { user: null }))).resolves.toBe(403)
		await expect(
			statusOf(handler, req({ all: true }, { user: { collection: 'customers' } })),
		).resolves.toBe(403)
		expect(t.transport.batches).toHaveLength(0)
	})

	// @lat: [[tests#Write scenarios#The purge endpoint rejects cross-origin requests]]
	it('rejects cross-origin requests and bad bodies', async () => {
		await expect(
			statusOf(handler, req({ all: true }, { headers: { origin: 'https://evil.test' } })),
		).resolves.toBe(403)
		await expect(statusOf(handler, req({ nope: 1 }))).resolves.toBe(400)
	})

	// @lat: [[tests#Write scenarios#The purge endpoint purges each scope]]
	it('purges each scope', async () => {
		const cases: [unknown, string[], 'hard' | 'soft'][] = [
			[{ all: true }, ['pc:all'], 'soft'],
			[{ collection: 'posts' }, ['pc:p:posts'], 'soft'],
			[{ collection: 'posts', id: 7 }, ['pc:d:posts:7'], 'soft'],
			[{ global: 'header', hard: true }, ['pc:g:header'], 'hard'],
			[{ tags: ['pc:x:menu', 'foreign:tag'] }, ['pc:x:menu'], 'soft'],
		]
		for (const [body, tags, profile] of cases) {
			t.transport.clear()
			const res = await handler(req(body, { headers: { origin: 'https://cms.test' } }))
			await expect(res.json()).resolves.toMatchObject({
				hard: profile === 'hard',
				ok: true,
				tags,
			})
			expect(t.transport[profile]).toStrictEqual(new Set(tags))
		}
	})

	// @lat: [[tests#Write scenarios#purgeCache works from server code]]
	it('purgeCache() from server code', async () => {
		t.transport.clear()
		await expect(
			purgeCache(t.payload, { collection: 'authors' }, { hard: true }),
		).resolves.toStrictEqual(['pc:p:authors'])
		expect(t.transport.hard.has('pc:p:authors')).toBe(true)
	})

	// @lat: [[tests#Write scenarios#The status endpoint is admin-only]]
	it('status endpoint', async () => {
		const status = endpointHandler(t.payload, '/payload-cache/status')
		const res = await status(req(undefined))
		await expect(res.json()).resolves.toMatchObject({ prefix: 'pc', transport: 'memory' })
		await expect(statusOf(status, req(undefined, { user: null }))).resolves.toBe(403)
	})
})

/**
 * @description An after-commit transport that records whether the batch was sent inside a
 * transaction.
 */
function transactionProbe() {
	const seen: { inTransaction: boolean }[] = []
	const transport: Transport = {
		afterCommit: true,
		name: 'remote',
		send: async (_b, ctx) => {
			const id: unknown = ctx.req?.transactionID
			// A leftover Promise means no transaction was ever started (SQLite).
			seen.push({ inTransaction: Boolean(id) && !(id instanceof Promise) })
			return { ok: true }
		},
	}
	return { seen, transport }
}

/** @description A transport that refuses with `no-request-scope` until `enterRequest()` is called. */
function flakyTransport() {
	const sent: InvalidationBatch[] = []
	let inRequest = false
	const transport: Transport = {
		name: 'flaky',
		send: async (batch) => {
			if (!inRequest) {
				return { ok: false, reason: 'no-request-scope' }
			}
			sent.push(batch)
			return { ok: true }
		},
	}
	return {
		enterRequest: () => {
			inRequest = true
		},
		sent,
		transport,
	}
}

describe('transports and fallbacks', () => {
	// @lat: [[tests#Write scenarios#After-commit transports wait for the transaction]]
	it('after-commit transports send only once the transaction has committed', async () => {
		const { seen, transport: remote } = transactionProbe()
		const t = await start('aftercommit', { transport: remote })
		await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			data: { title: 'committed' },
		})
		await waitForInvalidations()
		expect(seen).toStrictEqual([{ inTransaction: false }])
	})

	// @lat: [[tests#Write scenarios#Real next/cache outside a request falls back]]
	it('the real next/cache outside a request falls back', async () => {
		const fallback = memoryTransport()
		const t = await start('nextfallback', { fallback, transport: nextTransport() })
		await t.payload.create({
			overrideAccess: true,
			collection: 'notes',
			data: { title: 'outside' },
		})
		await waitForInvalidations()
		expect(fallback.batches).toHaveLength(1)
		expect(fallback.all.has('pc:m:notes')).toBe(true)
	})

	// @lat: [[tests#Write scenarios#The job fallback invalidates later]]
	it("fallback 'job' queues a job that later invalidates", async () => {
		const { enterRequest, sent, transport } = flakyTransport()
		const t = await start('jobfallback', { fallback: 'job', transport })
		await t.payload.create({ overrideAccess: true, collection: 'notes', data: { title: 'queued' } })
		const jobs = await t.payload.find({
			collection: 'payload-jobs',
			overrideAccess: true,
			where: { taskSlug: { equals: JOB_TASK_SLUG } },
		})
		expect(jobs.docs).toHaveLength(1)
		enterRequest()
		await t.payload.jobs.run({ overrideAccess: true })
		expect(sent).toHaveLength(1)
		expect(sent.at(0)?.soft).toContain('pc:m:notes')
	})
})
