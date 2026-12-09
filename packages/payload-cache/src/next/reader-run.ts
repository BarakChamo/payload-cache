import type { SanitizedConfig } from 'payload'

import { stableStringify } from '../core/hash.js'
import { createLogger } from '../core/logger.js'
import { capLifetime, readSharedOptions } from '../core/options.js'
import type { ReadOperation, ReadTagContext, ReadTagResult } from '../core/read-tags.js'
import { computeReadTags, preReadTags, signedInTags } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import type { Tagger } from '../core/tags.js'
import type { Logger } from '../core/types.js'
import { capScopeLifetime } from '../plugin/next-env.js'
import { trackedContext } from '../plugin/read-support.js'
import type { ScopeState } from './reader-support.js'
import {
	describe,
	hashKey,
	isStoreEntry,
	loadUser,
	noticeCacheComponentsOff,
	probe,
	warnOutsideScope,
} from './reader-support.js'
import type {
	CacheStore,
	CreateCacheOptions,
	NextCacheModule,
	ReaderInternals,
	Exec,
	ReaderPayload,
	ReadInfo,
	RunArgs,
	UserRef,
} from './reader-types.js'
import { usableStore } from './store-check.js'

type Report = (mode: ReadInfo['mode'], result: Pick<ReadTagResult, 'notes' | 'tags'>) => void

/** @description What the reader shares with every read. */
export interface RunDeps {
	getPayloadInstance: () => Promise<ReaderPayload>
	isDraft: () => Promise<boolean>
	loadNextCache: () => Promise<NextCacheModule | null>
	taggerFor: (config: SanitizedConfig) => Tagger
}

/** @description One read: its operation, its arguments, and what it found out about where it runs. */
interface Session {
	args: RunArgs
	config: SanitizedConfig
	ctx: ReadTagContext
	enabled: boolean
	forTags: (result: unknown) => unknown
	/** @description The tags a read carries, given its computed tags (adds `cms.as()`'s own). */
	finalTags: (tags: string[]) => string[]
	isDraft: () => Promise<boolean>
	/** @description What, besides the operation and its arguments, the read's cache keys hold. */
	keyArgs: unknown
	log: Logger
	maxAge: null | number
	op: ReadOperation
	options: CreateCacheOptions
	overrideAccess: boolean
	readDraft: () => Promise<unknown>
	readFresh: () => Promise<unknown>
	report: Report
	tagger: Tagger
}

interface SessionInput {
	args: RunArgs
	exec: Exec
	forTags: (result: unknown) => unknown
	op: ReadOperation
	payload: ReaderPayload
	tagger: Tagger
	user?: UserRef
}

function openSession(
	options: CreateCacheOptions,
	internals: ReaderInternals,
	isDraft: () => Promise<boolean>,
	input: SessionInput,
): Session {
	const { args, exec, op, payload, user } = input
	const { config } = payload
	const shared = readSharedOptions(config)
	const debug = options.debug ?? shared.debug
	const log = createLogger(payload.logger, debug)
	const index = getSchemaIndex(config)
	// Reading as a user always applies that user's access.
	const overrideAccess =
		user === undefined ? (args.overrideAccess ?? options.access === 'override') : false
	const report: Report = (mode, result) => {
		internals.onRead?.({ mode, notes: result.notes, op, tags: result.tags })
		if (debug) {
			log.debug(`read ${describe(op)} [${mode}] ${result.tags.length} tags`, {
				notes: result.notes,
				tags: result.tags,
			})
		}
	}
	return {
		args,
		config,
		ctx: {
			index,
			locale: args.locale ?? index.locales?.defaultLocale ?? null,
			localeTags: shared.localeTags,
			tagBudget: options.tagBudget ?? shared.tagBudget,
			tagger: input.tagger,
			...trackedContext(config),
		},
		enabled: shared.enabled,
		finalTags: (tags) =>
			user === undefined
				? tags
				: [
						...new Set([
							...tags,
							...signedInTags(input.tagger, index.collections.keys(), op, tags),
							input.tagger.doc(user.collection, user.id),
						]),
					],
		forTags: input.forTags,
		isDraft,
		keyArgs: user === undefined ? args : { args, as: `${user.collection}:${String(user.id)}` },
		log,
		maxAge: shared.maxAge,
		op,
		options,
		overrideAccess,
		readDraft: async () => {
			report('draft', { notes: [], tags: [] })
			return exec(payload, { draft: true, overrideAccess: true })
		},
		readFresh: async () =>
			user === undefined
				? exec(payload, { draft: false, overrideAccess })
				: exec(payload, { draft: false, overrideAccess, user: await loadUser(payload, user) }),
		report,
		tagger: input.tagger,
	}
}

async function readThroughStore(
	s: Session,
	store: CacheStore,
): Promise<{ result: unknown; tags: ReadTagResult }> {
	const key = `${s.tagger.base}:r:${await hashKey(describe(s.op), s.keyArgs, s.overrideAccess)}`
	let hit: unknown
	try {
		hit = await store.get(key)
	} catch (error) {
		s.log.warn(`store ${store.name} get failed, reading through: ${String(error)}`)
	}
	if (isStoreEntry(hit)) {
		s.report('store-hit', { notes: [], tags: hit.t })
		return {
			result: hit.v,
			tags: { collapsed: [], documents: new Map(), notes: [], tags: hit.t },
		}
	}
	const result = await s.readFresh()
	const computed = computeReadTags(s.ctx, s.op, s.forTags(result))
	const tags = { ...computed, tags: s.finalTags(computed.tags) }
	try {
		await store.set(
			key,
			{ t: tags.tags, v: result },
			s.maxAge === null ? { tags: tags.tags } : { tags: tags.tags, ttl: s.maxAge },
		)
	} catch (error) {
		s.log.warn(`store ${store.name} set failed: ${String(error)}`)
	}
	s.report('store-miss', tags)
	return { result, tags }
}

/** @description Inside `"use cache"`: attach the read's exact tags to the scope. */
async function readInScope(
	s: Session,
	next: NextCacheModule & { cacheTag: (...tags: string[]) => void },
	store: CacheStore | undefined,
): Promise<unknown> {
	if (await s.isDraft()) {
		return s.readDraft()
	}
	if (store) {
		const { result, tags } = await readThroughStore(s, store)
		next.cacheTag(...tags.tags)
		await capScopeLifetime(s.maxAge, next.cacheLife, s.log)
		return result
	}
	const result = await s.readFresh()
	const computed = computeReadTags(s.ctx, s.op, s.forTags(result))
	const tags = { ...computed, tags: s.finalTags(computed.tags) }
	next.cacheTag(...tags.tags)
	await capScopeLifetime(s.maxAge, next.cacheLife, s.log)
	s.report('scope', tags)
	return result
}

async function readFromStore(s: Session, store: CacheStore): Promise<unknown> {
	if (await s.isDraft()) {
		return s.readDraft()
	}
	const { result } = await readThroughStore(s, store)
	return result
}

async function readUnstable(
	s: Session,
	unstableCache: NonNullable<NextCacheModule['unstable_cache']>,
): Promise<unknown> {
	if (await s.isDraft()) {
		return s.readDraft()
	}
	const tags = s.finalTags(preReadTags(s.ctx, s.op, s.args.depth ?? s.config.defaultDepth))
	const key = [
		s.tagger.base,
		describe(s.op),
		stableStringify({ args: s.keyArgs, overrideAccess: s.overrideAccess }),
	]
	const cached = unstableCache(s.readFresh, key, {
		revalidate: capLifetime(s.options.revalidate, s.maxAge),
		tags,
	})
	s.report('unstable_cache', { notes: [], tags })
	return cached()
}

function wantsUnstable(options: CreateCacheOptions, state: ScopeState): boolean {
	return (
		options.backend === 'unstable_cache' ||
		((options.backend ?? 'auto') === 'auto' && state === 'disabled')
	)
}

/**
 * @description The reader's read path: tag inside `"use cache"`, read through the store, fall back
 * to `unstable_cache`, or read uncached.
 */
export function createRun(
	options: CreateCacheOptions,
	internals: ReaderInternals,
	deps: RunDeps,
	user?: UserRef,
): (
	op: ReadOperation,
	args: RunArgs,
	exec: Exec,
	forTags?: (result: unknown) => unknown,
) => Promise<unknown> {
	return async (op, args, exec, forTags = (r) => r) => {
		const payload = await deps.getPayloadInstance()
		const tagger = deps.taggerFor(payload.config)
		const s = openSession(options, internals, deps.isDraft, {
			args,
			exec,
			forTags,
			op,
			payload,
			tagger,
			...(user === undefined ? {} : { user }),
		})

		const nextCache = await deps.loadNextCache()
		const state = s.enabled ? probe(nextCache, tagger.all()) : 'unavailable'
		const store = s.enabled
			? usableStore(payload.config, options.store, 'createCache', s.log)
			: undefined

		if (state === 'scope' && nextCache?.cacheTag) {
			return readInScope(s, { ...nextCache, cacheTag: nextCache.cacheTag }, store)
		}
		if (store) {
			return readFromStore(s, store)
		}

		const wantUnstable = wantsUnstable(options, state)
		if (state === 'disabled' && s.enabled) {
			noticeCacheComponentsOff(s.log, wantUnstable)
		}
		if (wantUnstable && nextCache?.unstable_cache) {
			return readUnstable(s, nextCache.unstable_cache)
		}

		if (state === 'outside' && s.enabled && options.backend !== 'none') {
			warnOutsideScope(s.log, op)
		}
		const result = await s.readFresh()
		s.report('uncached', { notes: [], tags: [] })
		return result
	}
}
