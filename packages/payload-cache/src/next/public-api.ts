import { isProduction } from '../core/env.js'
import { infoOnce } from '../core/logger.js'
/**
 * @description A read-only, anonymous mirror of Payload's REST API (and, optionally, of GraphQL queries over
 * GET) whose responses a CDN may cache, tagged so that writes purge exactly the responses they
 * changed. Only collections and globals with `read.http` are served; everything else is a 404.
 *
 * It is a separate route on purpose: CDNs (Vercel's included) leave cookies out of the cache key,
 * so caching `/api` itself would serve the public version to logged-in editors, whose admin panel
 * calls the same URLs.
 */
import type { ResolvedReadOptions } from '../core/options.js'
import { SHARED_OPTIONS_KEY } from '../core/options.js'
import type { HttpScope } from '../plugin/http-scope.js'
import { runHttpScope } from '../plugin/http-scope.js'
import type { CacheRuntime } from '../plugin/runtime.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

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
	config: any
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
	graphql?: (config: any) => (request: Request) => Promise<Response>
}

interface RouteContext {
	params: Promise<{ slug?: string[] }> | { slug?: string[] }
}

interface Shared {
	coarseTags?: (config: any, tags: ReadonlySet<string>) => string[]
	readOptions?: (kind: 'collection' | 'global', slug: string) => null | ResolvedReadOptions
	runtime?: () => CacheRuntime
}

/**
 * @description Request headers that never reach Payload: credentials, and the admin's method
 * override.
 */
const STRIPPED_HEADERS = ['authorization', 'cookie', 'x-payload-http-method-override']

/** @description Vercel accepts at most this many cache tags per response. */
const MAX_RESPONSE_TAGS = 128

/** @description Path segments under a collection that are not document IDs. */
const RESERVED = new Set([
	'access',
	'distinct',
	'forgot-password',
	'init',
	'login',
	'logout',
	'me',
	'refresh-token',
	'unlock',
	'versions',
])

const GRAPHQL_PARAMS = new Set(['operationName', 'query', 'variables'])

/** @description Response header saying whether, and why not, the response may be cached. */
export const PUBLIC_API_CACHE_HEADER = 'X-Payload-Cache'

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

	return async (request, context) => {
		const config = await options.config
		const segments = (await context.params)?.slug ?? []
		const shared: Shared = config?.custom?.[SHARED_OPTIONS_KEY] ?? {}
		const url = new URL(request.url)
		const anonymous = anonymousRequest(request)

		if (options.graphql && segments.length === 1 && segments[0] === 'graphql') {
			const invalid = checkGraphqlQuery(url.searchParams)
			if (invalid) {
				return refuse(400, invalid)
			}
			const graphql = options.graphql(config)
			const { response, scope } = await runHttpScope(async (scope) => ({
				response: await graphql(anonymous),
				scope,
			}))
			// GraphQL reports errors with status 200: never cache those.
			const body = await response.text()
			return finish({
				body,
				config,
				label: 'graphql',
				options,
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
		if (invalid) {
			return refuse(400, invalid)
		}

		const { handleEndpoints } = await import('payload')
		const path = `${config.routes?.api ?? '/api'}/${segments.map((s) => encodeURIComponent(s)).join('/')}`
		const { response, scope } = await runHttpScope(async (scope) => ({
			response: await handleEndpoints({
				config,
				path,
				request: anonymous,
				...(options.payloadInstanceCacheKey
					? { payloadInstanceCacheKey: options.payloadInstanceCacheKey }
					: {}),
			} as any),
			scope,
		}))
		return finish({
			body: response.body,
			config,
			label: `${target.kind} ${target.slug}`,
			options,
			response,
			scope,
			shared,
		})
	}
}

/** @description The request without credentials, as a GET. */
function anonymousRequest(request: Request): Request {
	const headers = new Headers(request.headers)
	for (const name of STRIPPED_HEADERS) {
		headers.delete(name)
	}
	return new Request(request.url, { headers, method: 'GET' })
}

async function finish({
	body,
	config,
	label,
	options,
	response,
	scope,
	shared,
	uncacheable,
}: {
	body: BodyInit | null
	config: any
	label: string
	options: PublicApiRouteOptions
	response: Response
	scope: HttpScope
	shared: Shared
	uncacheable?: string
}): Promise<Response> {
	const out = new Headers(response.headers)
	let reason: string | undefined =
		response.status === 200
			? (uncacheable ??
				(!scope.cacheable
					? (scope.reasons[0] ?? 'not cacheable')
					: scope.http === null || scope.tags.size === 0
						? 'no tagged read'
						: undefined))
			: `status ${response.status}`

	let tags = [...scope.tags]
	let collapsed = false
	if (!reason && tags.length > MAX_RESPONSE_TAGS) {
		// Too many tags for the CDN: fall back to collection tags, which every write purges.
		tags = shared.coarseTags?.(config, scope.tags) ?? tags
		collapsed = true
		if (tags.length > MAX_RESPONSE_TAGS) {
			reason = `${tags.length} cache tags even after collapsing (the CDN accepts ${MAX_RESPONSE_TAGS})`
		}
	}

	if (!reason && scope.http) {
		out.set(
			scope.http.headers.cacheControl,
			`max-age=${scope.http.maxAge}, stale-while-revalidate=${scope.http.staleWhileRevalidate}`,
		)
		out.set(scope.http.headers.tags, tags.join(','))
		// Browsers revalidate every time; the CDN holds the copy.
		out.set('Cache-Control', 'public, max-age=0, must-revalidate')
		out.set(
			PUBLIC_API_CACHE_HEADER,
			collapsed ? 'cacheable; collapsed to collection tags' : 'cacheable',
		)
		if (collapsed) {
			await notice(
				config,
				options,
				shared,
				`collapsed:${label}`,
				`${label} responses carry more than ${MAX_RESPONSE_TAGS} cache tags, so they are tagged per collection: any write to those collections purges them. Lower depth or limit for precise purges.`,
			)
		}
	} else {
		out.set('Cache-Control', 'private, no-store')
		out.set(PUBLIC_API_CACHE_HEADER, `skipped; ${reason ?? 'not cacheable'}`)
		if (reason && response.status === 200) {
			await notice(
				config,
				options,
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

/** @description Say once, in development, why the route did not cache precisely (or at all). */
async function notice(
	config: any,
	options: PublicApiRouteOptions,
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
			...(options.payloadInstanceCacheKey ? { key: options.payloadInstanceCacheKey } : {}),
		})
		infoOnce(shared.runtime().log(payload), `public-api:${key}`, `public API: ${message}`)
	} catch {
		// Logging must never fail a response.
	}
}

function refuse(status: number, message: string): Response {
	return Response.json(
		{ errors: [{ message }] },
		{
			headers: {
				'Cache-Control': 'private, no-store',
				[PUBLIC_API_CACHE_HEADER]: `skipped; status ${status}`,
			},
			status,
		},
	)
}

function checkRestQuery(
	params: URLSearchParams,
	limits: { allowed: ReadonlySet<string>; maxDepth: number; maxLimit: number },
): null | string {
	for (const key of new Set(params.keys())) {
		const name = key.split('[')[0]!
		if (!limits.allowed.has(name)) {
			return `Unsupported query parameter "${name}". Allowed: ${[...limits.allowed].join(', ')}`
		}
	}
	const depth = params.get('depth')
	if (
		depth !== null &&
		!(isInteger(depth) && Number(depth) >= 0 && Number(depth) <= limits.maxDepth)
	) {
		return `depth must be between 0 and ${limits.maxDepth}`
	}
	const limit = params.get('limit')
	if (
		limit !== null &&
		!(isInteger(limit) && Number(limit) >= 1 && Number(limit) <= limits.maxLimit)
	) {
		return `limit must be between 1 and ${limits.maxLimit}`
	}
	if (params.get('pagination') === 'false') {
		return `pagination=false is not supported; page through results with limit (at most ${limits.maxLimit}) and page`
	}
	return null
}

function checkGraphqlQuery(params: URLSearchParams): null | string {
	for (const key of new Set(params.keys())) {
		if (!GRAPHQL_PARAMS.has(key)) {
			return `Unsupported query parameter "${key}". Allowed: query, variables, operationName`
		}
	}
	if (!params.get('query')) {
		return 'Missing the query parameter'
	}
	const variables = params.get('variables')
	if (variables !== null) {
		try {
			JSON.parse(variables)
		} catch {
			return 'variables must be JSON'
		}
	}
	return null
}

function graphqlErrors(body: string): string | undefined {
	try {
		const parsed = JSON.parse(body)
		return Array.isArray(parsed?.errors) && parsed.errors.length > 0
			? 'the GraphQL response has errors'
			: undefined
	} catch {
		return 'the GraphQL response is not JSON'
	}
}

const isInteger = (value: string) => /^\d+$/.test(value)

function resolveTarget(
	config: any,
	segments: string[],
): null | { kind: 'collection' | 'global'; slug: string } {
	const [first, second, ...rest] = segments
	if (!first || rest.length > 0) {
		return null
	}
	if (first === 'globals') {
		const found = (config?.globals ?? []).some((g: any) => g.slug === second)
		return found && second ? { kind: 'global', slug: second } : null
	}
	if (!(config?.collections ?? []).some((c: any) => c.slug === first)) {
		return null
	}
	if (second !== undefined && second !== 'count' && RESERVED.has(second)) {
		return null
	}
	return { kind: 'collection', slug: first }
}
