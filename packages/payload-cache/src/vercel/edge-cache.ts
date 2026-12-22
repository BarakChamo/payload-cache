import { readEnv } from '../core/env.js'
import { field, hasMethod } from '../core/guards.js'
import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'
import type { Transport } from '../core/types.js'
import { track } from '../plugin/dispatcher.js'

const isSet = (value: string | undefined): value is string => value !== undefined && value !== ''

async function sleep(ms: number): Promise<void> {
	await new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
}

export interface VercelEdgeCacheTransportOptions {
	/**
	 * @description Send every batch once more this long after the first time, to expire pages and API
	 * answers that were mid-render when the write landed. `0` disables. @default 2000.
	 */
	raceWindowMs?: number
	/**
	 * @description What to do outside a Vercel Function invocation, where there is no purge API.
	 * `'ignore'` reports success (logged at debug): right for local development, CI and tests,
	 * which have no Vercel CDN entries. `'report'` reports `unavailable`, so the plugin's fallback
	 * runs when this is the plugin's only transport. @default 'ignore' off Vercel (env `VERCEL`
	 * unset), 'report' on Vercel, where a missing purge API means a lost purge.
	 */
	outsideRequest?: 'ignore' | 'report'
}

interface PurgeApi {
	dangerouslyDeleteByTag: (
		tags: string[],
		options?: { revalidationDeadlineSeconds?: number },
	) => Promise<void>
	invalidateByTag: (tags: string[]) => Promise<void>
}

/**
 * @description The purge API of the current Vercel Function invocation, where `invalidateByTag`
 * from `@vercel/functions` finds it, or undefined outside one. Read directly because the
 * package's functions resolve without purging anything when it is missing.
 */
function purgeApi(): PurgeApi | undefined {
	try {
		const holder = field(globalThis, Symbol.for('@vercel/request-context'))
		const purge = field(hasMethod(holder, 'get') ? holder.get() : undefined, 'purge')
		if (hasMethod(purge, 'invalidateByTag') && hasMethod(purge, 'dangerouslyDeleteByTag')) {
			return {
				dangerouslyDeleteByTag: async (tags, options) => {
					await purge.dangerouslyDeleteByTag(tags, options)
				},
				invalidateByTag: async (tags) => {
					await purge.invalidateByTag(tags)
				},
			}
		}
	} catch {
		// Not on Vercel.
	}
	return undefined
}

/**
 * @description Invalidate through the purge API of the running Vercel Function (what
 * `invalidateByTag` and `dangerouslyDeleteByTag` from `@vercel/functions` call): soft tags are
 * marked stale, hard and immediate ones deleted. Reaches the CDN (`Vercel-Cache-Tag`, as set by
 * `createPublicApiRoute`) and ISR of the project, with no token and no REST rate limit. Only inside
 * a Vercel Function invocation: elsewhere it does nothing off Vercel (local dev, CI, tests) and
 * reports `unavailable` on Vercel; see `outsideRequest`. Runs after the database transaction
 * commits. Needs no package.
 */
export function vercelEdgeCacheTransport(options: VercelEdgeCacheTransportOptions = {}): Transport {
	const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS
	const outsideRequest = options.outsideRequest ?? (isSet(readEnv('VERCEL')) ? 'report' : 'ignore')
	return {
		afterCommit: true,
		name: 'vercel-edge-cache',
		async send(batch, ctx) {
			const immediate = batch.immediate === true
			const soft = immediate ? [] : batch.soft
			const hard = immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
			if (hard.length + soft.length === 0) {
				return { ok: true }
			}
			const api = purgeApi()
			if (!api && outsideRequest === 'ignore') {
				ctx.log.debug('vercel-edge-cache: not in a Vercel Function, nothing to purge')
				return { ok: true }
			}
			if (!api) {
				return {
					error: new Error(
						'vercelEdgeCacheTransport runs only inside a Vercel Function invocation',
					),
					ok: false,
					reason: 'unavailable',
				}
			}
			const purge = async () => {
				if (hard.length > 0) {
					await api.dangerouslyDeleteByTag(hard, { revalidationDeadlineSeconds: 0 })
				}
				if (soft.length > 0) {
					await api.invalidateByTag(soft)
				}
			}
			try {
				await purge()
			} catch (error) {
				return { error, ok: false, reason: 'error' }
			}
			if (raceWindowMs > 0) {
				// @lat: [[transports#Renders in flight]]
				void track(
					sleep(raceWindowMs)
						.then(purge)
						.catch((error: unknown) => {
							ctx.log.warn(`repeat Vercel edge cache purge failed: ${String(error)}`)
						}),
				)
			}
			return { ok: true }
		},
	}
}
