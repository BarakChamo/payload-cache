# Packages

`payload-cache` is one npm package with several entry points. Import only what you use. Each entry
point is a separate module, so bundles stay small and optional dependencies stay optional.

| Import                                                                    | Runs in                 | What it's for                                                         |
| ------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------- |
| [`payload-cache`](#payload-cache)                                         | Payload config, scripts | The plugin, purging, transports, tag helpers                          |
| [`payload-cache/next`](#payload-cachenext)                                | Next.js server code     | The cached reader and the webhook receiver                            |
| [`payload-cache/vercel`](#payload-cachevercel)                            | Anywhere                | Invalidating through the Vercel REST API                              |
| [`payload-cache/vercel/runtime-cache`](#payload-cachevercelruntime-cache) | Vercel Functions        | Vercel Runtime Cache stores and transport. Needs `@vercel/functions`. |
| [`payload-cache/remote`](#payload-cacheremote)                            | A separate Next.js app  | Reading `createApiRoute` with ETags and cache tags. No Payload.       |
| [`payload-cache/testing`](#payload-cachetesting)                          | Tests                   | An in-memory transport and assertions                                 |
| [`payload-cache/client`](#payload-cacheclient)                            | Payload admin           | The dashboard panel. The plugin registers it for you.                 |

## `payload-cache`

| Export                                                                     | Description                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payloadCache(options?)`                                                   | The Payload plugin. See [Configuration](configuration.md#plugin-payloadcacheoptions). Its opt-in `read` options cache reads outside the reader: see [Caching without `cms`](without-the-reader.md). |
| `purgeCache(payload, scope, options?)`                                     | Purge one document, a collection, a global, specific tags or everything. See [Purging](invalidation.md#purging).                                                                                    |
| `getTags(payloadOrConfig)`                                                 | A tag builder for this config's prefix and namespace, for custom tags.                                                                                                                              |
| `nextTransport(options?)`                                                  | The default in-process transport (`revalidateTag`).                                                                                                                                                 |
| `webhookTransport(options)`                                                | Sends signed invalidation batches to a frontend.                                                                                                                                                    |
| `signWebhook`, `verifyWebhook`                                             | Sign and verify webhook bodies, for custom receivers.                                                                                                                                               |
| `combineTransports(...transports)`                                         | Send every batch to several transports.                                                                                                                                                             |
| `waitForInvalidations()`                                                   | Resolves when background invalidations have finished. Use it at the end of scripts.                                                                                                                 |
| `memoryVersionStore()`                                                     | An in-memory `VersionStore` for `payloadCache({ versionMap })`. See [Version map](configuration.md#version-map).                                                                                    |
| `createTagger`, `computeReadTags`, `computeWriteTags`, `getSchemaIndex`, … | The tag engine, for custom integrations.                                                                                                                                                            |

## `payload-cache/next`

| Export                                                                                      | Description                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createCache({ config, ... })`                                                              | The cached reader: `find`, `findOne`, `findByID`, `findGlobal`, `count`. See [Reading data](reading.md).                                                                                                                                           |
| `createRevalidateRoute({ secret, ... })`                                                    | A Route Handler that receives `webhookTransport` batches and calls `revalidateTag`.                                                                                                                                                                |
| `createPublicApiRoute({ config })`                                                          | A Route Handler serving anonymous REST reads (and, with `graphql`, GraphQL queries over GET) of collections and globals with `read.http`, with CDN cache headers and tags. See [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest). |
| `createApiRoute({ config })`                                                                | A Route Handler serving REST reads (and GraphQL queries) to anonymous and signed-in callers with their own access, privately, with ETags and 304s. See [Signed-in users](signed-in-users.md#rest-and-graphql-for-signed-in-callers).               |
| `createCheckRoute({ store, ... })`                                                          | A Route Handler that tells clients which of their tag versions are stale. See [Version map](configuration.md#check-route-createcheckroute-secret-store-).                                                                                          |
| `nextTransport(options?)`                                                                   | Same as the root export.                                                                                                                                                                                                                           |
| `PUBLIC_API_PARAMS`, `PUBLIC_API_CACHE_HEADER`, `CACHE_TAGS_HEADER`, `IF_NONE_MATCH_HEADER` | The routes' default query parameters and header names (`X-Payload-Cache`, `X-Payload-Cache-Tags`, `X-Payload-If-None-Match`).                                                                                                                      |

`createCache` and the API routes load Payload on first use. `createRevalidateRoute`,
`createCheckRoute` and `nextTransport` don't, so a frontend without Payload can use them.

## `payload-cache/vercel`

| Export                               | Description                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vercelEdgeCacheTransport(options?)` | Purges the CDN and ISR through the running Vercel Function's purge API (`invalidateByTag`, `dangerouslyDeleteByTag`), with no token or rate limit to speak of. Only inside a Vercel Function. See [Transports](transports.md#vercel-purge-from-a-function).                                                   |
| `vercelTransport(options?)`          | Invalidates through `invalidate-by-tags` and `dangerously-delete-by-tags`. It reads `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` and `VERCEL_TEAM_ID` by default. Vercel rate-limits this API to a few calls per minute, so use it for rare writes and as a fallback. See [Transports](transports.md#vercel-rest-api). |

## `payload-cache/vercel/runtime-cache`

These need the optional peer dependency `@vercel/functions`. That's why they have their own entry
point: `payload-cache/vercel` builds without the dependency.

| Export                                  | Description                                                                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vercelRuntimeStore(options?)`          | A `CacheStore` for `createCache({ store })`, backed by the Vercel Runtime Cache. See [Key-value stores](reading.md#key-value-stores-runtime-cache). |
| `vercelRuntimeCacheTransport(options?)` | Expires `vercelRuntimeStore` entries by tag from inside a Vercel Function.                                                                          |
| `vercelRuntimeVersionStore(options?)`   | A `VersionStore` for the [version map](configuration.md#version-stores), backed by the Vercel Runtime Cache.                                        |

## `payload-cache/remote`

| Export                        | Description                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createRemoteClient({ url })` | `get(path, options?)` and `graphql(query, variables?, options?)`: conditional requests to `createApiRoute`, kept bodies, cache tags. See [A separate frontend](separate-frontend.md). |
| `coarseTags(tags)`            | Reduces a tag set to collection-level tags, for your own tagging.                                                                                                                     |

## `payload-cache/testing`

| Export                                   | Description                                           |
| ---------------------------------------- | ----------------------------------------------------- |
| `memoryTransport()`                      | Records every batch instead of sending it.            |
| `waitForInvalidations()`                 | Resolves when background invalidations have finished. |
| `isInvalidatedBy(readTags, writtenTags)` | Whether a write's tags invalidate a read's tags.      |

See [Testing your app](testing-and-debugging.md#testing-your-app).

## `payload-cache/client`

`CachePanel`: the admin dashboard panel for purging and status. The plugin adds it to the dashboard;
turn it off with `admin: { panel: false }`.

## Peer dependencies

| Package             | Version                   | Required                                                                                                                                                       |
| ------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payload`           | `^3.80.0` or `4.0.0` beta | For the plugin, `createCache` and the API routes. Optional, so a frontend that only uses `payload-cache/remote` and `createRevalidateRoute` doesn't install it |
| `next`              | `>=16 <17`                | For `payload-cache/next`, the default transport, and tagging in `payload-cache/remote`                                                                         |
| `react`             | `^19`                     | For the admin panel                                                                                                                                            |
| `@vercel/functions` | `>=2`                     | Only for `payload-cache/vercel/runtime-cache`                                                                                                                  |
