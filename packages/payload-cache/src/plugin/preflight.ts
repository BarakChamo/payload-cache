/**
 * @description Start-up checks: log what the plugin tracks and warn about options that do not
 * match the Payload config.
 */
import type { Payload } from 'payload'

import { readEnv } from '../core/env.js'
import type { PayloadCacheOptions } from '../core/options.js'
import { getSchemaIndex } from '../core/schema.js'
import { MAX_TAGS_PER_READ } from '../core/tags.js'
import type { Logger } from '../core/types.js'
import type { CacheRuntime } from './runtime.js'

/**
 * @description The largest effective `read.tagBudget`: the per-read tag cap minus room for query
 * tags.
 */
const MAX_TAG_BUDGET = MAX_TAGS_PER_READ - 16

/** @description A transport that cannot send (a missing option) is an error at startup. */
function reportTransportProblems(log: Pick<Logger, 'error'>, options: PayloadCacheOptions) {
	const fallback = typeof options.fallback === 'object' ? options.fallback : undefined
	for (const transport of [options.transport, fallback]) {
		if (transport?.problem !== undefined) {
			log.error(`${transport.problem}. Writes will not reach it until this is fixed.`)
		}
	}
}

/** @description The config fields the hook check reads. */
interface Hooked {
	slug: string
	hooks?: { afterChange?: unknown[] }
}

/**
 * @description A collection or global added to the config after the plugin ran (by a plugin that runs later)
 * is read and tagged like any other, but has none of the plugin's write hooks: its writes
 * expire nothing. Say so at startup.
 */
function warnMissingHooks(
	payload: Payload,
	runtime: CacheRuntime,
	log: Pick<Logger, 'warn'>,
	tracked: string[],
): void {
	const collections: Hooked[] = payload.config.collections.filter((c) => tracked.includes(c.slug))
	const globals: Hooked[] = payload.config.globals.filter((g) => runtime.globalOptions(g.slug))
	const missing = [
		...collections.filter(
			(c) => c.hooks?.afterChange?.includes(runtime.collectionAfterChange) !== true,
		),
		...globals.filter((g) => g.hooks?.afterChange?.includes(runtime.globalAfterChange) !== true),
	].map((e) => e.slug)
	if (missing.length > 0) {
		log.warn(
			`${missing.join(', ')} ${missing.length === 1 ? 'was' : 'were'} added to the config after payloadCache() ran, so writes there expire nothing. ` +
				`Put the plugin that adds ${missing.length === 1 ? 'it' : 'them'} before payloadCache(), or stop tracking with \`collections: { '${missing[0]}': false }\`.`,
		)
	}
}

export function preflight(payload: Payload, runtime: CacheRuntime, options: PayloadCacheOptions) {
	const log = runtime.log(payload)
	try {
		const index = getSchemaIndex(payload.config)
		const tracked = [...index.collections.keys()].filter((s) => runtime.collectionOptions(s))
		log.debug(`tracking ${tracked.length} collections and ${index.globals.size} globals`, {
			collections: tracked,
			globals: [...index.globals.keys()],
			transport: (options.transport ?? { name: 'next' }).name,
		})
		reportTransportProblems(log, options)
		for (const slug of Object.keys(options.collections ?? {})) {
			if (!index.collections.has(slug)) {
				log.warn(`option collections.${slug} does not match any collection`)
			}
		}
		for (const slug of Object.keys(options.globals ?? {})) {
			if (!index.globals.has(slug)) {
				log.warn(`option globals.${slug} does not match any global`)
			}
		}
		warnMissingHooks(payload, runtime, log, tracked)
		const budget = options.read?.tagBudget
		if (budget !== undefined && budget > MAX_TAG_BUDGET) {
			log.warn(
				`read.tagBudget is ${budget}, but one read carries at most ${MAX_TAG_BUDGET} document tags (${MAX_TAGS_PER_READ} tags in all); ${MAX_TAG_BUDGET} applies`,
			)
		}
		const vercelEnv = readEnv('VERCEL_ENV')
		const named = options.namespace !== undefined && options.namespace !== ''
		if (vercelEnv !== undefined && vercelEnv !== '' && vercelEnv !== 'development' && !named) {
			// Hobby teams share one Runtime Cache across projects.
			log.debug(
				'running on Vercel without a namespace; set `namespace` if several projects share a Hobby team cache',
			)
		}
	} catch (error) {
		log.warn(`preflight failed: ${String(error)}`)
	}
}
