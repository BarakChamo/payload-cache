import type { PayloadRequest } from 'payload'

import type { ChangeEvent } from './write-tags.js'

/**
 * @description How long invalidated content may still be served while it refreshes.
 *
 * - `'max'`: serve stale once, refresh in the background (stale-while-revalidate).
 * - `{ expire: 0 }`: expire immediately; the next request waits for fresh content.
 * - Any profile name from `cacheLife` in next.config.
 */
export type InvalidationProfile = string | { expire?: number }

export interface InvalidationBatch {
	/** @description Tags whose content was edited: may be served stale once while refreshing. */
	soft: string[]
	/**
	 * @description Tags whose content was taken down (unpublished, trashed, deleted): must expire
	 * now.
	 */
	hard: string[]
	/** @description What changed, for logging and `onInvalidate`. */
	events: ChangeEvent[]
	/**
	 * @description Read-your-own-writes: expire everything immediately and, inside a Server Action,
	 * refresh the client router (`updateTag`). Set per write with
	 * `context: { payloadCache: { immediate: true } }`.
	 */
	immediate?: boolean
	/** @description Why this batch exists. */
	reason: 'manual' | 'write'
}

export interface TransportContext {
	/** @description The Payload instance (Payload 3 or 4), for transports that need it. */
	payload: unknown
	req?: PayloadRequest
	profiles: { hard: InvalidationProfile; soft: InvalidationProfile }
	log: Logger
}

export type TransportResult =
	| { ok: false; reason: 'error' | 'no-request-scope' | 'unavailable'; error?: unknown }
	| { ok: true }

export interface Transport {
	name: string
	/**
	 * @description When true, the dispatcher waits until the surrounding database transaction has committed
	 * before calling `send`, and runs it in the background. Remote transports set this; the
	 * in-process Next.js transport does not (Next applies its queued invalidations only after the
	 * route handler or Server Action finishes, which is after Payload commits).
	 */
	afterCommit?: boolean
	/**
	 * @description Why this transport cannot send (a missing option), if so. The plugin logs it as an
	 * error at startup; the transport fails each send with it, so the fallback runs.
	 */
	problem?: string
	send: (batch: InvalidationBatch, ctx: TransportContext) => Promise<TransportResult>
}

export interface Logger {
	debug: (msg: string, extra?: Record<string, unknown>) => void
	info: (msg: string, extra?: Record<string, unknown>) => void
	warn: (msg: string, extra?: Record<string, unknown>) => void
	error: (msg: string, extra?: Record<string, unknown>) => void
}

export interface InvalidationReport {
	batch: InvalidationBatch
	transport: string
	result: TransportResult
	/** @description Name of the fallback that handled the batch, when the primary transport could not. */
	fallback?: string
}

export type { ChangeEvent, ChangeKind } from './write-tags.js'
