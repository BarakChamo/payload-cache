import { readEnv } from '../core/env.js'
import { isNonEmptyString, isPlainObject } from '../core/guards.js'
import type { VersionStore } from '../core/version-store.js'
import { SIGNATURE_HEADER, verifyWebhook } from '../transports/webhook.js'

export interface CheckRouteOptions {
	/**
	 * @description The secret shared with the client, which signs with `signWebhook`; at least 32
	 * characters. Leave the option out for a public (unauthenticated) endpoint, which requires
	 * `tagPrefix` so only opted-in tags are exposed. When it is present but undefined or too short
	 * (an unset environment variable), the route answers 500 instead of becoming public.
	 */
	secret?: string | undefined
	/**
	 * @description The version store (the same one passed to `payloadCache({ versionMap: { store }
	 * })`).
	 */
	store: VersionStore
	/**
	 * @description Only accept tags with this prefix (your plugin's `prefix[:namespace]:`).
	 * Required when `secret` is omitted (public mode). @default any (authenticated mode).
	 */
	tagPrefix?: string
	/**
	 * @description Maximum tags a single POST may check. Bounds latency and protects the store from
	 * unbounded lookups. @default 256.
	 */
	maxTags?: number
	/**
	 * @description CDN cache settings for GET responses (full version map). When set, GET answers
	 * carry `CDN-Cache-Control` (or `Vercel-CDN-Cache-Control` on Vercel) so the Edge serves them
	 * without hitting the function. POST is never cached.
	 */
	cache?: {
		/** @description Seconds the CDN may serve the GET response. @default 60. */
		maxAge?: number
		/** @description Seconds the CDN may serve stale while revalidating. @default 0. */
		staleWhileRevalidate?: number
	}
}

const DEFAULT_MAX_TAGS = 256

const refuse = (status: number, error: string) => Response.json({ error }, { status })

/** @description Whether a GET carries a valid `?t=<timestamp>&sig=<hmac>`. */
async function hasSignedQuery(secret: string, request: Request): Promise<boolean> {
	const query = new URL(request.url).searchParams
	const timestamp = query.get('t') ?? ''
	return verifyWebhook(secret, timestamp, `t=${timestamp},v1=${query.get('sig') ?? ''}`)
}

function cdnHeaders(cache: CheckRouteOptions['cache']): Record<string, string> {
	if (!cache) {
		return {}
	}
	const swr = cache.staleWhileRevalidate ?? 0
	const name = readEnv('VERCEL') === undefined ? 'CDN-Cache-Control' : 'Vercel-CDN-Cache-Control'
	return {
		'Cache-Control': 'public, max-age=0, must-revalidate',
		[name]: `public, max-age=${cache.maxAge ?? 60}${swr > 0 ? `, stale-while-revalidate=${swr}` : ''}`,
	}
}

/** @description The `tags` object of a POST body, or the reason it can't be read. */
function parseTags(body: string): Record<string, unknown> | string {
	let payload: unknown
	try {
		payload = JSON.parse(body)
	} catch {
		return 'invalid JSON'
	}
	return isPlainObject(payload) && isPlainObject(payload.tags)
		? payload.tags
		: 'missing or invalid "tags" object'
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
	const { cache, maxTags = DEFAULT_MAX_TAGS, secret, store, tagPrefix = '' } = options
	// Public only when the option is left out: `secret: process.env.UNSET` must not open the route.
	const isPublic = !('secret' in options)
	if (isPublic && !isNonEmptyString(tagPrefix)) {
		throw new Error(
			'[payload-cache] createCheckRoute: public mode (no secret) requires tagPrefix to scope accessible tags',
		)
	}

	const answerAll = async () => {
		const all = await store.getAll()
		const versions = Object.fromEntries([...all].filter(([tag]) => tag.startsWith(tagPrefix)))
		return Response.json({ versions }, { headers: cdnHeaders(cache) })
	}

	const answerTags = async (body: string) => {
		const tags = parseTags(body)
		if (typeof tags === 'string') {
			return refuse(400, tags)
		}
		const requested = Object.entries(tags)
			.filter(([tag, version]) => typeof version === 'number' && tag.startsWith(tagPrefix))
			.slice(0, maxTags)
		const current = await store.get(requested.map(([tag]) => tag))
		const versions = Object.fromEntries(requested.map(([tag]) => [tag, current.get(tag) ?? 0]))
		// Any difference is stale: a lower server version means the store was reset since.
		const stale = requested
			.filter(([tag, version]) => versions[tag] !== version)
			.map(([tag]) => tag)
		return Response.json({ stale, versions })
	}

	return async (request: Request) => {
		if (!isPublic && (secret === undefined || secret.length < 32)) {
			return refuse(500, 'payload-cache check route has no secret configured')
		}
		if (request.method.toUpperCase() === 'GET') {
			return secret === undefined || (await hasSignedQuery(secret, request))
				? answerAll()
				: refuse(401, 'invalid signature')
		}
		const body = await request.text()
		const signature = request.headers.get(SIGNATURE_HEADER)
		return secret === undefined || (await verifyWebhook(secret, body, signature))
			? answerTags(body)
			: refuse(401, 'invalid signature')
	}
}
