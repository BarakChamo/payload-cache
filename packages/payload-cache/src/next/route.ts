import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'
import type { InvalidationProfile } from '../core/types.js'
import { repeatAfter } from '../transports/next.js'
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

/** @description The parts of a `WebhookPayload` the route reads, before they are checked. */
type ReceivedPayload = Partial<
	Record<keyof Pick<WebhookPayload, 'hard' | 'immediate' | 'soft'>, unknown>
>

const isReceivedPayload = (value: unknown): value is ReceivedPayload =>
	typeof value === 'object' && value !== null

/** @description Tags from a received tag list; a missing list is empty. */
const tagList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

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
		if (secret === undefined || secret.length < 32) {
			return Response.json(
				{ error: 'payload-cache revalidate route has no secret configured' },
				{ status: 500 },
			)
		}
		const body = await request.text()
		if (!(await verifyWebhook(secret, body, request.headers.get(SIGNATURE_HEADER)))) {
			return Response.json({ error: 'invalid signature' }, { status: 401 })
		}
		let payload: unknown
		try {
			payload = JSON.parse(body)
		} catch {
			return Response.json({ error: 'invalid JSON' }, { status: 400 })
		}
		if (!isReceivedPayload(payload)) {
			return Response.json({ error: 'invalid payload' }, { status: 400 })
		}
		const { tagPrefix } = options
		const accept = (t: unknown): t is string =>
			typeof t === 'string' &&
			t.length <= 256 &&
			(tagPrefix === undefined || t.startsWith(tagPrefix))
		const soft = tagList(payload.soft).filter((t) => accept(t))
		const hard = tagList(payload.hard).filter((t) => accept(t))
		const immediate = Boolean(payload.immediate)
		const { revalidateTag } = await import('next/cache.js')
		const softProfile = options.profiles?.soft ?? 'max'
		const hardProfile = options.profiles?.hard ?? { expire: 0 }
		const apply = () => {
			for (const tag of immediate ? [...hard, ...soft] : hard) {
				revalidateTag(tag, hardProfile)
			}
			if (!immediate) {
				for (const tag of soft) {
					revalidateTag(tag, softProfile)
				}
			}
		}
		apply()
		await repeatAfter(options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS, apply)
		return Response.json({ hard: hard.length, ok: true, soft: soft.length })
	}
}
