import type { InvalidationProfile, Transport, TransportResult } from '../core/types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

type NextCache = {
  revalidateTag: (tag: string, profile?: InvalidationProfile) => void
  updateTag?: (tag: string) => void
}

let nextCache: NextCache | null | undefined

async function loadNextCache(): Promise<NextCache | null> {
  if (nextCache !== undefined) return nextCache
  try {
    nextCache = (await import('next/cache.js')) as unknown as NextCache
  } catch {
    nextCache = null
  }
  return nextCache
}

/** Test hook: replace the `next/cache` module used by the Next.js transport. */
export function __setNextCacheModule(mod: NextCache | null | undefined): void {
  nextCache = mod
}

type NextServer = { after?: (task: () => Promise<void> | void) => void }

let nextServer: NextServer | null | undefined

async function loadNextServer(): Promise<NextServer | null> {
  if (nextServer !== undefined) return nextServer
  try {
    nextServer = (await import('next/server.js')) as unknown as NextServer
  } catch {
    nextServer = null
  }
  return nextServer
}

/** Test hook: replace the `next/server` module (for `after`). */
export function __setNextServerModule(mod: NextServer | null | undefined): void {
  nextServer = mod
}

/**
 * Default for `raceWindowMs`. Next.js stamps an ISR page entry (and an `unstable_cache` entry)
 * with the time it is STORED, not the time its render started. A render that read the old
 * content and is stored after `revalidateTag` ran therefore counts as fresh and is served
 * until the next invalidation. Repeating the invalidation once this long after the first one
 * expires such entries. It must exceed your slowest page render.
 */
export const DEFAULT_RACE_WINDOW_MS = 2000

/**
 * Run `task` once more, `delayMs` after the current request finishes, inside Next.js's `after()`
 * so that its `revalidateTag` calls are applied (a plain timer would be silently dropped).
 * Returns false when `after()` is not available here (outside a request).
 */
export async function repeatAfter(delayMs: number, task: () => void, log?: { warn(msg: string): void }): Promise<boolean> {
  if (!(delayMs > 0)) return false
  const mod = await loadNextServer()
  if (!mod?.after) return false
  try {
    mod.after(async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      try {
        task()
      } catch (error) {
        log?.warn(`[payload-cache] repeated invalidation failed: ${String(error)}`)
      }
    })
    return true
  } catch {
    // after() throws outside a request scope: the first invalidation already reported that.
    return false
  }
}

/**
 * Messages Next.js throws when the revalidation APIs run where they cannot work:
 * outside any request (scripts, timers), during render, or inside a cache scope.
 */
const NO_SCOPE_PATTERNS = [
  /static generation store missing/i,
  /outside a request/i,
  /during render/i,
  /inside a ["']?use cache["']?/i,
  /unstable_cache/i,
  /workStore/i,
  /cannot be called/i,
  /not available in this context/i,
]

export function isNoRequestScopeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return NO_SCOPE_PATTERNS.some((re) => re.test(message))
}

export interface NextTransportOptions {
  /**
   * In a Server Action, `immediate` batches use `updateTag` (read-your-own-writes plus a client
   * router refresh). Disable to always use `revalidateTag(tag, { expire: 0 })`. @default true
   */
  useUpdateTag?: boolean
  /**
   * Invalidate the same tags once more this many milliseconds after the request (with
   * `after()`), to expire pages whose render started before the write and was stored after
   * the invalidation (Next.js would otherwise keep serving them as fresh). It should exceed your
   * slowest page render. `0` disables the repeat. @default 2000
   */
  raceWindowMs?: number
}

/**
 * Invalidate in-process with `next/cache`. Works wherever Payload runs inside the Next.js app
 * and the write happens in a Route Handler (all admin and REST/GraphQL writes) or a Server Action.
 * Outside a request it reports `no-request-scope`, and the plugin's fallback takes over.
 */
export function nextTransport(options: NextTransportOptions = {}): Transport {
  const useUpdateTag = options.useUpdateTag ?? true
  const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS
  return {
    name: 'next',
    async send(batch, ctx): Promise<TransportResult> {
      const mod = await loadNextCache()
      if (!mod || typeof mod.revalidateTag !== 'function') {
        return { ok: false, reason: 'unavailable' }
      }
      const soft = batch.immediate ? [] : batch.soft
      const hard = batch.immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
      try {
        for (const tag of hard) {
          if (batch.immediate && useUpdateTag && typeof mod.updateTag === 'function') {
            try {
              mod.updateTag(tag)
              continue
            } catch {
              // Not in a Server Action: fall through to an immediate expiry.
            }
          }
          mod.revalidateTag(tag, ctx.profiles.hard)
        }
        for (const tag of soft) mod.revalidateTag(tag, ctx.profiles.soft)
      } catch (error) {
        return {
          error,
          ok: false,
          reason: isNoRequestScopeError(error) ? 'no-request-scope' : 'error',
        }
      }
      await repeatAfter(
        raceWindowMs,
        () => {
          for (const tag of hard) mod.revalidateTag(tag, ctx.profiles.hard)
          for (const tag of soft) mod.revalidateTag(tag, ctx.profiles.soft)
        },
        ctx.log,
      )
      return { ok: true }
    },
  }
}
