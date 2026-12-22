/**
 * @description A version store tracks monotonic counters per cache tag, so clients can check
 * which of their cached entries are stale without refetching the content.
 */
export interface VersionStore {
	/** @description Increment the version for each tag. Returns the new versions. */
	increment(tags: string[]): Promise<Map<string, number>>
	/** @description Return current versions for the requested tags. Missing tags are version 0. */
	get(tags: string[]): Promise<Map<string, number>>
	/** @description Return the full version map (for cold-start clients). */
	getAll(): Promise<Map<string, number>>
}

/** @description In-memory version store. Fast, but dies with the process. */
export function memoryVersionStore(): VersionStore {
	const versions = new Map<string, number>()
	return {
		async increment(tags) {
			const result = new Map<string, number>()
			for (const tag of tags) {
				const next = (versions.get(tag) ?? 0) + 1
				versions.set(tag, next)
				result.set(tag, next)
			}
			return result
		},
		async get(tags) {
			const result = new Map<string, number>()
			for (const tag of tags) {
				result.set(tag, versions.get(tag) ?? 0)
			}
			return result
		},
		async getAll() {
			return new Map(versions)
		},
	}
}
