import type { SanitizedConfig } from 'payload'

import { stableStringify } from '../core/hash.js'
import { createLogger, infoOnce, warnOnce } from '../core/logger.js'
import { readSharedOptions } from '../core/options.js'
import type { ReadOperation, ReadTagContext, ReadTagResult } from '../core/read-tags.js'
import { computeReadTags, preReadTags } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import type { Tagger } from '../core/tags.js'
import type { Logger } from '../core/types.js'
import type { ScopeState } from './reader-support.js'
import { describe, hashKey, isStoreEntry, probe } from './reader-support.js'
import type {
	CacheStore,
	CreateCacheOptions,
	NextCacheModule,
	ReaderInternals,
	ReaderPayload,
	ReadInfo,
} from './reader-types.js'

interface ReadExtra {
	draft: boolean
	overrideAccess: boolean
}

/** @description Runs one Local API read against the Payload instance. */
export type Exec = (payload: ReaderPayload, extra: ReadExtra) => Promise<unknown>

/** @description The arguments of a read that decide how it is run and tagged. */
interface RunArgs {
	depth?: number
	locale?: string
	overrideAccess?: boolean
}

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
	isDraft: () => Promise<boolean>
	log: Logger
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
}

function openSession(
	options: CreateCacheOptions,
	internals: ReaderInternals,
	isDraft: () => Promise<boolean>,
	input: SessionInput,
): Session {
	const { args, exec, op, payload } = input
	const { config } = payload
	const shared = readSharedOptions(config)
	const debug = options.debug ?? shared.debug
	const log = createLogger(payload.logger, debug)
	const index = getSchemaIndex(config)
	const overrideAccess = args.overrideAccess ?? options.access === 'override'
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
		},
		enabled: shared.enabled,
		forTags: input.forTags,
		isDraft,
		log,
		op,
		options,
		overrideAccess,
		readDraft: async () => {
			report('draft', { notes: [], tags: [] })
			return exec(payload, { draft: true, overrideAccess: true })
		},
		readFresh: async () => exec(payload, { draft: false, overrideAccess }),
		report,
		tagger: input.tagger,
	}
}

async function readThroughStore(
	s: Session,
	store: CacheStore,
): Promise<{ result: unknown; tags: ReadTagResult }> {
	const key = `${s.tagger.base}:r:${await hashKey(describe(s.op), s.args, s.overrideAccess)}`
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
	const tags = computeReadTags(s.ctx, s.op, s.forTags(result))
	try {
		await store.set(key, { t: tags.tags, v: result }, { tags: tags.tags })
	} catch (error) {
		s.log.warn(`store ${store.name} set failed: ${String(error)}`)
	}
	s.report('store-miss', tags)
	return { result, tags }
}

/** @description Inside `"use cache"`: attach the read's exact tags to the scope. */
async function readInScope(
	s: Session,
	cacheTag: (...tags: string[]) => void,
	store: CacheStore | undefined,
): Promise<unknown> {
	if (await s.isDraft()) {
		return s.readDraft()
	}
	if (store) {
		const { result, tags } = await readThroughStore(s, store)
		cacheTag(...tags.tags)
		return result
	}
	const result = await s.readFresh()
	const tags = computeReadTags(s.ctx, s.op, s.forTags(result))
	cacheTag(...tags.tags)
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
	const tags = preReadTags(s.ctx, s.op, s.args.depth ?? s.config.defaultDepth)
	const key = [
		s.tagger.base,
		describe(s.op),
		stableStringify({ args: s.args, overrideAccess: s.overrideAccess }),
	]
	const cached = unstableCache(s.readFresh, key, {
		revalidate: s.options.revalidate ?? false,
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

function noticeCacheComponentsOff(log: Logger, wantUnstable: boolean): void {
	infoOnce(
		log,
		'cache-components-off',
		`cacheTag() reports that Cache Components is off, so reads use ${wantUnstable ? 'unstable_cache with collection-level tags' : 'no cache'}. ` +
			`If next.config enables cacheComponents, make sure 'payload-cache' is NOT listed in serverExternalPackages: ` +
			`externalized packages cannot see the flag and their tags would be lost.`,
	)
}

function warnOutsideScope(log: Logger, op: ReadOperation): void {
	warnOnce(
		log,
		'outside-scope',
		`${describe(op)} ran outside a "use cache" scope, so it was not cached. ` +
			`Call cms.* from a function or component marked "use cache" (or "use cache: remote").`,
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
		})

		const nextCache = await deps.loadNextCache()
		const state = s.enabled ? probe(nextCache, tagger.all()) : 'unavailable'
		const store = s.enabled ? options.store : undefined

		if (state === 'scope' && nextCache?.cacheTag) {
			return readInScope(s, nextCache.cacheTag, store)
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
