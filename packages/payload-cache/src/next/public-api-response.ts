import type { SanitizedConfig } from 'payload'

import { dedupeTags } from '../core/coarse-tags.js'
import { isProduction } from '../core/env.js'
import { infoOnce } from '../core/logger.js'
import type { ResolvedReadOptions } from '../core/options.js'
import { SHARED_OPTIONS_KEY } from '../core/options.js'
import type { HttpScope } from '../plugin/http-scope.js'
import type { CacheRuntime } from '../plugin/runtime.js'

/** @description Response header saying whether, and why not, the response may be cached. */
export const PUBLIC_API_CACHE_HEADER = 'X-Payload-Cache'

/**
 * @description Response header listing a cacheable response's cache tags, for a consumer that tags its own
 * cache with them (`payload-cache/remote`).
 */
export const CACHE_TAGS_HEADER = 'X-Payload-Cache-Tags'

/** @description Vercel accepts at most this many cache tags per response. */
const MAX_RESPONSE_TAGS = 128

/** @description What the plugin shares with the route through `config.custom`. */
export interface Shared {
	coarseTags?: (config: SanitizedConfig, tags: ReadonlySet<string>) => string[]
	readOptions?: (kind: 'collection' | 'global', slug: string) => null | ResolvedReadOptions
	runtime?: () => CacheRuntime
}

const isOptionalFunction = (value: unknown): boolean =>
	value === undefined || typeof value === 'function'

function isShared(value: unknown): value is Shared {
	return (
		typeof value === 'object' &&
		value !== null &&
		(!('coarseTags' in value) || isOptionalFunction(value.coarseTags)) &&
		(!('readOptions' in value) || isOptionalFunction(value.readOptions)) &&
		(!('runtime' in value) || isOptionalFunction(value.runtime))
	)
}

/** @description The plugin's shared hooks, or none when the plugin is not installed. */
export function sharedFrom(config: SanitizedConfig): Shared {
	const value: unknown = config.custom[SHARED_OPTIONS_KEY]
	return isShared(value) ? value : {}
}

/** @description A string that is set and not empty. */
export const hasText = (value: string | undefined): value is string =>
	value !== undefined && value !== ''

export function refuse(status: number, message: string, why = `status ${status}`): Response {
	return Response.json(
		{ errors: [{ message }] },
		{
			headers: {
				'Cache-Control': 'private, no-store',
				[PUBLIC_API_CACHE_HEADER]: `skipped; ${why}`,
			},
			status,
		},
	)
}

/** @description Say once, in development, why the route did not cache precisely (or at all). */
async function notice(
	config: SanitizedConfig,
	payloadInstanceCacheKey: string | undefined,
	shared: Shared,
	key: string,
	message: string,
): Promise<void> {
	if (isProduction() || !shared.runtime) {
		return
	}
	try {
		const { getPayload } = await import('payload')
		const payload = await getPayload({
			config,
			...(hasText(payloadInstanceCacheKey) ? { key: payloadInstanceCacheKey } : {}),
		})
		infoOnce(shared.runtime().log(payload), `public-api:${key}`, `public API: ${message}`)
	} catch {
		// Logging must never fail a response.
	}
}

/** @description Why a response may not be cached, or undefined when it may. */
function skipReason(
	response: Response,
	scope: HttpScope,
	uncacheable: string | undefined,
	perCaller: boolean,
): string | undefined {
	if (response.status !== 200) {
		return `status ${response.status}`
	}
	if (uncacheable !== undefined) {
		return uncacheable
	}
	if (!scope.cacheable) {
		return scope.reasons[0] ?? 'not cacheable'
	}
	if ((scope.http === null && !perCaller) || scope.tags.size === 0) {
		return 'no tagged read'
	}
	return undefined
}

/**
 * @description `Cache-Control` for browsers and app caches, which no purge reaches: by default
 * they revalidate every time and the CDN holds the copy.
 */
function clientCacheControl(http: {
	clientMaxAge: number
	clientStaleWhileRevalidate: number
}): string {
	const maxAge = Math.max(0, Math.floor(http.clientMaxAge))
	const swr = Math.max(0, Math.floor(http.clientStaleWhileRevalidate))
	return swr > 0
		? `public, max-age=${maxAge}, stale-while-revalidate=${swr}`
		: `public, max-age=${maxAge}, must-revalidate`
}

export interface FinishInput {
	body: BodyInit | null
	config: SanitizedConfig
	label: string
	/**
	 * @description `createApiRoute`: the response belongs to one caller. Never stored by a CDN or a
	 * shared cache; cacheable means the route keeps its ETag to answer conditional requests.
	 */
	perCaller?: boolean
	payloadInstanceCacheKey: string | undefined
	response: Response
	scope: HttpScope
	shared: Shared
	uncacheable?: string
}

/** @description The response to send: Payload's, with cache headers when it may be cached. */
export async function finish({
	body,
	config,
	label,
	payloadInstanceCacheKey,
	perCaller = false,
	response,
	scope,
	shared,
	uncacheable,
}: FinishInput): Promise<Response> {
	const out = new Headers(response.headers)
	let reason = skipReason(response, scope, uncacheable, perCaller)

	// Several reads make one response: a collection tag from one covers finer tags from another.
	let tags = dedupeTags(scope.tags)
	let collapsed = false
	if (!hasText(reason) && tags.length > MAX_RESPONSE_TAGS) {
		// Too many tags for the CDN: fall back to collection tags, which every write purges.
		tags = shared.coarseTags?.(config, scope.tags) ?? tags
		collapsed = true
		if (tags.length > MAX_RESPONSE_TAGS) {
			reason = `${tags.length} cache tags even after collapsing (the CDN accepts ${MAX_RESPONSE_TAGS})`
		}
	}

	if (perCaller) {
		// Answers depend on the caller's credentials: no CDN or shared cache may keep them.
		out.set('Vary', 'Cookie, Authorization')
	}
	if (!hasText(reason) && perCaller) {
		out.set('Cache-Control', 'private, no-cache')
		out.set(
			PUBLIC_API_CACHE_HEADER,
			collapsed ? 'cacheable; per caller; collapsed to collection tags' : 'cacheable; per caller',
		)
		out.set(CACHE_TAGS_HEADER, tags.join(','))
	} else if (!hasText(reason) && scope.http) {
		out.set(
			scope.http.headers.cacheControl,
			`max-age=${scope.http.maxAge}, stale-while-revalidate=${scope.http.staleWhileRevalidate}`,
		)
		out.set(scope.http.headers.tags, tags.join(','))
		out.set(CACHE_TAGS_HEADER, tags.join(','))
		out.set('Cache-Control', clientCacheControl(scope.http))
		out.set(
			PUBLIC_API_CACHE_HEADER,
			collapsed ? 'cacheable; collapsed to collection tags' : 'cacheable',
		)
		if (collapsed) {
			await notice(
				config,
				payloadInstanceCacheKey,
				shared,
				`collapsed:${label}`,
				`${label} responses carry more than ${MAX_RESPONSE_TAGS} cache tags, so they are tagged per collection: any write to those collections purges them. Lower depth or limit for precise purges.`,
			)
		}
	} else {
		out.set('Cache-Control', 'private, no-store')
		out.set(PUBLIC_API_CACHE_HEADER, `skipped; ${reason ?? 'not cacheable'}`)
		if (hasText(reason) && response.status === 200) {
			await notice(
				config,
				payloadInstanceCacheKey,
				shared,
				`skipped:${label}:${reason}`,
				`a ${label} response was not cached: ${reason}.`,
			)
		}
	}
	return new Response(body, {
		headers: out,
		status: response.status,
		statusText: response.statusText,
	})
}
