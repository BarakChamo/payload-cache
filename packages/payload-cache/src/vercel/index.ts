import { readEnv } from '../core/env.js'
import { field, hasMethod } from '../core/guards.js'
import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'
import type { InvalidationBatch, Transport, TransportResult } from '../core/types.js'
import { track } from '../plugin/dispatcher.js'

/** @description Vercel's tag purge endpoints accept at most 16 tags per call. */
export const VERCEL_TAGS_PER_CALL = 16

export interface VercelTransportOptions {
	/**
	 * @description A Vercel access token able to purge the project's cache. @default
	 * process.env.VERCEL_TOKEN.
	 */
	token?: string
	/** @description Project id or name. @default process.env.VERCEL_PROJECT_ID. */
	projectId?: string
	/** @description Team id (or use `teamSlug`). @default process.env.VERCEL_TEAM_ID. */
	teamId?: string
	teamSlug?: string
	/** @description Limit purges to one environment. Default: every environment of the project. */
	target?: 'preview' | 'production'
	/** @description API origin. @default 'https://api.vercel.com' */
	apiUrl?: string
	/** @description Retries on 429 and 5xx. @default 4. */
	retries?: number
	/**
	 * @description The longest a retry may wait. Vercel limits each purge endpoint to a few calls per
	 * minute (5 per 60 s per endpoint at the time of writing, not documented) and answers 429 with a
	 * wait of up to a minute. A longer wait fails the batch at once, so the plugin's fallback runs,
	 * instead of keeping the function alive for minutes. @default 5000.
	 */
	maxRetryWaitMs?: number
	fetch?: typeof fetch
	/**
	 * @description Send every batch once more this long after the first time, to expire pages that were
	 * mid-render when the write landed (see "Renders in flight" in the docs). A safeguard: the
	 * race was reproduced with in-process `revalidateTag`, not with this API. Each repeat costs
	 * calls against the API's rate limit. Must exceed your slowest page render. `0` disables.
	 *
	 * @default 2000
	 */
	raceWindowMs?: number
}

async function sleep(ms: number): Promise<void> {
	await new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
}

const isSet = (value: string | undefined): value is string => value !== undefined && value !== ''

/** @description How long to wait before retrying a 429 or 5xx response. */
function retryWait(res: Response, attempt: number): number {
	const retryAfter = Number(res.headers.get('retry-after'))
	if (Number.isFinite(retryAfter) && retryAfter > 0) {
		return retryAfter * 1000
	}
	const reset = Number(res.headers.get('x-ratelimit-reset'))
	if (res.status === 429 && Number.isFinite(reset) && reset > 0) {
		return reset * 1000 - Date.now()
	}
	return 2 ** attempt * 500
}

function chunk<T>(list: T[], size: number): T[][] {
	const out: T[][] = []
	for (let i = 0; i < list.length; i += size) {
		out.push(list.slice(i, i + size))
	}
	return out
}

/**
 * @description Invalidate through Vercel's REST API (`/v1/edge-cache/invalidate-by-tags` and
 * `/dangerously-delete-by-tags`). One tag purge reaches the CDN, ISR and Runtime Cache of the
 * project. Works from anywhere: a separate Payload deployment, scripts, jobs. Runs after the
 * database transaction commits.
 *
 * Runtime Cache helpers (`vercelRuntimeStore`, `vercelRuntimeCacheTransport`) live in
 * `payload-cache/vercel/runtime-cache`, so this entry has no dependency on `@vercel/functions`.
 */
export function vercelTransport(options: VercelTransportOptions = {}): Transport {
	const token = options.token ?? readEnv('VERCEL_TOKEN')
	const projectId = options.projectId ?? readEnv('VERCEL_PROJECT_ID')
	const teamId = options.teamId ?? readEnv('VERCEL_TEAM_ID')
	const doFetch = options.fetch ?? globalThis.fetch
	const apiUrl = (options.apiUrl ?? 'https://api.vercel.com').replace(/\/$/u, '')
	const retries = options.retries ?? 4
	const maxRetryWaitMs = options.maxRetryWaitMs ?? 5000
	const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS

	const call = async (
		auth: { projectId: string; token: string },
		endpoint: string,
		tags: string[],
		extra: Record<string, unknown>,
	): Promise<void> => {
		const qs = new URLSearchParams({ projectIdOrName: auth.projectId })
		if (isSet(teamId)) {
			qs.set('teamId', teamId)
		}
		if (isSet(options.teamSlug)) {
			qs.set('slug', options.teamSlug)
		}
		const body = JSON.stringify({
			tags,
			...(options.target ? { target: options.target } : {}),
			...extra,
		})
		let lastError: unknown
		for (let attempt = 0; attempt <= retries; attempt += 1) {
			try {
				const res = await doFetch(`${apiUrl}/v1/edge-cache/${endpoint}?${qs}`, {
					body,
					headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
					method: 'POST',
				})
				if (res.ok) {
					return
				}
				const text = await res.text().catch(() => '')
				lastError = new Error(`Vercel ${endpoint} responded ${res.status}: ${text.slice(0, 300)}`)
				if (res.status !== 429 && res.status < 500) {
					throw lastError
				}
				const wait = retryWait(res, attempt)
				if (wait > maxRetryWaitMs || attempt === retries) {
					if (res.status === 429) {
						lastError = new Error(
							`Vercel ${endpoint} is rate limited (${res.headers.get('x-ratelimit-limit') ?? '?'} calls per window); ` +
								`retry in ${Math.ceil(wait / 1000)} s. ${text.slice(0, 200)}`,
						)
					}
					throw lastError
				}
				await sleep(Math.max(0, wait))
			} catch (error) {
				if (error === lastError) {
					throw error
				}
				lastError = error
				await sleep(2 ** attempt * 500)
			}
		}
		throw lastError
	}

	return {
		afterCommit: true,
		name: 'vercel',
		async send(batch: InvalidationBatch, ctx): Promise<TransportResult> {
			if (!isSet(token) || !isSet(projectId)) {
				return {
					error: new Error(
						'vercelTransport needs `token` and `projectId` (or VERCEL_TOKEN / VERCEL_PROJECT_ID)',
					),
					ok: false,
					reason: 'unavailable',
				}
			}
			const auth = { projectId, token }
			const immediate = batch.immediate === true
			const soft = immediate ? [] : batch.soft
			const hard = immediate ? [...new Set([...batch.hard, ...batch.soft])] : batch.hard
			const purge = async () => {
				for (const tags of chunk(hard, VERCEL_TAGS_PER_CALL)) {
					await call(auth, 'dangerously-delete-by-tags', tags, { revalidationDeadlineSeconds: 0 })
				}
				for (const tags of chunk(soft, VERCEL_TAGS_PER_CALL)) {
					await call(auth, 'invalidate-by-tags', tags, {})
				}
			}
			try {
				await purge()
			} catch (error) {
				return { error, ok: false, reason: 'error' }
			}
			if (raceWindowMs > 0) {
				// In the background, kept alive with waitUntil on Vercel and awaited by waitForInvalidations().
				void track(
					sleep(raceWindowMs)
						.then(purge)
						.then(() => {
							ctx.log.debug(
								`repeated Vercel purge of ${soft.length} soft + ${hard.length} hard tags after ${raceWindowMs} ms`,
							)
						})
						.catch((error: unknown) => {
							ctx.log.warn(`repeat Vercel purge failed: ${String(error)}`)
						}),
				)
			}
			return { ok: true }
		},
	}
}

export interface VercelEdgeCacheTransportOptions {
	/**
	 * @description Send every batch once more this long after the first time, to expire pages and API
	 * answers that were mid-render when the write landed. `0` disables. @default 2000.
	 */
	raceWindowMs?: number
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
 * `createPublicApiRoute`) and ISR of the project, with no token and no REST rate limit. Only
 * inside a Vercel Function invocation: elsewhere (local dev, scripts) it reports `unavailable`
 * so the plugin's fallback runs. Runs after the database transaction commits. Needs no package.
 */
export function vercelEdgeCacheTransport(options: VercelEdgeCacheTransportOptions = {}): Transport {
	const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS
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
