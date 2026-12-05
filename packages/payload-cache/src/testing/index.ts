/**
 * @description Helpers for testing apps that use payload-cache: record invalidations instead of sending
 * them, and check that a cached read would be invalidated by a write.
 */
export { memoryTransport } from '../transports/memory.js'
export type { MemoryTransport } from '../transports/memory.js'
export { waitForInvalidations } from '../plugin/dispatcher.js'

/** @description True when at least one of `readTags` is invalidated by `written` (soft or hard). */
export function isInvalidatedBy(readTags: Iterable<string>, written: Iterable<string>): boolean {
	const set = new Set(written)
	for (const t of readTags) {
		if (set.has(t)) {
			return true
		}
	}
	return false
}
