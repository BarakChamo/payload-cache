import type { SanitizedConfig } from 'payload'

import { readSharedOptions } from '../core/options.js'
import type { Tagger } from '../core/tags.js'
import { createTagger } from '../core/tags.js'
import { createRun } from './reader-run.js'
import {
	asPayload,
	COMMON,
	defaultLoadNextCache,
	defaultLoadNextHeaders,
	localApiResult,
	pick,
	READER_CONTEXT,
} from './reader-support.js'
import type {
	Cache,
	CreateCacheOptions,
	ReaderInternals,
	ReaderPayload,
	UserRef,
} from './reader-types.js'

export type {
	Cache,
	CacheBackend,
	CacheStore,
	CountArgs,
	CreateCacheOptions,
	FindArgs,
	FindByIDArgs,
	FindGlobalArgs,
	ReaderInternals,
	ReadInfo,
	UserRef,
} from './reader-types.js'

/**
 * @description Create the cached Payload reader for your Next.js app. Call it once in a module and import it
 * wherever you read data:
 *
 * ```ts
 * // lib/cms.ts
 * import config from '@payload-config'
 * import { createCache } from 'payload-cache/next'
 * export const cms = createCache({ config })
 *
 * // app/posts/[slug]/page.tsx
 * async function getPost(slug: string) {
 * 	'use cache'
 * 	return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } }, depth: 2 })
 * }
 * ```
 */
/** @description `cms.as()` reads pass the loaded user (null: no such user, read as a visitor). */
const as = (extra: { user?: null | Record<string, unknown> }) =>
	extra.user === undefined ? {} : { user: extra.user }

export function createCache(options: CreateCacheOptions, internals: ReaderInternals = {}): Cache {
	if (!options.config && !options.payload) {
		throw new Error('[payload-cache] createCache needs `config` (your Payload config) or `payload`')
	}
	const loadNextCache = internals.loadNextCache ?? defaultLoadNextCache
	const loadNextHeaders = internals.loadNextHeaders ?? defaultLoadNextHeaders

	const loadPayload = async (): Promise<ReaderPayload> => {
		if (options.payload) {
			return typeof options.payload === 'function' ? options.payload() : options.payload
		}
		const { config } = options
		if (!config) {
			throw new Error(
				'[payload-cache] createCache needs `config` (your Payload config) or `payload`',
			)
		}
		const { getPayload } = await import('payload')
		return getPayload({ config: await config })
	}
	let payloadPromise: Promise<ReaderPayload> | undefined
	const getPayloadInstance = async (): Promise<ReaderPayload> => {
		if (!payloadPromise) {
			payloadPromise = loadPayload()
			payloadPromise.catch(() => {
				payloadPromise = undefined
			})
		}
		return payloadPromise
	}

	const taggers = new WeakMap<object, Tagger>()
	const taggerFor = (config: SanitizedConfig): Tagger => {
		let t = taggers.get(config)
		if (!t) {
			const shared = readSharedOptions(config)
			t = createTagger({ namespace: shared.namespace, prefix: shared.prefix })
			taggers.set(config, t)
		}
		return t
	}

	const isDraft = async (): Promise<boolean> => {
		if (options.draftMode === false) {
			return false
		}
		const mod = await loadNextHeaders()
		if (!mod?.draftMode) {
			return false
		}
		try {
			const mode = await mod.draftMode()
			return mode.isEnabled
		} catch {
			return false
		}
	}

	const deps = { getPayloadInstance, isDraft, loadNextCache, taggerFor }
	const build = (user?: UserRef): Cache => {
		const run = createRun(options, internals, deps, user)
		return {
			as: (next) => build({ collection: next.collection, id: next.id }),
			count: async (args) => {
				const result = await run(
					{ collection: args.collection, kind: 'count', trash: args.trash, where: args.where },
					args,
					async (payload, extra) =>
						payload.count({
							...pick(args, ['collection', 'where', 'locale', 'trash']),
							overrideAccess: extra.overrideAccess,
							...as(extra),
							context: READER_CONTEXT,
							...(extra.draft ? { draft: true } : {}),
						}),
				)
				return localApiResult(result)
			},

			find: async (args) => {
				const result = await run(
					{
						collection: args.collection,
						kind: 'find',
						sort: args.sort,
						trash: args.trash,
						where: args.where,
					},
					args,
					async (payload, extra) =>
						payload.find({
							...pick(args, [
								'collection',
								'where',
								'sort',
								'limit',
								'page',
								'pagination',
								'joins',
								'trash',
								...COMMON,
							]),
							draft: extra.draft,
							overrideAccess: extra.overrideAccess,
							...as(extra),
							context: { ...args.context, ...READER_CONTEXT },
						}),
				)
				return localApiResult(result)
			},

			findByID: async (args) => {
				const result = await run(
					{ collection: args.collection, id: args.id, kind: 'findByID' },
					args,
					async (payload, extra) => {
						const doc = await payload.findByID({
							...pick(args, ['collection', 'id', 'joins', 'trash', ...COMMON]),
							disableErrors: true,
							draft: extra.draft,
							overrideAccess: extra.overrideAccess,
							...as(extra),
							context: { ...args.context, ...READER_CONTEXT },
						})
						return doc ?? null
					},
				)
				return localApiResult(result)
			},

			findGlobal: async (args) => {
				const result = await run(
					{ kind: 'findGlobal', slug: args.slug },
					args,
					async (payload, extra) =>
						payload.findGlobal({
							...pick(args, ['slug', ...COMMON]),
							draft: extra.draft,
							overrideAccess: extra.overrideAccess,
							...as(extra),
							context: { ...args.context, ...READER_CONTEXT },
						}),
				)
				return localApiResult(result)
			},

			findOne: async (args) => {
				const result = await run(
					{
						collection: args.collection,
						kind: 'find',
						sort: args.sort,
						trash: args.trash,
						where: args.where,
					},
					args,
					async (payload, extra) => {
						const res = await payload.find({
							...pick(args, ['collection', 'where', 'sort', 'joins', 'trash', ...COMMON]),
							draft: extra.draft,
							limit: 1,
							overrideAccess: extra.overrideAccess,
							...as(extra),
							context: { ...args.context, ...READER_CONTEXT },
							pagination: false,
						})
						return res.docs[0] ?? null
					},
					(doc) => (doc === null ? [] : [doc]),
				)
				return localApiResult(result)
			},

			payload: async () => asPayload(await getPayloadInstance()),

			async tag(...tags: string[]) {
				const mod = await loadNextCache()
				try {
					mod?.cacheTag?.(...tags)
				} catch {
					// Outside a cache scope: nothing to tag.
				}
			},

			async tags() {
				const payload = await getPayloadInstance()
				return taggerFor(payload.config)
			},
		}
	}
	return build()
}
