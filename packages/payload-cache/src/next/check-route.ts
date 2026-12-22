import { SIGNATURE_HEADER, verifyWebhook } from '../transports/webhook.js'
import type { VersionStore } from '../core/version-store.js'

export interface CheckRouteOptions {
	/** @description The secret shared with the client's `signRequest`. */
	secret: string | undefined
	/** @description The version store (the same one passed to `payloadCache({ versionMap: { store } })`). */
	store: VersionStore
	/**
	 * @description Only accept tags with this prefix (your plugin's `prefix[:namespace]:`). @default
	 * any.
	 */
	tagPrefix?: string
	/**
	 * @description Maximum tags a single POST may check. Bounds latency and protects the store from
	 * unbounded lookups. @default 256
	 */
	maxTags?: number
}

const DEFAULT_MAX_TAGS = 256

interface CheckRequest {
	tags?: Record<string, unknown>
}

/**
 * @description Route handler that checks tag freshness for clients. Mount it in the Next.js app:
 *
 * ```ts
 * // app/api/payload-cache/check/route.ts
 * import { createCheckRoute } from 'payload-cache/next'
 * export const POST = createCheckRoute({ secret: process.env.PAYLOAD_CACHE_SECRET })
 * ```
 */
export function createCheckRoute(
	options: CheckRouteOptions,
): (request: Request) => Promise<Response> {
	return async (request: Request) => {
		const store = options.store
		const secret = options.secret
		if (secret === undefined || secret.length < 32) {
			return Response.json(
				{ error: 'payload-cache check route has no secret configured' },
				{ status: 500 },
			)
		}

		const method = request.method.toUpperCase()

		if (method === 'GET') {
			// Full map for cold-start clients. Verify signature from query param.
			const url = new URL(request.url)
			const sig = url.searchParams.get('sig')
			const ts = url.searchParams.get('t') ?? ''
			if (!sig || !(await verifyWebhook(secret, ts, `t=${ts},v1=${sig}`))) {
				return Response.json({ error: 'invalid signature' }, { status: 401 })
			}
			const all = await store.getAll()
			const versions: Record<string, number> = {}
			const { tagPrefix } = options
			for (const [tag, v] of all) {
				if (tagPrefix === undefined || tag.startsWith(tagPrefix)) {
					versions[tag] = v
				}
			}
			return Response.json({ versions })
		}

		// POST: check specific tags
		const body = await request.text()
		if (!(await verifyWebhook(secret, body, request.headers.get(SIGNATURE_HEADER)))) {
			return Response.json({ error: 'invalid signature' }, { status: 401 })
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
