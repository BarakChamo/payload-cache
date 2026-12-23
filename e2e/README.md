# End-to-end tests (real `next build && next start`)

```sh
bun run check:tests:e2e            # website example, Payload 3.94.2, SQLite (node e2e/run.ts)
bun run check:tests:e2e --matrix   # website x {Payload 3, Payload 4 beta} x {SQLite, Postgres, MongoDB}
                                   # + without-cache-components x Payload 3 x {SQLite, Postgres, MongoDB}
```

CI runs each matrix combination as its own job (`e2e` in `.github/workflows/ci.yml`) and uploads
`e2e/.work/results/` and the server logs as artifacts.

Requirements: Node 22.18+ (runs the TypeScript files directly), bun for the repository and npm for
the example copies, Docker container `pc-postgres` for Postgres runs
(`postgres://postgres:postgres@localhost:54329`, override with `E2E_POSTGRES_URL` /
`E2E_POSTGRES_CONTAINER`), and `pc-mongo` for MongoDB runs, a single-node replica set
(`mongodb://localhost:27029`, replica set `rs0`; override with `E2E_MONGO_URL` /
`E2E_MONGO_CONTAINER`). Start it like CI does:
`docker run -d --name pc-mongo -p 27029:27017 mongo:8 --replSet rs0 --bind_ip_all`, then
`docker exec pc-mongo mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'`.

Options: `--example website|without-cache-components`, `--payload 3|4`,
`--db sqlite|postgres|mongo`, `--q5 <iterations>` (default 25, `0` skips the race hammer),
`--q5-concurrency <n>` (default 6), `--q5-control <iterations>` (default 10, `0` skips the control
run), `--no-pack` (reuse the last tarball), `--only scenarios|q5`.

## What a run does

1. Runs `npm run pack:local` in `packages/payload-cache` and installs the tarball into a copy of
   the example under `$TMPDIR/payload-cache-e2e/<example>-p<version>/` (`E2E_APPS_DIR` overrides
   it). The installed package is checked byte for byte against the tarball and is never a symlink.
   For Payload 4 it pins `payload` and `@payloadcms/*` to 4.0.0-beta.15.
2. Deletes the work copy's `.next` (cached data from an earlier run would describe the previous
   database), creates a fresh database, `payload run src/seed.ts`, `next build`, `next start` on a
   free port. For the website example it then checks `.next/prerender-manifest.json`: no
   prerendered page may revalidate later than `read.maxAge` (one day).
3. Checks over HTTP (`scenarios.ts`). Each page renders `data-rendered-at` markers from its
   cached components; the same marker means a cached response.
   - every page is cached; drafts are invisible;
   - edit a post title: that post, `/` and its author page update; unrelated pages keep their
     markers (Cache Components example only; the other example uses collection-level tags);
   - edit an author: that author's posts update, others do not;
   - publish (appears), unpublish (gone and 404 on the first request), republish, trash (gone on
     the first request), restore, delete;
   - edit the header global: every page updates;
   - draft mode via `/api/preview` shows the draft; visitors keep the published, cached page;
   - Server Action with `immediate: true`: its response and the next GET show the new value.
   - `/plain` and `/plain/[slug]`: the same pages with plain `payload.find`, `count` and
     `findGlobal` (`read.tag` in the website example, the experimental `read.localApi` in the
     other). They go through the same checks: cached, edits, publish, unpublish, trash, restore,
     delete and the header.
   - `/plain-render` (website): plain reads with no cache directive at all under Cache
     Components, cached by the experimental `read.localApi`. Edits, publish, unpublish,
     republish, trash, restore, delete and the header.
   - `/public-api` (`createPublicApiRoute`, `read.http`, both examples): CDN headers and tags,
     credentials ignored, 404 for collections without `read.http`, fresh after edits and deletes.
     On Vercel: served from the CDN cache (`x-vercel-cache: HIT`), and cached again after a purge.
     Query limits (unknown parameters, depth) answer 400. GraphQL over GET: cached with tags,
     mutations refused, fresh after an edit.
     Edits are stale-while-revalidate (`'max'`), so those checks poll (bounded, 15 s) and record
     how many requests it took; take-downs and immediate writes must be fresh on the first request.
4. The Q5 race hammer (`q5.ts`): edit -> fetch cycles with concurrent readers, as single edits and
   as bursts of two saves 0-120 ms apart, with no delay, with 300 ms between payload-cache's
   `revalidateTag` call and the database commit (`precommit`), and with slow reads (`slowread`).
   A page that is not fresh after 8 s and still stale 5 s later counts as permanently stale.
   The `control` run repeats the slow-read burst with `nextTransport({ raceWindowMs: 0 })` and
   reports how many pages stay stale without the repeat invalidation.

Results: `e2e/.work/results/<example>-p<version>-<db>.json`; server and build logs:
`e2e/.work/<example>-p<version>-<db>.log`. `e2e/fixtures/delay-plugin.ts` is injected into the
work copy only (inactive unless `E2E_*_DELAY_MS` is set).

## Against a deployment (Vercel)

`remote.ts` runs the same scenarios and the race hammer against a deployed example. Deploy the
example with `DATABASE_URL` (e.g. a Neon database from the Vercel Marketplace) and
`PAYLOAD_SECRET`, seed that database from your machine first (`SEED_ADMIN_PASSWORD=… DATABASE_URI=…
npx payload run src/seed.ts`; a non-production `payload run` also pushes the schema), then:

```sh
E2E_ADMIN_PASSWORD=… node e2e/remote.ts --url https://your-deployment.vercel.app \
  [--imprecise]            # the without-cache-components example (collection-level tags)
  [--resolve 76.76.21.21]  # pin the host to an IP when local DNS is wrong
  [--q5 12] [--q5-concurrency 6] [--only scenarios|q5]
  [--q5-pattern single|burst]  # run one race-hammer pattern only (default both)
  [--transport vercel]     # the deployment uses vercelTransport (checked on the status endpoint)
  [--write-gap 30000]      # minimum ms between writes, and
  [--q5-pause 20000]       # between race-hammer iterations: stays under the purge API's rate limit
```

Remote runs settle 3 s after the repeat invalidation (`E2E_SETTLE_MARGIN_MS`) and allow
1.5 s (`E2E_IMMEDIATE_GRACE_MS`) on "fresh on the first request" checks, because Vercel can serve
the previous version to a request or two right after a purge (see docs/vercel.md). Checks that
pass only within that window are listed in the report's `notes`.

**Writes outside a request.** `fixtures/fallback-check.ts` edits a post through the Local API from
a plain script, where `revalidateTag` cannot run, so payload-cache must use its fallback. Copy it
into the example's `src/`, deploy the example with `PAYLOAD_CACHE_SECRET`, and run it locally with
the deployment's webhook URL:

```sh
DATABASE_URI=… PAYLOAD_SECRET=… PAYLOAD_CACHE_SECRET=… NODE_ENV=production \
PAYLOAD_CACHE_WEBHOOK_URL=https://your-deployment.vercel.app/api/payload-cache \
npx payload run src/fallback-check.ts   # prints FALLBACK_TITLE=…; /posts/hello-world shows it
```

(`fixtures/dns-pin.mjs` pins a host for networks with broken DNS:
`PIN_HOST=… PIN_IP=… NODE_OPTIONS="--import ./dns-pin.mjs"`.)

### Results on Vercel (2026-12-04)

Next.js 16.5.0, Payload 3.94.2, Neon Postgres (iad1), production deployments, one edge region.

| Example                                                                                                                     | Checks                                | Race hammer (12 × 6 readers, single + burst)                      | Notes                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| website (Cache Components)                                                                                                  | 70 / 70                               | 739 requests, 0 stale; fresh p50 1.0–1.5 s, max 2.6 s             | trash: fresh on the 2nd request (1.2 s)                                                                                                                                                                                          |
| without-cache-components                                                                                                    | 58 / 58                               | 774 requests, 0 stale; fresh p50 1.0–1.5 s, max 2.7 s             | collection-level re-renders, as expected                                                                                                                                                                                         |
| out-of-request write via `webhookTransport`                                                                                 | pass                                  | —                                                                 | live page fresh about 2 s after the script's write                                                                                                                                                                               |
| website with `vercelTransport` as the primary transport, paced (`--write-gap 30000 --q5 6 --q5-pause 45000`)                | 70 / 70                               | 360 requests, 0 stale; fresh p50 1.1–1.5 s, max 2.8 s             | default `raceWindowMs` (2000); unpublish and the Server Action's next GET fresh on the 2nd request (1.2 s)                                                                                                                       |
| same, `raceWindowMs: 0` (control)                                                                                           | 68 / 68 + race hammer (16 iterations) | 0 stale                                                           | the in-flight render race did not reproduce through the REST API                                                                                                                                                                 |
| out-of-request write via `vercelTransport` as `fallback`                                                                    | pass                                  | —                                                                 | repeat purge sent 2 s later; live page fresh about 7 s after the script's write                                                                                                                                                  |
| website with the opt-in `read` options (`/plain`, `/plain-render`, `/public-api`)                                           | 104 / 104                             | 716 requests, 0 stale; fresh p50 1.0–1.6 s, max 2.8 s             | `/public-api`: MISS then HIT at the CDN, purged by edits and deletes, cached again after                                                                                                                                         |
| without-cache-components with `read.localApi` and `read.http`                                                               | 83 / 83                               | 694 requests, 0 stale; fresh p50 1.0–1.1 s, max 2.8 s             | collection-level re-renders, as expected                                                                                                                                                                                         |
| website, 0.2.0: GraphQL over GET and query limits on `/public-api`                                                          | 108 / 110                             | 732 requests, 0 stale                                             | GraphQL responses served from the CDN (HIT) and fresh after edits; mutations and out-of-limit queries refused. The 2 failures were one precision check, an unrelated page re-rendering after the header edit (not stale content) |
| website, 2026-12-08, final 0.4.0 code: signed-in scenarios (`/cms-api` ETags and 304s, `/account` per-user cache), `--q5 6` | 125 / 125                             | 334 requests (6 × 6 readers), 0 stale; fresh p50 1.2 s, max 2.4 s | first run 124 / 125: on the fresh deployment `/plain/hello-world` re-rendered once between the settle snapshot and the check; the rerun passed all 125                                                                           |

Writes took 380–520 ms end to end (REST from Asia to iad1), about 930 ms with `vercelTransport` once
paced.

**The REST purge API is rate limited.** Unpaced, the first `vercelTransport` run left pages stale:
`invalidate-by-tags` answered `429 rate_limited` after 5 calls (`x-ratelimit-limit: 5`, 60 s
window, per endpoint), and the transport's retries then waited out a 60 s `retry-after` until the
function hit its 300 s limit. The transport now fails fast (`maxRetryWaitMs`, default 5 s) and hands
the batch to the fallback. The docs recommend it for rare writes only: see docs/transports.md.

### Two services in one project (2026-12-23)

[Vercel Services](https://vercel.com/docs/services) (beta), Next.js 16.5.0, functions in iad1. `web`
at `/` with a binding to `admin`; `admin` with `basePath: '/admin'` and a route that sends a batch
through one transport. Not a Payload app: the route calls the packed library's transports directly.

Each case primed four caches in `web` (an ISR page, a `"use cache: remote"` entry, a Runtime Cache
entry, a CDN response with `Vercel-Cache-Tag`), checked they were stable, wrote once from `admin`
with `raceWindowMs: 0`, and polled for 12 s. Times are from the write's answer to the first new
version, for soft and hard tags: two production runs and one preview run for the first three rows.

| Sent from `admin` with                                 | Result in `web`                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `nextTransport()`                                      | all four caches fresh in 0.4–3.5 s                                                             |
| `vercelEdgeCacheTransport()`                           | all four fresh in 0.4–2.8 s                                                                    |
| `vercelRuntimeCacheTransport()`                        | all four fresh in 0.4–1.7 s                                                                    |
| `webhookTransport()` to `VERCEL_URL`, no bypass header | 401 in production and preview; all four stayed stale                                           |
| `webhookTransport()` to `VERCEL_URL`, bypass header    | all four fresh in 0.4–1.9 s (preview)                                                          |
| `webhookTransport()` over a binding from `admin`       | not possible: the deploy fails with "declares a circular service binding: web -> admin -> web" |

**Isolation.** A hard write in the preview expired the preview's four entries and none of
production's, and the reverse, with each of the first three transports.

**Remote client.** `createRemoteClient` with `${ADMIN_URL}/admin/cms-api` got its tags and ETag
through the binding, and its second read reused the kept body.
