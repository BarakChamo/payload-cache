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
  `revalidateTag`/`updateTag`, for Payload running inside the Next.js app.
- [[packages/payload-cache/src/transports/webhook.ts#webhookTransport]] +
  [[packages/payload-cache/src/next/route.ts#createRevalidateRoute]]: HMAC-signed HTTP for split
  deployments ([[packages/payload-cache/src/transports/webhook.ts#signWebhook]],
  [[packages/payload-cache/src/transports/webhook.ts#verifyWebhook]]).
- [[packages/payload-cache/src/vercel/index.ts#vercelTransport]]: Vercel REST purge-by-tag, chunked
  to [[packages/payload-cache/src/vercel/index.ts#VERCEL_TAGS_PER_CALL]] with 429 backoff; meant for
  rare out-of-request writes because Vercel rate-limits it.
- [[packages/payload-cache/src/vercel/runtime-cache.ts#vercelRuntimeCacheTransport]]: expires tags
  in the Vercel Runtime Cache.

## Renders in flight

The in-process transport, the revalidate route and the Vercel transport send every batch a second
time [[packages/payload-cache/src/core/race.ts#DEFAULT_RACE_WINDOW_MS|raceWindowMs]] later, to
expire pages whose render started before the write.

Next.js stamps an entry with the time it is stored, not when its render began, so a render that read
old data and finished just after the invalidation would be served as fresh until the next write. The
e2e race hammer reproduced this; see [[testing#End-to-end suite]]. The repeat runs inside Next.js
`after()` via [[packages/payload-cache/src/transports/next.ts#repeatAfter]], because a plain timer's
`revalidateTag` is silently dropped. Cost: one more stale serve for soft edits and about two seconds
of extra function lifetime.
