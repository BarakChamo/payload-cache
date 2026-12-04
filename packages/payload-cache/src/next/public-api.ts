/**
 * A read-only, anonymous mirror of Payload's REST API whose responses a CDN may cache, tagged so
 * that writes purge exactly the responses they changed. Only collections and globals with
 * `read.http` are served; everything else is a 404.
 *
 * It is a separate route on purpose: CDNs (Vercel's included) leave cookies out of the cache key,
 * so caching `/api` itself would serve the public version to logged-in editors, whose admin panel
 * calls the same URLs.
 */
import type { ResolvedReadOptions } from '../core/options.js'

import { SHARED_OPTIONS_KEY } from '../core/options.js'
import { runHttpScope } from '../plugin/http-scope.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PublicApiRouteOptions {
  /** Your Payload config (the `@payload-config` import). */
  config: any
  /** The `key` you pass to `getPayload`, if you use one. @default Payload's default instance */
  payloadInstanceCacheKey?: string
}

type RouteContext = { params: Promise<{ slug?: string[] }> | { slug?: string[] } }

/** Request headers that never reach Payload: credentials, and the admin's method override. */
const STRIPPED_HEADERS = ['authorization', 'cookie', 'x-payload-http-method-override']

/** Vercel accepts at most this many cache tags per response. */
const MAX_RESPONSE_TAGS = 128

/** Path segments under a collection that are not document IDs. */
const RESERVED = new Set(['access', 'distinct', 'forgot-password', 'init', 'login', 'logout', 'me', 'refresh-token', 'unlock', 'versions'])

/**
 * Route handler that serves anonymous `GET` reads of Payload's REST API with CDN cache headers.
 *
 * ```ts
 * // app/(frontend)/public-api/[...slug]/route.ts
 * import config from '@payload-config'
 * import { createPublicApiRoute } from 'payload-cache/next'
 * export const GET = createPublicApiRoute({ config })
 * ```
 *
 * `/public-api/posts?where[slug][equals]=hello` then answers like `/api/posts?...` would for a
 * visitor who is not logged in. Turn it on per collection or global with `read: { http: true }`.
 */
export function createPublicApiRoute(
  options: PublicApiRouteOptions,
): (request: Request, context: RouteContext) => Promise<Response> {
  return async (request, context) => {
    const config = await options.config
    const segments = (await context.params)?.slug ?? []
    const target = resolveTarget(config, segments)
    const readOptions = config?.custom?.[SHARED_OPTIONS_KEY]?.readOptions as
      | ((kind: 'collection' | 'global', slug: string) => null | ResolvedReadOptions)
      | undefined
    if (!target || !readOptions?.(target.kind, target.slug)?.http) {
      return Response.json({ errors: [{ message: 'Not Found' }] }, { status: 404 })
    }

    const headers = new Headers(request.headers)
    for (const name of STRIPPED_HEADERS) headers.delete(name)
    const anonymous = new Request(request.url, { headers, method: 'GET' })
    const { handleEndpoints } = await import('payload')
    const path = `${config.routes?.api ?? '/api'}/${segments.map((s) => encodeURIComponent(s)).join('/')}`

    const { response, scope } = await runHttpScope(async (scope) => ({
      response: await handleEndpoints({
        config,
        path,
        request: anonymous,
        ...(options.payloadInstanceCacheKey ? { payloadInstanceCacheKey: options.payloadInstanceCacheKey } : {}),
      } as any),
      scope,
    }))

    const out = new Headers(response.headers)
    const cacheable =
      response.status === 200 && scope.cacheable && scope.http !== null && scope.tags.size > 0 && scope.tags.size <= MAX_RESPONSE_TAGS
    if (cacheable && scope.http) {
      out.set(scope.http.headers.cacheControl, `max-age=${scope.http.maxAge}, stale-while-revalidate=${scope.http.staleWhileRevalidate}`)
      out.set(scope.http.headers.tags, [...scope.tags].join(','))
      // Browsers revalidate every time; the CDN holds the copy.
      out.set('Cache-Control', 'public, max-age=0, must-revalidate')
    } else {
      out.set('Cache-Control', 'private, no-store')
    }
    return new Response(response.body, { headers: out, status: response.status, statusText: response.statusText })
  }
}

function resolveTarget(config: any, segments: string[]): null | { kind: 'collection' | 'global'; slug: string } {
  const [first, second, ...rest] = segments
  if (!first || rest.length > 0) return null
  if (first === 'globals') {
    const found = (config?.globals ?? []).some((g: any) => g.slug === second)
    return found && second ? { kind: 'global', slug: second } : null
  }
  if (!(config?.collections ?? []).some((c: any) => c.slug === first)) return null
  if (second !== undefined && second !== 'count' && RESERVED.has(second)) return null
  return { kind: 'collection', slug: first }
}
