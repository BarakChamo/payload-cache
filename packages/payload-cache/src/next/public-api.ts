/**
 * @description Read-only mirrors of Payload's REST API (and, optionally, of GraphQL queries over GET) whose
 * responses are cached and expired by the same tags as every other read.
 *
 * - `createPublicApiRoute`: anonymous only, for a CDN. Credentials are stripped; collections and
 *   globals without `read.http` answer 404.
 * - `createApiRoute`: answers each caller with their own access (the visitor's session is passed to
 *   Payload), privately: never stored by a CDN, but every cacheable answer carries an ETag, and
 *   with a `store` a repeat request whose `If-None-Match` still matches answers 304 without running
 *   the query. Signed-in reads are cacheable for `read.users` collections and globals.
 *
 * Both are separate routes on purpose: CDNs (Vercel's included) leave cookies out of the cache key,
 * so caching `/api` itself would serve the public version to logged-in editors, whose admin panel
 * calls the same URLs. The admin panel and `/api` are never cached.
 */
import type { SanitizedConfig } from 'payload'

import { readSharedOptions } from '../core/options.js'
import { runHttpScope } from '../plugin/http-scope.js'
import { conditional, fromStore, requestKey, validatorOf } from './public-api-conditional.js'
import type { PublicApiRouteOptions } from './public-api-options.js'
import { applyLifetime, PUBLIC_API_PARAMS, shortest, uncacheableFor } from './public-api-options.js'
import {
	anonymousRequest,
	callerRequest,
	checkGraphqlQuery,
	checkRestQuery,
	graphqlErrors,
	notServed,
	resolveTarget,
} from './public-api-request.js'
import type { Shared } from './public-api-response.js'
import {
	CACHE_TAGS_HEADER,
	finish,
	hasText,
	PUBLIC_API_CACHE_HEADER,
	refuse,
	sharedFrom,
} from './public-api-response.js'
import { usableStore } from './store-check.js'

export { PUBLIC_API_PARAMS } from './public-api-options.js'
export type { ApiRouteOptions, PublicApiRouteOptions } from './public-api-options.js'
export { CACHE_TAGS_HEADER, PUBLIC_API_CACHE_HEADER } from './public-api-response.js'

interface RouteContext {
	params: Promise<{ slug?: string[] }> | { slug?: string[] }
}

type Route = (request: Request, context: RouteContext) => Promise<Response>

/** @description Who asks: anonymous, or a signed-in user verified with Payload's auth. */
interface Caller {
	id: string
	user: null | { collection: string; id: number | string }
}

async function identify(
	config: SanitizedConfig,
	request: Request,
	payloadInstanceCacheKey: string | undefined,
): Promise<Caller> {
	const { getPayload } = await import('payload')
	const payload = await getPayload({
		config,
		...(hasText(payloadInstanceCacheKey) ? { key: payloadInstanceCacheKey } : {}),
	})
	const { user } = await payload.auth({ headers: request.headers })
	return user
		? {
				id: `${user.collection}:${String(user.id)}`,
				user: { collection: user.collection, id: user.id },
			}
		: { id: 'anonymous', user: null }
}

/** @description What one request runs: Payload's REST or GraphQL handler, and how to describe it. */
interface Plan {
	graphql: boolean
	label: string
	run: (request: Request) => Promise<Response>
}

function plan(
	options: PublicApiRouteOptions,
	config: SanitizedConfig,
	shared: Shared,
	segments: string[],
	url: URL,
	perCaller: boolean,
): Plan | Response {
	const { payloadInstanceCacheKey } = options
	if (options.graphql && segments.length === 1 && segments[0] === 'graphql') {
		const invalid = checkGraphqlQuery(url.searchParams)
		return invalid === null
			? { graphql: true, label: 'graphql', run: options.graphql(config) }
			: refuse(400, invalid)
	}
	const target = resolveTarget(config, segments)
	const read = target ? shared.readOptions?.(target.kind, target.slug) : null
	if (!target || !(read?.http || (perCaller && read?.users === true))) {
		return refuse(404, 'Not Found', notServed(target, perCaller))
	}
	const invalid = checkRestQuery(url.searchParams, {
		allowed: new Set(options.params ?? PUBLIC_API_PARAMS),
		maxDepth: options.maxDepth ?? 2,
		maxLimit: options.maxLimit ?? 100,
	})
	if (invalid !== null) {
		return refuse(400, invalid)
	}
	const path = `${config.routes.api}/${segments.map((s) => encodeURIComponent(s)).join('/')}`
	return {
		graphql: false,
		label: `${target.kind} ${target.slug}`,
		run: async (request) => {
			const { handleEndpoints } = await import('payload')
			return handleEndpoints({
				config,
				path,
				request,
				...(hasText(payloadInstanceCacheKey) ? { payloadInstanceCacheKey } : {}),
			})
		},
	}
}

function createRoute(options: PublicApiRouteOptions, perCaller: boolean): Route {
	const { payloadInstanceCacheKey, store } = options
	return async (request, context) => {
		const config = await options.config
		const params = await context.params
		const segments = params.slug ?? []
		const shared = sharedFrom(config)
		const url = new URL(request.url)
		const planned = plan(options, config, shared, segments, url, perCaller)
		if (planned instanceof Response) {
			return planned
		}

		// Verified on every request, before any 304: an entry is only ever its caller's.
		const caller: Caller = perCaller
			? await identify(config, request, payloadInstanceCacheKey)
			: { id: 'anonymous', user: null }
		const { maxAge, namespace, prefix } = readSharedOptions(config)
		const base = hasText(namespace) ? `${prefix}:${namespace}` : prefix
		const key = await requestKey(base, url, caller.id)
		const ifNoneMatch = validatorOf(request)
		const usable = usableStore(config, store, perCaller ? 'createApiRoute' : 'createPublicApiRoute')
		const hit = await fromStore(usable, key, ifNoneMatch)
		if (hit) {
			return hit
		}

		const forwarded = perCaller ? callerRequest(request) : anonymousRequest(request)
		const { response, scope } = await runHttpScope(
			async (httpScope) => ({ response: await planned.run(forwarded), scope: httpScope }),
			perCaller ? { allowUsers: true, ...(caller.user ? { caller: caller.id } : {}) } : {},
		)
		const body = await response.text()
		const limit = applyLifetime(options, scope, { body, request, response })
		if (caller.user && shared.runtime) {
			// Access rules may read the caller's own document: changing it must expire the entry.
			scope.tags.add(shared.runtime().tagger.doc(caller.user.collection, caller.user.id))
		}
		const finished = await finish({
			body,
			config,
			label: planned.label,
			payloadInstanceCacheKey,
			perCaller,
			response,
			scope,
			shared,
			...uncacheableFor(planned.graphql ? graphqlErrors(body) : undefined, limit),
		})
		if (finished.headers.get(PUBLIC_API_CACHE_HEADER)?.startsWith('cacheable') !== true) {
			return finished
		}
		const tags = (finished.headers.get(CACHE_TAGS_HEADER) ?? '')
			.split(',')
			.filter((t) => hasText(t))
		const out = await conditional({
			body,
			ifNoneMatch,
			key,
			// A 304 from the store must not outlive what the CDN was told.
			maxAge: shortest(maxAge, scope.http?.maxAge, limit),
			response: finished,
			store: usable,
			tags,
		})
		if (store && !usable) {
			const state = out.headers.get(PUBLIC_API_CACHE_HEADER) ?? ''
			out.headers.set(PUBLIC_API_CACHE_HEADER, `${state}; store unused: no transport expires it`)
		}
		return out
	}
}

/**
 * @description Route handler that serves anonymous `GET` reads of Payload's REST API with CDN cache
 * headers.
 *
 * ```ts
 * // app/(frontend)/public-api/[...slug]/route.ts
 * import config from '@payload-config'
 * import { GRAPHQL_POST } from '@payloadcms/next/routes' // optional, for GraphQL
 * import { createPublicApiRoute } from 'payload-cache/next'
 * export const GET = createPublicApiRoute({ config, graphql: GRAPHQL_POST })
 * ```
 *
 * `/public-api/posts?where[slug][equals]=hello` then answers like `/api/posts?...` would for a
 * visitor who is not logged in. Turn it on per collection or global with `read: { http: true }`.
 */
export function createPublicApiRoute(options: PublicApiRouteOptions): Route {
	return createRoute(options, false)
}

/**
 * @description Route handler that serves `GET` reads of Payload's REST API (and GraphQL queries) to anonymous
 * and signed-in callers alike, each with their own access, and answers conditional requests.
 *
 * ```ts
 * // app/(frontend)/cms-api/[...slug]/route.ts
 * import config from '@payload-config'
 * import { createApiRoute } from 'payload-cache/next'
 * import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'
 * export const GET = createApiRoute({ config, store: vercelRuntimeStore() })
 * ```
 *
 * Serves collections and globals with `read.users` or `read.http`. Signed-in answers are cacheable
 * for `read.users` ones; every cacheable answer is private (`Cache-Control: private, no-cache`)
 * with an ETag, and `X-Payload-Cache-Tags` lists its tags for consumers (`payload-cache/remote`).
 */
export function createApiRoute(options: PublicApiRouteOptions): Route {
	return createRoute(options, true)
}
