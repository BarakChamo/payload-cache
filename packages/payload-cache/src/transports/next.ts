import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'
import type { InvalidationProfile, Transport, TransportResult } from '../core/types.js'

interface NextCache {
	revalidateTag: (tag: string, profile: InvalidationProfile) => void
	updateTag?: (tag: string) => void
}

let nextCache: NextCache | null | undefined

async function loadNextCache(): Promise<NextCache | null> {
	if (nextCache !== undefined) {
		return nextCache
	}
	try {
		nextCache = await import('next/cache.js')
	} catch {
		nextCache = null
	}
	return nextCache
}

/** @description Test hook: replace the `next/cache` module used by the Next.js transport. */
// oxlint-disable-next-line eslint/no-underscore-dangle -- test hook; the name marks it internal and test/unit/transports.test.ts imports it
export function __setNextCacheModule(mod: NextCache | null | undefined): void {
	nextCache = mod
}

interface NextServer {
	after?: (task: () => Promise<void> | void) => void
}

let nextServer: NextServer | null | undefined

async function loadNextServer(): Promise<NextServer | null> {
	if (nextServer !== undefined) {
		return nextServer
	}
	try {
		nextServer = await import('next/server.js')
	} catch {
		nextServer = null
	}
	return nextServer
}

/** @description Test hook: replace the `next/server` module (for `after`). */
// oxlint-disable-next-line eslint/no-underscore-dangle -- test hook; the name marks it internal and test/unit/transports.test.ts imports it
export function __setNextServerModule(mod: NextServer | null | undefined): void {
	nextServer = mod
}

/**
 * @description Run `task` once more, `delayMs` after the current request finishes, inside Next.js's `after()`
 * so that its `revalidateTag` calls are applied (a plain timer would be silently dropped).
 * Returns false when `after()` is not available here (outside a request).
 */
export async function repeatAfter(
	delayMs: number,
	task: () => void,
	log?: { warn: (msg: string) => void },
): Promise<boolean> {
	if (!(delayMs > 0)) {
		return false
	}
	const mod = await loadNextServer()
	if (!mod?.after) {
		return false
	}
	try {
		mod.after(async () => {
			await new Promise((resolve) => {
				setTimeout(resolve, delayMs)
			})
			try {
				task()
			} catch (error) {
				log?.warn(`[payload-cache] repeated invalidation failed: ${String(error)}`)
			}
		})
		return true
	} catch {
		// After() throws outside a request scope: the first invalidation already reported that.
		return false
	}
}

/**
 * @description Messages Next.js throws when the revalidation APIs run where they cannot work:
 * outside any request (scripts, timers), during render, or inside a cache scope.
 */
const NO_SCOPE_PATTERNS = [
	/static generation store missing/iu,
	/outside a request/iu,
	/during render/iu,
	/inside a ["']?use cache["']?/iu,
	/unstable_cache/iu,
	/workStore/iu,
	/cannot be called/iu,
	/not available in this context/iu,
]

export function isNoRequestScopeError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error)
	return NO_SCOPE_PATTERNS.some((re) => re.test(message))
}

export interface NextTransportOptions {
	/**
	 * @description In a Server Action, `immediate` batches use `updateTag` (read-your-own-writes plus a client
	 * router refresh). Disable to always use `revalidateTag(tag, { expire: 0 })`. @default true.
	 */
	useUpdateTag?: boolean
	/**
	 * @description Invalidate the same tags once more this many milliseconds after the request (with
	 * `after()`), to expire pages whose render started before the write and was stored after
	 * the invalidation (Next.js would otherwise keep serving them as fresh). It should exceed your
	 * slowest page render. `0` disables the repeat. @default 2000.
	 */
	raceWindowMs?: number
	/**
	 * @description What to do when the revalidation APIs run outside a request (seed scripts,
	 * migrations, tests). `'report'` returns `no-request-scope`, so the plugin's fallback runs.
	 * `'ignore'` returns success instead: use it in an app with no cached Next.js pages of its own,
	 * combined with another transport (e.g. a webhook to the front end), so the fallback does not
	 * warn on every write.
	 *
	 * @default 'report'.
	 */
	outsideRequest?: 'ignore' | 'report'
}

/**
 * @description Invalidate in-process with `next/cache`. Works wherever Payload runs inside the Next.js app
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
			const immediate = batch.immediate === true
			const soft = immediate ? [] : batch.soft
			const hard = immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
			const tryUpdateTag = (tag: string): boolean => {
				if (!immediate || !useUpdateTag || typeof mod.updateTag !== 'function') {
					return false
				}
				try {
					mod.updateTag(tag)
					return true
				} catch {
					// Not in a Server Action: fall through to an immediate expiry.
					return false
				}
			}
			try {
				for (const tag of hard) {
					if (!tryUpdateTag(tag)) {
						mod.revalidateTag(tag, ctx.profiles.hard)
					}
				}
				for (const tag of soft) {
					mod.revalidateTag(tag, ctx.profiles.soft)
				}
			} catch (error) {
				if (!isNoRequestScopeError(error)) {
					return { error, ok: false, reason: 'error' }
				}
				return options.outsideRequest === 'ignore'
					? { ok: true }
					: { error, ok: false, reason: 'no-request-scope' }
			}
			await repeatAfter(
				raceWindowMs,
				() => {
					for (const tag of hard) {
						mod.revalidateTag(tag, ctx.profiles.hard)
					}
					for (const tag of soft) {
						mod.revalidateTag(tag, ctx.profiles.soft)
					}
				},
				ctx.log,
			)
			return { ok: true }
		},
	}
}
