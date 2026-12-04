import type { InvalidationProfile, InvalidationReport, Transport } from './types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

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
  /** Read-side defaults, picked up by `createCache`. */
  read?: {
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
