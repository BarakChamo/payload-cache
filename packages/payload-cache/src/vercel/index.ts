import type { InvalidationBatch, Transport, TransportResult } from '../core/types.js'
import { track } from '../plugin/dispatcher.js'
import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'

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
  /**
   * The longest a retry may wait. Vercel limits each purge endpoint to a few calls per minute
   * (5 per 60 s per endpoint at the time of writing, not documented) and answers 429 with a wait of up to a minute.
   * A longer wait fails the batch at once, so the plugin's fallback runs, instead of keeping the
   * function alive for minutes. @default 5000
   */
  maxRetryWaitMs?: number
  fetch?: typeof fetch
  /**
   * Send every batch once more this long after the first time, to expire pages that were
   * mid-render when the write landed (see "Renders in flight" in the docs). A safeguard: the
   * race was reproduced with in-process `revalidateTag`, not with this API. Each repeat costs
   * calls against the API's rate limit. Must exceed your slowest page render. `0` disables.
   * @default 2000
   */
  raceWindowMs?: number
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
 *
 * Runtime Cache helpers (`vercelRuntimeStore`, `vercelRuntimeCacheTransport`) live in
 * `payload-cache/vercel/runtime-cache`, so this entry has no dependency on `@vercel/functions`.
 */
export function vercelTransport(options: VercelTransportOptions = {}): Transport {
  const env = typeof process !== 'undefined' ? process.env : ({} as Record<string, string | undefined>)
  const token = options.token ?? env.VERCEL_TOKEN
  const projectId = options.projectId ?? env.VERCEL_PROJECT_ID
  const teamId = options.teamId ?? env.VERCEL_TEAM_ID
  const doFetch = options.fetch ?? globalThis.fetch
  const apiUrl = (options.apiUrl ?? 'https://api.vercel.com').replace(/\/$/, '')
  const retries = options.retries ?? 4
  const maxRetryWaitMs = options.maxRetryWaitMs ?? 5000
  const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS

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
        const reset = Number(res.headers.get('x-ratelimit-reset'))
        const wait =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : res.status === 429 && Number.isFinite(reset) && reset > 0
              ? reset * 1000 - Date.now()
              : 2 ** attempt * 500
        if (wait > maxRetryWaitMs || attempt === retries) {
          if (res.status === 429) {
            lastError = new Error(
              `Vercel ${endpoint} is rate limited (${res.headers.get('x-ratelimit-limit') ?? '?'} calls per window); ` +
                `retry in ${Math.ceil(wait / 1000)} s. ${text.slice(0, 200)}`,
            )
          }
          throw lastError
        }
        await new Promise((r) => setTimeout(r, Math.max(0, wait)))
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
    async send(batch: InvalidationBatch, ctx): Promise<TransportResult> {
      if (!token || !projectId) {
        return {
          error: new Error('vercelTransport needs `token` and `projectId` (or VERCEL_TOKEN / VERCEL_PROJECT_ID)'),
          ok: false,
          reason: 'unavailable',
        }
      }
      const soft = batch.immediate ? [] : batch.soft
      const hard = batch.immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
      const purge = async () => {
        for (const tags of chunk(hard, VERCEL_TAGS_PER_CALL)) {
          await call('dangerously-delete-by-tags', tags, { revalidationDeadlineSeconds: 0 })
        }
        for (const tags of chunk(soft, VERCEL_TAGS_PER_CALL)) await call('invalidate-by-tags', tags, {})
      }
      try {
        await purge()
      } catch (error) {
        return { error, ok: false, reason: 'error' }
      }
      if (raceWindowMs > 0) {
        // In the background, kept alive with waitUntil on Vercel and awaited by waitForInvalidations().
        void track(
          new Promise((r) => setTimeout(r, raceWindowMs))
            .then(purge)
            .then(() => ctx?.log?.debug?.(`repeated Vercel purge of ${soft.length} soft + ${hard.length} hard tags after ${raceWindowMs} ms`))
            .catch((error) => ctx?.log?.warn(`repeat Vercel purge failed: ${String(error)}`)),
        )
      }
      return { ok: true }
    },
  }
}
