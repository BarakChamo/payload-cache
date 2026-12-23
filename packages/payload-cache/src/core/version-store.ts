/**
 * @description A version store tracks one ever-increasing version per cache tag, so clients can check
 * which of their cached entries are stale without refetching the content.
 *
 * A store that can lose its data (a restart, an expiry) must not hand out an old version again
 * afterwards: a client still holding it would look fresh. The built-in stores use `nextVersion`.
 */
export interface VersionStore {
	/** @description Raise the version of each tag. Returns the new versions. */
	increment: (tags: string[]) => Promise<Map<string, number>>
	/** @description Return current versions for the requested tags. Missing tags are version 0. */
	get: (tags: string[]) => Promise<Map<string, number>>
	/** @description Return the full version map (for cold-start clients). */
	getAll: () => Promise<Map<string, number>>
}

/** @description The plugin's `versionMap` option. */
export interface VersionMapOptions {
	/** @description Only these collections get version-tracked. */
	collections?: string[]
	/** @description Only these globals get version-tracked. */
	globals?: string[]
	/** @description Storage backend for the versions. */
	store: VersionStore
}

/**
 * @description The version after `current`: the time of the write in milliseconds, or `current + 1`
 * when the clock has not moved past it. Being time-based, versions keep rising across a store
 * reset.
 */
export const nextVersion = (current: number): number => Math.max(current + 1, Date.now())

/** @description In-memory version store. Fast, but dies with the process. */
export function memoryVersionStore(): VersionStore {
	const versions = new Map<string, number>()
	return {
		async get(tags) {
			return new Map(tags.map((tag) => [tag, versions.get(tag) ?? 0]))
		},
		async getAll() {
			return new Map(versions)
		},
		async increment(tags) {
			const result = new Map<string, number>()
			for (const tag of tags) {
				const next = nextVersion(versions.get(tag) ?? 0)
				versions.set(tag, next)
				result.set(tag, next)
			}
			return result
		},
	}
}
