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
