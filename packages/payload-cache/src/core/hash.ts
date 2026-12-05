import { isRecord } from './guards.js'

/**
 * @description Small, dependency-free, deterministic hashing used to keep tags short and
 * free of characters that cache platforms reject (commas, whitespace, non-ASCII).
 *
 * Two independent 32-bit FNV-1a passes give a 64-bit digest, rendered in base36
 * (at most 13 + 13 characters). Collisions only cause extra invalidation, never
 * missed invalidation, so cryptographic strength is not needed.
 */
export function hash(input: string): string {
	let h1 = 0x81_1c_9d_c5
	let h2 = 0x01_00_01_93 ^ 0x5b_d1_e9_95
	for (let i = 0; i < input.length; i += 1) {
		// UTF-16 code units, not code points: `codePointAt` would change every existing tag.
		// oxlint-disable-next-line unicorn/prefer-code-point -- see above
		const c = input.charCodeAt(i)
		h1 ^= c
		h1 = Math.imul(h1, 0x01_00_01_93)
		h2 ^= c
		h2 = Math.imul(h2, 0x01_00_01_93) ^ (h2 >>> 13)
	}
	return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)
}

/** @description JSON.stringify with sorted object keys, so equal values hash equally. */
export function stableStringify(value: unknown): string {
	if (value === undefined) {
		return 'undefined'
	}
	// JSON.stringify returns undefined for these two.
	if (typeof value === 'function' || typeof value === 'symbol') {
		return 'null'
	}
	if (!isRecord(value)) {
		return JSON.stringify(value)
	}
	if (value instanceof Date) {
		return JSON.stringify(value.toISOString())
	}
	if (Array.isArray(value)) {
		return `[${value.map((item: unknown) => stableStringify(item)).join(',')}]`
	}
	const keys = Object.keys(value).toSorted()
	return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}
