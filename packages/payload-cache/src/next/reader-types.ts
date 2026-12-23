import type {
	CollectionSlug,
	DataFromCollectionSlug,
	DataFromGlobalSlug,
	GlobalSlug,
	PaginatedDocs,
	Payload,
	SanitizedConfig,
	SelectType,
	Sort,
	Where,
} from 'payload'

import type { ReadOperation } from '../core/read-tags.js'
import type { Tagger } from '../core/tags.js'

type Locale = string

interface CommonArgs {
	depth?: number
	/** @description A locale code, or `'all'`. */
	locale?: Locale
	fallbackLocale?: false | Locale | Locale[]
	select?: SelectType
	populate?: Record<string, unknown>
	/** @description Overrides the reader's `access` for this call. */
	overrideAccess?: boolean
	/**
	 * @description Passed to Payload as `req.context`, for hooks of other plugins (for example
	 * `{ skipKV: true }` for payload-kv). Part of the cache key, so reads with different context are
	 * cached apart. The plugin's own read marker always wins.
	 */
	context?: Record<string, unknown>
}

export interface FindArgs<TSlug extends CollectionSlug> extends CommonArgs {
	collection: TSlug
	where?: Where
	sort?: Sort
	limit?: number
	page?: number
	pagination?: boolean
	joins?: Record<string, unknown> | false
	trash?: boolean
}

export interface FindByIDArgs<TSlug extends CollectionSlug> extends CommonArgs {
	collection: TSlug
	id: number | string
	joins?: Record<string, unknown> | false
	trash?: boolean
}

export interface FindGlobalArgs<TSlug extends GlobalSlug> extends CommonArgs {
	slug: TSlug
}

export interface CountArgs<TSlug extends CollectionSlug> {
	collection: TSlug
	where?: Where
	/** @description A locale code, or `'all'`. */
	locale?: Locale
	overrideAccess?: boolean
	trash?: boolean
}

export type CacheBackend = 'auto' | 'none' | 'unstable_cache'

/**
 * @description A key-value cache with tag support, e.g. Vercel Runtime Cache (`vercelRuntimeStore()` from
 * `payload-cache/vercel/runtime-cache`). Values are JSON-serializable read results.
 */
export interface CacheStore {
	name: string
	/**
	 * @description The name of the transport whose sends expire this store's entries by tag, e.g.
	 * `'vercel-runtime-cache'`. When set, `createCache` and the API routes check once that the
	 * plugin's transport includes it, and otherwise warn and leave the store unused (its entries
	 * would stay stale until their lifetime ends).
	 */
	expiredBy?: string
	get: (key: string) => Promise<unknown>
	/**
	 * @description Store `value` under `key`. `ttl`, in seconds, is the longest it may be kept (`read.maxAge`);
	 * entries also expire by tag. A store may keep entries for less.
	 */
	set: (key: string, value: unknown, options: { tags: string[]; ttl?: number }) => Promise<void>
}

/**
 * @description A signed-in user to read as with `cms.as()`: Payload's `req.user`, or the collection
 * and id of a user document.
 */
export interface UserRef {
	collection: string
	id: number | string
}

/**
 * @description The Payload instance as the reader uses it: its config, its logger and four Local
 * API reads. A Payload instance (3 or 4) fits, and so does a test double that implements only
 * these.
 */
/* oxlint-disable typescript/method-signature-style -- Method syntax keeps these parameters
   bivariant, which is what lets Payload's generic, slug-typed Local API methods fit this
   structural type; property syntax would reject every real Payload instance. */
export interface ReaderPayload {
	config: SanitizedConfig
	logger?: unknown
	count(args: object): Promise<unknown>
	find(args: object): Promise<{ docs: unknown[] }>
	findByID(args: object): Promise<unknown>
	findGlobal(args: object): Promise<unknown>
}
/* oxlint-enable typescript/method-signature-style */

export interface CreateCacheOptions {
	/**
	 * @description Your Payload config: `import config from '@payload-config'`. A promise is fine.
	 * Alternatively pass `payload` (an instance or a function returning one).
	 */
	config?: Promise<SanitizedConfig> | SanitizedConfig
	payload?: (() => Promise<ReaderPayload> | ReaderPayload) | ReaderPayload
	/**
	 * @description Access for cached reads.
	 *
	 * - `'public'` (default): reads run as an anonymous visitor (`overrideAccess: false`, no user), so
	 *   nothing a visitor could not see can end up in a shared cache.
	 * - `'override'`: reads bypass access control (Payload 3's Local API default). Use when your access
	 *   rules deny anonymous reads but the frontend legitimately shows the data.
	 */
	access?: 'override' | 'public'
	/**
	 * @description How reads are cached.
	 *
	 * - `'auto'` (default): inside a `"use cache"` scope, attach exact tags with `cacheTag`; when
	 *   `cacheComponents` is off, wrap each read in `unstable_cache` with collection-level tags.
	 * - `'unstable_cache'`: always use `unstable_cache` (coarser tags).
	 * - `'none'`: never cache, only read (tags are still attached inside `"use cache"`).
	 */
	backend?: CacheBackend
	/**
	 * @description Read drafts when Next.js draft mode is on (results are never stored while draft
	 * mode is on).
	 *
	 * @default true
	 */
	draftMode?: boolean
	/**
	 * @description Also cache reads in a key-value store with exact tags. Useful where `"use cache"` is not
	 * available (Route Handlers without Cache Components, Payload 3 admins that cannot enable
	 * Cache Components) or when entries must survive deployments. Reads in draft mode skip it.
	 */
	store?: CacheStore
	/**
	 * @description `revalidate` for the `unstable_cache` backend, in seconds, or false for tag-only.
	 * Always capped at `read.maxAge`, so false (the default) means `read.maxAge`.
	 */
	revalidate?: false | number
	/**
	 * @description Max document tags per read before collapsing to collection tags. Defaults to the
	 * plugin's `read.tagBudget` (32).
	 */
	tagBudget?: number
	/** @description Log each read's tags. Defaults to the plugin's `debug` option. */
	debug?: boolean
}

export interface ReadInfo {
	op: ReadOperation
	mode: 'draft' | 'scope' | 'store-hit' | 'store-miss' | 'uncached' | 'unstable_cache'
	tags: string[]
	notes: string[]
}

export interface NextCacheModule {
	cacheLife?: (profile: { revalidate?: number }) => void
	cacheTag?: (...tags: string[]) => void
	unstable_cache?: <T>(
		fn: () => Promise<T>,
		keyParts?: string[],
		options?: { revalidate?: false | number; tags?: string[] },
	) => () => Promise<T>
}

export interface NextHeadersModule {
	draftMode?: () => Promise<{ isEnabled: boolean }>
}

export interface ReaderInternals {
	/** @description Override module loading (tests). */
	loadNextCache?: () => Promise<NextCacheModule | null>
	loadNextHeaders?: () => Promise<NextHeadersModule | null>
	onRead?: (info: ReadInfo) => void
}

export interface Cache {
	/** @description `payload.find`, tagged with exactly what it read. */
	find: <TSlug extends CollectionSlug>(
		args: FindArgs<TSlug>,
	) => Promise<PaginatedDocs<DataFromCollectionSlug<TSlug>>>
	/** @description First document matching `where`, or null. */
	findOne: <TSlug extends CollectionSlug>(
		args: Omit<FindArgs<TSlug>, 'limit' | 'page' | 'pagination'>,
	) => Promise<DataFromCollectionSlug<TSlug> | null>
	/** @description `payload.findByID`, returning null when not found or not readable. */
	findByID: <TSlug extends CollectionSlug>(
		args: FindByIDArgs<TSlug>,
	) => Promise<DataFromCollectionSlug<TSlug> | null>
	/** @description `payload.findGlobal`. */
	findGlobal: <TSlug extends GlobalSlug>(
		args: FindGlobalArgs<TSlug>,
	) => Promise<DataFromGlobalSlug<TSlug>>
	/** @description `payload.count`. */
	count: <TSlug extends CollectionSlug>(args: CountArgs<TSlug>) => Promise<{ totalDocs: number }>
	/**
	 * @description Attach tags to the current `"use cache"` scope (for data that is not read through this
	 * object, e.g. a hand-written query). Accepts tags built with `cache.tags`.
	 */
	tag: (...tags: string[]) => Promise<void>
	/** @description The tag builders, configured with the plugin's prefix and namespace. */
	tags: () => Promise<Tagger>
	/** @description The Payload instance. */
	payload: () => Promise<Payload>
	/**
	 * @description The same reader, reading as a signed-in user (`overrideAccess: false` with that
	 * user, loaded fresh by id on every read), for content that depends on who is signed in. Use
	 * it inside `"use cache: remote"` (or `"use cache"`) functions that take the user's id as an
	 * argument, so the id is part of the cache key:
	 *
	 * ```ts
	 * async function myOrders(userId: string) {
	 * 	'use cache: remote'
	 * 	return cms.as({ collection: 'users', id: userId }).find({ collection: 'orders' })
	 * }
	 * ```
	 *
	 * Take the id from a verified session, never from a raw cookie. Results are tagged like
	 * other reads, plus the user document's tag (a change to the user expires them) and the
	 * signed-in tags that every write expires (`read.users`).
	 */
	as: (user: UserRef) => Cache
}

interface ReadExtra {
	draft: boolean
	overrideAccess: boolean
	/** @description The user a `cms.as()` read runs as; null when that user no longer exists. */
	user?: null | Record<string, unknown>
}

/** @description Runs one Local API read against the Payload instance. */
export type Exec = (payload: ReaderPayload, extra: ReadExtra) => Promise<unknown>

/** @description The arguments of a read that decide how it is run and tagged. */
export interface RunArgs {
	depth?: number
	locale?: string
	overrideAccess?: boolean
}
