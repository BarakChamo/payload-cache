# Transports

A **transport** delivers a batch of tags to whatever holds your cache. The plugin collects tags per
request and hands the batch to `transport`; if that can't run, it hands it to `fallback`.

| Transport                                        | Import                                  | Use when                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nextTransport()` (default)                      | `payload-cache` or `payload-cache/next` | Payload runs inside the Next.js app that serves the pages, or in another service of the same Vercel project                                           |
| `webhookTransport()` + `createRevalidateRoute()` | `payload-cache`, `payload-cache/next`   | Payload and the frontend are separate deployments; as a fallback for out-of-request writes                                                            |
| `vercelTransport()`                              | `payload-cache/vercel`                  | Occasional writes from outside the app (scripts, jobs, a separate CMS with few edits); works from anywhere with an API token. Rate limited: see below |
| `vercelEdgeCacheTransport()`                     | `payload-cache/vercel`                  | Purging the CDN (`createPublicApiRoute` answers) and ISR from inside a Vercel Function, with no token or REST rate limit                              |
| `vercelRuntimeCacheTransport()`                  | `payload-cache/vercel/runtime-cache`    | Expiring `vercelRuntimeStore` entries from inside a Vercel Function, without Next.js                                                                  |
| `combineTransports(a, b, …)`                     | `payload-cache`                         | Several caches at once                                                                                                                                |
| `memoryTransport()`                              | `payload-cache/testing`                 | Tests                                                                                                                                                 |

## In-process (default)

```ts
payloadCache({ transport: nextTransport() }) // the default; no need to write it
```

It calls `revalidateTag(tag, profile)` for each tag, inline before the write's response is sent.
This works for every write that happens in a request: the admin UI, REST and GraphQL (Route
Handlers), and Local API calls in Server Actions and Route Handlers. Next.js sends one batched
platform call per request, however many tags there are.

Every batch is sent once more `raceWindowMs` (default 2000) later, from `after()`, to expire pages
that were mid-render when the write landed; see [Renders in flight](concepts.md#renders-in-flight).
Configure it with `nextTransport({ raceWindowMs: 3000 })`, or `0` to disable.

Batches marked immediate use `updateTag` when called from a Server Action, so the action's response
shows fresh data. Elsewhere they use `revalidateTag(tag, { expire: 0 })`. Disable `updateTag` with
`nextTransport({ useUpdateTag: false })`.

On Vercel it also reaches the other services of the same project; see
[Several services in one project](vercel.md#several-services-in-one-project).

When there's no request (a script, a seed, `instrumentation.ts`, a job run by `autoRun`),
`revalidateTag` throws. The transport reports this and the [fallback](#fallbacks) runs. Writes
during render (a Local API write in a Server Component) are reported and fall back too.

## Webhook: separate CMS and frontend

Payload side:

```ts
import { payloadCache, webhookTransport } from 'payload-cache'

payloadCache({
	transport: webhookTransport({
		url: 'https://www.example.com/api/payload-cache',
		secret: process.env.PAYLOAD_CACHE_SECRET!, // at least 32 characters
		// headers: { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET! },
	}),
})
```

A missing `url` or a `secret` shorter than 32 characters doesn't stop the app from starting (tools
that load your Payload config without its environment would fail). The plugin logs an error at
startup instead, and every write's push fails with it, so the [fallback](#fallbacks) runs.

Frontend side:

```ts
// app/api/payload-cache/route.ts
import { createRevalidateRoute } from 'payload-cache/next'

export const POST = createRevalidateRoute({
	secret: process.env.PAYLOAD_CACHE_SECRET,
	tagPrefix: 'pc:', // only accept this plugin's tags
	// raceWindowMs: 2000, // repeat each invalidation after this long (default); 0 disables
})
```

- Requests are signed with HMAC-SHA256 over a timestamp and the body
  (`x-payload-cache-signature: t=…,v1=…`). Signatures older than 5 minutes are rejected.
- The webhook is sent **after the database transaction commits**, so the frontend never re-renders
  from uncommitted data. It's sent in the background (`waitUntil` on Vercel), so it doesn't slow the
  write.
- Network errors, 429s and 5xx responses are retried (`retries`, default 3) with backoff.
- The frontend's reader only needs the tag prefix and namespace to match. Give both sides the same
  `prefix`/`namespace`, or set `read`-side options in `createCache`.

`signWebhook` and `verifyWebhook` are exported if you build your own receiver.

## Vercel REST API

```ts
import { vercelTransport } from 'payload-cache/vercel'

payloadCache({
	transport: vercelTransport({
		token: process.env.VERCEL_TOKEN, // default: env VERCEL_TOKEN
		projectId: process.env.VERCEL_PROJECT_ID, // default: env VERCEL_PROJECT_ID
		teamId: process.env.VERCEL_TEAM_ID, // default: env VERCEL_TEAM_ID
		// target: 'production',
	}),
})
```

One tag invalidation through the API reaches the project's CDN cache, ISR routes,
`"use cache: remote"` entries and Runtime Cache. Soft tags go to `invalidate-by-tags` and hard tags
to `dangerously-delete-by-tags`, matching the soft and hard profiles. The transport sends 16 tags
per call, as the API requires, retries 429s and 5xx, and runs after commit, in the background.

Like the in-process transport, it sends every batch once more `raceWindowMs` (default 2000) later,
to expire pages that were mid-render when the write landed (see
[Renders in flight](concepts.md#renders-in-flight)). The repeat also runs in the background:
`waitUntil` keeps it alive on Vercel, and `waitForInvalidations()` awaits it in scripts.

It's a safeguard. Our tests reproduced the race with in-process `revalidateTag`, but not through
this API: 32 paced edit cycles with the repeat off left no page stale. The repeat doubles the API
calls per write. Set `vercelTransport({ raceWindowMs: 0 })` if the rate limit matters more to you.

**Rate limit.** Vercel limits each purge endpoint to **5 calls per 60 seconds**
(`x-ratelimit-limit: 5`, observed 2026-12-04). Vercel documents only that REST, CLI and dashboard
purges are limited separately from purges made inside functions, which get 50–500 calls per second.
Check the response headers on your plan; see [limits on Vercel](vercel.md#limits-that-matter).
`invalidate-by-tags` and `dangerously-delete-by-tags` have separate budgets. A write costs one call
per endpoint it uses per 16 tags, twice with the repeat. That's a few writes per minute at most, too
few for editors working in the admin panel. So:

- When Payload runs inside the Next.js app, keep the default in-process transport. It has no such
  limit.
- When Payload is a separate deployment with frequent edits, use
  [`webhookTransport`](#webhook-separate-cms-and-frontend). The frontend's `createRevalidateRoute`
  calls `revalidateTag` in-process.
- Use `vercelTransport` as a `fallback`, or as the primary transport only when writes are rare.

On a 429 the transport retries only if the wait is under `maxRetryWaitMs` (default 5000). Otherwise
it fails at once, with "rate limited" in the error, and the plugin's fallback runs. It doesn't keep
the function alive for a minute-long `retry-after`.

Use a token scoped to the project's team with the least access that can purge the cache. Store it as
a sensitive environment variable. Without a token or project id the transport reports itself
unavailable and the fallback runs.

## Vercel purge from a function

```ts
import { combineTransports, nextTransport, payloadCache } from 'payload-cache'
import { vercelEdgeCacheTransport, vercelTransport } from 'payload-cache/vercel'

payloadCache({
	transport: combineTransports(nextTransport(), vercelEdgeCacheTransport()),
	fallback: vercelTransport(), // writes outside a request: seeds, migrations, scripts
})
```

`vercelEdgeCacheTransport()` calls the purge API of the running Vercel Function, the one behind
`invalidateByTag` and `dangerouslyDeleteByTag` from `@vercel/functions`: soft tags are marked stale,
hard and immediate ones deleted. Use it when Payload runs on Vercel and clients read
`createPublicApiRoute` through the CDN, so a write purges the CDN copies tagged with
`Vercel-Cache-Tag`. It needs no token and no package, and in-function purges get Vercel's much
higher limit (see [limits on Vercel](vercel.md#limits-that-matter)). It runs after commit, in the
background, and repeats after `raceWindowMs` (default 2000) like the others.

It works only inside a Vercel Function invocation. Off Vercel (local development, CI, tests: the
`VERCEL` env variable unset) it does nothing and says so at debug level, since there is no Vercel
CDN entry to purge; one config then works everywhere. On Vercel, a missing purge API is reported as
unavailable. When it is the plugin's only transport, the fallback runs; inside
`combineTransports` it runs after commit, so the failure is logged instead. Set `outsideRequest:
'report'` to report it off Vercel too, or `'ignore'` to never report it.

A script run on your machine against the production database purges nothing through this
transport. Give such a script a config whose transport is `vercelTransport()`, or use
`vercelEdgeCacheTransport({ outsideRequest: 'report' })` alone with `fallback: vercelTransport()`.

## Fallbacks

```ts
payloadCache({ fallback: 'log' }) // default: log the tags and move on
payloadCache({ fallback: 'job' }) // queue a Payload job that retries in a request
payloadCache({ fallback: vercelTransport() }) // any transport
payloadCache({ fallback: webhookTransport({ url, secret }) })
```

The fallback runs when the primary transport fails: no request scope, a network error or an API
error.

- **`'log'`** warns with the tags. Fine when out-of-request writes never touch public content, or
  when you purge after deploys.
- **`'job'`** queues the `payload-cache-invalidate` task with the batch. The job calls the primary
  transport again, so it must run _inside a request_. Trigger the jobs endpoint
  (`/api/payload-jobs/run`) from a cron, e.g. Vercel Cron. Don't use `autoRun`, which runs outside
  any request. Failed runs are retried 5 times. On Payload 4, give `jobs.access.run` to your cron's
  credentials, because Payload 4 checks access when running jobs.
- **A transport**, usually `vercelTransport()` or `webhookTransport()`, invalidates immediately from
  anywhere. It's the most robust choice for apps on Vercel with seeds, migrations or scheduled
  publishing.

Scheduled publishing (`schedulePublish`) runs as a Payload job. With `autoRun` it publishes outside
a request, so set a fallback or trigger jobs through the endpoint.

## Combining

```ts
import { combineTransports, nextTransport } from 'payload-cache'
import { vercelRuntimeCacheTransport } from 'payload-cache/vercel/runtime-cache' // needs @vercel/functions

payloadCache({ transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport()) })
```

Inline members are awaited in order. After-commit members (webhook, Vercel) run in the background
after the transaction commits. The combined result fails if any inline member fails, which triggers
the fallback with the whole batch. Invalidation is idempotent, so repeating it is harmless.

`nextTransport()` fails outside a request (seed scripts, migrations, tests), so every such write
logs the fallback's warning even when the other member succeeded. If the app has cached Next.js
pages, that warning is right: configure a `fallback`. If it has none (a CMS that only serves the
API routes), use `vercelRuntimeCacheTransport()` alone, or `nextTransport({ outsideRequest:
'ignore' })`.

## Writing a transport

```ts
import type { Transport } from 'payload-cache'

export const redisTransport = (client: Redis): Transport => ({
	name: 'redis',
	afterCommit: true, // run after the transaction commits, in the background
	async send(batch, { log }) {
		try {
			await client.publish(
				'cache-invalidate',
				JSON.stringify({ soft: batch.soft, hard: batch.hard }),
			)
			return { ok: true }
		} catch (error) {
			return { ok: false, reason: 'error', error }
		}
	},
})
```

A batch has `soft` and `hard` tag lists, `events` (one per changed document, with its collection,
id, change kind, changed paths and locales), `immediate` and `reason` (`'write'` or `'manual'`).
Return `{ ok: false, reason: 'no-request-scope' | 'unavailable' | 'error' }` to hand the batch to
the fallback.

Use `onInvalidate` to observe every batch and its result, for logging or metrics:

```ts
payloadCache({
	onInvalidate: ({ batch, transport, result }) =>
		metrics.count('cache.invalidate', batch.soft.length + batch.hard.length),
})
```
