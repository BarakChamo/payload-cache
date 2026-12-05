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
	get: (key: string) => Promise<unknown>
	set: (key: string, value: unknown, options: { tags: string[] }) => Promise<void>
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
	 * @description `revalidate` for the `unstable_cache` backend, in seconds, or false for tag-only. @default
	 * false.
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
}
