import type { Payload, PayloadRequest, SanitizedConfig } from 'payload'

import { readSharedOptions } from './core/options.js'
import type { Tagger } from './core/tags.js'
import { createTagger } from './core/tags.js'
import { getRuntime } from './plugin/index.js'
import type { RequestCacheContext } from './plugin/runtime.js'

export { payloadCache, PLUGIN_SLUG } from './plugin/index.js'
export { waitForInvalidations, JOB_TASK_SLUG } from './plugin/dispatcher.js'

export type {
	CollectionCacheOptions,
	GlobalCacheOptions,
	HttpCacheOptions,
	LocalApiCacheOptions,
	PayloadCacheOptions,
	ReadCacheOptions,
} from './core/options.js'
export type {
	ChangeEvent,
	ChangeKind,
	InvalidationBatch,
	InvalidationProfile,
	InvalidationReport,
	Logger,
	Transport,
	TransportContext,
	TransportResult,
} from './core/types.js'

export { createTagger, MAX_TAG_LENGTH, MAX_TAGS_PER_ENTRY } from './core/tags.js'
export type { TagOptions, Tagger } from './core/tags.js'
export { computeReadTags, preReadTags, queryTags } from './core/read-tags.js'
export type { ReadOperation, ReadTagContext, ReadTagResult } from './core/read-tags.js'
export { computeWriteTags } from './core/write-tags.js'
export type { WriteInput, WriteTagContext, WriteTagsResult } from './core/write-tags.js'
export { getSchemaIndex } from './core/schema.js'
export type { SchemaIndex } from './core/schema.js'

export { nextTransport } from './transports/next.js'
export { webhookTransport, signWebhook, verifyWebhook } from './transports/webhook.js'
export type { WebhookTransportOptions } from './transports/webhook.js'
export { combineTransports } from './transports/combine.js'

export type { RequestCacheContext } from './plugin/runtime.js'
export { memoryVersionStore } from './core/version-store.js'
export type { VersionMapOptions, VersionStore } from './core/version-store.js'

/**
 * @description The tag builders for a Payload instance or config, matching the plugin's prefix and namespace.
 * Use them to tag your own cached functions: `cacheTag(getTags(payload).custom('navigation'))`.
 */
export function getTags(payloadOrConfig: SanitizedConfig | { config: SanitizedConfig }): Tagger {
	const config = 'config' in payloadOrConfig ? payloadOrConfig.config : payloadOrConfig
	const shared = readSharedOptions(config)
	return createTagger({ namespace: shared.namespace, prefix: shared.prefix })
}

export type PurgeScope =
	| { all: true }
	| { collection: string; id?: number | string }
	| { global: string }
	| { tags: string[] }

/**
 * @description Invalidate by scope from your own code (scripts, Server Actions, endpoints).
 * `hard: true` expires immediately instead of serving stale once.
 */
export async function purgeCache(
	payload: Payload,
	scope: PurgeScope,
	options: { hard?: boolean; req?: PayloadRequest } = {},
): Promise<string[]> {
	const runtime = getRuntime(payload)
	if (!runtime) {
		throw new Error(
			'[payload-cache] the payloadCache() plugin is not installed on this Payload config',
		)
	}
	return runtime.purge(payload, options.req, scope, options.hard ?? false)
}

declare module 'payload' {
	interface RequestContext {
		/**
		 * @description Payload-cache per-request controls:
		 *
		 * - `false` or `{ skip: true }`: do not invalidate anything for writes made with this context.
		 * - `{ immediate: true }`: expire everything this write affects immediately; inside a Server
		 *   Action, also refresh the client router (`updateTag`).
		 */
		payloadCache?: RequestCacheContext
	}
}
