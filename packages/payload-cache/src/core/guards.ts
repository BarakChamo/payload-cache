/**
 * @description Narrowing helpers for data read structurally: Payload configs (whose shape differs
 * between Payload 3 and 4), stored documents and query arguments.
 */

/** @description Any non-null object, read by key. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** @description A plain record: not an array and not a Date. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return isRecord(value) && !Array.isArray(value) && !(value instanceof Date)
}

/** @description The truthiness of an optional string, spelled out. */
export function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value !== ''
}

/** @description `value` when it is an array, otherwise an empty one. */
export function arrayOf(value: unknown): unknown[] {
	return Array.isArray(value) ? value : []
}

/** @description One property of any object, unknown until narrowed. */
export function prop(obj: object, key: string): unknown {
	return Reflect.get(obj, key)
}

/** @description The documents of a paginated result (`{ docs }`) or a plain list. */
export function docsOf(value: unknown): unknown[] {
	if (isPlainObject(value) && Array.isArray(value.docs)) {
		return value.docs
	}
	return arrayOf(value)
}

/** @description Add `value` to the set at `key`, creating it on first use. */
export function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
	const set = map.get(key)
	if (set) {
		set.add(value)
	} else {
		map.set(key, new Set([value]))
	}
}
