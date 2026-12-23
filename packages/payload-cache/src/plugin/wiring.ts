/**
 * @description How `payloadCache()` wires itself into a Payload config: hooks on every collection
 * and global, the invalidation job task and the admin dashboard panel.
 */
import type { CollectionConfig, Config, GlobalConfig, PayloadRequest, TaskConfig } from 'payload'

import { field, isRecord } from '../core/guards.js'
import type { PayloadCacheOptions } from '../core/options.js'
import type { InvalidationBatch } from '../core/types.js'
import { incrementVersions, resolveVersionMap } from '../core/version-filter.js'
import { nextTransport } from '../transports/next.js'
import { JOB_TASK_SLUG } from './dispatcher.js'
import type { ReadCaching } from './reads.js'
import type { CacheRuntime } from './runtime.js'

function append<T>(list: T[] | undefined, item: T): T[] {
	return [...(list ?? []), item]
}

function prepend<T>(list: T[] | undefined, item: T): T[] {
	return [item, ...(list ?? [])]
}

/** @description `collection` with the plugin's write (and, when enabled, read) hooks added. */
export function withCollectionHooks(
	collection: CollectionConfig,
	runtime: CacheRuntime,
	reads: ReadCaching,
): CollectionConfig {
	const { hooks } = collection
	return {
		...collection,
		hooks: {
			...hooks,
			afterChange: append(hooks?.afterChange, runtime.collectionAfterChange),
			afterDelete: append(hooks?.afterDelete, runtime.collectionAfterDelete),
			afterOperation: reads.active
				? append(
						append(hooks?.afterOperation, runtime.afterOperation),
						reads.collectionAfterOperation,
					)
				: append(hooks?.afterOperation, runtime.afterOperation),
			// Run before other hooks so the snapshot reflects the stored document.
			beforeChange: prepend(hooks?.beforeChange, runtime.collectionBeforeChange),
			beforeDelete: prepend(hooks?.beforeDelete, runtime.collectionBeforeDelete),
			beforeOperation: reads.active
				? append(
						prepend(hooks?.beforeOperation, runtime.beforeOperation),
						reads.collectionBeforeOperation,
					)
				: prepend(hooks?.beforeOperation, runtime.beforeOperation),
		},
	}
}

/** @description `global` with the plugin's write (and, when enabled, read) hooks added. */
export function withGlobalHooks(
	global: GlobalConfig,
	runtime: CacheRuntime,
	reads: ReadCaching,
): GlobalConfig {
	const { hooks } = global
	return {
		...global,
		hooks: {
			...hooks,
			afterChange: append(hooks?.afterChange, runtime.globalAfterChange),
			beforeChange: prepend(hooks?.beforeChange, runtime.globalBeforeChange),
			...(reads.active
				? {
						afterRead: append(hooks?.afterRead, reads.globalAfterRead),
						beforeOperation: append(hooks?.beforeOperation, reads.globalBeforeOperation),
					}
				: {}),
		},
	}
}

/** @description Whether a job's input holds an invalidation batch, as `queueJob` stores it. */
function isInvalidationBatch(value: unknown): value is InvalidationBatch {
	return isRecord(value) && Array.isArray(value['soft']) && Array.isArray(value['hard'])
}

/** @description The job task that sends an invalidation batch queued by the `'job'` fallback. */
export function invalidationTask(runtime: CacheRuntime, options: PayloadCacheOptions): TaskConfig {
	return {
		handler: async ({ input, req }: { input?: unknown; req: PayloadRequest }) => {
			const batch = field(input, 'batch')
			if (!isInvalidationBatch(batch)) {
				throw new TypeError('[payload-cache] the job input holds no invalidation batch')
			}
			const transport = options.transport ?? nextTransport()
			const result = await transport.send(batch, {
				log: runtime.log(req.payload),
				payload: req.payload,
				profiles: {
					hard: options.profiles?.hard ?? { expire: 0 },
					soft: options.profiles?.soft ?? 'max',
				},
				req,
			})
			if (!result.ok) {
				throw new Error(
					`[payload-cache] ${transport.name} could not invalidate (${result.reason}). ` +
						`Run jobs through the /api/payload-jobs/run endpoint (e.g. Vercel Cron) so they execute inside a request.`,
				)
			}
			await incrementVersions(
				resolveVersionMap(options.versionMap, runtime.tagger.base),
				batch,
				runtime.log(req.payload),
			)
			return { output: {} }
		},
		inputSchema: [{ name: 'batch', required: true, type: 'json' }],
		label: 'Invalidate cache tags',
		retries: 5,
		slug: JOB_TASK_SLUG,
	}
}

/** @description The admin config with the cache panel added above the dashboard. */
export function withCachePanel(incoming: Config): Config['admin'] {
	const admin = incoming.admin ?? {}
	const components = admin.components ?? {}
	return {
		...admin,
		components: {
			...components,
			beforeDashboard: append(components.beforeDashboard, {
				clientProps: { apiRoute: incoming.routes?.api ?? '/api' },
				path: 'payload-cache/client#CachePanel',
			}),
		},
	}
}
