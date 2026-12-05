/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test, vi } from 'vitest'

import type { InvalidationBatch, InvalidationReport, Transport } from '../../src/core/types.js'
import {
	afterTransaction,
	Dispatcher,
	JOB_TASK_SLUG,
	waitForInvalidations,
} from '../../src/plugin/dispatcher.js'
import { memoryTransport } from '../../src/transports/memory.js'

const log = () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() })
const batch: InvalidationBatch = { events: [], hard: [], reason: 'write', soft: ['pc:m:posts'] }
const profiles = { hard: { expire: 0 }, soft: 'max' }
const failing = (reason: 'error' | 'no-request-scope' = 'no-request-scope'): Transport => ({
	name: 'next',
	send: async () => ({ ok: false, reason }),
})

describe('Dispatcher', () => {
	test('ignores empty batches', async () => {
		const t = memoryTransport()
		await new Dispatcher({ fallback: 'log', log: log(), profiles, transport: t }).dispatch(
			{ ...batch, soft: [] },
			{},
		)
		expect(t.batches).toHaveLength(0)
	})

	test('reports successes to onInvalidate', async () => {
		const reports: InvalidationReport[] = []
		await new Dispatcher({
			fallback: 'log',
			log: log(),
			onInvalidate: (r) => void reports.push(r),
			profiles,
			transport: memoryTransport(),
		}).dispatch(batch, {})
		expect(reports[0]).toMatchObject({ result: { ok: true }, transport: 'memory' })
	})

	test("fallback 'log' warns with the tags", async () => {
		const l = log()
		await new Dispatcher({ fallback: 'log', log: l, profiles, transport: failing() }).dispatch(
			batch,
			{},
		)
		expect(l.warn).toHaveBeenCalledWith(
			expect.stringContaining('outside a request'),
			expect.objectContaining({ soft: ['pc:m:posts'] }),
		)
	})

	test('fallback transport runs after the transaction commits', async () => {
		const remote = { ...memoryTransport(), afterCommit: true }
		const req: any = { transactionID: 'tx' }
		await new Dispatcher({ fallback: remote, log: log(), profiles, transport: failing() }).dispatch(
			batch,
			{},
			req,
		)
		await new Promise((r) => setTimeout(r, 30))
		expect(remote.batches).toHaveLength(0) // still waiting for commit
		delete req.transactionID // what commitTransaction does
		await waitForInvalidations()
		expect(remote.batches).toHaveLength(1)
	})

	test('afterCommit primary transports never block the write', async () => {
		const remote = { ...memoryTransport(), afterCommit: true }
		const req: any = { transactionID: Promise.resolve(1) }
		const start = Date.now()
		await new Dispatcher({ fallback: 'log', log: log(), profiles, transport: remote }).dispatch(
			batch,
			{},
			req,
		)
		expect(Date.now() - start).toBeLessThan(50)
		delete req.transactionID
		await waitForInvalidations()
		expect(remote.batches).toHaveLength(1)
	})

	test("fallback 'job' queues the batch inside the write's request", async () => {
		const queue = vi.fn(async () => ({}))
		const req = { id: 'req' }
		await new Dispatcher({ fallback: 'job', log: log(), profiles, transport: failing() }).dispatch(
			batch,
			{ jobs: { queue } },
			req,
		)
		expect(queue).toHaveBeenCalledWith(
			expect.objectContaining({ input: { batch }, overrideAccess: true, req, task: JOB_TASK_SLUG }),
		)
	})

	test('a failing fallback is logged, never thrown', async () => {
		const l = log()
		await new Dispatcher({
			fallback: failing('error'),
			log: l,
			profiles,
			transport: failing(),
		}).dispatch(batch, {})
		expect(l.error).toHaveBeenCalled()
	})

	test('a throwing transport counts as a failure', async () => {
		const l = log()
		const throwing: Transport = {
			name: 'boom',
			send: async () => {
				throw new Error('x')
			},
		}
		await new Dispatcher({ fallback: 'log', log: l, profiles, transport: throwing }).dispatch(
			batch,
			{},
		)
		expect(l.warn).toHaveBeenCalled()
	})

	test('onInvalidate errors are contained', async () => {
		const l = log()
		await new Dispatcher({
			fallback: 'log',
			log: l,
			onInvalidate: () => {
				throw new Error('bad')
			},
			profiles,
			transport: memoryTransport(),
		}).dispatch(batch, {})
		expect(l.error).toHaveBeenCalledWith(expect.stringContaining('onInvalidate'))
	})

	test('afterTransaction: a transaction Promise that resolves to nothing means no transaction', async () => {
		const start = Date.now()
		await afterTransaction({ transactionID: Promise.resolve(null) }, 5_000)
		expect(Date.now() - start).toBeLessThan(100)
	})

	test('afterTransaction: waits for a real transaction id to be removed, with a timeout', async () => {
		const req: any = { transactionID: 'tx' }
		setTimeout(() => delete req.transactionID, 40)
		const start = Date.now()
		await afterTransaction(req, 5_000)
		expect(Date.now() - start).toBeGreaterThanOrEqual(35)
		const stuck = Date.now()
		await afterTransaction({ transactionID: 'never' }, 60)
		expect(Date.now() - stuck).toBeLessThan(500)
	})
})
