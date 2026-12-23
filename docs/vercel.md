# Deploying on Vercel

payload-cache uses Vercel's caches through standard Next.js APIs, so a Payload + Next.js app needs
no Vercel-specific setup to start. This page explains which cache holds what, and what to configure
for writes that happen outside a request.

## Which cache holds what

| You write                                                             | Stored in                       | Shared by                   | Survives deploys                            |
| --------------------------------------------------------------------- | ------------------------------- | --------------------------- | ------------------------------------------- |
| A page or layout with `"use cache"` and no dynamic APIs (prerendered) | ISR, served from the CDN        | everyone, all regions       | no (per deployment)                         |
| `"use cache"` in a dynamic route                                      | the function instance's memory  | one instance                | no                                          |
| `"use cache: remote"`                                                 | Vercel Runtime Cache (regional) | all instances in the region | yes, while the function's code is unchanged |
| `createCache({ store: vercelRuntimeStore() })`                        | Vercel Runtime Cache            | all instances in the region | yes                                         |

One `revalidateTag(tag)` invalidates all of them for that tag: ISR, remote entries and Runtime
Cache. The same is true of `getCache().expireTag` and the REST API. This was verified on Vercel; see
the [spike report](spikes.md#q2-one-invalidation-vs-remote-cache-isr-route-and-getcache-vercel).

## Default setup (Payload and frontend in one project)

Writes from the admin, REST and GraphQL run in Vercel Functions, inside a request, so the default
in-process transport works. Add a fallback for writes outside a request: seeds, migrations, jobs and
scheduled publishing.

```ts
import { payloadCache } from 'payload-cache'
import { vercelTransport } from 'payload-cache/vercel'

payloadCache({
	fallback: vercelTransport(), // reads VERCEL_TOKEN, VERCEL_PROJECT_ID, VERCEL_TEAM_ID
})
```

Set `VERCEL_TOKEN` (sensitive), `VERCEL_PROJECT_ID` and `VERCEL_TEAM_ID` in the project's
environment variables. Without them the fallback reports itself unavailable and logs the tags.

When apps or browsers read `createPublicApiRoute` through the CDN, add
[`vercelEdgeCacheTransport()`](transports.md#vercel-purge-from-a-function) so writes purge those
CDN copies too: `transport: combineTransports(nextTransport(), vercelEdgeCacheTransport())`. For
clients on slow networks, `read.http.clientMaxAge` lets them reuse an answer for a few seconds
instead of revalidating on every screen.

## Separate Payload deployment

A frontend in another project can read Payload over HTTP with precise caching: see
[A separate frontend](separate-frontend.md).

When Payload runs in a different project or outside Vercel, use the
[webhook transport](transports.md#webhook-separate-cms-and-frontend). The frontend's
`createRevalidateRoute` calls `revalidateTag` in-process, under Vercel's much higher in-function
limit (see [Limits that matter](#limits-that-matter)). With Deployment Protection on, pass the
automation bypass header.

The REST API works too, but each purge endpoint allows only 5 calls per minute. Use it only when
edits are rare:

```ts
payloadCache({ transport: vercelTransport({ projectId: 'my-frontend' }) })
```

## Several services in one project

[Vercel Services](https://vercel.com/docs/services) (beta) deploys several apps together in one
project. With Payload in one Next.js service and the frontend in another, **keep the default
transport**. The cache belongs to the project's environment, not to the service: `revalidateTag` in
the Payload service expires the frontend's pages too.

```json
// vercel.json, next to the two app folders
{
	"services": {
		"web": {
			"root": "web/",
			"framework": "nextjs",
			"bindings": [{ "type": "service", "service": "admin", "format": "url", "env": "ADMIN_URL" }]
		},
		"admin": { "root": "admin/", "framework": "nextjs" }
	},
	"rewrites": [
		{ "source": "/admin", "destination": { "service": "admin" } },
		{ "source": "/admin/(.*)", "destination": { "service": "admin" } },
		{ "source": "/(.*)", "destination": { "service": "web" } }
	]
}
```

```ts
// admin: payload.config.ts. next.config sets basePath: '/admin'
payloadCache({ fallback: vercelTransport() }) // nextTransport() is the default
```

```ts
// web: lib/cms.ts. The path includes the other service's basePath
export const cms = createRemoteClient({ url: `${process.env.ADMIN_URL}/admin/cms-api` })
```

What a write in `admin` reaches in `web`, measured on 2026-12-23:

| Transport in `admin`                 | ISR pages | `"use cache: remote"` | Runtime Cache | CDN copies (`Vercel-Cache-Tag`) |
| ------------------------------------ | --------- | --------------------- | ------------- | ------------------------------- |
| `nextTransport()` (default)          | ✓         | ✓                     | ✓             | ✓                               |
| `vercelEdgeCacheTransport()`         | ✓         | ✓                     | ✓             | ✓                               |
| `vercelRuntimeCacheTransport()`      | ✓         | ✓                     | ✓             | ✓                               |
| `webhookTransport()` to a public URL | ✓         | ✓                     | ✓             | ✓                               |
| `webhookTransport()` over a binding  | —         | —                     | —             | —                               |

- **You don't need a webhook.** If you use one anyway, `VERCEL_URL` is behind Deployment Protection,
  in production too, and answers 401 without the automation bypass header.
- **Bindings go one way.** When `web` binds to `admin`, Vercel refuses a binding back ("declares a
  circular service binding"), so `admin` can't post to `web` privately.
- **Previews and production stay apart.** A write in one expired nothing in the other.
- **Bindings don't resolve during builds**, according to Vercel's docs. A page that reads
  `ADMIN_URL` can't be prerendered by `next build`; it has to render on its first request.
- ETags and `X-Payload-Cache-Tags` pass through a binding unchanged, so `createRemoteClient` works
  as it does between projects.

The test used two small Next.js services with this package's transports, not a full Payload admin,
so check Payload's own `basePath` settings separately. Services is in beta: repeat the check if you
depend on it. Details are in
[`e2e/README.md`](../e2e/README.md#two-services-in-one-project-2026-12-23).

## Limits that matter

- **128 tags per remote entry.** A `"use cache: remote"` entry whose tags total more than 128,
  counting nested scopes, is never stored. Vercel answers the write with HTTP 400, and Next.js logs
  it at info level as `Failed to set …`. The reader caps each read at 64 tags (32 document tags by
  default; see [tag budget](concepts.md#tag-budget)). Keep remote scopes to one or two reads, or
  lower `tagBudget`.
- **128 tags per `cacheTag` call.** Handled by the reader.
- **ISR routes** accept many more propagated tags. 3,000 worked in testing.
- **REST API: 16 tags per call.** Handled by `vercelTransport`.
- **Purge rate limits.** Vercel has two separate limits:

  | How the purge is made                                                                                                                                                                        | Limit                                                                                                                                                                                                                                                                          | When it's exceeded                                                                                                                                       |
  | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Inside your functions: `revalidateTag` / `revalidatePath` from `next/cache` (the default transport and `createRevalidateRoute`), or `invalidateByTag` / `expireTag` from `@vercel/functions` | Calls per second, averaged over 30 seconds: Hobby 50 and Pro 200 per team, Enterprise 500 per project (documented). Calls are counted, not tags.                                                                                                                               | `revalidateTag` logs a warning with status 429 in the runtime logs and doesn't throw. The purge is skipped, and payload-cache can't detect it.           |
  | REST API, CLI and dashboard (`vercelTransport`)                                                                                                                                              | Documented only as "rate limited separately under the REST API rate limits", with no row for these endpoints. We observed **5 calls per 60 seconds per endpoint** (`x-ratelimit-limit: 5`). Unknown whether this is per token, project or team, or whether it differs by plan. | HTTP 429 with a `retry-after` of up to a minute. `vercelTransport` fails at once and the fallback runs; see [Transports](transports.md#vercel-rest-api). |

  Next.js sends one platform call per request and profile, however many tags there are. Our tests
  reached about 300 invalidating requests per second without rejections; the 30-second average
  allows bursts. A team's projects on Hobby or Pro share one budget. Bulk imports that write
  thousands of documents a second could exceed it and silently leave pages stale. For those, use
  `context: { payloadCache: { skip: true } }` and call `purgeCache` once at the end
  ([Purging](invalidation.md#purging)).

  Sources:
  [Purging Vercel CDN Cache](https://vercel.com/docs/caching/cdn-cache/purge#purge-rate-limits),
  [Data Cache: revalidation rate limit](https://vercel.com/docs/runtime-cache/data-cache),
  [REST API limits](https://vercel.com/docs/limits#rate-limits), checked 2026-12-04. Vercel changes
  these numbers; check the live pages.

## Stale-while-revalidate on Vercel

With the default soft profile (`'max'`), the first request for an invalidated ISR page gets the old
page once while Vercel re-renders it in the background. The next request gets the new one. Remote
and Runtime Cache entries were never served stale in testing. Hard invalidations (takedowns and
`immediate` writes) are never served stale.

## Durable remote entries

`"use cache: remote"` entries survive deployments, with or without Skew Protection, until the cached
function or anything it imports changes. Upgrading payload-cache, Payload or Next.js may re-key
them, so expect a cold remote cache after such a deploy. Tags are shared across deployments, so a
write handled by the new deployment also expires entries an older deployment still reads.

## Checklist

- [ ] `cacheComponents: true` in `next.config` (or accept the coarser `unstable_cache` fallback)
- [ ] `payload-cache` is **not** in `serverExternalPackages`
- [ ] `partialPrefetching: false` (see
      [Getting started](getting-started.md#3-turn-on-cache-components-recommended))
- [ ] A `fallback` for out-of-request writes (`vercelTransport()` or `'job'` with Vercel Cron
      calling `/api/payload-jobs/run`)
- [ ] `"use cache: remote"` scopes stay under 128 tags; watch logs for `Failed to set`
- [ ] Draft preview through Next.js draft mode (see
      [Drafts, preview and localization](drafts-and-localization.md))

## Behaviour observed on Vercel

Measured on production deployments of both examples: Payload 3.94.2, Next.js 16.5.0, Neon Postgres
in iad1, requests through one edge region. The full end-to-end suite passed on Vercel (70/70 checks
with Cache Components, 58/58 without). Details are in
[`e2e/README.md`](../e2e/README.md#results-on-vercel-2026-12-04).

- **Edits** (soft profile): the page served the old version for about one second while it
  regenerated, then the new one. Across about 1,500 edit-then-read requests with six concurrent
  readers, no page stayed stale.
- **The previous version can reappear once right after a purge.** For roughly half a second after an
  invalidation, a request can still get the previous version (`x-vercel-cache: STALE`) even after
  another request already got the fresh one. We saw this with hard invalidation (`{ expire: 0 }`),
  with every tag hard, and with `vercel cache dangerously-delete`. It affects edits and takedowns
  alike and always converged within about a second. This is platform behaviour the library can't
  change. If a takedown must never be visible again, even for a fraction of a second, don't rely on
  the cache alone. For example, check visibility in middleware.
- **Takedowns and PPR status codes.** A page whose prerendered shell was cached with status 200 can
  answer 200 and stream the not-found UI once its content is taken down. Requests after the shell
  regenerated answered 404.
- **Writes outside a request** (a script editing through the Local API) reached the live site
  through the [webhook fallback](transports.md#fallbacks). The page was fresh about two seconds
  after the write.
- **Write latency** with the default transport was 380–520 ms end to end, Payload included.

`vercelTransport` (REST API) was validated end to end as the primary transport and as a fallback.
With writes paced under the API's rate limit, the website example passed all 70 checks with no stale
page in the race hammer. The live page was fresh about 7 seconds after a script's write. Unpaced,
the rate limit (5 calls per minute per endpoint) made invalidations fail. That's why the docs
recommend the webhook transport for frequent edits from a separate deployment. Details are in
[`e2e/README.md`](../e2e/README.md#results-on-vercel-2026-12-04).
