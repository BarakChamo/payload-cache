import type { CollectionSlug, GlobalSlug, JsonObject, PayloadRequest } from 'payload'

import { envFlag } from './env.js'
import { isRecord } from './guards.js'
import { resolveMaxAge } from './read-options.js'
import type { InvalidationProfile, InvalidationReport, Transport } from './types.js'
import type { VersionStore } from './version-store.js'

/**
 * @description Caching for reads that do not go through `createCache` (plain `payload.find()` and friends,
 * REST). Everything here is off by default: set it for all collections and globals with the
 * plugin's `read` option, and override it per collection or global with their `read` option.
 */
export interface ReadCacheOptions {
	/**
	 * @description Tag plain Local API reads (`payload.find`, `findByID`, `count`, `findDistinct`,
	 * `findGlobal`) that run inside a `"use cache"` scope, exactly like `createCache` does, so they
	 * are invalidated precisely. Reads outside a cache scope are untouched. Needs Cache Components.
	 *
	 * Tagging does not change what the read returns: a plain Local API read skips access control
	 * by default, and whatever it returns is cached for every visitor. Pass
	 * `overrideAccess: false` (or use `createCache`) for content with read access rules. The
	 * plugin warns once per collection when a cached read skips access control that would not have
	 * let an anonymous visitor read it.
	 *
	 * @default false
	 */
	tag?: boolean
	/**
	 * @description Let a CDN cache anonymous `GET` responses served by `createPublicApiRoute` (REST, and
	 * GraphQL queries over GET when the route is given Payload's GraphQL handler), tagged so that
	 * writes purge exactly the responses they affect. Drafts and errors are never cached, and
	 * neither is a response that also read a collection or global without `read.http`.
	 *
	 * @default false
	 */
	http?: boolean | HttpCacheOptions
	/**
	 * @description *Experimental.** Cache Local API reads made while rendering a page, even outside
	 * `"use cache"`, with `unstable_cache` and collection-level tags. Only reads without `req`,
	 * `user`, `draft: true` or `showHiddenFields: true` qualify; server actions, route handlers,
	 * hooks that pass `req`, scripts and the admin panel always read fresh data. Implies `tag`.
	 * Like `tag`, it doesn't change access control: pass `overrideAccess: false` for content with
	 * read access rules.
	 *
	 * @default false
	 */
	localApi?: boolean | LocalApiCacheOptions
	/**
	 * @description Cache reads by signed-in users through `createApiRoute` (privately, per caller) and
	 * through `cms.as(user)`. Their entries carry the signed-in tag of every collection and global
	 * they touched, and every write expires that tag: a signed-in reader may see drafts and
	 * documents an anonymous visitor cannot, which the public snapshots do not diff. Payload's own
	 * `/api` and the admin panel are never cached.
	 *
	 * @default false
	 */
	users?: boolean
}

/** @description The plugin-wide `read` option: `ReadCacheOptions` plus settings for every read. */
export interface PluginReadOptions extends ReadCacheOptions {
	/**
	 * @description Max document tags per cached read before the most numerous collections collapse to
	 * collection tags. At most 48: one read carries at most 64 tags, and query tags need room.
	 *
	 * @default 32
	 */
	tagBudget?: number
	/**
	 * @description The longest, in seconds, anything the plugin caches may go without being refreshed, so a
	 * missed purge cannot leave content stale for longer. Lowers the `revalidate` of `"use cache"`
	 * scopes that read through `cms` or `read.tag` (never raises it), and caps `unstable_cache`
	 * revalidation, store entry lifetimes and the CDN `max-age` of `read.http`. `false` turns the
	 * cap off.
	 *
	 * @default 86400 (1 day)
	 */
	maxAge?: false | number
}

export interface HttpCacheOptions {
	/**
	 * @description Seconds the CDN may serve a response without revalidating. Writes purge earlier. @default
	 * 86400.
	 */
	maxAge?: number
	/** @description Seconds the CDN may serve a stale response while it revalidates. @default 604800. */
	staleWhileRevalidate?: number
	/**
	 * @description Seconds browsers and app HTTP caches (OkHttp, `URLCache`) may reuse a response
	 * without asking again. Writes cannot purge these caches, so this is how stale a client may
	 * be after a write; on slow networks it saves a round-trip per screen. Never above `maxAge`.
	 * `0`: clients revalidate every time (with `If-None-Match`, answered 304 when unchanged).
	 *
	 * @default 0
	 */
	clientMaxAge?: number
	/**
	 * @description Seconds a client may keep using a response past `clientMaxAge` while it
	 * revalidates in the background. @default 0.
	 */
	clientStaleWhileRevalidate?: number
	/**
	 * @description Header names. Defaults to Vercel's (`Vercel-CDN-Cache-Control`, `Vercel-Cache-Tag`) when
	 * running on Vercel, otherwise `CDN-Cache-Control` and `Cache-Tag` (Cloudflare and others).
	 */
	headers?: { cacheControl?: string; tags?: string }
}

export interface LocalApiCacheOptions {
	/**
	 * @description `revalidate` for `unstable_cache`, in seconds, or false to rely on tags only. Never
	 * above `read.maxAge`, which is also the default.
	 */
	revalidate?: false | number
}

/** @description Options for one collection: `collections: { posts: { … } }`. */
export interface CollectionCacheOptions {
	/** @description Set to false to stop tracking writes to this collection. @default true. */
	enabled?: boolean
	/**
	 * @description Expire this collection's changes immediately (the `hard` profile) instead of serving stale
	 * once while refreshing. For data that must never be stale, such as prices or stock.
	 *
	 * @default false
	 */
	immediate?: boolean
	/**
	 * @description Extra tags to invalidate on every change to this collection, e.g. `['navigation']` for a
	 * hand-tagged menu. Use `tags.custom('navigation')` with `cacheTag` on the read side.
	 * Return names, not full tags: they are namespaced with `tags.custom`.
	 */
	extraTags?:
		| string[]
		| ((args: { doc: JsonObject | undefined; previousDoc: JsonObject | undefined }) => string[])
	/**
	 * @description Caching for reads of this collection that don't go through `createCache`. Each key overrides
	 * the same key of the plugin's `read` option. @default the plugin's `read`
	 */
	read?: ReadCacheOptions
}

/** @description Options for one global: `globals: { header: { … } }`. The same as a collection's. */
export type GlobalCacheOptions = CollectionCacheOptions

export interface PayloadCacheOptions {
	/**
	 * @description Turn the plugin off without removing it (also: env `PAYLOAD_CACHE_DISABLED=true`). @default
	 * true.
	 */
	enabled?: boolean
	/** @description Tag prefix. @default 'pc' */
	prefix?: string
	/** @description Tag namespace, for caches shared by several apps (e.g. a Vercel Hobby team). */
	namespace?: string
	/**
	 * @description Per-collection settings, keyed by slug. Every collection is tracked by default except
	 * Payload's internal ones (`payload-preferences`, `payload-migrations`,
	 * `payload-locked-documents`, `payload-jobs`, `payload-kv`, …): list a collection only to
	 * configure it (`{ posts: { immediate: true } }`) or to stop tracking it (`{ logs: false }`).
	 * Slugs are type-checked against your generated Payload types, and unknown slugs are reported
	 * at startup.
	 */
	collections?: Partial<Record<CollectionSlug, boolean | CollectionCacheOptions>>
	/** @description Per-global settings, keyed by slug. Every global is tracked by default. */
	globals?: Partial<Record<GlobalSlug, boolean | GlobalCacheOptions>>
	/**
	 * @description Whether collections and globals that are not listed in `collections` and `globals` are
	 * tracked. With `false` only the listed ones are (`{ posts: true }`), so a collection another
	 * plugin adds later is left alone until you list it.
	 *
	 * @default true
	 */
	trackByDefault?: boolean
	/**
	 * @description Scope document, field and value tags by locale, so editing the French version only
	 * expires French (and fallback-dependent) readers. @default true when localization is configured.
	 */
	localeTags?: boolean
	/** @description Invalidation profiles. @default { soft: 'max', hard: { expire: 0 } } */
	profiles?: { soft?: InvalidationProfile; hard?: InvalidationProfile }
	/**
	 * @description Where invalidations go. Defaults to the in-process Next.js transport (`revalidateTag`),
	 * which is right whenever Payload runs inside the Next.js app.
	 */
	transport?: Transport
	/**
	 * @description What to do when the primary transport cannot run, typically a write outside any request
	 * (seed scripts, migrations, jobs run by `autoRun`). Either another transport (webhook or
	 * Vercel API), `'job'` to enqueue a Payload job that retries from a request context, or
	 * `'log'` to only log the tags. @default 'log'
	 */
	fallback?: 'job' | 'log' | Transport
	/** @description Called after every invalidation batch. */
	onInvalidate?: (report: InvalidationReport) => Promise<void> | void
	/**
	 * @description Track tag versions for client-side cache validation. Clients call a check endpoint
	 * with their cached tag versions; the server responds with which are stale.
	 */
	versionMap?: {
		/** @description Only these collections get version-tracked. */
		collections?: string[]
		/** @description Only these globals get version-tracked. */
		globals?: string[]
		/** @description Storage backend for the version counters. */
		store: VersionStore
	}
	/** @description Log every read/write tag decision. Also: env `PAYLOAD_CACHE_DEBUG=1`. */
	debug?: boolean
	/** @description Admin purge endpoint and dashboard panel. */
	admin?: {
		/** @description Add the dashboard panel. @default true. */
		panel?: boolean
		/** @description Who may purge. @default any logged-in user of the admin user collection. */
		access?: (args: { req: PayloadRequest }) => boolean | Promise<boolean>
	}
	/**
	 * @description Read-side options for every collection and global.
	 *
	 * - `tag`, `http`, `localApi`, `users`: caching for reads that don't go through `createCache` (all
	 *   off by default; see `ReadCacheOptions`). A collection's or global's own `read` overrides them
	 *   key by key.
	 * - `tagBudget`: how many document tags one read may carry, for `createCache` and these modes.
	 * - `maxAge`: the longest anything the plugin caches may go unrefreshed (1 day).
	 */
	read?: PluginReadOptions
}

/** @description Resolved options stored on `config.custom.payloadCache` so readers share them. */
export interface ResolvedSharedOptions {
	prefix: string
	namespace?: string
	localeTags: boolean
	tagBudget: number
	/** @description `read.maxAge` in seconds, or null when the cap is off. */
	maxAge: null | number
	debug: boolean
	enabled: boolean
	/** @description False when the plugin is installed with `read.users` off everywhere. */
	signedInReads: boolean
}

export const SHARED_OPTIONS_KEY = 'payloadCache'

const INTERNAL_COLLECTIONS = new Set([
	'payload-jobs',
	'payload-kv',
	'payload-llm-instructions',
	'payload-locked-documents',
	'payload-migrations',
	'payload-mcp-api-keys',
	'payload-preferences',
	'payload-query-presets',
])

export function isTrackedByDefault(slug: string): boolean {
	return !INTERNAL_COLLECTIONS.has(slug)
}

/** @description The options the plugin stored on `config.custom`, if any. */
function storedOptions(config: unknown): Record<string, unknown> | undefined {
	const custom = isRecord(config) ? config.custom : undefined
	const shared = isRecord(custom) ? custom[SHARED_OPTIONS_KEY] : undefined
	return isRecord(shared) ? shared : undefined
}

function booleanOr(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback
}

export function readSharedOptions(config: unknown): ResolvedSharedOptions {
	const shared = storedOptions(config)
	const localization = isRecord(config) ? config.localization : undefined
	return {
		debug: booleanOr(shared?.debug, envFlag('PAYLOAD_CACHE_DEBUG')),
		enabled: booleanOr(shared?.enabled, !envFlag('PAYLOAD_CACHE_DISABLED')),
		localeTags: booleanOr(shared?.localeTags, Boolean(localization)),
		maxAge: resolveMaxAge(shared?.maxAge),
		namespace: typeof shared?.namespace === 'string' ? shared.namespace : undefined,
		prefix: typeof shared?.prefix === 'string' ? shared.prefix : 'pc',
		signedInReads: shared?.signedInReads !== false,
		tagBudget: typeof shared?.tagBudget === 'number' ? shared.tagBudget : 32,
	}
}

/**
 * @description The plugin's "does it track writes to this collection" lookup, or undefined when
 * the plugin is not installed (every collection then counts).
 */
export function trackedLookup(config: unknown): ((collection: string) => boolean) | undefined {
	const tracked = storedOptions(config)?.tracked
	return typeof tracked === 'function'
		? (collection) => Reflect.apply(tracked, undefined, [collection]) !== false
		: undefined
}

export {
	capLifetime,
	resolveMaxAge,
	resolveReadOptions,
	usesSignedInReads,
} from './read-options.js'
export type { ResolvedReadOptions } from './read-options.js'
