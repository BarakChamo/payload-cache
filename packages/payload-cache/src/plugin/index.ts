import type { PayloadCacheOptions, ResolvedSharedOptions } from '../core/options.js'
import type { InvalidationBatch } from '../core/types.js'

import { envFlag, SHARED_OPTIONS_KEY } from '../core/options.js'
import { coarseTags } from '../core/read-tags.js'
import { MAX_TAGS_PER_READ } from '../core/tags.js'
import { getSchemaIndex } from '../core/schema.js'
import { nextTransport } from '../transports/next.js'
import { JOB_TASK_SLUG } from './dispatcher.js'
import { ReadCaching } from './reads.js'
import { CacheRuntime } from './runtime.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const PLUGIN_SLUG = 'payload-cache'

type Config = Record<string, any>
type PayloadConfig = import('payload').Config
type PayloadPlugin = import('payload').Plugin

function append<T>(list: T[] | undefined, item: T): T[] {
  return [...(list ?? []), item]
}

function prepend<T>(list: T[] | undefined, item: T): T[] {
  return [item, ...(list ?? [])]
}

/** Resolve the runtime that `payloadCache()` attached to a (sanitized) config. */
export function getRuntime(configOrPayload: any): CacheRuntime | undefined {
  const config = configOrPayload?.config ?? configOrPayload
  const fn = config?.custom?.[SHARED_OPTIONS_KEY]?.runtime
  return typeof fn === 'function' ? fn() : undefined
}

async function readJSON(req: any): Promise<any> {
  if (req.data && typeof req.data === 'object') return req.data
  if (typeof req.json === 'function') {
    try {
      return await req.json()
    } catch {
      return {}
    }
  }
  return {}
}

/**
 * Payload plugin: tracks writes to every collection and global, diffs their public state, and
 * invalidates exactly the cache tags whose content changed.
 *
 * ```ts
 * import { payloadCache } from 'payload-cache'
 *
 * export default buildConfig({
 *   plugins: [payloadCache()],
 * })
 * ```
 */
export function payloadCache(options: PayloadCacheOptions = {}): PayloadPlugin {
  const plugin = (incomingConfig: PayloadConfig): PayloadConfig => {
    const incoming = incomingConfig as Config
    const enabled = options.enabled !== false && !envFlag('PAYLOAD_CACHE_DISABLED')
    const runtime = new CacheRuntime(options)
    const reads = new ReadCaching(runtime, options)

    const shared: ResolvedSharedOptions & {
      coarseTags: (config: any, tags: ReadonlySet<string>) => string[]
      readOptions: ReadCaching['readOptions']
      runtime: () => CacheRuntime
    } = {
      coarseTags: (config, tags) => coarseTags(runtime.tagger, getSchemaIndex(config).collections.keys(), tags),
      debug: options.debug ?? envFlag('PAYLOAD_CACHE_DEBUG'),
      enabled,
      localeTags: options.localeTags ?? Boolean(incoming.localization),
      namespace: options.namespace,
      prefix: options.prefix ?? 'pc',
      readOptions: (kind, slug) => reads.readOptions(kind, slug),
      runtime: () => runtime,
      tagBudget: options.read?.tagBudget ?? 32,
    }

    const config: Config = {
      ...incoming,
      custom: { ...(incoming.custom ?? {}), [SHARED_OPTIONS_KEY]: shared },
    }
    if (!enabled) return config as PayloadConfig

    config.collections = (incoming.collections ?? []).map((collection: any) => ({
      ...collection,
      hooks: {
        ...(collection.hooks ?? {}),
        afterChange: append(collection.hooks?.afterChange, runtime.collectionAfterChange),
        afterDelete: append(collection.hooks?.afterDelete, runtime.collectionAfterDelete),
        afterOperation: reads.active
          ? append(append(collection.hooks?.afterOperation, runtime.afterOperation), reads.collectionAfterOperation)
          : append(collection.hooks?.afterOperation, runtime.afterOperation),
        // Run before other hooks so the snapshot reflects the stored document.
        beforeChange: prepend(collection.hooks?.beforeChange, runtime.collectionBeforeChange),
        beforeDelete: prepend(collection.hooks?.beforeDelete, runtime.collectionBeforeDelete),
        beforeOperation: reads.active
          ? append(prepend(collection.hooks?.beforeOperation, runtime.beforeOperation), reads.collectionBeforeOperation)
          : prepend(collection.hooks?.beforeOperation, runtime.beforeOperation),
      },
    }))

    config.globals = (incoming.globals ?? []).map((global: any) => ({
      ...global,
      hooks: {
        ...(global.hooks ?? {}),
        afterChange: append(global.hooks?.afterChange, runtime.globalAfterChange),
        beforeChange: prepend(global.hooks?.beforeChange, runtime.globalBeforeChange),
        ...(reads.active
          ? {
              afterRead: append(global.hooks?.afterRead, reads.globalAfterRead),
              beforeOperation: append(global.hooks?.beforeOperation, reads.globalBeforeOperation),
            }
          : {}),
      },
    }))

    const canPurge = async (req: any): Promise<boolean> => {
      if (options.admin?.access) return Boolean(await options.admin.access({ req }))
      const userSlug = req.payload?.config?.admin?.user
      return Boolean(req.user && (!userSlug || req.user.collection === userSlug))
    }

    config.endpoints = [
      ...(incoming.endpoints ?? []),
      {
        handler: async (req: any) => {
          if (!(await canPurge(req))) return Response.json({ error: 'Forbidden' }, { status: 403 })
          // Same-origin check against CSRF: browsers always send Origin on cross-site POSTs.
          const origin = req.headers?.get?.('origin')
          const host = req.headers?.get?.('host')
          if (origin && host && new URL(origin).host !== host) {
            return Response.json({ error: 'Cross-origin purge rejected' }, { status: 403 })
          }
          const body = await readJSON(req)
          const hard = body?.hard === true
          let scope: any
          if (body?.all === true) scope = { all: true }
          else if (typeof body?.global === 'string') scope = { global: body.global }
          else if (typeof body?.collection === 'string') scope = { collection: body.collection, id: body.id }
          else if (Array.isArray(body?.tags)) {
            scope = { tags: body.tags.filter((t: unknown) => typeof t === 'string' && runtime.tagger.owns(t)) }
          } else {
            return Response.json(
              { error: 'Body must contain one of: { all: true }, { collection, id? }, { global }, { tags }' },
              { status: 400 },
            )
          }
          const tags = await runtime.purge(req.payload, req, scope, hard)
          return Response.json({ hard, ok: true, tags })
        },
        method: 'post',
        path: '/payload-cache/purge',
      },
      {
        handler: async (req: any) => {
          if (!(await canPurge(req))) return Response.json({ error: 'Forbidden' }, { status: 403 })
          const index = getSchemaIndex(req.payload.config)
          const collections = [...index.collections.keys()].filter((s) => runtime.collectionOptions(s))
          const globals = [...index.globals.keys()].filter((s) => runtime.globalOptions(s))
          // Which opt-in read modes apply where, as resolved (plugin-wide `read` plus overrides).
          const modes = (kind: 'collection' | 'global', slugs: string[]) =>
            Object.fromEntries(
              slugs.flatMap((slug) => {
                const r = reads.readOptions(kind, slug)
                if (!r || !(r.tag || r.http || r.localApi)) return []
                return [[slug, { http: r.http ? { maxAge: r.http.maxAge, staleWhileRevalidate: r.http.staleWhileRevalidate } : false, localApi: r.localApi ?? false, tag: r.tag }]]
              }),
            )
          return Response.json({
            collections,
            globals,
            localeTags: shared.localeTags,
            namespace: shared.namespace ?? null,
            prefix: shared.prefix,
            read: { collections: modes('collection', collections), globals: modes('global', globals) },
            transport: runtime.dispatcher(req.payload).transportName,
          })
        },
        method: 'get',
        path: '/payload-cache/status',
      },
    ]

    if (options.fallback === 'job') {
      const jobs = incoming.jobs ?? {}
      config.jobs = {
        ...jobs,
        tasks: [
          ...(jobs.tasks ?? []),
          {
            handler: async ({ input, req }: any) => {
              const batch = input?.batch as InvalidationBatch
              const transport = options.transport ?? nextTransport()
              const result = await transport.send(batch, {
                log: runtime.log(req.payload),
                payload: req.payload,
                profiles: {
                  hard: options.profiles?.hard ?? { expire: 0 },
                  soft: options.profiles?.soft ?? 'max',
                },
                req,
              })
              if (!result.ok) {
                throw new Error(
                  `[payload-cache] ${transport.name} could not invalidate (${result.reason}). ` +
                    `Run jobs through the /api/payload-jobs/run endpoint (e.g. Vercel Cron) so they execute inside a request.`,
                )
              }
              return { output: {} }
            },
            inputSchema: [{ name: 'batch', required: true, type: 'json' }],
            label: 'Invalidate cache tags',
            retries: 5,
            slug: JOB_TASK_SLUG,
          },
        ],
      }
    }

    if (options.admin?.panel !== false) {
      const admin = incoming.admin ?? {}
      const components = admin.components ?? {}
      config.admin = {
        ...admin,
        components: {
          ...components,
          beforeDashboard: append(components.beforeDashboard, {
            clientProps: { apiRoute: incoming.routes?.api ?? '/api' },
            path: 'payload-cache/client#CachePanel',
          }),
        },
      }
    }

    const previousOnInit = incoming.onInit
    config.onInit = async (payload: any) => {
      if (previousOnInit) await previousOnInit(payload)
      if (reads.localApiActive) reads.patchLocalApi(payload)
      preflight(payload, runtime, options)
    }

    return config as PayloadConfig
  }

  return Object.assign(plugin, { order: 1000, slug: PLUGIN_SLUG })
}

/** The largest effective `read.tagBudget`: the per-read tag cap minus room for query tags. */
const MAX_TAG_BUDGET = MAX_TAGS_PER_READ - 16

function preflight(payload: any, runtime: CacheRuntime, options: PayloadCacheOptions) {
  const log = runtime.log(payload)
  try {
    const index = getSchemaIndex(payload.config)
    const tracked = [...index.collections.keys()].filter((s) => runtime.collectionOptions(s))
    log.debug(`tracking ${tracked.length} collections and ${index.globals.size} globals`, {
      collections: tracked,
      globals: [...index.globals.keys()],
      transport: (options.transport ?? { name: 'next' }).name,
    })
    for (const slug of Object.keys(options.collections ?? {})) {
      if (!index.collections.has(slug)) log.warn(`option collections.${slug} does not match any collection`)
    }
    for (const slug of Object.keys(options.globals ?? {})) {
      if (!index.globals.has(slug)) log.warn(`option globals.${slug} does not match any global`)
    }
    const budget = options.read?.tagBudget
    if (budget !== undefined && budget > MAX_TAG_BUDGET) {
      log.warn(`read.tagBudget is ${budget}, but one read carries at most ${MAX_TAG_BUDGET} document tags (${MAX_TAGS_PER_READ} tags in all); ${MAX_TAG_BUDGET} applies`)
    }
    if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'development' && !options.namespace) {
      // Hobby teams share one Runtime Cache across projects.
      log.debug('running on Vercel without a namespace; set `namespace` if several projects share a Hobby team cache')
    }
  } catch (error) {
    log.warn(`preflight failed: ${String(error)}`)
  }
}
