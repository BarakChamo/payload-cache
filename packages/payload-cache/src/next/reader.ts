import type {
  CollectionSlug,
  DataFromCollectionSlug,
  DataFromGlobalSlug,
  GlobalSlug,
  PaginatedDocs,
  SanitizedConfig,
  SelectType,
  Sort,
  Where,
} from 'payload'

import type { ReadOperation, ReadTagResult } from '../core/read-tags.js'
import type { Tagger } from '../core/tags.js'

import { stableStringify } from '../core/hash.js'
import { createLogger, infoOnce, warnOnce } from '../core/logger.js'
import { readSharedOptions } from '../core/options.js'
import { computeReadTags, preReadTags } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import { createTagger } from '../core/tags.js'
import { READ_CONTEXT_KEY } from '../plugin/reads.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

type Locale = string

interface CommonArgs {
  depth?: number
  locale?: 'all' | Locale
  fallbackLocale?: false | Locale | Locale[]
  select?: SelectType
  populate?: Record<string, unknown>
  /** Overrides the reader's `access` for this call. */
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
  locale?: 'all' | Locale
  overrideAccess?: boolean
  trash?: boolean
}

export type CacheBackend = 'auto' | 'none' | 'unstable_cache'

/**
 * A key-value cache with tag support, e.g. Vercel Runtime Cache (`vercelRuntimeStore()` from
 * `payload-cache/vercel/runtime-cache`). Values are JSON-serializable read results.
 */
export interface CacheStore {
  name: string
  get(key: string): Promise<unknown>
  set(key: string, value: unknown, options: { tags: string[] }): Promise<void>
}

export interface CreateCacheOptions {
  /**
   * Your Payload config: `import config from '@payload-config'`. A promise is fine.
   * Alternatively pass `payload` (an instance or a function returning one).
   */
  config?: Promise<SanitizedConfig> | SanitizedConfig
  payload?: any | (() => any | Promise<any>)
  /**
   * Access for cached reads.
   * - `'public'` (default): reads run as an anonymous visitor (`overrideAccess: false`, no user),
   *   so nothing a visitor could not see can end up in a shared cache.
   * - `'override'`: reads bypass access control (Payload 3's Local API default). Use when your
   *   access rules deny anonymous reads but the frontend legitimately shows the data.
   */
  access?: 'override' | 'public'
  /**
   * How reads are cached.
   * - `'auto'` (default): inside a `"use cache"` scope, attach exact tags with `cacheTag`; when
   *   `cacheComponents` is off, wrap each read in `unstable_cache` with collection-level tags.
   * - `'unstable_cache'`: always use `unstable_cache` (coarser tags).
   * - `'none'`: never cache, only read (tags are still attached inside `"use cache"`).
   */
  backend?: CacheBackend
  /**
   * Read drafts when Next.js draft mode is on (results are never stored while draft mode is on).
   * @default true
   */
  draftMode?: boolean
  /**
   * Also cache reads in a key-value store with exact tags. Useful where `"use cache"` is not
   * available (Route Handlers without Cache Components, Payload 3 admins that cannot enable
   * Cache Components) or when entries must survive deployments. Reads in draft mode skip it.
   */
  store?: CacheStore
  /** `revalidate` for the `unstable_cache` backend, in seconds, or false for tag-only. @default false */
  revalidate?: false | number
  /** Max document tags per read before collapsing to collection tags. Defaults to the plugin's `read.tagBudget` (32). */
  tagBudget?: number
  /** Log each read's tags. Defaults to the plugin's `debug` option. */
  debug?: boolean
}

export interface ReadInfo {
  op: ReadOperation
  mode: 'draft' | 'scope' | 'store-hit' | 'store-miss' | 'uncached' | 'unstable_cache'
  tags: string[]
  notes: string[]
}

type NextCacheModule = {
  cacheTag?: (...tags: string[]) => void
  unstable_cache?: <T extends (...args: any[]) => Promise<any>>(fn: T, keyParts?: string[], options?: { revalidate?: false | number; tags?: string[] }) => T
}
type NextHeadersModule = { draftMode?: () => Promise<{ isEnabled: boolean }> }

export interface ReaderInternals {
  /** Override module loading (tests). */
  loadNextCache?: () => Promise<NextCacheModule | null>
  loadNextHeaders?: () => Promise<NextHeadersModule | null>
  onRead?: (info: ReadInfo) => void
}

async function defaultLoadNextCache(): Promise<NextCacheModule | null> {
  try {
    return (await import('next/cache.js')) as NextCacheModule
  } catch {
    return null
  }
}

async function defaultLoadNextHeaders(): Promise<NextHeadersModule | null> {
  try {
    return (await import('next/headers.js')) as NextHeadersModule
  } catch {
    return null
  }
}

/** Marks reads made by the reader so the plugin's opt-in read hooks leave them alone. */
const READER_CONTEXT = { [READ_CONTEXT_KEY]: 'reader' }

type ScopeState = 'disabled' | 'outside' | 'scope' | 'unavailable'

export interface Cache {
  /** `payload.find`, tagged with exactly what it read. */
  find<TSlug extends CollectionSlug>(args: FindArgs<TSlug>): Promise<PaginatedDocs<DataFromCollectionSlug<TSlug>>>
  /** First document matching `where`, or null. */
  findOne<TSlug extends CollectionSlug>(
    args: Omit<FindArgs<TSlug>, 'limit' | 'page' | 'pagination'>,
  ): Promise<DataFromCollectionSlug<TSlug> | null>
  /** `payload.findByID`, returning null when not found or not readable. */
  findByID<TSlug extends CollectionSlug>(args: FindByIDArgs<TSlug>): Promise<DataFromCollectionSlug<TSlug> | null>
  /** `payload.findGlobal`. */
  findGlobal<TSlug extends GlobalSlug>(args: FindGlobalArgs<TSlug>): Promise<DataFromGlobalSlug<TSlug>>
  /** `payload.count`. */
  count<TSlug extends CollectionSlug>(args: CountArgs<TSlug>): Promise<{ totalDocs: number }>
  /**
   * Attach tags to the current `"use cache"` scope (for data that is not read through this
   * object, e.g. a hand-written query). Accepts tags built with `cache.tags`.
   */
  tag(...tags: string[]): Promise<void>
  /** The tag builders, configured with the plugin's prefix and namespace. */
  tags(): Promise<Tagger>
  /** The Payload instance. */
  payload(): Promise<any>
}

/**
 * Create the cached Payload reader for your Next.js app. Call it once in a module and import it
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
 *   'use cache'
 *   return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } }, depth: 2 })
 * }
 * ```
 */
export function createCache(options: CreateCacheOptions, internals: ReaderInternals = {}): Cache {
  if (!options.config && !options.payload) {
    throw new Error('[payload-cache] createCache needs `config` (your Payload config) or `payload`')
  }
  const loadNextCache = internals.loadNextCache ?? defaultLoadNextCache
  const loadNextHeaders = internals.loadNextHeaders ?? defaultLoadNextHeaders

  let payloadPromise: Promise<any> | undefined
  const getPayloadInstance = (): Promise<any> => {
    if (!payloadPromise) {
      payloadPromise = (async () => {
        if (options.payload) return typeof options.payload === 'function' ? options.payload() : options.payload
        const { getPayload } = await import('payload')
        return getPayload({ config: await options.config! })
      })()
      payloadPromise.catch(() => {
        payloadPromise = undefined
      })
    }
    return payloadPromise
  }

  const taggers = new WeakMap<object, Tagger>()
  const taggerFor = (config: any): Tagger => {
    let t = taggers.get(config)
    if (!t) {
      const shared = readSharedOptions(config)
      t = createTagger({ namespace: shared.namespace, prefix: shared.prefix })
      taggers.set(config, t)
    }
    return t
  }

  const probe = (mod: NextCacheModule | null, tag: string): ScopeState => {
    if (!mod?.cacheTag) return mod ? 'disabled' : 'unavailable'
    try {
      mod.cacheTag(tag)
      return 'scope'
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return /cacheComponents|dynamicIO|experimental/i.test(message) ? 'disabled' : 'outside'
    }
  }

  const isDraft = async (): Promise<boolean> => {
    if (options.draftMode === false) return false
    const mod = await loadNextHeaders()
    if (!mod?.draftMode) return false
    try {
      return (await mod.draftMode()).isEnabled
    } catch {
      return false
    }
  }

  async function run<T>(
    op: ReadOperation,
    args: { depth?: number; locale?: string; overrideAccess?: boolean },
    exec: (payload: any, extra: { draft: boolean; overrideAccess: boolean }) => Promise<T>,
    /** Shape the result for tagging (e.g. a single document as a list). */
    forTags: (result: T) => unknown = (r) => r,
  ): Promise<T> {
    const payload = await getPayloadInstance()
    const config = payload.config
    const shared = readSharedOptions(config)
    const tagger = taggerFor(config)
    const log = createLogger(payload.logger, options.debug ?? shared.debug)
    const index = getSchemaIndex(config)
    const overrideAccess = args.overrideAccess ?? options.access === 'override'
    const ctx = {
      index,
      locale: args.locale ?? index.locales?.defaultLocale ?? null,
      localeTags: shared.localeTags,
      tagBudget: options.tagBudget ?? shared.tagBudget,
      tagger,
    }
    const report = (mode: ReadInfo['mode'], result: Pick<ReadTagResult, 'notes' | 'tags'>) => {
      internals.onRead?.({ mode, notes: result.notes, op, tags: result.tags })
      if (options.debug ?? shared.debug) {
        log.debug(`read ${describe(op)} [${mode}] ${result.tags.length} tags`, { notes: result.notes, tags: result.tags })
      }
    }

    const nextCache = await loadNextCache()
    const state = shared.enabled ? probe(nextCache, tagger.all()) : 'unavailable'

    const store = shared.enabled ? options.store : undefined
    const readThroughStore = async (): Promise<{ result: T; tags: ReadTagResult | null }> => {
      if (!store) return { result: await exec(payload, { draft: false, overrideAccess }), tags: null }
      const key = `${tagger.base}:r:${await hashKey(describe(op), args, overrideAccess)}`
      let hit: unknown
      try {
        hit = await store.get(key)
      } catch (error) {
        log.warn(`store ${store.name} get failed, reading through: ${String(error)}`)
      }
      if (hit !== undefined && hit !== null && typeof hit === 'object' && 'v' in (hit as object)) {
        const entry = hit as { t: string[]; v: T }
        report('store-hit', { notes: [], tags: entry.t })
        return { result: entry.v, tags: { collapsed: [], documents: new Map(), notes: [], tags: entry.t } }
      }
      const result = await exec(payload, { draft: false, overrideAccess })
      const tags = computeReadTags(ctx, op, forTags(result))
      try {
        await store.set(key, { t: tags.tags, v: result }, { tags: tags.tags })
      } catch (error) {
        log.warn(`store ${store.name} set failed: ${String(error)}`)
      }
      report('store-miss', tags)
      return { result, tags }
    }

    if (state === 'scope') {
      if (await isDraft()) {
        report('draft', { notes: [], tags: [] })
        return exec(payload, { draft: true, overrideAccess: true })
      }
      const { result, tags: stored } = await readThroughStore()
      const tags = stored ?? computeReadTags(ctx, op, forTags(result))
      nextCache!.cacheTag!(...tags.tags)
      if (!stored) report('scope', tags)
      return result
    }

    if (store) {
      if (await isDraft()) {
        report('draft', { notes: [], tags: [] })
        return exec(payload, { draft: true, overrideAccess: true })
      }
      return (await readThroughStore()).result
    }

    const wantUnstable =
      options.backend === 'unstable_cache' || ((options.backend ?? 'auto') === 'auto' && state === 'disabled')
    if (state === 'disabled' && shared.enabled) {
      infoOnce(
        log,
        'cache-components-off',
        `cacheTag() reports that Cache Components is off, so reads use ${wantUnstable ? 'unstable_cache with collection-level tags' : 'no cache'}. ` +
          `If next.config enables cacheComponents, make sure 'payload-cache' is NOT listed in serverExternalPackages: ` +
          `externalized packages cannot see the flag and their tags would be lost.`,
      )
    }
    if (wantUnstable && nextCache?.unstable_cache) {
      if (await isDraft()) {
        report('draft', { notes: [], tags: [] })
        return exec(payload, { draft: true, overrideAccess: true })
      }
      const tags = preReadTags(ctx, op, args.depth ?? config.defaultDepth ?? 2)
      const key = [tagger.base, describe(op), stableStringify({ args, overrideAccess })]
      const cached = nextCache.unstable_cache(() => exec(payload, { draft: false, overrideAccess }), key, {
        revalidate: options.revalidate ?? false,
        tags,
      })
      report('unstable_cache', { notes: [], tags })
      return cached()
    }

    if (state === 'outside' && shared.enabled && options.backend !== 'none') {
      warnOnce(
        log,
        'outside-scope',
        `${describe(op)} ran outside a "use cache" scope, so it was not cached. ` +
          `Call cms.* from a function or component marked "use cache" (or "use cache: remote").`,
      )
    }
    const result = await exec(payload, { draft: false, overrideAccess })
    report('uncached', { notes: [], tags: [] })
    return result
  }

  const pick = (args: Record<string, any>, keys: string[]) => {
    const out: Record<string, any> = {}
    for (const k of keys) if (args[k] !== undefined) out[k] = args[k]
    return out
  }
  const COMMON = ['depth', 'locale', 'fallbackLocale', 'select', 'populate']

  return {
    count: (args) =>
      run({ collection: args.collection, kind: 'count', trash: args.trash, where: args.where }, args, (payload, extra) =>
        payload.count({ ...pick(args as any, ['collection', 'where', 'locale', 'trash']), overrideAccess: extra.overrideAccess,
            context: READER_CONTEXT, ...(extra.draft ? { draft: true } : {}) }),
      ),

    find: (args) =>
      run(
        { collection: args.collection, kind: 'find', sort: args.sort, trash: args.trash, where: args.where },
        args,
        (payload, extra) =>
          payload.find({
            ...pick(args as any, ['collection', 'where', 'sort', 'limit', 'page', 'pagination', 'joins', 'trash', ...COMMON]),
            draft: extra.draft,
            overrideAccess: extra.overrideAccess,
            context: READER_CONTEXT,
          }),
      ),

    findByID: (args) =>
      run({ collection: args.collection, id: args.id, kind: 'findByID' }, args, async (payload, extra) => {
        const doc = await payload.findByID({
          ...pick(args as any, ['collection', 'id', 'joins', 'trash', ...COMMON]),
          disableErrors: true,
          draft: extra.draft,
          overrideAccess: extra.overrideAccess,
            context: READER_CONTEXT,
        })
        return doc ?? null
      }),

    findGlobal: (args) =>
      run({ kind: 'findGlobal', slug: args.slug }, args, (payload, extra) =>
        payload.findGlobal({
          ...pick(args as any, ['slug', ...COMMON]),
          draft: extra.draft,
          overrideAccess: extra.overrideAccess,
            context: READER_CONTEXT,
        }),
      ),

    findOne: (args) =>
      run(
        { collection: args.collection, kind: 'find', sort: args.sort, trash: args.trash, where: args.where },
        args,
        async (payload, extra) => {
          const res = await payload.find({
            ...pick(args as any, ['collection', 'where', 'sort', 'joins', 'trash', ...COMMON]),
            draft: extra.draft,
            limit: 1,
            overrideAccess: extra.overrideAccess,
            context: READER_CONTEXT,
            pagination: false,
          })
          return res.docs[0] ?? null
        },
        (doc) => (doc ? [doc] : []),
      ),

    payload: getPayloadInstance,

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
  } as Cache
}

/** Collision-resistant key (a collision here would serve the wrong data, unlike tag hashes). */
async function hashKey(name: string, args: unknown, overrideAccess: boolean): Promise<string> {
  const data = new TextEncoder().encode(stableStringify([name, args, overrideAccess]))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function describe(op: ReadOperation): string {
  switch (op.kind) {
    case 'findGlobal':
      return `findGlobal(${op.slug})`
    case 'findByID':
      return `findByID(${op.collection}, ${String(op.id)})`
    default:
      return `${op.kind}(${op.collection})`
  }
}
