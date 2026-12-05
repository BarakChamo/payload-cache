import type { Config, PayloadRequest, Plugin, SanitizedConfig } from 'payload'

import type { ResolvedReadOptions } from '../../src/core/options.js'
import { field, hasMethod } from '../../src/plugin/guards.js'

/** @description Unwrap a value a test relies on being present; fails the test with a clear message. */
export function must<T>(value: null | T | undefined, what = 'value'): T {
	if (value === null || value === undefined) {
		throw new Error(`expected ${what} to be present`)
	}
	return value
}

/**
 * @description Run a plugin over a partial config fixture and return the (synchronous) result. This
 * is the single place a partial fixture is treated as a full Payload `Config`.
 */
export function applyPlugin(plugin: Plugin, incoming: object): Config {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fixtures give only the fields the plugin reads
	const result = plugin(incoming as Config)
	if (result instanceof Promise) {
		throw new TypeError('payloadCache() is expected to run synchronously')
	}
	return result
}

export type ReadOptionsLookup = (
	kind: 'collection' | 'global',
	slug: string,
) => null | ResolvedReadOptions

/** @description The `readOptions` lookup the plugin stores in `config.custom.payloadCache`. */
export function readOptionsOf(config: Config): ReadOptionsLookup {
	const shared = field(config.custom, 'payloadCache')
	if (!hasMethod(shared, 'readOptions')) {
		throw new Error('config.custom.payloadCache.readOptions is missing')
	}
	return (kind, slug) => {
		const resolved = shared.readOptions(kind, slug)
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin stores exactly this shape
		return resolved as null | ResolvedReadOptions
	}
}

/**
 * @description A request stand-in carrying only the fields a test sets. The one place a partial
 * request is treated as a full `PayloadRequest`.
 */
export function fakeReq(partial: Partial<PayloadRequest>): PayloadRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tests set only the request fields the code under test reads
	return partial as PayloadRequest
}

/**
 * @description Treat a config the plugin returned as the sanitized config Payload would build from it,
 * for APIs typed to take `SanitizedConfig`.
 */
export function asSanitized(config: Config): SanitizedConfig {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the code under test reads only `custom` and the slug lists
	return config as unknown as SanitizedConfig
}
