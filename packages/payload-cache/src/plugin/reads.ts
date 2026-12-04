/**
 * Opt-in caching for reads that do not go through `createCache`:
 *
 * - `read.tag`: Local API reads inside `"use cache"` get the same precise tags `createCache`
 *   attaches (collection `afterOperation`, global `afterRead`).
 * - `read.http`: reads served through `createPublicApiRoute` record their tags so the route can
 *   send CDN cache headers.
 * - `read.localApi` (experimental): `payload.find` & co. called while rendering a page are wrapped
 *   in `unstable_cache` with collection-level tags.
 *
 * Nothing here runs unless one of those options is set (see `ReadCaching.active`).
 */
import type { PayloadCacheOptions, ResolvedReadOptions } from '../core/options.js'
import type { ReadOperation, ReadTagContext } from '../core/read-tags.js'
import type { Logger } from '../core/types.js'
import type { WorkInfo } from './next-env.js'
import type { CacheRuntime } from './runtime.js'

import { stableStringify } from '../core/hash.js'
import { infoOnce, warnOnce } from '../core/logger.js'
import { readSharedOptions, resolveReadOptions } from '../core/options.js'
import { computeReadTags, preReadTags } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import { currentHttpScope, recordHttpRead } from './http-scope.js'
import { nextEnv } from './next-env.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** `req.context` key that marks reads made by `createCache` (and by the Local API wrapper). */
export const READ_CONTEXT_KEY = 'payloadCacheRead'

const READ_OPERATIONS = new Set(['count', 'find', 'findByID', 'findDistinct'])

type Kind = 'collection' | 'global'

interface ReadEvent {
  draft: boolean
  kind: Kind
  op: ReadOperation
  overrideAccess: boolean | undefined
  req: any
  result: unknown
  slug: string
}

export class ReadCaching {
  private readonly resolved = new Map<string, null | ResolvedReadOptions>()
  /** Globals read with `draft: true` in the current request (global afterRead has no draft flag). */
  private readonly globalDrafts = new WeakMap<object, Set<string>>()

  constructor(
    private readonly runtime: CacheRuntime,
    private readonly options: PayloadCacheOptions,
  ) {}

  /** Whether any read caching is configured, globally or for one collection or global. */
  get active(): boolean {
    return this.configured((r) => Boolean(r.tag || r.http || r.localApi))
  }

  /** Whether the experimental Local API caching is configured anywhere. */
  get localApiActive(): boolean {
    return this.configured((r) => Boolean(r.localApi))
  }

  private configured(test: (read: NonNullable<PayloadCacheOptions['read']>) => boolean): boolean {
    const entries = [...Object.values(this.options.collections ?? {}), ...Object.values(this.options.globals ?? {})]
    const reads = [this.options.read, ...entries.map((e) => (typeof e === 'object' ? e.read : undefined))]
    return reads.some((r) => r !== undefined && test(r))
  }

  /** Resolved read options of a tracked collection or global, or null when it is not tracked. */
  readOptions(kind: Kind, slug: string): null | ResolvedReadOptions {
    const key = `${kind}:${slug}`
    if (!this.resolved.has(key)) {
      const entity = kind === 'collection' ? this.runtime.collectionOptions(slug) : this.runtime.globalOptions(slug)
      this.resolved.set(key, entity ? resolveReadOptions(this.options.read, entity.read) : null)
    }
    return this.resolved.get(key) ?? null
  }

  // ---------------------------------------------------------------- hooks

  /**
   * `findByID` returns null without running `afterOperation` when the document is missing or not
   * readable (`disableErrors`). Tag the document before the read, so a cached "not found" is
   * invalidated when the document appears.
   */
  collectionBeforeOperation = async ({ args, collection, operation, req }: any) => {
    if (operation !== 'read' || args?.id === undefined || !req || isOwnRead(req) || (args.currentDepth ?? 0) > 0) return args
    if (currentHttpScope() || !this.readOptions('collection', collection.slug)?.tag) return args
    await this.tagInScope(req, {
      draft: args.draft === true,
      kind: 'collection',
      op: { collection: collection.slug, id: args.id, kind: 'findByID' },
      overrideAccess: args.overrideAccess,
      req,
      result: null,
      slug: collection.slug,
    })
    return args
  }

  collectionAfterOperation = async ({ args, collection, operation, req, result }: any) => {
    if (!READ_OPERATIONS.has(operation) || !req || isOwnRead(req) || (args?.currentDepth ?? 0) > 0) return result
    const slug: string = collection.slug
    const op: ReadOperation =
      operation === 'findByID'
        ? { collection: slug, id: args.id, kind: 'findByID' }
        : operation === 'count'
          ? { collection: slug, kind: 'count', trash: args.trash, where: args.where }
          : operation === 'findDistinct'
            ? // Distinct values of a field: depends on that field in every matching document (a field
              // tag, like sorting by it) and on documents joining or leaving (membership).
              { collection: slug, kind: 'find', sort: args.field, trash: args.trash, where: args.where }
            : { collection: slug, kind: 'find', sort: args.sort, trash: args.trash, where: args.where }
    const shaped = operation === 'findDistinct' ? { docs: [] } : result
    await this.onRead({
      draft: args.draft === true,
      kind: 'collection',
      op,
      overrideAccess: args.overrideAccess,
      req,
      result: shaped,
      slug,
    })
    return result
  }

  globalBeforeOperation = ({ args, global, operation, req }: any) => {
    if (operation !== 'read' || !req) return args
    let drafts = this.globalDrafts.get(req)
    if (!drafts) {
      drafts = new Set()
      this.globalDrafts.set(req, drafts)
    }
    if (args?.draft === true) drafts.add(global.slug)
    else drafts.delete(global.slug)
    return args
  }

  globalAfterRead = async ({ doc, global, overrideAccess, req }: any) => {
    if (!req || isOwnRead(req)) return doc
    await this.onRead({
      draft: this.globalDrafts.get(req)?.has(global.slug) ?? false,
      kind: 'global',
      op: { kind: 'findGlobal', slug: global.slug },
      overrideAccess,
      req,
      result: doc,
      slug: global.slug,
    })
    return doc
  }

  private async onRead(event: ReadEvent): Promise<void> {
    const opts = this.readOptions(event.kind, event.slug)
    const scope = currentHttpScope()
    if (scope) {
      const reason = event.draft ? 'draft read' : event.req.user ? 'read with a user' : undefined
      const tags = reason || !opts?.http ? [] : this.tagsFor(event).tags
      recordHttpRead(scope, reason ? { http: opts?.http ?? null, reason, tags } : { http: opts?.http ?? null, tags })
      return
    }
    if (!opts?.tag) return
    const work = await nextEnv().work()
    // localApi caches render reads itself; only plain `tag` leaves them uncached.
    if (work.kind === 'render' && !opts.localApi) this.noticeUncached(event, work.route)
    await this.tagInScope(event.req, event, work)
  }

  /**
   * A read of an opted-in collection while rendering a page, outside `"use cache"`: Next.js does
   * not cache it, so the page renders on every request. Easy to miss after turning on `read.tag`,
   * so say it once per route and collection in development (always in debug mode).
   */
  private noticeUncached(event: ReadEvent, route: string | undefined): void {
    const payload = event.req.payload
    if (!route || isAdminRoute(route, payload.config?.routes?.admin ?? '/admin')) return
    const log = this.runtime.log(payload)
    const message =
      `${describe(event.op)} on ${route} ran outside "use cache", so it is not cached and the page renders on every request. ` +
      `Move it into a "use cache" function or component to cache the page (see docs/caching-pages.md).`
    if (process.env.NODE_ENV !== 'production') infoOnce(log, `uncached:${route}:${event.slug}`, message)
    else log.debug(message)
  }

  /** Attach the read's tags when it runs inside a `"use cache"` scope; otherwise do nothing. */
  private async tagInScope(req: any, event: ReadEvent, known?: WorkInfo): Promise<void> {
    const work = known ?? (await nextEnv().work())
    if (work.kind !== 'cache-scope') return
    const next = await nextEnv().loadCache()
    if (!next?.cacheTag) return
    const log = this.runtime.log(req.payload)
    if (event.result !== null) this.warnUnsafe(log, event)
    const { tags } = this.tagsFor(event)
    // Inside a cache scope cacheTag does not throw; a failure here is a Next.js change.
    next.cacheTag(...tags)
    log.debug(`tagged ${describe(event.op)} [auto] ${tags.length} tags`, { tags })
  }

  private tagsFor(event: ReadEvent) {
    return computeReadTags(this.tagContext(event.req.payload, event.req.locale), event.op, event.result)
  }

  private tagContext(payload: any, locale: unknown): ReadTagContext {
    const config = payload.config
    const shared = readSharedOptions(config)
    const index = getSchemaIndex(config)
    return {
      index,
      locale: typeof locale === 'string' ? locale : (index.locales?.defaultLocale ?? null),
      localeTags: shared.localeTags,
      tagBudget: shared.tagBudget,
      tagger: this.runtime.tagger,
    }
  }

  private warnUnsafe(log: Logger, event: ReadEvent): void {
    if (event.draft) {
      warnOnce(
        log,
        `auto-draft:${event.slug}`,
        `a "use cache" scope read ${event.slug} with draft: true. Drafts are then cached for every visitor ` +
          `and draft saves do not refresh them. Read drafts outside "use cache" (Next.js draft mode skips the cache).`,
      )
    }
    if (event.req.user && event.overrideAccess === false) {
      warnOnce(
        log,
        `auto-user:${event.slug}`,
        `a "use cache" scope read ${event.slug} as a logged-in user. The result depends on that user but is ` +
          `cached for every visitor. Read without a user (or use createCache, which reads as the public).`,
      )
    }
  }

  // ---------------------------------------------------------------- Local API (experimental)

  /** Wrap the instance's Local API read methods. Idempotent. */
  patchLocalApi(payload: any): void {
    if (payload[PATCHED]) return
    payload[PATCHED] = true
    const adminRoute: string = payload.config?.routes?.admin ?? '/admin'
    for (const method of ['find', 'findByID', 'count', 'findGlobal'] as const) {
      const original = payload[method]
      if (typeof original !== 'function') continue
      const bound = original.bind(payload)
      payload[method] = (args: any) => this.cachedLocalRead({ adminRoute, args, method, original: bound, payload })
    }
  }

  private async cachedLocalRead({
    adminRoute,
    args,
    method,
    original,
    payload,
  }: {
    adminRoute: string
    args: any
    method: 'count' | 'find' | 'findByID' | 'findGlobal'
    original: (args: any) => Promise<any>
    payload: any
  }): Promise<any> {
    const kind: Kind = method === 'findGlobal' ? 'global' : 'collection'
    const slug: unknown = kind === 'global' ? args?.slug : args?.collection
    if (typeof slug !== 'string' || !this.localApiEligible(args)) return original(args)
    const opts = this.readOptions(kind, slug)
    if (!opts?.localApi) return original(args)
    const work = await nextEnv().work()
    if (work.kind !== 'render' || isAdminRoute(work.route, adminRoute)) return original(args)
    const next = await nextEnv().loadCache()
    if (!next?.unstable_cache) return original(args)

    const op: ReadOperation =
      method === 'findGlobal'
        ? { kind: 'findGlobal', slug }
        : method === 'findByID'
          ? { collection: slug, id: args.id, kind: 'findByID' }
          : method === 'count'
            ? { collection: slug, kind: 'count', trash: args.trash, where: args.where }
            : { collection: slug, kind: 'find', sort: args.sort, trash: args.trash, where: args.where }
    const ctx = this.tagContext(payload, args.locale)
    const tags = preReadTags(ctx, op, args.depth ?? payload.config.defaultDepth ?? 2)
    const key = [this.runtime.tagger.base, 'local-api', method, stableStringify(args)]
    const run = () => original({ ...args, context: { ...(args.context ?? {}), [READ_CONTEXT_KEY]: 'local-api' } })
    this.runtime.log(payload).debug(`cached ${describe(op)} [local-api] ${tags.length} tags`, { tags })
    return next.unstable_cache(run, key, { revalidate: opts.localApi.revalidate, tags })()
  }

  /** Reads that depend on who asks, or that run inside another operation, are never cached. */
  private localApiEligible(args: any): boolean {
    if (!args || typeof args !== 'object') return false
    if (args.req || args.user || args.draft === true || args.showHiddenFields === true) return false
    return !args.context?.[READ_CONTEXT_KEY]
  }
}

const PATCHED = Symbol.for('payload-cache.local-api-patched')

function isOwnRead(req: any): boolean {
  return Boolean(req?.context?.[READ_CONTEXT_KEY])
}

function isAdminRoute(route: string | undefined, adminRoute: string): boolean {
  if (!route) return false
  const path = route.replace(/\/\([^/]+\)/g, '') // drop route groups: /(payload)/admin/... -> /admin/...
  return path === adminRoute || path.startsWith(`${adminRoute}/`)
}

function describe(op: ReadOperation): string {
  return op.kind === 'findGlobal' ? `findGlobal(${op.slug})` : op.kind === 'findByID' ? `findByID(${op.collection}, ${String(op.id)})` : `${op.kind}(${op.collection})`
}
