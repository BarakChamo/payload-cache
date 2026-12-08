import { describe, expect, it, vi } from 'vitest'

import type { InvalidationBatch, InvalidationReport, Transport } from '../../src/core/types.js'
import {
	afterTransaction,
	Dispatcher,
	JOB_TASK_SLUG,
	waitForInvalidations,
} from '../../src/plugin/dispatcher.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { fakeReq } from './helpers.js'

type LogFn = (msg: string, extra?: Record<string, unknown>) => void
const log = () => ({
	debug: vi.fn<LogFn>(),
	error: vi.fn<LogFn>(),
	info: vi.fn<LogFn>(),
	warn: vi.fn<LogFn>(),
})
const batch: InvalidationBatch = { events: [], hard: [], reason: 'write', soft: ['pc:m:posts'] }
const profiles = { hard: { expire: 0 }, soft: 'max' }
const failing = (reason: 'error' | 'no-request-scope' = 'no-request-scope'): Transport => ({
	name: 'next',
	send: async () => ({ ok: false, reason }),
})

describe('Dispatcher', () => {
	// @lat: [[tests#Dispatcher#Empty batches are not sent]]
	it('ignores empty batches', async () => {
		const t = memoryTransport()
		await new Dispatcher({ fallback: 'log', log: log(), profiles, transport: t }).dispatch(
			{ ...batch, soft: [] },
			{},
		)
		expect(t.batches).toHaveLength(0)
	})

	// @lat: [[tests#Dispatcher#Successes are reported to onInvalidate]]
	it('reports successes to onInvalidate', async () => {
		const reports: InvalidationReport[] = []
		await new Dispatcher({
			fallback: 'log',
			log: log(),
			onInvalidate: (r) => {
				reports.push(r)
			},
			profiles,
			transport: memoryTransport(),
		}).dispatch(batch, {})
		expect(reports[0]).toMatchObject({ result: { ok: true }, transport: 'memory' })
	})

	// @lat: [[tests#Dispatcher#The log fallback warns with the tags]]
	it("fallback 'log' warns with the tags", async () => {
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

	// @lat: [[tests#Dispatcher#Fallback transports run after the commit]]
	it('fallback transport runs after the transaction commits', async () => {
		const remote = { ...memoryTransport(), afterCommit: true }
		const req = fakeReq({ transactionID: 'tx' })
		await new Dispatcher({ fallback: remote, log: log(), profiles, transport: failing() }).dispatch(
			batch,
			{},
			req,
		)
		await new Promise<void>((r) => {
			setTimeout(r, 30)
		})
		// Still waiting for commit
		expect(remote.batches).toHaveLength(0)
		// What commitTransaction does
		delete req.transactionID
		await waitForInvalidations()
		expect(remote.batches).toHaveLength(1)
	})

	// @lat: [[tests#Dispatcher#After-commit transports never block the write]]
	it('afterCommit primary transports never block the write', async () => {
		const remote = { ...memoryTransport(), afterCommit: true }
		const req = fakeReq({ transactionID: Promise.resolve(1) })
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

	// @lat: [[tests#Dispatcher#The job fallback queues inside the write request]]
	it("fallback 'job' queues the batch inside the write's request", async () => {
		const queue = vi.fn<(args: object) => Promise<object>>(async () => ({}))
		const req = fakeReq({ context: { id: 'req' } })
		await new Dispatcher({ fallback: 'job', log: log(), profiles, transport: failing() }).dispatch(
			batch,
			{ jobs: { queue } },
			req,
		)
		expect(queue).toHaveBeenCalledWith(
			expect.objectContaining({ input: { batch }, overrideAccess: true, req, task: JOB_TASK_SLUG }),
		)
	})

	// @lat: [[tests#Dispatcher#A failing fallback is logged, never thrown]]
	it('a failing fallback is logged, never thrown', async () => {
		const l = log()
		await new Dispatcher({
			fallback: failing('error'),
			log: l,
			profiles,
			transport: failing(),
		}).dispatch(batch, {})
		expect(l.error).toHaveBeenCalledWith(expect.stringContaining('failed too'), expect.anything())
	})

	// @lat: [[tests#Dispatcher#A throwing transport counts as a failure]]
	it('a throwing transport counts as a failure', async () => {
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
		expect(l.warn).toHaveBeenCalledWith(
			expect.stringContaining('could not invalidate'),
			expect.anything(),
		)
	})

	// @lat: [[tests#Dispatcher#onInvalidate errors are contained]]
	it('onInvalidate errors are contained', async () => {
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

	// @lat: [[tests#Dispatcher#No-op transactions are not waited on]]
	it('afterTransaction: a transaction Promise that resolves to nothing means no transaction', async () => {
		const start = Date.now()
		await afterTransaction({ transactionID: Promise.resolve(null) }, 5000)
		expect(Date.now() - start).toBeLessThan(100)
	})

	// @lat: [[tests#Dispatcher#A leftover that is not a transaction id does not delay the push]]
	it('afterTransaction: a value that is neither a Promise nor an id means no transaction', async () => {
		const l = { warn: vi.fn<(msg: string) => void>() }
		const started = Date.now()
		await afterTransaction({ transactionID: {} }, 5000, l)
		expect(Date.now() - started).toBeLessThan(1000)
		expect(l.warn).not.toHaveBeenCalled()
	})

	// @lat: [[tests#Dispatcher#The commit wait times out with a warning]]
	it('afterTransaction: waits for a real transaction id to be removed, with a timeout', async () => {
		const req = fakeReq({ transactionID: 'tx' })
		setTimeout(() => {
			delete req.transactionID
		}, 40)
		const start = Date.now()
		const l = log()
		await afterTransaction(req, 5000, l)
		expect(Date.now() - start).toBeGreaterThanOrEqual(35)
		expect(l.warn).not.toHaveBeenCalled()
		const stuck = Date.now()
		await afterTransaction({ transactionID: 'never' }, 60, l)
		expect(Date.now() - stuck).toBeLessThan(500)
		expect(l.warn).toHaveBeenCalledWith(expect.stringContaining('still open after 60 ms'))
	})
})
