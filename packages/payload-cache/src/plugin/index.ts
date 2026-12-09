import type { Config, Payload, Plugin } from 'payload'

import { envFlag } from '../core/env.js'
import { field } from '../core/guards.js'
import type { PayloadCacheOptions, ResolvedSharedOptions } from '../core/options.js'
import { resolveMaxAge, SHARED_OPTIONS_KEY, usesSignedInReads } from '../core/options.js'
import { coarseTags } from '../core/read-tags.js'
import { purgeEndpoint, statusEndpoint } from './endpoints.js'
import { preflight } from './preflight.js'
import { ReadCaching } from './reads.js'
import { CacheRuntime } from './runtime.js'
import { invalidationTask, withCachePanel, withCollectionHooks, withGlobalHooks } from './wiring.js'

export const PLUGIN_SLUG = 'payload-cache'

/**
 * @description Whether `value` holds the runtime accessor `payloadCache()` stores in
 * `config.custom`. Not an `instanceof` check: a bundler may load two copies of the package.
 */
function hasRuntime(value: unknown): value is { runtime: () => CacheRuntime } {
	return typeof field(value, 'runtime') === 'function'
}

/** @description Resolve the runtime that `payloadCache()` attached to a (sanitized) config. */
export function getRuntime(configOrPayload: unknown): CacheRuntime | undefined {
	const config = field(configOrPayload, 'config') ?? configOrPayload
	const shared = field(field(config, 'custom'), SHARED_OPTIONS_KEY)
	return hasRuntime(shared) ? shared.runtime() : undefined
}

/**
 * @description Payload plugin: tracks writes to every collection and global, diffs their public state, and
 * invalidates exactly the cache tags whose content changed.
 *
 * ```ts
 * import { payloadCache } from 'payload-cache'
 *
 * export default buildConfig({
 * 	plugins: [payloadCache()],
 * })
 * ```
 */
export function payloadCache(options: PayloadCacheOptions = {}): Plugin {
	const plugin = (incoming: Config): Config => {
		const enabled = options.enabled !== false && !envFlag('PAYLOAD_CACHE_DISABLED')
		const runtime = new CacheRuntime(options)
		const reads = new ReadCaching(runtime, options)

		const shared: ResolvedSharedOptions & {
			coarseTags: (config: object, tags: ReadonlySet<string>) => string[]
			tracked: (collection: string) => boolean
			readOptions: ReadCaching['readOptions']
			runtime: () => CacheRuntime
		} = {
			coarseTags: (_config, tags) => coarseTags(tags),
			debug: options.debug ?? envFlag('PAYLOAD_CACHE_DEBUG'),
			enabled,
			localeTags: options.localeTags ?? Boolean(incoming.localization),
			maxAge: resolveMaxAge(options.read?.maxAge),
			namespace: options.namespace,
			prefix: options.prefix ?? 'pc',
			readOptions: (kind, slug) => reads.readOptions(kind, slug),
			runtime: () => runtime,
			tagBudget: options.read?.tagBudget ?? 32,
			tracked: (collection) => runtime.collectionOptions(collection) !== null,
			signedInReads: usesSignedInReads(options),
		}

		const config: Config = {
			...incoming,
			custom: { ...incoming.custom, [SHARED_OPTIONS_KEY]: shared },
		}
		if (!enabled) {
			return config
		}

		config.collections = (incoming.collections ?? []).map((collection) =>
			withCollectionHooks(collection, runtime, reads),
		)
		config.globals = (incoming.globals ?? []).map((global) =>
			withGlobalHooks(global, runtime, reads),
		)
		config.endpoints = [
			...(incoming.endpoints ?? []),
			purgeEndpoint(runtime, options),
			statusEndpoint(runtime, reads, shared, options),
		]

		if (options.fallback === 'job') {
			const jobs = incoming.jobs ?? {}
			config.jobs = { ...jobs, tasks: [...(jobs.tasks ?? []), invalidationTask(runtime, options)] }
		}

		if (options.admin?.panel !== false) {
			config.admin = withCachePanel(incoming)
		}

		const previousOnInit = incoming.onInit
		config.onInit = async (payload: Payload) => {
			if (previousOnInit) {
				await previousOnInit(payload)
			}
			if (reads.localApiActive) {
				reads.patchLocalApi(payload)
			}
			preflight(payload, runtime, options)
		}

		return config
	}

	return Object.assign(plugin, { order: 1000, slug: PLUGIN_SLUG })
}
