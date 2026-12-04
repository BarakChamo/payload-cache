import type { CollectionCacheOptions, PayloadCacheOptions } from '../core/options.js'
import type { Tagger } from '../core/tags.js'
import type { InvalidationBatch, Logger } from '../core/types.js'
import type { ChangeEvent, WriteInput } from '../core/write-tags.js'

import { createLogger } from '../core/logger.js'
import { envFlag, isTrackedByDefault } from '../core/options.js'
import { getSchemaIndex } from '../core/schema.js'
import { createTagger } from '../core/tags.js'
import { computeWriteTags } from '../core/write-tags.js'
import { nextTransport } from '../transports/next.js'
import { Dispatcher } from './dispatcher.js'
import { readCollectionSnapshot, readGlobalSnapshot } from './snapshot.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

interface RequestState {
  before: Map<string, Promise<null | Record<string, any> | undefined>>
  soft: Set<string>
  hard: Set<string>
  events: ChangeEvent[]
  immediate: boolean
  /** Open bulk operations (`update`/`delete` with `where`) on this request. */
  bulkDepth: number
  /** Collections whose current operation is an autosave (never changes public state). */
  autosave: Set<string>
}

const BULK_OPERATIONS = new Set(['delete', 'update'])
export const WRITE_OPERATIONS = new Set([
  'create',
  'delete',
  'deleteByID',
  'duplicate',
  'renameFile',
  'restoreVersion',
  'update',
  'updateByID',
])

export type RequestCacheContext = false | { immediate?: boolean; skip?: boolean }

/** Per-config runtime: options, tagger, dispatcher and per-request state. */
export class CacheRuntime {
  readonly tagger: Tagger
  private readonly states = new WeakMap<object, RequestState>()
  private dispatcherFor = new WeakMap<object, Dispatcher>()
  private readonly debug: boolean

  constructor(readonly options: PayloadCacheOptions) {
    this.tagger = createTagger({ namespace: options.namespace, prefix: options.prefix })
    this.debug = options.debug ?? envFlag('PAYLOAD_CACHE_DEBUG')
  }

  log(payload: any): Logger {
    return createLogger(payload?.logger, this.debug)
  }

  dispatcher(payload: any): Dispatcher {
    let d = this.dispatcherFor.get(payload)
    if (!d) {
      d = new Dispatcher({
        fallback: this.options.fallback ?? 'log',
        log: this.log(payload),
        onInvalidate: this.options.onInvalidate,
        profiles: {
          hard: this.options.profiles?.hard ?? { expire: 0 },
          soft: this.options.profiles?.soft ?? 'max',
        },
        transport: this.options.transport ?? nextTransport(),
      })
      this.dispatcherFor.set(payload, d)
    }
    return d
  }

  collectionOptions(slug: string): CollectionCacheOptions | null {
    const entry = this.options.collections?.[slug]
    if (entry === false) return null
    if (entry === true) return {}
    if (entry && typeof entry === 'object') return entry.enabled === false ? null : entry
    return isTrackedByDefault(slug) ? {} : null
  }

  globalOptions(slug: string): CollectionCacheOptions | null {
    const entry = this.options.globals?.[slug]
    if (entry === false) return null
    if (entry === true || entry === undefined) return {}
    return entry.enabled === false ? null : entry
  }

  skip(req: any): boolean {
    const ctx = req?.context?.payloadCache as RequestCacheContext | undefined
    return ctx === false || (typeof ctx === 'object' && ctx !== null && ctx.skip === true)
  }

  state(req: any): RequestState {
    let s = this.states.get(req)
    if (!s) {
      s = {
        autosave: new Set(),
        before: new Map(),
        bulkDepth: 0,
        events: [],
        hard: new Set(),
        immediate: false,
        soft: new Set(),
      }
      this.states.set(req, s)
    }
    const ctx = req?.context?.payloadCache as RequestCacheContext | undefined
    if (ctx && typeof ctx === 'object' && ctx.immediate) s.immediate = true
    return s
  }

  // ---------------------------------------------------------------- hooks

  beforeOperation = ({ args, collection, operation, req }: any) => {
    if (!req || this.skip(req) || !this.collectionOptions(collection.slug)) return args
    const s = this.state(req)
    // beforeOperation reports 'update'/'delete' for both single and bulk operations; only bulk
    // ones have a `where` and no `id`. afterOperation reports 'updateByID'/'deleteByID' for single.
    if (BULK_OPERATIONS.has(operation) && (args?.id === undefined || args?.id === null) && args?.where) s.bulkDepth++
    const autosave = args?.autosave === true || req.query?.autosave === 'true' || req.query?.autosave === true
    if (autosave && (operation === 'update' || operation === 'updateByID')) s.autosave.add(collection.slug)
    return args
  }

  collectionBeforeChange = async ({ collection, data, operation, originalDoc, req }: any) => {
    if (!req || this.skip(req) || !this.collectionOptions(collection.slug)) return data
    const s = this.state(req)
    if (s.autosave.has(collection.slug)) return data
    if (operation === 'update' && originalDoc?.id !== undefined) {
      const key = `${collection.slug}:${String(originalDoc.id)}`
      if (!s.before.has(key)) {
        const p = readCollectionSnapshot(req.payload, req, collection.slug, originalDoc.id)
        s.before.set(key, p)
        await p
      }
    }
    return data
  }

  collectionBeforeDelete = async ({ collection, id, req }: any) => {
    if (!req || this.skip(req) || !this.collectionOptions(collection.slug)) return
    const s = this.state(req)
    const key = `${collection.slug}:${String(id)}`
    if (!s.before.has(key)) {
      const p = readCollectionSnapshot(req.payload, req, collection.slug, id)
      s.before.set(key, p)
      await p
    }
  }

  collectionAfterChange = async ({ collection, doc, operation, previousDoc, req }: any) => {
    if (!req || this.skip(req)) return doc
    const opts = this.collectionOptions(collection.slug)
    if (!opts) return doc
    const s = this.state(req)
    if (s.autosave.has(collection.slug)) return doc
    const key = `${collection.slug}:${String(doc.id)}`
    const before = operation === 'create' ? null : await (s.before.get(key) ?? Promise.resolve(undefined))
    s.before.delete(key)
    const after = await readCollectionSnapshot(req.payload, req, collection.slug, doc.id)
    this.record(req, {
      after,
      before,
      entity: collection.slug,
      extra: opts.extraTags,
      immediate: opts.immediate === true,
      id: doc.id,
      kind: 'collection',
      operation,
      previousDoc,
      raw: doc,
    })
    if (s.bulkDepth === 0) await this.flush(req)
    return doc
  }

  collectionAfterDelete = async ({ collection, doc, id, req }: any) => {
    if (!req || this.skip(req)) return doc
    const opts = this.collectionOptions(collection.slug)
    if (!opts) return doc
    const s = this.state(req)
    const key = `${collection.slug}:${String(id ?? doc?.id)}`
    const before = await (s.before.get(key) ?? Promise.resolve(undefined))
    s.before.delete(key)
    this.record(req, {
      after: null,
      before: before === undefined ? doc : before,
      entity: collection.slug,
      extra: opts.extraTags,
      immediate: opts.immediate === true,
      id: id ?? doc?.id,
      kind: 'collection',
      operation: 'delete',
      previousDoc: doc,
      raw: doc,
    })
    if (s.bulkDepth === 0) await this.flush(req)
    return doc
  }

  afterOperation = async ({ collection, operation, req, result }: any) => {
    if (!req || this.skip(req) || !this.collectionOptions(collection.slug)) return result
    if (!WRITE_OPERATIONS.has(operation)) return result
    const s = this.state(req)
    if (BULK_OPERATIONS.has(operation) && s.bulkDepth > 0) s.bulkDepth--
    s.autosave.delete(collection.slug)
    if (s.bulkDepth === 0) await this.flush(req)
    return result
  }

  globalBeforeChange = async ({ data, global, req }: any) => {
    if (!req || this.skip(req) || !this.globalOptions(global.slug)) return data
    const s = this.state(req)
    const key = `global:${global.slug}`
    if (!s.before.has(key)) {
      const p = readGlobalSnapshot(req.payload, req, global.slug)
      s.before.set(key, p)
      await p
    }
    return data
  }

  globalAfterChange = async ({ doc, global, previousDoc, req }: any) => {
    if (!req || this.skip(req)) return doc
    const opts = this.globalOptions(global.slug)
    if (!opts) return doc
    const s = this.state(req)
    const key = `global:${global.slug}`
    const before = await (s.before.get(key) ?? Promise.resolve(undefined))
    s.before.delete(key)
    const after = await readGlobalSnapshot(req.payload, req, global.slug)
    this.record(req, {
      after,
      before,
      entity: global.slug,
      extra: opts.extraTags,
      immediate: opts.immediate === true,
      kind: 'global',
      operation: 'update',
      previousDoc,
      raw: doc,
    })
    await this.flush(req)
    return doc
  }

  // ---------------------------------------------------------------- core

  private record(
    req: any,
    input: {
      after: null | Record<string, any> | undefined
      before: null | Record<string, any> | undefined
      entity: string
      extra: CollectionCacheOptions['extraTags']
      immediate: boolean
      id?: number | string
      kind: 'collection' | 'global'
      operation: 'create' | 'delete' | 'update'
      previousDoc: any
      raw: any
    },
  ) {
    const payload = req.payload
    const index = getSchemaIndex(payload.config)
    const entity = input.kind === 'collection' ? index.collections.get(input.entity) : index.globals.get(input.entity)
    if (!entity) return
    const s = this.state(req)
    const localeTags = this.options.localeTags ?? Boolean(index.locales)
    const log = this.log(payload)

    if (input.before === undefined || input.after === undefined) {
      // A snapshot could not be read. Invalidate coarsely rather than risk serving stale data.
      log.warn(`could not read the ${input.kind} ${input.entity} snapshot; invalidating coarsely`)
      if (input.kind === 'collection') {
        s.soft.add(this.tagger.collection(input.entity))
        s.soft.add(this.tagger.membership(input.entity))
        s.hard.add(this.tagger.doc(input.entity, input.id!))
      } else {
        s.hard.add(this.tagger.global(input.entity))
      }
      return
    }

    const write: WriteInput = {
      after: input.after,
      before: input.before,
      entity,
      id: input.id,
      operation: input.operation,
    }
    const result = computeWriteTags({ index, localeTags, tagger: this.tagger }, write)
    if (!result.event) {
      log.debug(`no public change for ${input.kind} ${input.entity}${input.id !== undefined ? `:${input.id}` : ''}`)
      return
    }
    // Collections marked `immediate` never serve stale: every tag goes to the hard profile.
    for (const t of result.soft) (input.immediate ? s.hard : s.soft).add(t)
    for (const t of result.hard) s.hard.add(t)
    s.events.push(result.event)

    const extra = input.extra
    if (extra) {
      const names = typeof extra === 'function' ? extra({ doc: input.raw, previousDoc: input.previousDoc }) : extra
      for (const name of names) (input.immediate ? s.hard : s.soft).add(this.tagger.custom(name))
    }
    log.debug(`${result.event.kind} ${input.kind} ${input.entity}${input.id !== undefined ? `:${input.id}` : ''}`, {
      hard: [...result.hard],
      paths: result.event.paths,
      soft: [...result.soft],
    })
  }

  /** Send everything recorded on this request so far. */
  async flush(req: any): Promise<void> {
    const s = this.states.get(req)
    if (!s || (s.soft.size === 0 && s.hard.size === 0)) return
    for (const t of s.hard) s.soft.delete(t)
    const batch: InvalidationBatch = {
      events: s.events.splice(0),
      hard: [...s.hard],
      immediate: s.immediate || undefined,
      reason: 'write',
      soft: [...s.soft],
    }
    s.soft.clear()
    s.hard.clear()
    await this.dispatcher(req.payload).dispatch(batch, req.payload, req)
  }

  /** Purge by scope (admin panel, endpoint, scripts). */
  async purge(
    payload: any,
    req: any,
    scope: { all: true } | { collection: string; id?: number | string } | { global: string } | { tags: string[] },
    hard = false,
  ): Promise<string[]> {
    let tags: string[]
    if ('all' in scope) tags = [this.tagger.all()]
    else if ('tags' in scope) tags = scope.tags
    else if ('global' in scope) tags = [this.tagger.global(scope.global)]
    else if (scope.id !== undefined) {
      const index = getSchemaIndex(payload.config)
      tags = [this.tagger.doc(scope.collection, scope.id)]
      for (const l of index.locales?.codes ?? []) tags.push(this.tagger.doc(scope.collection, scope.id, l))
    } else tags = [this.tagger.scope(scope.collection)]
    const batch: InvalidationBatch = {
      events: [],
      hard: hard ? tags : [],
      reason: 'manual',
      soft: hard ? [] : tags,
    }
    await this.dispatcher(payload).dispatch(batch, payload, req)
    return tags
  }
}
