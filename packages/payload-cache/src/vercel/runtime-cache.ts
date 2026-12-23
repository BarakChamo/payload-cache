import { getCache } from '@vercel/functions'

import { DEFAULT_RACE_WINDOW_MS } from '../core/race.js'
import type { Transport } from '../core/types.js'
import type { CacheStore } from '../next/reader.js'
import { track } from '../plugin/dispatcher.js'

// A separate entry point (`payload-cache/vercel/runtime-cache`) because it needs the optional
// peer `@vercel/functions`: bundlers resolve imports at build time, so keeping these in
// `payload-cache/vercel` would break builds of apps that only use `vercelTransport`.

export interface VercelRuntimeStoreOptions {
	/**
	 * @description Entry lifetime in seconds. Entries also expire by tag, and never outlive
	 * `read.maxAge`.
	 *
	 * @default 86400 (1 day)
	 */
	ttl?: number
	/** @description Cache namespace passed to `getCache`. @default 'payload-cache' */
	namespace?: string
}

const DEFAULT_NAMESPACE = 'payload-cache'

/**
 * @description The transport's name, which a store names in `expiredBy`: the namespace is part of
 * it, so a store and a transport on different namespaces are detected as a mismatch.
 */
const expiryName = (namespace = DEFAULT_NAMESPACE) =>
	namespace === DEFAULT_NAMESPACE ? 'vercel-runtime-cache' : `vercel-runtime-cache:${namespace}`

/**
 * @description A `CacheStore` backed by Vercel Runtime Cache (`getCache()` from `@vercel/functions`), for
 * `createCache({ store })`. Entries are regional, keep their tags, and survive deployments.
 * Off Vercel, `getCache()` falls back to an in-memory cache.
 */
export function vercelRuntimeStore(options: VercelRuntimeStoreOptions = {}): CacheStore {
	let cache: ReturnType<typeof getCache> | undefined
	const get = async () =>
		(cache ??= getCache({ namespace: options.namespace ?? DEFAULT_NAMESPACE }))
	return {
		expiredBy: expiryName(options.namespace),
		async get(key) {
			const store = await get()
			const value = await store.get(key)
			return value ?? undefined
		},
		name: 'vercel-runtime-cache',
		async set(key, value, { tags, ttl }) {
			const store = await get()
			const own = options.ttl ?? 86_400
			await store.set(key, value, {
				name: '',
				tags,
				ttl: ttl === undefined ? own : Math.min(ttl, own),
			})
		},
	}
}

export interface VercelRuntimeCacheTransportOptions {
	/** @description Cache namespace passed to `getCache`. @default 'payload-cache' */
	namespace?: string
	/**
	 * @description Expire the tags once more this long after the first time, so an entry stored by a read
	 * that started before the write (an ETag or read result computed from the old content) is
	 * expired too. Must exceed your slowest read. `0` disables. @default 2000.
	 */
	raceWindowMs?: number
}

/**
 * @description A transport that expires tags in Vercel Runtime Cache with `getCache().expireTag()`, for
 * entries written by `vercelRuntimeStore`. Combine it with the Next.js transport:
 * `transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport())`.
 * Only works inside a Vercel Function invocation. Named `vercel-runtime-cache`, or
 * `vercel-runtime-cache:<namespace>` with a namespace other than the default.
 */
export function vercelRuntimeCacheTransport(
	options: VercelRuntimeCacheTransportOptions = {},
): Transport {
	const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS
	return {
		name: expiryName(options.namespace),
		async send(batch, ctx) {
			const tags = [...new Set([...batch.soft, ...batch.hard])]
			if (tags.length === 0) {
				return { ok: true }
			}
			const expire = async () =>
				getCache({ namespace: options.namespace ?? DEFAULT_NAMESPACE }).expireTag(tags)
			try {
				await expire()
			} catch (error) {
				return { error, ok: false, reason: 'error' }
			}
			if (raceWindowMs > 0) {
				// @lat: [[transports#Renders in flight]]
				// In the background, kept alive with waitUntil on Vercel and awaited by waitForInvalidations().
				void track(
					new Promise((resolve) => {
						setTimeout(resolve, raceWindowMs)
					})
						.then(expire)
						.catch((error: unknown) => {
							ctx.log.warn(`repeat Runtime Cache expiry failed: ${String(error)}`)
						}),
				)
			}
			return { ok: true }
		},
	}
}

export { vercelRuntimeVersionStore } from './version-store.js'
export type { VercelRuntimeVersionStoreOptions } from './version-store.js'
