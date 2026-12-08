# Configuration reference

## Plugin: `payloadCache(options)`

```ts
import { payloadCache } from 'payload-cache'
```

| Option           | Type                                            | Default                                | Description                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`        | `boolean`                                       | `true`                                 | Turn the plugin off without removing it. Env: `PAYLOAD_CACHE_DISABLED=true`. When off, nothing is invalidated and readers read without caching.                                                                                                                                                                                                                                                              |
| `prefix`         | `string`                                        | `'pc'`                                 | Tag prefix: letters, digits, `_` and `-`, up to 16 characters.                                                                                                                                                                                                                                                                                                                                               |
| `namespace`      | `string`                                        | —                                      | Inserted after the prefix (`pc:site-a:…`), for several apps sharing one cache (e.g. one Vercel project serving several sites).                                                                                                                                                                                                                                                                               |
| `collections`    | `{ [slug]: boolean \| CollectionCacheOptions }` | all but internal                       | Every collection is tracked without being listed. List one only to configure it (an object) or to stop tracking it (`false`). Payload's internal collections (`payload-preferences`, `payload-migrations`, `payload-locked-documents`, `payload-jobs`, `payload-kv`, …) are never tracked unless listed. Slugs are type-checked against your generated Payload types; unknown slugs are reported at startup. |
| `globals`        | `{ [slug]: boolean \| GlobalCacheOptions }`     | all                                    | Same, for globals.                                                                                                                                                                                                                                                                                                                                                                                           |
| `localeTags`     | `boolean`                                       | `true` with localization               | Scope tags by locale. See [localization](drafts-and-localization.md#localization).                                                                                                                                                                                                                                                                                                                           |
| `profiles`       | `{ soft?, hard? }`                              | `{ soft: 'max', hard: { expire: 0 } }` | Profiles passed to `revalidateTag`: soft for edits, hard for takedowns and immediate writes.                                                                                                                                                                                                                                                                                                                 |
| `transport`      | `Transport`                                     | `nextTransport()`                      | Where invalidations go. See [Transports](transports.md). `nextTransport({ useUpdateTag, raceWindowMs })` configures the default.                                                                                                                                                                                                                                                                             |
| `fallback`       | `'log' \| 'job' \| Transport`                   | `'log'`                                | Used when the transport can't run, e.g. writes outside a request.                                                                                                                                                                                                                                                                                                                                            |
| `onInvalidate`   | `(report) => void`                              | —                                      | Called after every batch with `{ batch, transport, result, fallback? }`. Errors are caught and logged.                                                                                                                                                                                                                                                                                                       |
| `debug`          | `boolean`                                       | `false`                                | Log every read and write decision. Env: `PAYLOAD_CACHE_DEBUG=1`.                                                                                                                                                                                                                                                                                                                                             |
| `admin.panel`    | `boolean`                                       | `true`                                 | Add the purge panel to the admin dashboard.                                                                                                                                                                                                                                                                                                                                                                  |
| `admin.access`   | `({ req }) => boolean`                          | logged-in admin user                   | Who may call the purge and status endpoints (`/api/payload-cache/status` lists each collection's and global's read modes).                                                                                                                                                                                                                                                                                   |
| `read.tagBudget` | `number`                                        | `32`                                   | Document tags one read may carry before its most numerous collections collapse to collection tags. At most `48` (a read carries at most 64 tags); larger values are reported at startup. `createCache` picks it up from the config.                                                                                                                                                                          |
| `read.tag`       | `boolean`                                       | `false`                                | Tag plain Local API reads inside `"use cache"`. See [Caching without `cms`](without-the-reader.md#tag-plain-local-api-reads).                                                                                                                                                                                                                                                                                |
| `read.http`      | `boolean \| HttpCacheOptions`                   | `false`                                | Serve anonymous REST reads (and GraphQL queries over GET) through `createPublicApiRoute` with CDN cache headers. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest).                                                                                                                                                                                                                     |
| `read.localApi`  | `boolean \| { revalidate }`                     | `false`                                | **Experimental.** Cache Local API reads made while a page renders. See [Local API caching](without-the-reader.md#local-api-caching-experimental).                                                                                                                                                                                                                                                            |
| `read.users`     | `boolean`                                       | `false`                                | Cache signed-in reads: per caller through `createApiRoute`, and per user with `cms.as(user)`. Every write then also expires its collection's signed-in tag. See [Signed-in users](signed-in-users.md).                                                                                                                                                                                                       |
| `read.maxAge`    | `number \| false`                               | `86400` (1 day)                        | The longest anything the plugin reads into a cache goes without a refresh, in seconds. Lowers the `revalidate` of `"use cache"` scopes that read through `cms` or `read.tag` (never raises it), and caps `unstable_cache` revalidation, store entries and the CDN `max-age` of `read.http`. A `"use cache"` scope that only wraps one keeps its own `cacheLife`. `false` turns the cap off.                  |

### `CollectionCacheOptions` and `GlobalCacheOptions`

The same options, for an entry of `collections` or `globals`.

| Option      | Type                                             | Default         | Description                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`   | `boolean`                                        | `true`          | Same as passing `false`.                                                                                                                                                                                       |
| `immediate` | `boolean`                                        | `false`         | Send this collection's changes with the hard profile (never serve stale).                                                                                                                                      |
| `extraTags` | `string[] \| ({ doc, previousDoc }) => string[]` | —               | Custom tag names to invalidate on every public change. See [custom tags](invalidation.md#custom-tags).                                                                                                         |
| `read`      | `{ tag?, http?, localApi?, users? }`             | plugin's `read` | Read caching for this collection or global. Each key overrides the same key of the plugin's `read`: `read: { tag: true }` plugin-wide plus `posts: { read: { tag: false } }` turns tagging off for posts only. |

### `HttpCacheOptions`

| Option                 | Type                       | Default                                                                                            | Description                                                                   |
| ---------------------- | -------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `maxAge`               | `number`                   | `86400`, at most `read.maxAge`                                                                     | Seconds the CDN serves a response without revalidating. Writes purge earlier. |
| `staleWhileRevalidate` | `number`                   | `604800`                                                                                           | Seconds the CDN may serve a stale response while revalidating.                |
| `headers`              | `{ cacheControl?, tags? }` | Vercel: `Vercel-CDN-Cache-Control`, `Vercel-Cache-Tag`; elsewhere `CDN-Cache-Control`, `Cache-Tag` | Header names for your CDN.                                                    |

### Schema annotations

| Where                                | Key               | Description                                                                                                                                               |
| ------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| collection, global or field `custom` | `cache.dependsOn` | Slugs or tag names (or a function of the document returning tags) that reads of this entity also depend on. See [`dependsOn`](invalidation.md#dependson). |

### Request context

| `req.context.payloadCache` | Effect                                                                 |
| -------------------------- | ---------------------------------------------------------------------- |
| `{ immediate: true }`      | Hard profile for this request's writes; `updateTag` in Server Actions. |
| `false`, `{ skip: true }`  | Don't invalidate this request's writes.                                |

## Reader: `createCache(options)`

```ts
import { createCache } from 'payload-cache/next'
```

| Option       | Type                                           | Default                        | Description                                                                                                                                                                             |
| ------------ | ---------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`     | `SanitizedConfig \| Promise<…>`                | —                              | Your Payload config (`@payload-config`). Either this or `payload`.                                                                                                                      |
| `payload`    | `Payload \| () => Payload \| Promise<Payload>` | —                              | A Payload instance or getter.                                                                                                                                                           |
| `access`     | `'public' \| 'override'`                       | `'public'`                     | Read as an anonymous visitor, or bypass access control. Override per call with `overrideAccess`.                                                                                        |
| `backend`    | `'auto' \| 'unstable_cache' \| 'none'`         | `'auto'`                       | See [Reading without Cache Components](reading.md#without-cache-components).                                                                                                            |
| `draftMode`  | `boolean`                                      | `true`                         | Read drafts when Next.js draft mode is on.                                                                                                                                              |
| `store`      | `CacheStore`                                   | —                              | Extra key-value cache layer, e.g. `vercelRuntimeStore()`. Needs its transport (`vercelRuntimeCacheTransport()`, same namespace); without it the reader warns and doesn't use the store. |
| `revalidate` | `number \| false`                              | `read.maxAge` (1 day)          | Time-based expiry for the `unstable_cache` backend, in seconds. Never above `read.maxAge`.                                                                                              |
| `tagBudget`  | `number`                                       | plugin's `read.tagBudget` (32) | Document tags per read before collapsing.                                                                                                                                               |
| `debug`      | `boolean`                                      | plugin's `debug`               | Log every read.                                                                                                                                                                         |

`cms.as({ collection, id })` returns the same reader, reading as that signed-in user. See
[Cache per-user data](signed-in-users.md#cache-per-user-data).

The reader reads `prefix`, `namespace`, `localeTags`, `tagBudget` and `maxAge` from the plugin's
settings on the config, so both sides always agree. If the frontend has no access to the CMS config
(a separate frontend reading over the Local API is rare), make sure both use the same values.

## Public API route: `createPublicApiRoute({ config })`

```ts
// app/(frontend)/public-api/[...slug]/route.ts
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createPublicApiRoute } from 'payload-cache/next'
export const GET = createPublicApiRoute({ config, graphql: GRAPHQL_POST })
```

Serves anonymous `GET` reads of collections and globals with `read.http`, over REST and (with
`graphql`) GraphQL. Every response says in `X-Payload-Cache` whether it may be cached and, if not,
why. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest).

| Option                    | Type                            | Default                    | Description                                                                                                                                                                                                                        |
| ------------------------- | ------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`                  | `SanitizedConfig \| Promise<…>` | —                          | Your Payload config (`@payload-config`).                                                                                                                                                                                           |
| `payloadInstanceCacheKey` | `string`                        | Payload's default instance | The `key` you pass to `getPayload`, if you use one.                                                                                                                                                                                |
| `params`                  | `string[]`                      | `PUBLIC_API_PARAMS`        | Query parameters a REST request may use; others answer 400. Default: `depth`, `fallback-locale`, `joins`, `limit`, `locale`, `page`, `pagination`, `populate`, `select`, `sort`, `where`.                                          |
| `maxDepth`                | `number`                        | `2`                        | Largest `depth`; deeper requests answer 400.                                                                                                                                                                                       |
| `maxLimit`                | `number`                        | `100`                      | Largest `limit`; larger ones, `limit=0` and `pagination=false` answer 400.                                                                                                                                                         |
| `graphql`                 | `GRAPHQL_POST`                  | —                          | Payload's GraphQL handler (`@payloadcms/next/routes`), to serve queries over GET at `<route>/graphql`.                                                                                                                             |
| `store`                   | `CacheStore`                    | —                          | Remembers each answer's ETag with its cache tags, so a matching `If-None-Match` answers 304 without querying. Writes must expire its tags (`vercelRuntimeCacheTransport()`); without it the route warns and doesn't use the store. |

Cacheable answers carry an `ETag` and `X-Payload-Cache-Tags`.

## API route: `createApiRoute({ config })`

```ts
// app/(frontend)/cms-api/[...slug]/route.ts
import { createApiRoute } from 'payload-cache/next'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'
export const GET = createApiRoute({ config, store: vercelRuntimeStore() })
```

The same options as `createPublicApiRoute`. Answers anonymous and signed-in callers with their own
access, privately (`Cache-Control: private, no-cache`), and serves collections and globals with
`read.users` or `read.http`. See
[REST and GraphQL for signed-in callers](signed-in-users.md#rest-and-graphql-for-signed-in-callers).

## Remote client: `createRemoteClient({ url })`

```ts
import { createRemoteClient } from 'payload-cache/remote'
```

For a separate frontend reading `createApiRoute`. See [A separate frontend](separate-frontend.md).

| Option    | Type                     | Default            | Description                                                                      |
| --------- | ------------------------ | ------------------ | -------------------------------------------------------------------------------- |
| `url`     | `string`                 | —                  | Where the CMS serves `createApiRoute`, e.g. `https://cms.example.com/cms-api`.   |
| `store`   | `CacheStore`             | in memory          | Where kept bodies live; `vercelRuntimeStore()` on Vercel.                        |
| `headers` | `Record<string, string>` | —                  | Sent with every request (e.g. a deployment protection bypass).                   |
| `ttl`     | `number`                 | `86400`            | Lifetime of kept bodies, in seconds.                                             |
| `fetch`   | `typeof fetch`           | `globalThis.fetch` | The `fetch` to use.                                                              |
| `onWarn`  | `(message) => void`      | `console.warn`     | Receives warnings: answers without cache tags, tags beyond the `cacheTag` limit. |

`get(path, { token? })` returns the JSON body. `token` is the visitor's Payload token, sent as
`Authorization: JWT <token>`; an expired one (by its `exp` claim) throws, and a kept body never
outlives it. Errors carry the CMS's error message.

## Environment variables

| Variable                                              | Effect                             |
| ----------------------------------------------------- | ---------------------------------- |
| `PAYLOAD_CACHE_DEBUG=1`                               | Debug logging for reads and writes |
| `PAYLOAD_CACHE_DISABLED=true`                         | Disable the plugin                 |
| `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` | Defaults for `vercelTransport()`   |
