import type { Transport, TransportResult } from '../core/types.js'
import { afterTransaction, track } from '../plugin/dispatcher.js'

async function safeSend(
	t: Transport,
	...args: Parameters<Transport['send']>
): Promise<TransportResult> {
	try {
		return await t.send(...args)
	} catch (error) {
		return { error, ok: false, reason: 'error' }
	}
}

/**
 * @description Send every batch to several transports, e.g. the in-process Next.js transport plus Vercel
 * Runtime Cache expiry. The result is the first failure among the transports that run inline,
 * so the plugin's fallback still runs. Transports that must wait for the database commit
 * (`afterCommit`) run in the background after it; their failures are logged.
 */
export function combineTransports(...transports: Transport[]): Transport {
	if (transports.length === 0) {
		throw new Error('[payload-cache] combineTransports needs at least one transport')
	}
	const allAfterCommit = transports.every((t) => t.afterCommit === true)
	const problems = transports.flatMap((t) => (t.problem === undefined ? [] : [t.problem]))
	return {
		afterCommit: allAfterCommit,
		name: transports.map((t) => t.name).join('+'),
		...(problems.length > 0 ? { problem: problems.join('; ') } : {}),
		async send(batch, ctx): Promise<TransportResult> {
			if (allAfterCommit) {
				const results = await Promise.all(transports.map(async (t) => safeSend(t, batch, ctx)))
				return results.find((r) => !r.ok) ?? { ok: true }
			}
			const deferred = transports.filter((t) => t.afterCommit === true)
			if (deferred.length > 0) {
				void track(
					(async () => {
						await afterTransaction(ctx.req, undefined, ctx.log)
						for (const t of deferred) {
							const r = await safeSend(t, batch, ctx)
							if (!r.ok) {
								const cause: unknown = r.error ?? r.reason
								ctx.log.error(`${t.name} failed: ${String(cause)}`)
							}
						}
					})(),
				)
			}
			const inline = await Promise.all(
				transports.filter((t) => t.afterCommit !== true).map(async (t) => safeSend(t, batch, ctx)),
			)
			return inline.find((r) => !r.ok) ?? { ok: true }
		},
	}
}
