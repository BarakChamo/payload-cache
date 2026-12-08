import type { Payload } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { ReadOperation, ReadTagContext } from '../../src/core/read-tags.js'
import { computeReadTags } from '../../src/core/read-tags.js'
import { getSchemaIndex } from '../../src/core/schema.js'
import { getRuntime } from '../../src/plugin/index.js'
import type { CacheRuntime } from '../../src/plugin/runtime.js'
import { isInvalidatedBy } from '../../src/testing/index.js'
import type { MemoryTransport } from '../../src/transports/memory.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { makeConfig } from '../fixtures/config.js'
import { fakeReq, must } from './helpers.js'

let config: Awaited<ReturnType<typeof makeConfig>>
let runtime: CacheRuntime
let transport: MemoryTransport

/** @description A request whose snapshot reads fail, as when the database read throws. */
function unreadableReq() {
	const fail = vi.fn<() => Promise<never>>(async () => {
		throw new Error('snapshot read failed')
	})
	const quiet = vi.fn<(msg: unknown) => void>()
	const payload = {
		config,
		findByID: fail,
		findGlobal: fail,
		logger: { debug: quiet, error: quiet, info: quiet, warn: quiet },
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hooks read only config, the two snapshot reads and the logger
	return fakeReq({ context: {}, payload: payload as unknown as Payload })
}

const readTags = (locale: string, op: ReadOperation, result: unknown): string[] => {
	const ctx: ReadTagContext = {
		index: getSchemaIndex(config),
		locale,
		localeTags: true,
		tagger: runtime.tagger,
	}
	return computeReadTags(ctx, op, result).tags
}

beforeAll(async () => {
	transport = memoryTransport()
	config = await makeConfig({ name: 'unit_runtime', transport })
	runtime = must(getRuntime(config), 'runtime')
})

describe('unreadable snapshots', () => {
	// @lat: [[tests#Write scenarios#Unreadable collection snapshots expire every affected read]]
	it('Given a collection snapshot that cannot be read, when the write is recorded, then every read it could affect is expired', async () => {
		transport.clear()
		await runtime.collectionAfterChange({
			collection: { slug: 'posts' },
			doc: { id: 7 },
			operation: 'update',
			req: unreadableReq(),
		})
		const sent = transport.all
		expect(transport.soft.size).toBe(0)

		// An equality read that did not contain the post (it may have just gained the slug).
		const emptyEquality = readTags(
			'en',
			{ collection: 'posts', kind: 'find', where: { slug: { equals: 'hello' } } },
			{ docs: [], totalDocs: 0 },
		)
		// A read that holds post 7 only as a bare ID.
		const bareReference = readTags(
			'en',
			{ kind: 'findGlobal', slug: 'settings' },
			{ featuredPost: 7, siteName: 'x' },
		)
		// A locale-scoped read of the post itself.
		const frenchDoc = readTags('fr', { collection: 'posts', id: 7, kind: 'findByID' }, { id: 7 })

		expect(isInvalidatedBy(emptyEquality, sent)).toBe(true)
		expect(isInvalidatedBy(bareReference, sent)).toBe(true)
		expect(isInvalidatedBy(frenchDoc, sent)).toBe(true)
	})

	// @lat: [[tests#Write scenarios#Unreadable global snapshots expire every locale]]
	it('Given a localized global snapshot that cannot be read, when the write is recorded, then reads in every locale are expired', async () => {
		transport.clear()
		await runtime.globalAfterChange({
			doc: {},
			global: { slug: 'header' },
			req: unreadableReq(),
		})
		const sent = transport.hard
		for (const locale of ['en', 'fr', 'de']) {
			const tags = readTags(locale, { kind: 'findGlobal', slug: 'header' }, { nav: [] })
			expect(isInvalidatedBy(tags, sent)).toBe(true)
		}
	})
})
