/**
 * @description Small runtime guards for values whose shape Payload or Next.js does not type for
 * the plugin: request bodies, job input, internal Next.js modules and globals.
 */

/** @description Whether `value` is a non-null object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/**
 * @description `value?.[key]` for a value of unknown type: undefined unless `value` is an object
 * or a function.
 */
export function field(value: unknown, key: PropertyKey): unknown {
	if (isRecord(value) || typeof value === 'function') {
		const result: unknown = Reflect.get(value, key)
		return result
	}
	return undefined
}

/** @description Whether `value[key]` is a function, so `value[key](...)` may be called. */
export function hasMethod<K extends PropertyKey>(
	value: unknown,
	key: K,
): value is Record<K, (...args: unknown[]) => unknown> {
	return typeof field(value, key) === 'function'
}
