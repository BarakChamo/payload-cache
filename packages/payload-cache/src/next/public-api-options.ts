/** @description The options of the API routes, and how an answer's `lifetime` is applied. */
import type { SanitizedConfig } from 'payload'

import type { HttpScope } from '../plugin/http-scope.js'
import type { CacheStore } from './reader-types.js'

/**
 * @description Query parameters the API routes accept by default: Payload's REST read
 * parameters.
 */
export const PUBLIC_API_PARAMS = [
	'depth',
	'fallback-locale',
	'joins',
	'limit',
	'locale',
	'page',
	'pagination',
	'populate',
	'select',
	'sort',
	'where',
] as const

export interface PublicApiRouteOptions {
	/** @description Your Payload config (the `@payload-config` import). */
	config: Promise<SanitizedConfig> | SanitizedConfig
	/**
	 * @description The `key` you pass to `getPayload`, if you use one. @default Payload's default
	 * instance.
	 */
	payloadInstanceCacheKey?: string
	/**
	 * @description The deepest `depth` a request may ask for; deeper requests answer 400. Each depth level adds
	 * documents (and tags) to a response. Requests without `depth` use your config's `defaultDepth`.
	 *
	 * @default 2
	 */
	maxDepth?: number
	/**
	 * @description The largest page size (`limit`) a request may ask for; larger ones, `limit=0` and
	 * `pagination=false` (every document) answer 400. @default 100.
	 */
	maxLimit?: number
	/**
	 * @description The query parameters a request may use. Anything else answers 400, so made-up parameters
	 * (`?nocache=123`) can't create new CDN entries and reach your database.
	 *
	 * @default PUBLIC_API_PARAMS: depth, fallback-locale, joins, limit, locale, page, pagination,
	 * populate, select, sort, where
	 */
	params?: readonly string[]
	/**
	 * @description Serve GraphQL queries over GET at `<route>/graphql?query=…&variables=…`: pass Payload's
	 * GraphQL handler, `GRAPHQL_POST` from `@payloadcms/next/routes`. Mutations are refused. A
	 * response is cached only when every collection and global it read may be cached.
	 */
	graphql?: (config: SanitizedConfig) => (request: Request) => Promise<Response>
	/**
	 * @description Where to remember each response's ETag, tagged with its cache tags, so a request whose
	 * `If-None-Match` still matches answers 304 without running the query. Writes must expire the
	 * store's tags: for `vercelRuntimeStore()`, add `vercelRuntimeCacheTransport()` to the plugin's
	 * transport. Without a store, a matching request runs and still answers 304 (no body sent).
	 */
	store?: CacheStore
	/**
	 * @description The longest, in seconds, one answer may be kept, for content that changes on a clock without
	 * a write (a release time, a promotion window): return the seconds until the next change, or
	 * undefined for no extra limit. It lowers the CDN `max-age` and the store entry's lifetime, and
	 * turns `stale-while-revalidate` off, so neither a CDN nor a 304 serves the answer past that
	 * moment. `0` or less: the answer is not cached. Called for every 200 answer.
	 */
	lifetime?: (answer: { body: string; request: Request }) => number | undefined
}

/** @description Options of `createApiRoute`: the same as `createPublicApiRoute`'s. */
export type ApiRouteOptions = PublicApiRouteOptions

/**
 * @description Ask the route's `lifetime` about a 200 answer and lower the scope's CDN lifetime to it.
 * Returns the limit in seconds, or undefined when there is none.
 */
export function applyLifetime(
	options: PublicApiRouteOptions,
	scope: HttpScope,
	answer: { body: string; request: Request; response: Response },
): number | undefined {
	if (answer.response.status !== 200) {
		return undefined
	}
	const limit = options.lifetime?.({ body: answer.body, request: answer.request })
	if (limit !== undefined && scope.http) {
		const seconds = Math.max(0, Math.floor(limit))
		scope.http = {
			...scope.http,
			clientMaxAge: Math.min(scope.http.clientMaxAge, seconds),
			clientStaleWhileRevalidate: 0,
			maxAge: Math.min(scope.http.maxAge, seconds),
			staleWhileRevalidate: 0,
		}
	}
	return limit
}

/**
 * @description GraphQL reports errors with status 200, and a lifetime may be over: never cache
 * those.
 */
export function uncacheableFor(
	graphqlError: string | undefined,
	limit: number | undefined,
): { uncacheable?: string } {
	const reason =
		graphqlError ?? (limit !== undefined && limit <= 0 ? 'lifetime is over' : undefined)
	return reason === undefined ? {} : { uncacheable: reason }
}

/** @description The smallest of the lifetimes that are set, in whole seconds; null when none is. */
export function shortest(...seconds: (null | number | undefined)[]): null | number {
	const set = seconds.filter((s): s is number => typeof s === 'number')
	return set.length === 0 ? null : Math.floor(Math.min(...set))
}
