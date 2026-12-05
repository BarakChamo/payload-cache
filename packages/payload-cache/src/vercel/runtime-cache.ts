import { getCache } from '@vercel/functions'

import type { Transport } from '../core/types.js'
import type { CacheStore } from '../next/reader.js'

// A separate entry point (`payload-cache/vercel/runtime-cache`) because it needs the optional
// Peer `@vercel/functions`: bundlers resolve imports at build time, so keeping these in
// `payload-cache/vercel` would break builds of apps that only use `vercelTransport`.

export interface VercelRuntimeStoreOptions {
	/** @description Entry lifetime in seconds. Entries also expire by tag. @default 86400 (1 day) */
	ttl?: number
	/** @description Cache namespace passed to `getCache`. @default 'payload-cache' */
	namespace?: string
}

/**
 * @description A `CacheStore` backed by Vercel Runtime Cache (`getCache()` from `@vercel/functions`), for
 * `createCache({ store })`. Entries are regional, keep their tags, and survive deployments.
 * Off Vercel, `getCache()` falls back to an in-memory cache.
 */
export function vercelRuntimeStore(options: VercelRuntimeStoreOptions = {}): CacheStore {
	let cache: ReturnType<typeof getCache> | undefined
	const get = async () => (cache ??= getCache({ namespace: options.namespace ?? 'payload-cache' }))
	return {
		async get(key) {
			const store = await get()
			const value = await store.get(key)
			return value ?? undefined
		},
		name: 'vercel-runtime-cache',
		async set(key, value, { tags }) {
			const store = await get()
			await store.set(key, value, { name: '', tags, ttl: options.ttl ?? 86_400 })
		},
	}
}

/**
 * @description A transport that expires tags in Vercel Runtime Cache with `getCache().expireTag()`, for
 * entries written by `vercelRuntimeStore`. Combine it with the Next.js transport:
 * `transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport())`.
 * Only works inside a Vercel Function invocation.
 */
export function vercelRuntimeCacheTransport(options: { namespace?: string } = {}): Transport {
	return {
		name: 'vercel-runtime-cache',
		async send(batch) {
			try {
				const cache = getCache({ namespace: options.namespace ?? 'payload-cache' })
				const tags = [...new Set([...batch.soft, ...batch.hard])]
				if (tags.length > 0) {
					await cache.expireTag(tags)
				}
				return { ok: true }
			} catch (error) {
				return { error, ok: false, reason: 'error' }
			}
		},
	}
}
