import type { ChangeEvent } from './write-tags.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * How long invalidated content may still be served while it refreshes.
 * - `'max'`: serve stale once, refresh in the background (stale-while-revalidate).
 * - `{ expire: 0 }`: expire immediately; the next request waits for fresh content.
 * - Any profile name from `cacheLife` in next.config.
 */
export type InvalidationProfile = string | { expire?: number }

export interface InvalidationBatch {
  /** Tags whose content was edited: may be served stale once while refreshing. */
  soft: string[]
  /** Tags whose content was taken down (unpublished, trashed, deleted): must expire now. */
  hard: string[]
  /** What changed, for logging and `onInvalidate`. */
  events: ChangeEvent[]
  /**
   * Read-your-own-writes: expire everything immediately and, inside a Server Action,
   * refresh the client router (`updateTag`). Set per write with
   * `context: { payloadCache: { immediate: true } }`.
   */
  immediate?: boolean
  /** Why this batch exists. */
  reason: 'manual' | 'write'
}

export interface TransportContext {
  payload: any
  req?: any
  profiles: { hard: InvalidationProfile; soft: InvalidationProfile }
  log: Logger
}

export type TransportResult =
  | { ok: false; reason: 'error' | 'no-request-scope' | 'unavailable'; error?: unknown }
  | { ok: true }

export interface Transport {
  name: string
  /**
   * When true, the dispatcher waits until the surrounding database transaction has committed
   * before calling `send`, and runs it in the background. Remote transports set this; the
   * in-process Next.js transport does not (Next applies its queued invalidations only after the
   * route handler or Server Action finishes, which is after Payload commits).
   */
  afterCommit?: boolean
  send(batch: InvalidationBatch, ctx: TransportContext): Promise<TransportResult>
}

export interface Logger {
  debug(msg: string, extra?: Record<string, unknown>): void
  info(msg: string, extra?: Record<string, unknown>): void
  warn(msg: string, extra?: Record<string, unknown>): void
  error(msg: string, extra?: Record<string, unknown>): void
}

export interface InvalidationReport {
  batch: InvalidationBatch
  transport: string
  result: TransportResult
  /** Name of the fallback that handled the batch, when the primary transport could not. */
  fallback?: string
}

export type { ChangeEvent, ChangeKind } from './write-tags.js'
