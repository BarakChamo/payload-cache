import type { PayloadRequest } from 'payload'

import { field, hasMethod } from '../core/guards.js'
import type {
	InvalidationBatch,
	InvalidationProfile,
	InvalidationReport,
	Logger,
	Transport,
	TransportResult,
} from '../core/types.js'
import type { VersionMapScope } from '../core/version-filter.js'
import { filterVersionTags } from '../core/version-filter.js'
import type { VersionStore } from '../core/version-store.js'

export const JOB_TASK_SLUG = 'payload-cache-invalidate'

export interface DispatcherOptions {
	transport: Transport
	fallback: 'job' | 'log' | Transport
	profiles: { hard: InvalidationProfile; soft: InvalidationProfile }
	log: Logger
	onInvalidate?: (report: InvalidationReport) => Promise<void> | void
	versionMap?: { store: VersionStore; scope: VersionMapScope }
}

const inflight = new Set<Promise<unknown>>()

/**
 * @description Resolve when every background (after-commit) invalidation started so far has finished.
 * Useful at the end of scripts and in tests.
 */
export async function waitForInvalidations(): Promise<void> {
	while (inflight.size > 0) {
		await Promise.allSettled(inflight)
	}
}

export async function track<T>(p: Promise<T>): Promise<T> {
	inflight.add(p)
	void p.finally(() => {
		inflight.delete(p)
	})
	// On Vercel, keep the function alive until background work finishes. This is what
	// `waitUntil` from @vercel/functions does, without requiring the package.
	try {
		const holder = field(globalThis, Symbol.for('@vercel/request-context'))
		const ctx = hasMethod(holder, 'get') ? holder.get() : undefined
		if (hasMethod(ctx, 'waitUntil')) {
			ctx.waitUntil(p)
		}
	} catch {
		// Not on Vercel.
	}
	return p
}

const sleep = async (ms: number) =>
	new Promise<undefined>((r) => {
		setTimeout(() => {
			r(undefined)
		}, ms)
	})

/** @description The transaction Payload tracks on a request: `req.transactionID`, if any. */
function transactionOf(req: unknown): unknown {
	return field(req, 'transactionID')
}

/**
 * @description Wait until Payload has committed (or rolled back) the transaction on `req`. After
 * `timeoutMs` it gives up and returns, warning through `log`: the caller then sends anyway, and a
 * render before the commit could cache the old content again.
 */
export async function afterTransaction(
	req: unknown,
	timeoutMs = 30_000,
	log?: Pick<Logger, 'warn'>,
): Promise<void> {
	if (req === null || req === undefined) {
		return
	}
	const deadline = Date.now() + timeoutMs
	// `commitTransaction` / `killTransaction` delete `req.transactionID` when they finish.
	// `initTransaction` first stores a Promise. When the adapter starts no transaction (SQLite by
	// default) that Promise resolves to nothing and stays on the request, so look at what it holds.
	while (transactionOf(req) !== undefined && transactionOf(req) !== null && Date.now() < deadline) {
		const id = transactionOf(req)
		if (id instanceof Promise) {
			const started: Promise<unknown> = id.catch(() => null)
			const settled = await Promise.race([started, sleep(deadline - Date.now())])
			const resolved = Boolean(settled)
			// No transaction was started (or starting one failed): nothing to wait for.
			if (!resolved && transactionOf(req) === id) {
				return
			}
			if (transactionOf(req) === id) {
				await sleep(5)
			}
		} else if (typeof id === 'string' || typeof id === 'number') {
			await sleep(5)
		} else {
			// Not a transaction id: Payload's dataloader replaces SQLite's leftover Promise with `{}`.
			return
		}
	}
	// @lat: [[transports#Dispatcher#Commit timeout]]
	if (transactionOf(req) !== undefined && transactionOf(req) !== null) {
		log?.warn(
			`the write's transaction was still open after ${timeoutMs} ms; invalidating before its commit`,
		)
	}
}

/** @description Why a transport could not invalidate, for log messages. */
function failureReason(result: Extract<TransportResult, { ok: false }>): string {
	if (result.reason === 'no-request-scope') {
		return 'the write happened outside a request (script, migration, job runner)'
	}
	if (result.reason === 'unavailable') {
		return 'the transport is not available in this runtime'
	}
	return `the transport failed: ${String(result.error)}`
}

/**
 * @description The batch as a plain JSON value, the form a job stores as its input. JSON semantics
 * (undefined fields dropped) are the point, so this is not a structured clone.
 */
function toJsonValue(batch: InvalidationBatch): unknown {
	const json = JSON.stringify(batch)
	const value: unknown = JSON.parse(json)
	return value
}

/** @description Queue the invalidation job on Payload's job queue. */
async function queueJob(
	payload: unknown,
	batch: InvalidationBatch,
	req: PayloadRequest | undefined,
): Promise<void> {
	const jobs = field(payload, 'jobs')
	if (!hasMethod(jobs, 'queue')) {
		throw new TypeError('payload.jobs.queue is not a function')
	}
	await jobs.queue({
		input: { batch: toJsonValue(batch) },
		overrideAccess: true,
		req,
		task: JOB_TASK_SLUG,
	})
}

export class Dispatcher {
	private readonly options: DispatcherOptions

	public constructor(options: DispatcherOptions) {
		this.options = options
	}

	public get transportName(): string {
		return this.options.transport.name
	}

	public get versionStore(): VersionStore | undefined {
		return this.options.versionMap?.store
	}

	private async incrementVersions(batch: InvalidationBatch): Promise<void> {
		const vm = this.options.versionMap
		if (!vm) {
			return
		}
		const allTags = [...batch.soft, ...batch.hard]
		const tracked = filterVersionTags(allTags, vm.scope)
		if (tracked.length > 0) {
			try {
				await vm.store.increment(tracked)
			} catch (error) {
				this.options.log.warn(`version map increment failed: ${String(error)}`)
			}
		}
	}

	public async dispatch(
		batch: InvalidationBatch,
		payload: unknown,
		req?: PayloadRequest,
	): Promise<void> {
		if (batch.soft.length === 0 && batch.hard.length === 0) {
			return
		}
		const { transport } = this.options
		const ctx = { log: this.options.log, payload, profiles: this.options.profiles, req }

		const run = async (t: Transport): Promise<TransportResult> => {
			try {
				return await t.send(batch, ctx)
			} catch (error) {
				return { error, ok: false, reason: 'error' }
			}
		}

		if (transport.afterCommit === true) {
			// Background: the write's response must not wait for, nor fail because of, a remote call.
			void track(
				(async () => {
					await afterTransaction(req, undefined, this.options.log)
					const result = await run(transport)
					await this.finish(batch, transport.name, result, payload, req)
				})(),
			)
			return
		}

		const result = await run(transport)
		await this.finish(batch, transport.name, result, payload, req)
	}

	private async finish(
		batch: InvalidationBatch,
		transportName: string,
		result: TransportResult,
		payload: unknown,
		req: PayloadRequest | undefined,
	): Promise<void> {
		const { fallback, log } = this.options
		if (result.ok) {
			log.debug(
				`invalidated ${batch.soft.length} soft + ${batch.hard.length} hard tags via ${transportName}`,
				{
					hard: batch.hard,
					soft: batch.soft,
				},
			)
			await this.incrementVersions(batch)
			await this.report({ batch, result, transport: transportName })
			return
		}

		const why = failureReason(result)

		if (fallback === 'log') {
			log.warn(
				`could not invalidate ${batch.soft.length + batch.hard.length} tags via ${transportName} because ${why}. ` +
					`Configure \`fallback\` (webhookTransport, vercelTransport or 'job') to handle these writes.`,
				{ hard: batch.hard, soft: batch.soft },
			)
			await this.report({ batch, fallback: 'log', result, transport: transportName })
			return
		}

		if (fallback === 'job') {
			try {
				await queueJob(payload, batch, req)
				log.debug(`queued job ${JOB_TASK_SLUG} because ${why}`)
				await this.report({ batch, fallback: 'job', result, transport: transportName })
			} catch (error) {
				log.error(`failed to queue invalidation job: ${String(error)}`, {
					hard: batch.hard,
					soft: batch.soft,
				})
			}
			return
		}

		const fb = fallback
		const runFallback = async () => {
			if (fb.afterCommit === true) {
				await afterTransaction(req, undefined, log)
			}
			let fbResult: TransportResult
			try {
				fbResult = await fb.send(batch, { log, payload, profiles: this.options.profiles, req })
			} catch (error) {
				fbResult = { error, ok: false, reason: 'error' }
			}
			if (fbResult.ok) {
				log.debug(`invalidated via fallback ${fb.name} because ${why}`)
			} else {
				const detail: unknown = fbResult.error ?? fbResult.reason
				log.error(`fallback ${fb.name} failed too: ${String(detail)}`, {
					hard: batch.hard,
					soft: batch.soft,
				})
			}
			await this.report({ batch, fallback: fb.name, result: fbResult, transport: transportName })
		}
		if (fb.afterCommit === true) {
			void track(runFallback())
		} else {
			await runFallback()
		}
	}

	private async report(report: InvalidationReport): Promise<void> {
		if (!this.options.onInvalidate) {
			return
		}
		try {
			await this.options.onInvalidate(report)
		} catch (error) {
			this.options.log.error(`onInvalidate threw: ${String(error)}`)
		}
	}
}
