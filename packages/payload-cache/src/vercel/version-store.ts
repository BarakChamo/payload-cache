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
 *
 * Runtime Cache has no atomic read-modify-write, so two concurrent increments of the same tag
 * can race (last write wins). This is acceptable: the worst case is a version that advances by 1
 * instead of 2, which only delays one client's stale detection by one write cycle.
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
			// Read all current values in parallel
			const reads = await Promise.all(
				tags.map(async (tag) => {
					const val = ((await store.get(tagKey(tag))) as number | undefined) ?? 0
					return [tag, val] as const
				}),
			)
			// Write all incremented values in parallel
			const result = new Map<string, number>()
			const writes: Promise<void>[] = []
			for (const [tag, current] of reads) {
				const next = current + 1
				result.set(tag, next)
				writes.push(store.set(tagKey(tag), next, { name: '', tags: [], ttl }))
			}
			// Update manifest: read, merge, write (best-effort; concurrent adds may race)
			writes.push(
				(async () => {
					const manifest: string[] =
						((await store.get(MANIFEST_KEY)) as string[] | undefined) ?? []
					const manifestSet = new Set(manifest)
					let changed = false
					for (const tag of tags) {
						if (!manifestSet.has(tag)) {
							manifestSet.add(tag)
							changed = true
						}
					}
					if (changed) {
						await store.set(MANIFEST_KEY, [...manifestSet], { name: '', tags: [], ttl })
					}
				})(),
			)
			await Promise.all(writes)
			return result
		},
		async get(tags) {
			const store = await getStore()
			const entries = await Promise.all(
				tags.map(async (tag) => {
					const val = ((await store.get(tagKey(tag))) as number | undefined) ?? 0
					return [tag, val] as const
				}),
			)
			return new Map(entries)
		},
		async getAll() {
			const store = await getStore()
			const manifest: string[] =
				((await store.get(MANIFEST_KEY)) as string[] | undefined) ?? []
			const entries = await Promise.all(
				manifest.map(async (tag) => {
					const val = ((await store.get(tagKey(tag))) as number | undefined) ?? 0
					return [tag, val] as const
				}),
			)
			const result = new Map<string, number>()
			for (const [tag, val] of entries) {
				if (val > 0) {
					result.set(tag, val)
				}
			}
			return result
		},
	}
}
