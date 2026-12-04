import type { InvalidationProfile, InvalidationReport, Transport } from './types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Caching for reads that do not go through `createCache` (plain `payload.find()` and friends,
 * REST). Everything here is off by default: set it for all collections and globals with the
 * plugin's `read` option, and override it per collection or global with their `read` option.
 */
export interface ReadCacheOptions {
  /**
   * Tag plain Local API reads (`payload.find`, `findByID`, `count`, `findDistinct`,
   * `findGlobal`) that run inside a `"use cache"` scope, exactly like `createCache` does, so they
   * are invalidated precisely. Reads outside a cache scope are untouched. Needs Cache Components.
   *
   * Tagging does not change what the read returns: a plain Local API read skips access control
   * by default, and whatever it returns is cached for every visitor. Pass
   * `overrideAccess: false` (or use `createCache`) for content with read access rules.
   * @default false
   */
  tag?: boolean
  /**
   * Let a CDN cache anonymous `GET` responses of Payload's REST API, tagged so that writes
   * purge exactly the responses they affect. Requests with a user, drafts and errors are never
   * marked cacheable. GraphQL is not covered: Payload serves it over POST, which CDNs do not cache.
   * @default false
   */
  http?: boolean | HttpCacheOptions
  /**
   * **Experimental.** Cache Local API reads made while rendering a page, even outside
   * `"use cache"`, with `unstable_cache` and collection-level tags. Only reads without `req`,
   * `user` or `draft: true` qualify; server actions, route handlers, hooks that pass `req`,
   * scripts and the admin panel always read fresh data. Implies `tag`.
   * @default false
   */
  localApi?: boolean | LocalApiCacheOptions
}

export interface HttpCacheOptions {
  /** Seconds the CDN may serve a response without revalidating. Writes purge earlier. @default 86400 */
  maxAge?: number
  /** Seconds the CDN may serve a stale response while it revalidates. @default 604800 */
  staleWhileRevalidate?: number
  /**
   * Header names. Defaults to Vercel's (`Vercel-CDN-Cache-Control`, `Vercel-Cache-Tag`) when
   * running on Vercel, otherwise `CDN-Cache-Control` and `Cache-Tag` (Cloudflare and others).
   */
  headers?: { cacheControl?: string; tags?: string }
}

export interface LocalApiCacheOptions {
  /** `revalidate` for `unstable_cache`, in seconds, or false to rely on tags only. @default false */
  revalidate?: false | number
}

export interface CollectionCacheOptions {
  /** Set to false to stop tracking writes to this collection. @default true */
  enabled?: boolean
  /**
   * Expire this collection's changes immediately (the `hard` profile) instead of serving stale
   * once while refreshing. For data that must never be stale, such as prices or stock.
   * @default false
   */
  immediate?: boolean
  /**
   * Extra tags to invalidate on every change to this collection, e.g. `['navigation']` for a
   * hand-tagged menu. Use `tags.custom('navigation')` with `cacheTag` on the read side.
   * Return names, not full tags: they are namespaced with `tags.custom`.
   */
  extraTags?: string[] | ((args: { doc: any; previousDoc: any }) => string[])
  /** Read caching for this collection or global; overrides the plugin's `read` option. */
  read?: ReadCacheOptions
}

export interface PayloadCacheOptions {
  /** Turn the plugin off without removing it (also: env `PAYLOAD_CACHE_DISABLED=true`). @default true */
  enabled?: boolean
  /** Tag prefix. @default 'pc' */
  prefix?: string
  /** Tag namespace, for caches shared by several apps (e.g. a Vercel Hobby team). */
  namespace?: string
  /**
   * Which collections to track. By default every collection except Payload's internal ones
   * (`payload-preferences`, `payload-migrations`, `payload-locked-documents`, `payload-jobs`,
   * `payload-kv`, …). Pass `{ slug: false }` to opt one out or an object to configure it.
   */
  collections?: Record<string, boolean | CollectionCacheOptions>
  /** Which globals to track. Default: all. */
  globals?: Record<string, boolean | CollectionCacheOptions>
  /**
   * Scope document, field and value tags by locale, so editing the French version only
   * expires French (and fallback-dependent) readers. @default true when localization is configured
   */
  localeTags?: boolean
  /** Invalidation profiles. @default { soft: 'max', hard: { expire: 0 } } */
  profiles?: { soft?: InvalidationProfile; hard?: InvalidationProfile }
  /**
   * Where invalidations go. Defaults to the in-process Next.js transport (`revalidateTag`),
   * which is right whenever Payload runs inside the Next.js app.
   */
  transport?: Transport
  /**
   * What to do when the primary transport cannot run, typically a write outside any request
   * (seed scripts, migrations, jobs run by `autoRun`). Either another transport (webhook or
   * Vercel API), `'job'` to enqueue a Payload job that retries from a request context, or
   * `'log'` to only log the tags. @default 'log'
   */
  fallback?: 'job' | 'log' | Transport
  /** Called after every invalidation batch. */
  onInvalidate?: (report: InvalidationReport) => Promise<void> | void
  /** Log every read/write tag decision. Also: env `PAYLOAD_CACHE_DEBUG=1`. */
  debug?: boolean
  /** Admin purge endpoint and dashboard panel. */
  admin?: {
    /** Add the dashboard panel. @default true */
    panel?: boolean
    /** Who may purge. @default any logged-in user of the admin user collection */
    access?: (args: { req: any }) => boolean | Promise<boolean>
  }
  /**
   * Read-side options. `tagBudget` is also picked up by `createCache`; the rest turns on caching
   * for reads that do not go through `createCache` (see `ReadCacheOptions`), for every
   * collection and global. Override per collection or global with their `read` option.
   */
  read?: ReadCacheOptions & {
    /** Max document tags per cached read before collapsing to collection tags. @default 32 */
    tagBudget?: number
  }
}

/** Resolved options stored on `config.custom.payloadCache` so readers share them. */
export interface ResolvedSharedOptions {
  prefix: string
  namespace?: string
  localeTags: boolean
  tagBudget: number
  debug: boolean
  enabled: boolean
}

export const SHARED_OPTIONS_KEY = 'payloadCache'

export const INTERNAL_COLLECTIONS = new Set([
  'payload-jobs',
  'payload-kv',
  'payload-locked-documents',
  'payload-migrations',
  'payload-mcp-api-keys',
  'payload-preferences',
  'payload-query-presets',
])

export function isTrackedByDefault(slug: string): boolean {
  return !INTERNAL_COLLECTIONS.has(slug)
}

export function envFlag(name: string): boolean {
  const v = typeof process !== 'undefined' ? process.env?.[name] : undefined
  return v === '1' || v === 'true'
}

export function readSharedOptions(config: any): ResolvedSharedOptions {
  const shared = config?.custom?.[SHARED_OPTIONS_KEY] as Partial<ResolvedSharedOptions> | undefined
  return {
    debug: shared?.debug ?? envFlag('PAYLOAD_CACHE_DEBUG'),
    enabled: shared?.enabled ?? !envFlag('PAYLOAD_CACHE_DISABLED'),
    localeTags: shared?.localeTags ?? Boolean(config?.localization),
    namespace: shared?.namespace,
    prefix: shared?.prefix ?? 'pc',
    tagBudget: shared?.tagBudget ?? 32,
  }
}

export interface ResolvedReadOptions {
  tag: boolean
  http: null | Required<Omit<HttpCacheOptions, 'headers'>> & { headers: { cacheControl: string; tags: string } }
  localApi: null | Required<LocalApiCacheOptions>
}

/**
 * Merge the plugin-wide `read` option with an entity's own. Each key is resolved separately:
 * the entity's value wins when set.
 */
export function resolveReadOptions(
  global: ReadCacheOptions | undefined,
  entity: ReadCacheOptions | undefined,
  env: { onVercel: boolean } = { onVercel: Boolean(typeof process !== 'undefined' && process.env?.VERCEL) },
): ResolvedReadOptions {
  const pick = <K extends keyof ReadCacheOptions>(key: K): ReadCacheOptions[K] => entity?.[key] ?? global?.[key]
  const http = pick('http')
  const localApi = pick('localApi')
  const httpOpts = typeof http === 'object' ? http : {}
  return {
    http: http
      ? {
          headers: {
            cacheControl: httpOpts.headers?.cacheControl ?? (env.onVercel ? 'Vercel-CDN-Cache-Control' : 'CDN-Cache-Control'),
            tags: httpOpts.headers?.tags ?? (env.onVercel ? 'Vercel-Cache-Tag' : 'Cache-Tag'),
          },
          maxAge: httpOpts.maxAge ?? 86400,
          staleWhileRevalidate: httpOpts.staleWhileRevalidate ?? 604800,
        }
      : null,
    localApi: localApi ? { revalidate: (typeof localApi === 'object' ? localApi.revalidate : undefined) ?? false } : null,
    tag: Boolean(pick('tag') || localApi),
  }
}
