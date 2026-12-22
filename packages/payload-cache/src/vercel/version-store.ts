import { getCache } from '@vercel/functions'

import type { VersionStore } from '../core/version-store.js'

export interface VercelRuntimeVersionStoreOptions {
	/** @description Cache namespace passed to `getCache`. @default 'payload-cache-versions' */
	namespace?: string
	/** @description Entry lifetime in seconds. @default 86400 (1 day) */
	ttl?: number
}

const DEFAULT_NAMESPACE = 'payload-cache-versions'
const MANIFEST_KEY = '__version_manifest__'

/**
 * @description A `VersionStore` backed by Vercel Runtime Cache. Regional, survives cold starts and
 * deploys. Each tag version is stored as its own entry for fast atomic increments; the manifest
 * key tracks which tags exist for `getAll()`.
 */
export function vercelRuntimeVersionStore(
	options: VercelRuntimeVersionStoreOptions = {},
): VersionStore {
	const ns = options.namespace ?? DEFAULT_NAMESPACE
	const ttl = options.ttl ?? 86_400
	let cache: ReturnType<typeof getCache> | undefined
	const getStore = async () => (cache ??= getCache({ namespace: ns }))

	const tagKey = (tag: string) => `v:${tag}`

	return {
		async increment(tags) {
			const store = await getStore()
			const result = new Map<string, number>()
			// Read current manifest to track known tags
			const manifest: string[] =
				((await store.get(MANIFEST_KEY)) as string[] | undefined) ?? []
			const manifestSet = new Set(manifest)
			for (const tag of tags) {
				const key = tagKey(tag)
				const current = ((await store.get(key)) as number | undefined) ?? 0
				const next = current + 1
				await store.set(key, next, { name: '', tags: [], ttl })
				result.set(tag, next)
				manifestSet.add(tag)
			}
			await store.set(MANIFEST_KEY, [...manifestSet], { name: '', tags: [], ttl })
			return result
		},
		async get(tags) {
			const store = await getStore()
			const result = new Map<string, number>()
			for (const tag of tags) {
				const val = ((await store.get(tagKey(tag))) as number | undefined) ?? 0
				result.set(tag, val)
			}
			return result
		},
		async getAll() {
			const store = await getStore()
			const manifest: string[] =
				((await store.get(MANIFEST_KEY)) as string[] | undefined) ?? []
			const result = new Map<string, number>()
			for (const tag of manifest) {
				const val = ((await store.get(tagKey(tag))) as number | undefined) ?? 0
				if (val > 0) {
					result.set(tag, val)
				}
			}
			return result
		},
	}
}
