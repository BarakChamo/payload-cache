import { getCache } from '@vercel/functions'

import { isPlainObject } from '../core/guards.js'
import type { VersionStore } from '../core/version-store.js'
import { nextVersion } from '../core/version-store.js'

export interface VercelRuntimeVersionStoreOptions {
	/** @description Cache namespace passed to `getCache`. @default 'payload-cache-versions' */
	namespace?: string
	/**
	 * @description Seconds a tag's version is kept after its last write. Set it longer than clients
	 * keep data: a client that cached a tag at version 0 can't see a write whose version has expired.
	 *
	 * @default 86400 (1 day)
	 */
	ttl?: number
}

const DEFAULT_NAMESPACE = 'payload-cache-versions'
const MANIFEST_KEY = '__version_manifest__'

const tagKey = (tag: string) => `v:${tag}`

/** @description A stored version; anything else in the cache counts as missing (0). */
const toVersion = (value: unknown): number => (typeof value === 'number' ? value : 0)

/**
 * @description A `VersionStore` backed by Vercel Runtime Cache. Regional, survives cold starts and
 * deploys. Each tag version is its own entry; the manifest entry lists the tags for `getAll()`,
 * with the version each was last given.
 *
 * Runtime Cache has no atomic read-modify-write, so of two concurrent increments of one tag the
 * last write wins. Versions are write times, so clients still see a version they don't have.
 * Concurrent first writes of two tags can drop one from the manifest until its next write.
 */
export function vercelRuntimeVersionStore(
	options: VercelRuntimeVersionStoreOptions = {},
): VersionStore {
	const ttl = options.ttl ?? 86_400
	let cache: ReturnType<typeof getCache> | undefined
	const getStore = () => (cache ??= getCache({ namespace: options.namespace ?? DEFAULT_NAMESPACE }))

	const read = async (tags: string[]): Promise<Map<string, number>> => {
		const store = getStore()
		return new Map(
			await Promise.all(
				tags.map(async (tag) => [tag, toVersion(await store.get(tagKey(tag)))] as const),
			),
		)
	}
	const write = async (key: string, value: unknown) =>
		getStore().set(key, value, { name: '', tags: [], ttl })
	const readManifest = async (): Promise<Record<string, unknown>> => {
		const manifest: unknown = await getStore().get(MANIFEST_KEY)
		return isPlainObject(manifest) ? manifest : {}
	}

	return {
		get: read,
		async getAll() {
			const versions = await read(Object.keys(await readManifest()))
			return new Map([...versions].filter(([, version]) => version > 0))
		},
		async increment(tags) {
			const [current, manifest] = await Promise.all([read(tags), readManifest()])
			const next = new Map([...current].map(([tag, version]) => [tag, nextVersion(version)]))
			// Rewritten every time, so it never expires before the tags it lists; expired tags drop out.
			const oldest = Date.now() - ttl * 1000
			const kept = Object.entries(manifest).filter(([, version]) => toVersion(version) > oldest)
			await Promise.all([
				...[...next].map(async ([tag, version]) => write(tagKey(tag), version)),
				write(MANIFEST_KEY, Object.fromEntries([...kept, ...next])),
			])
			return next
		},
	}
}
