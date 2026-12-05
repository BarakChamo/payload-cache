import type { InvalidationProfile } from '../core/types.js'
import { DEFAULT_RACE_WINDOW_MS, repeatAfter } from '../transports/next.js'
import type { WebhookPayload } from '../transports/webhook.js'
import { SIGNATURE_HEADER, verifyWebhook } from '../transports/webhook.js'

export interface RevalidateRouteOptions {
	/** @description The secret shared with `webhookTransport`. */
	secret: string | undefined
	/** @default { soft: 'max', hard: { expire: 0 } } */
	profiles?: { hard?: InvalidationProfile; soft?: InvalidationProfile }
	/**
	 * @description Only accept tags with this prefix (your plugin's `prefix[:namespace]:`). @default
	 * any.
	 */
	tagPrefix?: string
	/**
	 * @description Invalidate the same tags once more this many milliseconds later (with `after()`), so a page
	 * that was being rendered with the old content when the invalidation arrived is not kept as
	 * fresh. See `nextTransport({ raceWindowMs })`. `0` disables. @default 2000.
	 */
	raceWindowMs?: number
}

/**
 * @description Route handler that receives invalidations from `webhookTransport` and applies them with
 * `revalidateTag`. Mount it in the Next.js app that serves the cached pages:
 *
 * ```ts
 * // app/api/payload-cache/route.ts
 * import { createRevalidateRoute } from 'payload-cache/next'
 * export const POST = createRevalidateRoute({ secret: process.env.PAYLOAD_CACHE_SECRET })
 * ```
 */
export function createRevalidateRoute(
	options: RevalidateRouteOptions,
): (request: Request) => Promise<Response> {
	return async (request: Request) => {
		const secret = options.secret
		if (!secret || secret.length < 32) {
			return Response.json(
				{ error: 'payload-cache revalidate route has no secret configured' },
				{ status: 500 },
			)
		}
		const body = await request.text()
		if (!(await verifyWebhook(secret, body, request.headers.get(SIGNATURE_HEADER)))) {
			return Response.json({ error: 'invalid signature' }, { status: 401 })
		}
		let payload: WebhookPayload
		try {
			payload = JSON.parse(body) as WebhookPayload
		} catch {
			return Response.json({ error: 'invalid JSON' }, { status: 400 })
		}
		const accept = (t: unknown): t is string =>
			typeof t === 'string' &&
			t.length <= 256 &&
			(!options.tagPrefix || t.startsWith(options.tagPrefix))
		const soft = (payload.soft ?? []).filter(accept)
		const hard = (payload.hard ?? []).filter(accept)
		const { revalidateTag } = await import('next/cache.js')
		const softProfile = options.profiles?.soft ?? 'max'
		const hardProfile = options.profiles?.hard ?? { expire: 0 }
		const apply = () => {
			for (const tag of payload.immediate ? [...hard, ...soft] : hard) {
				revalidateTag(tag, hardProfile)
			}
			if (!payload.immediate) {
				for (const tag of soft) revalidateTag(tag, softProfile)
			}
		}
		apply()
		await repeatAfter(options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS, apply)
		return Response.json({ hard: hard.length, ok: true, soft: soft.length })
	}
}
