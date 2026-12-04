# Configuration reference

## Plugin: `payloadCache(options)`

```ts
import { payloadCache } from 'payload-cache'
```

| Option | Type | Default | Description |
|---|---|---|---|
| `enabled` | `boolean` | `true` | Turn the plugin off without removing it. Env: `PAYLOAD_CACHE_DISABLED=true`. When off, nothing is invalidated and readers read without caching. |
| `prefix` | `string` | `'pc'` | Tag prefix: letters, digits, `_` and `-`, up to 16 characters. |
| `namespace` | `string` | — | Inserted after the prefix (`pc:site-a:…`), for several apps sharing one cache (e.g. one Vercel project serving several sites). |
| `collections` | `Record<slug, boolean \| CollectionCacheOptions>` | all but internal | `false` stops tracking a collection; an object configures it. Payload's internal collections (`payload-preferences`, `payload-migrations`, `payload-locked-documents`, `payload-jobs`, `payload-kv`, …) are never tracked unless listed. |
| `globals` | `Record<slug, boolean \| CollectionCacheOptions>` | all | Same, for globals. |
| `localeTags` | `boolean` | `true` with localization | Scope tags by locale. See [localization](drafts-and-localization.md#localization). |
| `profiles` | `{ soft?, hard? }` | `{ soft: 'max', hard: { expire: 0 } }` | Profiles passed to `revalidateTag`: soft for edits, hard for takedowns and immediate writes. |
| `transport` | `Transport` | `nextTransport()` | Where invalidations go. See [Transports](transports.md). `nextTransport({ useUpdateTag, raceWindowMs })` configures the default. |
| `fallback` | `'log' \| 'job' \| Transport` | `'log'` | Used when the transport can't run, e.g. writes outside a request. |
| `onInvalidate` | `(report) => void` | — | Called after every batch with `{ batch, transport, result, fallback? }`. Errors are caught and logged. |
| `debug` | `boolean` | `false` | Log every read and write decision. Env: `PAYLOAD_CACHE_DEBUG=1`. |
| `admin.panel` | `boolean` | `true` | Add the purge panel to the admin dashboard. |
| `admin.access` | `({ req }) => boolean` | logged-in admin user | Who may call the purge and status endpoints. |
| `read.tagBudget` | `number` | `32` | Default per-read limit of document tags before collapsing to collection tags. Readers pick it up from the config. |
| `read.tag` | `boolean` | `false` | Tag plain Local API reads inside `"use cache"`. See [Caching without `cms`](without-the-reader.md#tag-plain-local-api-reads). |
| `read.http` | `boolean \| HttpCacheOptions` | `false` | Serve anonymous REST reads through `createPublicApiRoute` with CDN cache headers. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest). |
| `read.localApi` | `boolean \| { revalidate }` | `false` | **Experimental.** Cache Local API reads made while a page renders. See [Local API caching](without-the-reader.md#local-api-caching-experimental). |

### `CollectionCacheOptions`

| Option | Type | Default | Description |
|---|---|---|---|
| `enabled` | `boolean` | `true` | Same as passing `false`. |
| `immediate` | `boolean` | `false` | Send this collection's changes with the hard profile (never serve stale). |
| `extraTags` | `string[] \| ({ doc, previousDoc }) => string[]` | — | Custom tag names to invalidate on every public change. See [custom tags](invalidation.md#custom-tags). |
| `read` | `{ tag?, http?, localApi? }` | plugin's `read` | Read caching for this collection or global. Each key overrides the plugin-wide value. |

### `HttpCacheOptions`

| Option | Type | Default | Description |
|---|---|---|---|
| `maxAge` | `number` | `86400` | Seconds the CDN serves a response without revalidating. Writes purge earlier. |
| `staleWhileRevalidate` | `number` | `604800` | Seconds the CDN may serve a stale response while revalidating. |
| `headers` | `{ cacheControl?, tags? }` | Vercel: `Vercel-CDN-Cache-Control`, `Vercel-Cache-Tag`; elsewhere `CDN-Cache-Control`, `Cache-Tag` | Header names for your CDN. |

### Schema annotations

| Where | Key | Description |
|---|---|---|
| collection, global or field `custom` | `cache.dependsOn` | Slugs or tag names (or a function of the document returning tags) that reads of this entity also depend on. See [`dependsOn`](invalidation.md#dependson). |

### Request context

| `req.context.payloadCache` | Effect |
|---|---|
| `{ immediate: true }` | Hard profile for this request's writes; `updateTag` in Server Actions. |
| `false`, `{ skip: true }` | Don't invalidate this request's writes. |

## Reader: `createCache(options)`

```ts
import { createCache } from 'payload-cache/next'
```

| Option | Type | Default | Description |
|---|---|---|---|
| `config` | `SanitizedConfig \| Promise<…>` | — | Your Payload config (`@payload-config`). Either this or `payload`. |
| `payload` | `Payload \| () => Payload \| Promise<Payload>` | — | A Payload instance or getter. |
| `access` | `'public' \| 'override'` | `'public'` | Read as an anonymous visitor, or bypass access control. Override per call with `overrideAccess`. |
| `backend` | `'auto' \| 'unstable_cache' \| 'none'` | `'auto'` | See [Reading without Cache Components](reading.md#without-cache-components). |
| `draftMode` | `boolean` | `true` | Read drafts when Next.js draft mode is on. |
| `store` | `CacheStore` | — | Extra key-value cache layer, e.g. `vercelRuntimeStore()`. |
| `revalidate` | `number \| false` | `false` | Time-based expiry for the `unstable_cache` backend, in seconds. |
| `tagBudget` | `number` | plugin's `read.tagBudget` (32) | Document tags per read before collapsing. |
| `debug` | `boolean` | plugin's `debug` | Log every read. |

The reader reads `prefix`, `namespace`, `localeTags` and `tagBudget` from the plugin's settings on the config, so both sides always agree. If the frontend has no access to the CMS config (a separate frontend reading over the Local API is rare), make sure both use the same values.

## Public REST route: `createPublicApiRoute({ config })`

```ts
import { createPublicApiRoute } from 'payload-cache/next'
export const GET = createPublicApiRoute({ config }) // app/(frontend)/public-api/[...slug]/route.ts
```

Serves anonymous `GET` reads of collections and globals with `read.http`. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest).

| Option | Type | Default | Description |
|---|---|---|---|
| `config` | `SanitizedConfig \| Promise<…>` | — | Your Payload config (`@payload-config`). |
| `payloadInstanceCacheKey` | `string` | Payload's default instance | The `key` you pass to `getPayload`, if you use one. |

## Environment variables

| Variable | Effect |
|---|---|
| `PAYLOAD_CACHE_DEBUG=1` | Debug logging for reads and writes |
| `PAYLOAD_CACHE_DISABLED=true` | Disable the plugin |
| `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` | Defaults for `vercelTransport()` |
