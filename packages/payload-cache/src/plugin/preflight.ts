/**
 * @description Start-up checks: log what the plugin tracks and warn about options that do not
 * match the Payload config.
 */
import type { Payload } from 'payload'

import { readEnv } from '../core/env.js'
import type { PayloadCacheOptions } from '../core/options.js'
import { getSchemaIndex } from '../core/schema.js'
import { MAX_TAGS_PER_READ } from '../core/tags.js'
import type { CacheRuntime } from './runtime.js'

/**
 * @description The largest effective `read.tagBudget`: the per-read tag cap minus room for query
 * tags.
 */
const MAX_TAG_BUDGET = MAX_TAGS_PER_READ - 16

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
