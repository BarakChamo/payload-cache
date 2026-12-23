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
| `trackByDefault` | `boolean`                                       | `true`                                 | Whether collections and globals you don't list are tracked. With `false` only listed ones are (`collections: { posts: true }`), so a collection another plugin adds is left alone until you list it.                                                                                                                                                                                                         |
| `localeTags`     | `boolean`                                       | `true` with localization               | Scope tags by locale. See [localization](drafts-and-localization.md#localization).                                                                                                                                                                                                                                                                                                                           |
| `profiles`       | `{ soft?, hard? }`                              | `{ soft: 'max', hard: { expire: 0 } }` | Profiles passed to `revalidateTag`: soft for edits, hard for takedowns and immediate writes.                                                                                                                                                                                                                                                                                                                 |
| `transport`      | `Transport`                                     | `nextTransport()`                      | Where invalidations go. See [Transports](transports.md). `nextTransport({ useUpdateTag, raceWindowMs })` configures the default.                                                                                                                                                                                                                                                                             |
| `fallback`       | `'log' \| 'job' \| Transport`                   | `'log'`                                | Used when the transport can't run, e.g. writes outside a request.                                                                                                                                                                                                                                                                                                                                            |
| `onInvalidate`   | `(report) => void`                              | —                                      | Called after every batch with `{ batch, transport, result, fallback? }`. Errors are caught and logged.                                                                                                                                                                                                                                                                                                       |
| `debug`          | `boolean`                                       | `false`                                | Log every read and write decision. Env: `PAYLOAD_CACHE_DEBUG=1`.                                                                                                                                                                                                                                                                                                                                             |
| `admin.panel`    | `boolean`                                       | `true`                                 | Add the purge panel to the admin dashboard.                                                                                                                                                                                                                                                                                                                                                                  |
| `admin.access`   | `({ req }) => boolean \| Promise<boolean>`      | logged-in admin user                   | Who may call the purge and status endpoints (`/api/payload-cache/status` lists each collection's and global's read modes).                                                                                                                                                                                                                                                                                   |
| `read.tagBudget` | `number`                                        | `32`                                   | Document tags one read may carry before its most numerous collections collapse to collection tags. At most `48` (a read carries at most 64 tags); larger values are reported at startup. `createCache` picks it up from the config.                                                                                                                                                                          |
| `read.tag`       | `boolean`                                       | `false`                                | Tag plain Local API reads inside `"use cache"`. See [Caching without `cms`](without-the-reader.md#tag-plain-local-api-reads).                                                                                                                                                                                                                                                                                |
| `read.http`      | `boolean \| HttpCacheOptions`                   | `false`                                | Serve anonymous REST reads (and GraphQL queries over GET) through `createPublicApiRoute` with CDN cache headers. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest).                                                                                                                                                                                                                     |
| `read.localApi`  | `boolean \| { revalidate }`                     | `false`                                | **Experimental.** Cache Local API reads made while a page renders. See [Local API caching](without-the-reader.md#local-api-caching-experimental).                                                                                                                                                                                                                                                            |
| `read.users`     | `boolean`                                       | `false`                                | Cache signed-in reads: per caller through `createApiRoute`, and per user with `cms.as(user)`. Every write then also expires its collection's signed-in tag. See [Signed-in users](signed-in-users.md).                                                                                                                                                                                                       |
| `read.maxAge`    | `number \| false`                               | `86400` (1 day)                        | The longest anything the plugin reads into a cache goes without a refresh, in seconds. Lowers the `revalidate` of `"use cache"` scopes that read through `cms` or `read.tag` (never raises it), and caps `unstable_cache` revalidation, store entries and the CDN `max-age` of `read.http`. A `"use cache"` scope that only wraps one keeps its own `cacheLife`. `false` turns the cap off.                  |
| `versionMap`     | `{ collections?, globals?, store }`             | —                                      | Track tag versions so clients can check which of their cached data is stale. See [Version map](#version-map).                                                                                                                                                                                                                                                                                                |

### `CollectionCacheOptions` and `GlobalCacheOptions`

The same options, for an entry of `collections` or `globals`.

| Option      | Type                                             | Default         | Description                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`   | `boolean`                                        | `true`          | Same as passing `false`.                                                                                                                                                                                       |
| `immediate` | `boolean`                                        | `false`         | Send this collection's changes with the hard profile (never serve stale).                                                                                                                                      |
| `extraTags` | `string[] \| ({ doc, previousDoc }) => string[]` | —               | Custom tag names to invalidate on every public change. See [custom tags](invalidation.md#custom-tags).                                                                                                         |
| `read`      | `{ tag?, http?, localApi?, users? }`             | plugin's `read` | Read caching for this collection or global. Each key overrides the same key of the plugin's `read`: `read: { tag: true }` plugin-wide plus `posts: { read: { tag: false } }` turns tagging off for posts only. |

### `HttpCacheOptions`

| Option                       | Type                       | Default                                                                                            | Description                                                                                                                                                               |
| ---------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxAge`                     | `number`                   | `86400`, at most `read.maxAge`                                                                     | Seconds the CDN serves a response without revalidating. Writes purge earlier.                                                                                             |
| `staleWhileRevalidate`       | `number`                   | `604800`                                                                                           | Seconds the CDN may serve a stale response while revalidating.                                                                                                            |
| `clientMaxAge`               | `number`                   | `0`, at most `maxAge`                                                                              | Seconds browsers and app HTTP caches reuse a response without asking. No purge reaches them: this is how stale a client may be after a write. `0`: revalidate every time. |
| `clientStaleWhileRevalidate` | `number`                   | `0`                                                                                                | Seconds a client may use a response past `clientMaxAge` while it revalidates.                                                                                             |
| `headers`                    | `{ cacheControl?, tags? }` | Vercel: `Vercel-CDN-Cache-Control`, `Vercel-Cache-Tag`; elsewhere `CDN-Cache-Control`, `Cache-Tag` | Header names for your CDN.                                                                                                                                                |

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

| Option                    | Type                                         | Default                    | Description                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`                  | `SanitizedConfig \| Promise<…>`              | —                          | Your Payload config (`@payload-config`).                                                                                                                                                                                                                                                                                     |
| `payloadInstanceCacheKey` | `string`                                     | Payload's default instance | The `key` you pass to `getPayload`, if you use one.                                                                                                                                                                                                                                                                          |
| `params`                  | `string[]`                                   | `PUBLIC_API_PARAMS`        | Query parameters a REST request may use; others answer 400. Default: `depth`, `fallback-locale`, `joins`, `limit`, `locale`, `page`, `pagination`, `populate`, `select`, `sort`, `where`.                                                                                                                                    |
| `maxDepth`                | `number`                                     | `2`                        | Largest `depth`; deeper requests answer 400.                                                                                                                                                                                                                                                                                 |
| `maxLimit`                | `number`                                     | `100`                      | Largest `limit`; larger ones, `limit=0` and `pagination=false` answer 400.                                                                                                                                                                                                                                                   |
| `graphql`                 | `GRAPHQL_POST`                               | —                          | Payload's GraphQL handler (`@payloadcms/next/routes`), to serve queries over GET at `<route>/graphql`.                                                                                                                                                                                                                       |
| `store`                   | `CacheStore`                                 | —                          | Remembers each answer's ETag with its cache tags, so a matching `If-None-Match` answers 304 without querying. Writes must expire its tags (`vercelRuntimeCacheTransport()`); without it the route warns and doesn't use the store.                                                                                           |
| `lifetime`                | `({ body, request }) => number \| undefined` | —                          | Seconds one answer may be kept, for content that changes on a clock without a write (a release time). Lowers the CDN `max-age` and the store entry's lifetime and turns `stale-while-revalidate` off. `0` or less: not cached. See [Content that changes on a clock](without-the-reader.md#content-that-changes-on-a-clock). |

Cacheable answers carry an `ETag` and `X-Payload-Cache-Tags`. With a `store`, an entry lives no
longer than the answer's `http.maxAge`.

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

| Option    | Type                     | Default            | Description                                                                                                                                                                                                   |
| --------- | ------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`     | `string`                 | —                  | Where the CMS serves `createApiRoute`, e.g. `https://cms.example.com/cms-api`.                                                                                                                                |
| `store`   | `CacheStore`             | in memory          | Where kept bodies live; `vercelRuntimeStore()` on Vercel.                                                                                                                                                     |
| `headers` | `Record<string, string>` | —                  | Sent with every request (e.g. a deployment protection bypass).                                                                                                                                                |
| `ttl`     | `number`                 | `86400`            | Lifetime of kept bodies, in seconds.                                                                                                                                                                          |
| `tags`    | `'exact' \| 'coarse'`    | `'exact'`          | `'coarse'` tags the cache scope with one pair of tags per collection instead of the CMS's exact tags. Also per call. See [Many reads in one cache scope](separate-frontend.md#many-reads-in-one-cache-scope). |
| `maxTags` | `number`                 | `128`              | The most tags one read may add to the scope; a read with more is tagged per collection. Also per call.                                                                                                        |
| `fetch`   | `typeof fetch`           | `globalThis.fetch` | The `fetch` to use.                                                                                                                                                                                           |
| `onWarn`  | `(message) => void`      | `console.warn`     | Receives warnings: answers without cache tags, more than 128 tags even per collection, very long GraphQL URLs.                                                                                                |

`get(path, { token?, tags?, maxTags? })` returns the JSON body.
`graphql(query, variables?, options?)` sends a GraphQL query over GET to `<url>/graphql` (the route
needs its `graphql` option), returns `data` and throws when the answer has `errors`.
`coarseTags(tags)` is exported for your own tagging. `token` is the visitor's Payload token, sent as
`Authorization: JWT <token>`; an expired one (by its `exp` claim) throws, and a kept body never
outlives it. Errors carry the CMS's error message.

## Revalidate route: `createRevalidateRoute({ secret })`

```ts
// app/api/payload-cache/route.ts
import { createRevalidateRoute } from 'payload-cache/next'
export const POST = createRevalidateRoute({ secret: process.env.PAYLOAD_CACHE_SECRET })
```

Receives `webhookTransport` batches and calls `revalidateTag`. It doesn't need Payload installed.

| Option         | Type                  | Default                                | Description                                                                                           |
| -------------- | --------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `secret`       | `string \| undefined` | —                                      | The secret shared with `webhookTransport`. Missing or under 32 characters: every request answers 500. |
| `tagPrefix`    | `string`              | any                                    | Only accept tags with this prefix, e.g. `'pc:'`.                                                      |
| `profiles`     | `{ soft?, hard? }`    | `{ soft: 'max', hard: { expire: 0 } }` | Profiles passed to `revalidateTag`.                                                                   |
| `raceWindowMs` | `number`              | `2000`                                 | Invalidate the same tags once more this long later; `0` disables.                                     |

## Transports

See [Transports](transports.md) for when to use each.

| Transport                               | Import                                  | Options                                                                                                                                                                                                                                                                                              |
| --------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nextTransport(options?)`               | `payload-cache` or `payload-cache/next` | `useUpdateTag` (default `true`): `updateTag` for immediate batches in Server Actions. `raceWindowMs` (default `2000`, `0` disables). `outsideRequest` (default `'report'`): `'ignore'` treats a write outside a request as sent, for an app with no cached pages of its own.                         |
| `webhookTransport(options)`             | `payload-cache`                         | `url` and `secret` (32+ characters) are required; `headers`; `timeoutMs` (default `10000`); `retries` (default `3`). A missing `url` or short `secret` doesn't throw: the plugin logs an error at startup and every push fails with it, so the fallback runs.                                        |
| `vercelTransport(options?)`             | `payload-cache/vercel`                  | `token`, `projectId`, `teamId` (defaults: `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`) or `teamSlug`; `target` (`'production'` or `'preview'`, default every environment); `retries` (default `4`); `maxRetryWaitMs` (default `5000`); `raceWindowMs` (default `2000`); `apiUrl`; `fetch`. |
| `vercelEdgeCacheTransport(options?)`    | `payload-cache/vercel`                  | `raceWindowMs` (default `2000`); `outsideRequest` (`'ignore'` off Vercel, `'report'` on Vercel): what to do outside a Vercel Function invocation. Purges the CDN and ISR through the Vercel Function's purge API.                                                                                    |
| `vercelRuntimeCacheTransport(options?)` | `payload-cache/vercel/runtime-cache`    | `namespace` (default `'payload-cache'`, the same as the store's); `raceWindowMs` (default `2000`). Works only inside a Vercel Function invocation.                                                                                                                                                   |
| `combineTransports(...transports)`      | `payload-cache`                         | Sends each batch to every transport. Its name joins theirs with `+`.                                                                                                                                                                                                                                 |
| `memoryTransport(options?)`             | `payload-cache/testing`                 | `result` (default `{ ok: true }`): what every `send` returns, e.g. a failure to exercise the fallback. Records `batches` and the `soft`, `hard` and `all` tag sets; `clear()` resets them.                                                                                                           |

A custom transport implements `Transport`:

| Field         | Type                         | Description                                                                                                                                   |
| ------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | `string`                     | Shown in logs and `onInvalidate`. A store names its transport here in `expiredBy`.                                                            |
| `send`        | `(batch, ctx) => Promise<…>` | Returns `{ ok: true }`, or `{ ok: false, reason: 'error' \| 'no-request-scope' \| 'unavailable', error? }` to hand the batch to the fallback. |
| `afterCommit` | `boolean`                    | Wait for the database transaction to commit, then send in the background.                                                                     |
| `problem`     | `string`                     | Why the transport can't send (a missing option). The plugin logs it as an error at startup; `send` should fail with it.                       |

## Stores

A store is an extra key-value cache with tags, for `createCache({ store })`, `createPublicApiRoute`
and `createApiRoute` (ETags), and `createRemoteClient` (kept bodies).

`vercelRuntimeStore(options?)`, from `payload-cache/vercel/runtime-cache` (needs
`@vercel/functions`):

| Option      | Type     | Default           | Description                                                                             |
| ----------- | -------- | ----------------- | --------------------------------------------------------------------------------------- |
| `ttl`       | `number` | `86400`           | Entry lifetime in seconds. Entries also expire by tag, and never outlive `read.maxAge`. |
| `namespace` | `string` | `'payload-cache'` | Runtime Cache namespace. Use the same on `vercelRuntimeCacheTransport`.                 |

It's expired only by `vercelRuntimeCacheTransport()` with the same namespace. When the plugin's
transport lacks it, `createCache` and the API routes warn once (in production too) and leave the
store unused. `createRemoteClient` doesn't check: its bodies are revalidated with the CMS on every
read.

A custom store implements `CacheStore`: `name`, `get(key)`, `set(key, value, { tags, ttl })`
(`ttl` in seconds, the longest it may keep the entry) and, optionally, `expiredBy`, the name of the
transport whose sends expire its entries. Your transport must expire the same tags in that store.

## Version map

The version map lets clients (mobile apps, SPAs, other services) check which of their locally
cached data is stale without re-fetching every resource. The plugin keeps a version per cache tag,
and each invalidation raises it. A client sends its last-known versions; the server responds with
which tags have changed.

It's off unless you set `versionMap` in the plugin options.

### Plugin option: `versionMap`

| Key           | Type           | Default | Description                                       |
| ------------- | -------------- | ------- | ------------------------------------------------- |
| `collections` | `string[]`     | —       | Only these collections' tags are version-tracked. |
| `globals`     | `string[]`     | —       | Only these globals' tags are version-tracked.     |
| `store`       | `VersionStore` | —       | Storage backend for the versions. Required.       |

Only coarse tags (document `d:`, collection `c:`, global `g:`) of the listed collections and
globals are tracked. Field-level, value, membership, existence, scope, signed-in, and custom tags
are left out, which keeps the tracked set small. Purging a whole collection or everything
(`purgeCache`, the admin panel) sends only scope tags, so it doesn't raise any version.

```ts
// lib/version-store.ts: one instance, imported by the plugin and the check route
import { memoryVersionStore } from 'payload-cache'

export const store = memoryVersionStore()
```

```ts
// payload.config.ts
payloadCache({
	versionMap: {
		collections: ['posts', 'categories'],
		globals: ['header'],
		store,
	},
})
```

On Vercel, use the Runtime Cache store for regional persistence across cold starts:

```ts
import { vercelRuntimeVersionStore } from 'payload-cache/vercel/runtime-cache'

export const store = vercelRuntimeVersionStore()
```

Versions rise when the transport or the [fallback](transports.md#fallbacks) delivers a write's
tags. A batch that neither delivers leaves them unchanged. With `fallback: 'job'` they rise when the
job runs.

### Version stores

| Store                                 | Import                               | Use when                                                   |
| ------------------------------------- | ------------------------------------ | ---------------------------------------------------------- |
| `memoryVersionStore()`                | `payload-cache`                      | Self-hosted, single instance; versions are lost on restart |
| `vercelRuntimeVersionStore(options?)` | `payload-cache/vercel/runtime-cache` | On Vercel: regional, survives cold starts                  |

`vercelRuntimeVersionStore` options:

| Option      | Type     | Default                    | Description                                           |
| ----------- | -------- | -------------------------- | ----------------------------------------------------- |
| `namespace` | `string` | `'payload-cache-versions'` | Runtime Cache namespace.                              |
| `ttl`       | `number` | `86400`                    | Seconds a tag's version is kept after its last write. |

**Versions are opaque numbers.** Store them as they come and send them back; don't count with them.
The built-in stores use the time of the write in milliseconds, so read them as 64-bit integers or
doubles: they don't fit in 32 bits.

**When a store loses its data** (a restart, an expired `ttl`, another region), a client that holds a
version for a tag is told it's stale and refetches once. A client that holds version `0`, because
the tag had never been written, can't be told: "never written" and "forgotten" look the same. So
clients should drop anything they have kept longer than the store's `ttl`. Raise `ttl` if they keep
data for longer than a day.

A custom store implements `VersionStore`: `increment(tags)`, `get(tags)` and `getAll()`, each
returning a `Map<string, number>`. If it can lose data, it must not hand out an old version again
afterwards. Versions based on the time of the write, as in the built-in stores, are enough.

### Check route: `createCheckRoute({ secret, store })`

```ts
// app/api/payload-cache/check/route.ts
import { createCheckRoute } from 'payload-cache/next'

import { store } from '@/lib/version-store'

export const POST = createCheckRoute({
	secret: process.env.PAYLOAD_CACHE_SECRET,
	store,
})
```

| Option      | Type                                 | Default | Description                                                                                                                                                                            |
| ----------- | ------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secret`    | `string`                             | —       | Shared secret for HMAC signing, at least 32 characters. Leave the option out for public access.                                                                                        |
| `store`     | `VersionStore`                       | —       | The same store instance passed to `payloadCache({ versionMap })`.                                                                                                                      |
| `tagPrefix` | `string`                             | any     | Only accept tags with this prefix. **Required** when `secret` is left out.                                                                                                             |
| `maxTags`   | `number`                             | `256`   | Maximum tags a single POST may check. Tags past the limit are left out of the answer.                                                                                                  |
| `cache`     | `{ maxAge?, staleWhileRevalidate? }` | —       | CDN caching for GET responses: `CDN-Cache-Control` (`Vercel-CDN-Cache-Control` on Vercel) with `maxAge` (default `60`) and `staleWhileRevalidate` (default `0`). POST is never cached. |

If `secret` is present but undefined, empty or shorter than 32 characters (an unset environment
variable), the route answers 500. It never falls back to public access.

For mobile apps and browser clients that cannot hold a shared secret, leave `secret` out and set
`tagPrefix`:

```ts
// Public check route — no HMAC required
export const POST = createCheckRoute({ store, tagPrefix: 'pc:' })
export const GET = createCheckRoute({
	store,
	tagPrefix: 'pc:',
	cache: { maxAge: 60 }, // Edge-cacheable for 60s
})
```

Anyone can read a public route: it shows the tags of the tracked collections, which include
document ids, and when each was last written.

**POST** checks specific tags:

```json
// Request body (HMAC-signed)
{ "tags": { "pc:c:posts": 1798761600000, "pc:d:posts:1": 1798761600000 } }

// Response
{
	"stale": ["pc:d:posts:1"],
	"versions": { "pc:c:posts": 1798761600000, "pc:d:posts:1": 1798765200000 }
}
```

A tag is stale when its version differs from the client's. A body with no `tags` object gets a 400.

**GET** returns the full version map, for clients with nothing stored yet. When the route has a
secret, the signature goes in the query: `?t=<timestamp>&sig=<hmac>`.

```json
// Response
{ "versions": { "pc:c:posts": 1798761600000, "pc:d:posts:1": 1798765200000 } }
```

Authentication uses the same HMAC-SHA256 scheme as `webhookTransport` (`signWebhook` /
`verifyWebhook`).

## Environment variables

| Variable                                              | Effect                             |
| ----------------------------------------------------- | ---------------------------------- |
| `PAYLOAD_CACHE_DEBUG=1`                               | Debug logging for reads and writes |
| `PAYLOAD_CACHE_DISABLED=true`                         | Disable the plugin                 |
| `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` | Defaults for `vercelTransport()`   |
