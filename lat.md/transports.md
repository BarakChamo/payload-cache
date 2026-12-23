# Transports

A transport delivers an invalidation batch to wherever caches live; the dispatcher picks timing and
handles failure with a configured fallback so writes outside a request are not lost.

Contract: [[packages/payload-cache/src/core/types.ts#Transport]] and
[[packages/payload-cache/src/core/types.ts#InvalidationBatch]]. User guide: [[docs/transports.md]].

## Dispatcher

[[packages/payload-cache/src/plugin/dispatcher.ts#Dispatcher]] sends a batch inline, or in the
background after the database commit for transports marked `afterCommit`.

Background sends wait for [[packages/payload-cache/src/plugin/dispatcher.ts#afterTransaction]],
which polls until Payload clears `req.transactionID`, so a remote cache is not purged before the new
content is readable. Background work is registered with Vercel's `waitUntil` (found on a global
symbol, without importing `@vercel/functions`) and can be awaited with
[[packages/payload-cache/src/plugin/dispatcher.ts#waitForInvalidations]] in scripts and tests. A
remote failure never fails the write.

### Commit timeout

[[packages/payload-cache/src/plugin/dispatcher.ts#afterTransaction]] stops waiting after 30 seconds and warns, then the send goes ahead before the commit.

A render in between could cache the old content again, so the warning makes that rare case visible instead of silent.

## Fallbacks

When a transport reports failure, `fallback` decides what happens: `'log'` (default) warns, `'job'`
queues a Payload job, or another transport is tried.

The common failure is `no-request-scope`: `revalidateTag` throws outside a request (seeds,
migrations, scheduled publishing), detected by message in
[[packages/payload-cache/src/transports/next.ts#isNoRequestScopeError]]. The job task is
[[packages/payload-cache/src/plugin/dispatcher.ts#JOB_TASK_SLUG]], registered by
[[packages/payload-cache/src/plugin/wiring.ts#invalidationTask]] only when `fallback: 'job'`.
`onInvalidate` receives a report of every outcome.

## Built-in transports

Each transport targets one deployment shape;
[[packages/payload-cache/src/transports/combine.ts#combineTransports]] fans one batch out to
several.

- [[packages/payload-cache/src/transports/next.ts#nextTransport]] (default): in-process
  `revalidateTag`/`updateTag`, for Payload running inside the Next.js app, or in another service of
  the same Vercel project, whose services share one cache. `outsideRequest:
  'ignore'` reports success where there is no request scope (seeds, migrations), for an app with
  no cached pages of its own that combines it with another transport.
- [[packages/payload-cache/src/transports/webhook.ts#webhookTransport]] +
  [[packages/payload-cache/src/next/route.ts#createRevalidateRoute]]: HMAC-signed HTTP for split
  deployments ([[packages/payload-cache/src/transports/webhook.ts#signWebhook]],
  [[packages/payload-cache/src/transports/webhook.ts#verifyWebhook]]).
- [[packages/payload-cache/src/vercel/index.ts#vercelTransport]]: Vercel REST purge-by-tag, chunked
  to [[packages/payload-cache/src/vercel/index.ts#VERCEL_TAGS_PER_CALL]] with 429 backoff; meant for
  rare out-of-request writes because Vercel rate-limits it.
- [[packages/payload-cache/src/vercel/edge-cache.ts#vercelEdgeCacheTransport]]: the running Vercel
  Function's purge API (behind `invalidateByTag` in `@vercel/functions`), read from the
  `@vercel/request-context` global like `waitUntil`, so it needs no package. Without that context
  `outsideRequest` decides: off Vercel (`VERCEL` unset) it reports success, as there is no CDN to
  purge and dev/test logs stay quiet; on Vercel it reports `unavailable`, since the package's
  functions would silently resolve and a purge would be lost.
- [[packages/payload-cache/src/vercel/runtime-cache.ts#vercelRuntimeCacheTransport]]: expires tags
  in the Vercel Runtime Cache, for `vercelRuntimeStore` entries (the reader's store and the API
  routes' ETag store).

## Store expiry check

A `CacheStore` may name, in `expiredBy`, the transport whose sends expire its entries; a store used
without that transport would serve stale reads and 304s until each entry's lifetime ends.

[[packages/payload-cache/src/next/store-check.ts#storeProblem]] looks the name up in the plugin's
transport name, split on the `+` that
[[packages/payload-cache/src/transports/combine.ts#combineTransports]] joins names with, so nested
combinations are found. [[packages/payload-cache/src/next/store-check.ts#usableStore]] runs it on
every read of `createCache` and the API routes; on a mismatch it warns once per process (in
production too: it is a correctness problem) and returns no store, so answers stay correct and only
lose the shortcut. The routes then add `store unused: no transport expires it` to `X-Payload-Cache`.

`vercelRuntimeStore` sets `expiredBy` to the transport's name, which carries the namespace when it
is not the default (`vercel-runtime-cache:<namespace>`), so a store and a transport on different
namespaces are a mismatch too. Without the plugin, or for stores without `expiredBy`, nothing is
checked.

## Renders in flight

The in-process transport, the revalidate route, both Vercel purge transports and the Runtime Cache
transport send every batch a second time [[packages/payload-cache/src/core/race.ts#DEFAULT_RACE_WINDOW_MS|raceWindowMs]]
later, to expire entries whose read started before the write.

Next.js stamps an entry with the time it is stored, not when its render began, so a render that read
old data and finished just after the invalidation would be served as fresh until the next write. The
e2e race hammer reproduced this; see [[testing#End-to-end suite]]. The repeat runs inside Next.js
`after()` via [[packages/payload-cache/src/transports/next.ts#repeatAfter]], because a plain timer's
`revalidateTag` is silently dropped. Cost: one more stale serve for soft edits and about two seconds
of extra function lifetime. Store entries race the same way: an ETag computed from the old content
and stored after the expiry would answer 304 until the next write.

## Version map

Optional tag-version tracking for client-side cache validation. Mobile and native clients call
a check endpoint with their cached tag versions; the server responds with which are stale.

### Scoping

Only opted-in collections and globals are tracked, at document and collection granularity.

[[packages/payload-cache/src/core/version-filter.ts#filterVersionTags]] keeps `d:`, `c:` and `g:`
tags of opted-in entities; field, value, membership and other fine-grained tags are excluded.

### Version store

[[packages/payload-cache/src/core/version-store.ts#VersionStore]] is the interface;
[[packages/payload-cache/src/core/version-store.ts#memoryVersionStore]] and
[[packages/payload-cache/src/vercel/version-store.ts#vercelRuntimeVersionStore]] implement it.

Stores lose data: a restart, a Runtime Cache expiry or another region. A counter would restart at 1
and reach a version some client already holds, which then looks fresh. So
[[packages/payload-cache/src/core/version-store.ts#nextVersion]] uses the time of the write, which
keeps rising across a reset. It also settles concurrent increments, which Runtime Cache can't do
atomically: the last write wins and still differs from what clients hold.

One case stays open: a client holding version 0 (never written) can't be told about a write the
store has since forgotten. The docs ask clients to drop data older than the store's `ttl`.

The Vercel store keeps one entry per tag and a manifest that lists them for `getAll`. Every write
renews the manifest, so it outlives the tags it lists, and drops the tags whose version has expired.

[[packages/payload-cache/src/core/version-filter.ts#incrementVersions]] runs once the transport,
the fallback or the queued job has delivered a batch. A failed store is logged and never fails the write.

### Check route

[[packages/payload-cache/src/next/check-route.ts#createCheckRoute]] answers which of a client's tag
versions are stale (`POST`), or the full version map for cold-start clients (`GET`).

A tag is stale when the versions differ in either direction: a server behind its client has lost
data. `maxTags` caps the tags one `POST` may check.

The route is public only when the `secret` option is left out, and then requires `tagPrefix`. A
`secret` that is present but undefined or too short answers 500: an unset environment variable must
not open an authenticated route.

With `cache`, `GET` answers carry `CDN-Cache-Control` (`Vercel-CDN-Cache-Control` on Vercel), so the
CDN serves them without calling the function.
