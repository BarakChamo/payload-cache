import type { InvalidationBatch, Transport, TransportResult } from '../core/types.js'
import type { CacheStore } from '../next/reader.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Vercel's tag purge endpoints accept at most 16 tags per call. */
export const VERCEL_TAGS_PER_CALL = 16

export interface VercelTransportOptions {
  /** A Vercel access token able to purge the project's cache. @default process.env.VERCEL_TOKEN */
  token?: string
  /** Project id or name. @default process.env.VERCEL_PROJECT_ID */
  projectId?: string
  /** Team id (or use `teamSlug`). @default process.env.VERCEL_TEAM_ID */
  teamId?: string
  teamSlug?: string
  /** Limit purges to one environment. Default: every environment of the project. */
  target?: 'preview' | 'production'
  /** API origin. @default 'https://api.vercel.com' */
  apiUrl?: string
  /** Retries on 429 and 5xx. @default 4 */
  retries?: number
  fetch?: typeof fetch
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/**
 * Invalidate through Vercel's REST API (`/v1/edge-cache/invalidate-by-tags` and
 * `/dangerously-delete-by-tags`). One tag purge reaches the CDN, ISR and Runtime Cache of the
 * project. Works from anywhere: a separate Payload deployment, scripts, jobs. Runs after the
 * database transaction commits.
 */
export function vercelTransport(options: VercelTransportOptions = {}): Transport {
  const env = typeof process !== 'undefined' ? process.env : ({} as Record<string, string | undefined>)
  const token = options.token ?? env.VERCEL_TOKEN
  const projectId = options.projectId ?? env.VERCEL_PROJECT_ID
  const teamId = options.teamId ?? env.VERCEL_TEAM_ID
  const doFetch = options.fetch ?? globalThis.fetch
  const apiUrl = (options.apiUrl ?? 'https://api.vercel.com').replace(/\/$/, '')
  const retries = options.retries ?? 4

  const call = async (endpoint: string, tags: string[], extra: Record<string, unknown>): Promise<void> => {
    const qs = new URLSearchParams({ projectIdOrName: projectId! })
    if (teamId) qs.set('teamId', teamId)
    if (options.teamSlug) qs.set('slug', options.teamSlug)
    const body = JSON.stringify({ tags, ...(options.target ? { target: options.target } : {}), ...extra })
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await doFetch(`${apiUrl}/v1/edge-cache/${endpoint}?${qs}`, {
          body,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          method: 'POST',
        })
        if (res.ok) return
        const text = await res.text().catch(() => '')
        lastError = new Error(`Vercel ${endpoint} responded ${res.status}: ${text.slice(0, 300)}`)
        if (res.status !== 429 && res.status < 500) throw lastError
        const retryAfter = Number(res.headers.get('retry-after'))
        await new Promise((r) => setTimeout(r, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 500))
      } catch (error) {
        if (error === lastError) throw error
        lastError = error
        await new Promise((r) => setTimeout(r, 2 ** attempt * 500))
      }
    }
    throw lastError
  }

  return {
    afterCommit: true,
    name: 'vercel',
    async send(batch: InvalidationBatch): Promise<TransportResult> {
      if (!token || !projectId) {
        return {
          error: new Error('vercelTransport needs `token` and `projectId` (or VERCEL_TOKEN / VERCEL_PROJECT_ID)'),
          ok: false,
          reason: 'unavailable',
        }
      }
      const soft = batch.immediate ? [] : batch.soft
      const hard = batch.immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
      try {
        for (const tags of chunk(hard, VERCEL_TAGS_PER_CALL)) {
          await call('dangerously-delete-by-tags', tags, { revalidationDeadlineSeconds: 0 })
        }
        for (const tags of chunk(soft, VERCEL_TAGS_PER_CALL)) await call('invalidate-by-tags', tags, {})
        return { ok: true }
      } catch (error) {
        return { error, ok: false, reason: 'error' }
      }
    },
  }
}

export interface VercelRuntimeStoreOptions {
  /** Entry lifetime in seconds. Entries also expire by tag. @default 86400 (1 day) */
  ttl?: number
  /** Cache namespace passed to `getCache`. @default 'payload-cache' */
  namespace?: string
}

/**
 * A `CacheStore` backed by Vercel Runtime Cache (`getCache()` from `@vercel/functions`), for
 * `createCache({ store })`. Entries are regional, keep their tags, and survive deployments.
 * Off Vercel, `getCache()` falls back to an in-memory cache.
 */
export function vercelRuntimeStore(options: VercelRuntimeStoreOptions = {}): CacheStore {
  let cache: any
  const get = async () => {
    if (!cache) {
      const mod: any = await import('@vercel/functions')
      cache = mod.getCache({ namespace: options.namespace ?? 'payload-cache' })
    }
    return cache
  }
  return {
    async get(key) {
      const value = await (await get()).get(key)
      return value ?? undefined
    },
    name: 'vercel-runtime-cache',
    async set(key, value, { tags }) {
      await (await get()).set(key, value, { name: '', tags, ttl: options.ttl ?? 86_400 })
    },
  }
}

/**
 * A transport that expires tags in Vercel Runtime Cache with `getCache().expireTag()`, for
 * entries written by `vercelRuntimeStore`. Combine it with the Next.js transport:
 * `transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport())`.
 * Only works inside a Vercel Function invocation.
 */
export function vercelRuntimeCacheTransport(options: { namespace?: string } = {}): Transport {
  return {
    name: 'vercel-runtime-cache',
    async send(batch) {
      try {
        const mod: any = await import('@vercel/functions')
        const cache = mod.getCache({ namespace: options.namespace ?? 'payload-cache' })
        const tags = [...new Set([...batch.soft, ...batch.hard])]
        if (tags.length) await cache.expireTag(tags)
        return { ok: true }
      } catch (error) {
        return { error, ok: false, reason: 'error' }
      }
    },
  }
}
