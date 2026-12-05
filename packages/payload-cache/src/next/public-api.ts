/**
 * @description A read-only, anonymous mirror of Payload's REST API (and, optionally, of GraphQL queries over
 * GET) whose responses a CDN may cache, tagged so that writes purge exactly the responses they
 * changed. Only collections and globals with `read.http` are served; everything else is a 404.
 *
 * It is a separate route on purpose: CDNs (Vercel's included) leave cookies out of the cache key,
 * so caching `/api` itself would serve the public version to logged-in editors, whose admin panel
 * calls the same URLs.
 */
import type { SanitizedConfig } from 'payload'

import { runHttpScope } from '../plugin/http-scope.js'
import {
	anonymousRequest,
	checkGraphqlQuery,
	checkRestQuery,
	graphqlErrors,
	resolveTarget,
} from './public-api-request.js'
import { finish, hasText, refuse, sharedFrom } from './public-api-response.js'

export { PUBLIC_API_CACHE_HEADER } from './public-api-response.js'

/**
 * @description Query parameters the public route accepts by default: Payload's REST read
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
	 * response is cached only when every collection and global it read has `read.http`.
	 */
	graphql?: (config: SanitizedConfig) => (request: Request) => Promise<Response>
}

interface RouteContext {
	params: Promise<{ slug?: string[] }> | { slug?: string[] }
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
export function createPublicApiRoute(
	options: PublicApiRouteOptions,
): (request: Request, context: RouteContext) => Promise<Response> {
	const maxDepth = options.maxDepth ?? 2
	const maxLimit = options.maxLimit ?? 100
	const allowed = new Set(options.params ?? PUBLIC_API_PARAMS)
	const { payloadInstanceCacheKey } = options

	return async (request, context) => {
		const config = await options.config
		const params = await context.params
		const segments = params.slug ?? []
		const shared = sharedFrom(config)
		const url = new URL(request.url)
		const anonymous = anonymousRequest(request)

		if (options.graphql && segments.length === 1 && segments[0] === 'graphql') {
			const invalid = checkGraphqlQuery(url.searchParams)
			if (invalid !== null) {
				return refuse(400, invalid)
			}
			const graphql = options.graphql(config)
			const { response, scope } = await runHttpScope(async (httpScope) => ({
				response: await graphql(anonymous),
				scope: httpScope,
			}))
			// GraphQL reports errors with status 200: never cache those.
			const body = await response.text()
			return finish({
				body,
				config,
				label: 'graphql',
				payloadInstanceCacheKey,
				response,
				scope,
				shared,
				uncacheable: graphqlErrors(body),
			})
		}

		const target = resolveTarget(config, segments)
		if (!target || !shared.readOptions?.(target.kind, target.slug)?.http) {
			return refuse(404, 'Not Found')
		}
		const invalid = checkRestQuery(url.searchParams, { allowed, maxDepth, maxLimit })
		if (invalid !== null) {
			return refuse(400, invalid)
		}

		const { handleEndpoints } = await import('payload')
		const path = `${config.routes.api}/${segments.map((s) => encodeURIComponent(s)).join('/')}`
		const { response, scope } = await runHttpScope(async (httpScope) => ({
			response: await handleEndpoints({
				config,
				path,
				request: anonymous,
				...(hasText(payloadInstanceCacheKey) ? { payloadInstanceCacheKey } : {}),
			}),
			scope: httpScope,
		}))
		return finish({
			body: response.body,
			config,
			label: `${target.kind} ${target.slug}`,
			payloadInstanceCacheKey,
			response,
			scope,
			shared,
		})
	}
}
