import { SIGNATURE_HEADER, verifyWebhook } from '../transports/webhook.js'
import type { VersionStore } from '../core/version-store.js'
import { readEnv } from '../core/env.js'

export interface CheckRouteOptions {
	/**
	 * @description The secret shared with the client's `signRequest`. Omit for a public
	 * (unauthenticated) endpoint — requires `tagPrefix` so only opted-in tags are exposed.
	 */
	secret?: string | undefined
	/** @description The version store (the same one passed to `payloadCache({ versionMap: { store } })`). */
	store: VersionStore
	/**
	 * @description Only accept tags with this prefix (your plugin's `prefix[:namespace]:`).
	 * Required when `secret` is omitted (public mode). @default any (authenticated mode).
	 */
	tagPrefix?: string
	/**
	 * @description Maximum tags a single POST may check. Bounds latency and protects the store from
	 * unbounded lookups. @default 256
	 */
	maxTags?: number
	/**
	 * @description CDN cache settings for GET responses (full version map). When set, GET answers
	 * carry `CDN-Cache-Control` (or `Vercel-CDN-Cache-Control` on Vercel) so the Edge serves them
	 * without hitting the function. POST is never cached.
	 */
	cache?: {
		/** @description Seconds the CDN may serve the GET response. @default 60 */
		maxAge?: number
		/** @description Seconds the CDN may serve stale while revalidating. @default 0 */
		staleWhileRevalidate?: number
	}
}

const DEFAULT_MAX_TAGS = 256

interface CheckRequest {
	tags?: Record<string, unknown>
}

function isAuthenticated(secret: string | undefined): secret is string {
	return secret !== undefined && secret.length >= 32
}

/**
 * @description Route handler that checks tag freshness for clients. Mount it in the Next.js app:
 *
 * ```ts
 * // Authenticated (server-to-server):
 * export const POST = createCheckRoute({ secret: process.env.PAYLOAD_CACHE_SECRET, store })
 *
 * // Public (mobile/browser clients):
 * export const POST = createCheckRoute({ store, tagPrefix: 'pc:' })
 * export const GET = createCheckRoute({ store, tagPrefix: 'pc:', cache: { maxAge: 60 } })
 * ```
 */
export function createCheckRoute(
	options: CheckRouteOptions,
): (request: Request) => Promise<Response> {
	const authenticated = isAuthenticated(options.secret)
	if (!authenticated && !options.tagPrefix) {
		throw new Error(
			'[payload-cache] createCheckRoute: public mode (no secret) requires tagPrefix to scope accessible tags',
		)
	}

	return async (request: Request) => {
		const store = options.store
		const method = request.method.toUpperCase()

		if (method === 'GET') {
			if (authenticated) {
				const url = new URL(request.url)
				const sig = url.searchParams.get('sig')
				const ts = url.searchParams.get('t') ?? ''
				if (!sig || !(await verifyWebhook(options.secret!, ts, `t=${ts},v1=${sig}`))) {
					return Response.json({ error: 'invalid signature' }, { status: 401 })
				}
			}
			const all = await store.getAll()
			const versions: Record<string, number> = {}
			const { tagPrefix } = options
			for (const [tag, v] of all) {
				if (tagPrefix === undefined || tag.startsWith(tagPrefix)) {
					versions[tag] = v
				}
			}
			const headers: Record<string, string> = { 'content-type': 'application/json' }
			if (options.cache) {
				const maxAge = options.cache.maxAge ?? 60
				const swr = options.cache.staleWhileRevalidate ?? 0
				let directive = `public, max-age=${maxAge}`
				if (swr > 0) {
					directive += `, stale-while-revalidate=${swr}`
				}
				const onVercel = readEnv('VERCEL') !== undefined
				headers[onVercel ? 'Vercel-CDN-Cache-Control' : 'CDN-Cache-Control'] = directive
				headers['Cache-Control'] = 'public, max-age=0, must-revalidate'
			}
			return new Response(JSON.stringify({ versions }), { status: 200, headers })
		}

		// POST: check specific tags
		const body = await request.text()
		if (authenticated) {
			if (!(await verifyWebhook(options.secret!, body, request.headers.get(SIGNATURE_HEADER)))) {
				return Response.json({ error: 'invalid signature' }, { status: 401 })
			}
		}

		let payload: CheckRequest
		try {
			payload = JSON.parse(body) as CheckRequest
		} catch {
			return Response.json({ error: 'invalid JSON' }, { status: 400 })
		}

		const clientTags = payload.tags
		if (!clientTags || typeof clientTags !== 'object') {
			return Response.json({ error: 'missing or invalid "tags" object' }, { status: 400 })
		}

		const { tagPrefix } = options
		const maxTags = options.maxTags ?? DEFAULT_MAX_TAGS
		const requestedTags: string[] = []
		const clientVersions = new Map<string, number>()
		for (const [tag, version] of Object.entries(clientTags)) {
			if (typeof version !== 'number') {
				continue
			}
			if (tagPrefix !== undefined && !tag.startsWith(tagPrefix)) {
				continue
			}
			requestedTags.push(tag)
			clientVersions.set(tag, version)
			if (requestedTags.length >= maxTags) {
				break
			}
		}

		const serverVersions = await store.get(requestedTags)
		const stale: string[] = []
		const versions: Record<string, number> = {}
		for (const tag of requestedTags) {
			const sv = serverVersions.get(tag) ?? 0
			versions[tag] = sv
			const cv = clientVersions.get(tag) ?? 0
			// sv > cv: server has a newer version.
			// sv === 0 && cv > 0: store was reset (TTL, region change); treat as unknown → stale.
			if (sv > cv || (sv === 0 && cv > 0)) {
				stale.push(tag)
			}
		}

		return Response.json({ stale, versions })
	}
}
