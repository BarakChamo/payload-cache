/**
 * @description Whether the plugin's transport expires a store's entries. A store that declares
 * `expiredBy` but whose transport is not configured would serve stale reads and 304s until each
 * entry's lifetime ends, so it is left unused (answers stay correct, only slower) and a warning
 * says how to fix it.
 */
import { field } from '../core/guards.js'
import { createLogger, warnOnce } from '../core/logger.js'
import { SHARED_OPTIONS_KEY } from '../core/options.js'
import type { Logger } from '../core/types.js'
import type { CacheStore } from './reader-types.js'

/** @description The name of the plugin's transport, or undefined without the plugin. */
function transportName(config: unknown): string | undefined {
	const shared = field(field(config, 'custom'), SHARED_OPTIONS_KEY)
	const runtime = field(shared, 'runtime')
	if (typeof runtime !== 'function') {
		return undefined
	}
	const options = field(Reflect.apply(runtime, shared, []), 'options')
	const name = field(field(options, 'transport'), 'name')
	return typeof name === 'string' ? name : 'next'
}

/**
 * @description Why `store` must not be used with this config, or null when it may: the transport
 * it names in `expiredBy` is missing from the plugin's transport (`combineTransports` joins the
 * names of the transports it combines with `+`).
 */
export function storeProblem(config: unknown, store: CacheStore): null | string {
	const name = transportName(config)
	const wanted = store.expiredBy
	if (wanted === undefined || name === undefined || name.split('+').includes(wanted)) {
		return null
	}
	return (
		`store '${store.name}' is expired only by the '${wanted}' transport, but the plugin's transport is '${name}', ` +
		'so writes would not expire its entries. Fix: add it to payloadCache({ transport }), e.g. ' +
		'transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport()), with the same ' +
		'namespace as vercelRuntimeStore()'
	)
}

/** @description `store` when the plugin's transport expires it; otherwise warn once and none. */
export function usableStore(
	config: unknown,
	store: CacheStore | undefined,
	where: string,
	log: Logger = createLogger(undefined, false),
): CacheStore | undefined {
	const problem = store ? storeProblem(config, store) : null
	if (problem === null) {
		return store
	}
	warnOnce(
		log,
		`store-expiry:${where}:${problem}`,
		`${where}: ${problem}. Until then ${where} does not use the store: answers stay correct, only slower.`,
	)
	return undefined
}
