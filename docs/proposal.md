# payload-cache: research and proposed approach

Status: **implemented**. This is the original proposal of 2026-12-03, kept for its research and
rationale. The package was published as `payload-cache`, not `payload-data-cache`. The open
questions were settled by the [spikes](spikes.md) and the end-to-end tests; answers are inline
[below](#open-questions-to-settle-with-spikes). Where this document and the
[docs](../README.md#documentation) disagree, the docs describe the shipped behaviour. This file is
not kept in step with the code; start with [concepts](concepts.md) and
[configuration](configuration.md) for how things work today (0.8.1).

Names that changed on the way, in the order they appear below:

- tag prefix `pdc:` → `pc:`, and the tag kinds grew (see [tags](concepts.md#tags));
- per-read tag budget default 64 → 32 (see [tag budget](concepts.md#tag-budget));
- `payload-data-cache/next` `createReader` → `payload-cache/next` `createCache`;
- `context: { pdc: false }` → `context: { payloadCache: { skip: true } }` (or `false`);
- `withCacheFlush` → `await waitForInvalidations()` in scripts, plus a `fallback` transport for
  writes outside a request (see [transports](transports.md));
- `invalidateNow(changeSet)` → `context: { payloadCache: { immediate: true } }`;
- `PDC_DEBUG=1` → `PAYLOAD_CACHE_DEBUG=1`;
- the runtime-cache backend → `vercelRuntimeStore()` in `payload-cache/vercel/runtime-cache`;
- "later" REST/GraphQL CDN tagging shipped as `read.http` with `createPublicApiRoute`.

The dev-only tag inspector and `cms.cached.*` were not built.

## Goal

Make Payload content fast on Next.js 16 and Vercel with almost no configuration:

- cache **data reads** (Payload Local API) and **rendered output** (ISR / PPR static shells) under
  one tag vocabulary;
- invalidate exactly what changed, automatically, from Payload writes;
- work on Payload 3.x and 4.x (beta), and on Next.js 16.x with or without `cacheComponents`.

## What exists today

Six projects were read at source level.

| Project                                       | Data-side caching                                        | Invalidation                                                       | Main limitation                                                                                                         |
| --------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| bivouac-studio/payload-revalidate             | none                                                     | automatic, reverse-dependency graph incl. Lexical                  | scans all content on every write; misses unpublish; no old-slug handling                                                |
| innovixx/payload-next-cache-revalidate-plugin | none                                                     | un-awaited unauthenticated POST on afterChange                     | no deletes, drafts, relations                                                                                           |
| klnap/cache-invalidation                      | typed tag helpers only                                   | signed webhook; public before/after diff; per-locale; old+new slug | webhook-only even in one app; all tag rules hand-written; 1s timer races commit; Next ≥16.4.5 / Payload ≥3.94.1         |
| ExtantApe/payload-plugin-cache-refresh        | none                                                     | manual admin purge button                                          | not automatic (good security pattern to reuse)                                                                          |
| ggaidelevicius/payload-isr                    | none                                                     | user-written path/tag resolvers; full-collection reference scan    | draft save can look like unpublish; no locales; manual old-slug                                                         |
| payload-smart-cache (davincicoding)           | `unstable_cache` wrapper, **collection-level tags only** | schema dependency graph, `after()`                                 | any post edit invalidates every post read; single-arg `revalidateTag`; un-paginated dependent `find` (default limit 10) |

What no project does:

1. **Derive tags from what was actually read.** Every project makes the user or a write-time graph
   guess which cached entries a write affects. None tags a cached result with the documents it
   contains.
2. **Query-aware invalidation.** None distinguishes "this doc's content changed" from "this query's
   result set may have changed".
3. **Use Next 16 semantics deliberately**: `revalidateTag(tag, profile)` with stale-while-revalidate
   for edits but hard expiry for takedowns; `updateTag` for read-your-writes; `"use cache: remote"`
   vs in-memory `"use cache"`.
4. **Handle commit timing and out-of-request writes** (jobs, scripts, seeds) correctly in-process.
5. **Bridge Payload 3 and 4 differences.**

klnap gets publish semantics right and payload-revalidate gets automatic relations right. The
proposal keeps both ideas and removes their costs.

## Platform facts the design rests on

### Next.js 16 (latest 16.5.0, 2026-12-02)

- `cacheComponents: true` enables `"use cache"`, `cacheTag`, `cacheLife` and PPR. `experimental.ppr`
  is gone. It is recommended since 16.4 and becomes the default in 17.
- **Tags from nested cache scopes propagate** to the outer scope and to the route's prerender (ISR)
  entry. A data read tagged inside `"use cache"` therefore also tags every page that rendered it.
  This is the property the whole design leans on.
- `cacheTag()` can be called anywhere during a cache scope's execution, including inside library
  code the scope calls. Tags are therefore computed **after** seeing the result. `unstable_cache`
  and `fetch` need tags up front.
- Limits: 128 tags per entry (excess dropped with a warning); 256 chars per tag (longer ones
  silently never match). Tags are case-sensitive and non-ASCII is percent-encoded.
- `revalidateTag(tag, profile)`:
  - `'max'` = stale-while-revalidate; `{ expire: 0 }` = next request blocks.
  - The one-argument form is deprecated and behaves like `{ expire: 0 }`.
  - Calls are queued and flushed when the route handler or server action finishes.
- Context rules for the revalidation APIs:
  - `revalidateTag` throws outside a request scope (scripts, cron/autoRun jobs, seeds) and during
    render.
  - `updateTag` and `refresh` work in Server Actions only.
  - `revalidatePath` is implemented as an implicit-tag expiry.
- Cache directives:
  - `"use cache"` is in-memory per instance. Runtime-filled entries rarely survive on serverless;
    build-filled ones live on through the static shell.
  - `"use cache: remote"` uses the remote handler, which is Vercel Runtime Cache on Vercel.
  - `"use cache: private"` is never stored on the server.
- Draft mode: every cache scope re-executes and is not saved. `draftMode().isEnabled` is readable
  inside `"use cache"`.

### Vercel

- **One tag invalidation is documented to reach the CDN, ISR, Runtime Cache and Data Cache within
  about 300ms globally.** Exception: whether entries written directly with `getCache().set({tags})`
  are covered is contradicted between pages (open question 2).
- ISR is per deployment, with durable storage in one region. Runtime Cache is regional and LRU, with
  no deployment component in its storage key.
- Runtime Cache is separated per environment. It is shared across all projects of a team on Hobby
  and per project on Pro and Enterprise.
- `"use cache: remote"` keys contain the build ID on 16.0–16.4. Next 16.5 + Turbopack keys them by
  code hash, so entries survive unchanged deploys. The Runtime Cache docs (last updated 2026-08-28)
  still say entries are not reused across deployments.
- Limits:
  - Runtime Cache: 2 MB per item (larger items silently not cached), 128 tags, 256 bytes per tag.
  - Writes cost about 10× reads.
  - Revalidation rate limit: 50, 200 or 500 calls/s (Hobby, Pro, Enterprise),
    **counted in calls, not tags**.
  - When the limit is hit:
    - `revalidateTag` only logs a warning.
    - `getCache().expireTag` resolves as if it succeeded.
    - `invalidateByTag` throws.
- `@vercel/functions` purge APIs are silent no-ops outside a Vercel request context, and
  `getCache()` falls back to in-memory. Cross-project or out-of-band purges must use the REST API:
  `POST /v1/edge-cache/invalidate-by-tags?projectIdOrName=…`, at most 16 tags per call.
- Data Cache is being merged into Runtime Cache. Hobby teams are migrated automatically on
  2026-12-10, and their usage starts being billed.

### Payload

- **No after-commit hook in either version.** afterChange, afterDelete and afterOperation all run
  before `commitTransaction`. Invalidating inline and then refilling before commit can re-cache
  stale data.
- Admin saves go through the REST catch-all **route handler**:
  - `revalidateTag` works there, and Next's end-of-handler flush happens after Payload commits.
  - `updateTag` throws there.
  - Jobs (#16392), streaming handlers (#18490), seeds and migrations run outside a request and
    cannot use `next/cache` directly.
- `previousDoc` on drafts-enabled collections is the latest **version**, possibly a pending draft.
  It cannot be trusted to tell what was public before the write (template PR #19561).
- `draft` / `autosave` are not passed to after-hooks. Capture them in `beforeOperation`, which
  receives `args`, and carry them in `req.context`.
- Trash and restore are updates to `deletedAt`. Permanent delete fires afterDelete. Bulk `update` /
  `delete` with `where` run per-document hooks on one shared `req`.
- Payload 4 beta (beta.12, no stable date):
  - Requirements: Next ≥16.4.5, Node ≥24.22, React ^19.3.1.
  - **`overrideAccess` defaults to `false`** in the Local API.
  - `defaultDepth` is 1 (it was 2).
  - Versions are on by default.
  - Per-locale `_status` is enabled automatically when localized fields exist.
  - `definePlugin` signature changed (required `slug`, options under `options`).
  - New `beforeBuild` / `afterBuild` hooks.
  - The admin can run on TanStack Start, so nothing Payload-side may import `next/*`
    unconditionally.
- `cacheComponents` in the admin:
  - v4 supports it; its e2e suite runs with it on.
  - v3 only suppresses errors ("full compatibility is not guaranteed"), and a dev render-loop bug is
    open.
  - **Payload 3 users therefore cannot always turn on `cacheComponents`.** The design needs a
    non-directive path.

## Proposed design

### 1. One tag vocabulary, derived from reads and writes

Readers and writers share one module (`tags.ts`) that both sides import, so read and invalidation
tags cannot drift apart. All tags are prefixed (`pdc:` plus an optional app namespace, needed on
Hobby where projects share a cache). Values are hashed to stay under 256 chars and free of commas.

| Tag                             | Read side attaches it when…                                                                                                          | Write side emits it when…                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `d:{col}:{id}`                  | the doc appears anywhere in a result (root or populated at any depth, incl. Lexical relationship/upload/link nodes and join results) | the doc's public state changed                                                         |
| `g:{slug}`                      | a global is read                                                                                                                     | the global changed                                                                     |
| `v:{col}:{field}={hash(value)}` | a query constrains `field` by `equals` / `in` (AND-ed)                                                                               | the field changed; emits both the old and the new value                                |
| `f:{col}:{field}`               | a query constrains or sorts by `field` with any other operator                                                                       | the field changed                                                                      |
| `m:{col}`                       | a query is not fully equality-constrained (lists, ranges, `or`, no `where`)                                                          | a doc became visible or invisible (create, publish, unpublish, trash, restore, delete) |
| `c:{col}`                       | fallback when a result exceeds the per-entry tag budget                                                                              | always                                                                                 |

**Why this is correct:**

- A cached result can change only if a doc inside it changed (covered by `d:`), or if the set or
  order of docs matching the query changed.
- The set or order can change only if:
  - a doc gained or lost visibility (covered by `m:`, or by value tags when the query is
    equality-only, since a newly visible doc "changes" every field from nothing);
  - a constrained or sorted field changed on some doc (covered by `v:` and `f:`).

**What it buys:**

- Editing a post's body expires only entries that contain that post.
- A slug change expires that post's entries plus lookups by the old and the new slug.
- Creating a post expires list queries, but not `findOne({ slug: 'other' })`.
- **No reverse-dependency scan on writes**, because a page that embeds author B already carries
  `d:authors:B`. Joins fall out naturally: a join is a query on the joined collection, constrained
  by its `on` field.
- **No path resolvers.** Pages carry the tags of everything they read, so a deleted or renamed
  document's old page expires on its own and re-renders as a 404 or redirect. `revalidatePath` stays
  available as an option for non-Next consumers.

**Tag budget:** each read keeps at most N doc tags (configurable, default 64). Beyond that, the
overflow is collapsed into `c:{col}` per collection. A dev warning fires when a route's propagated
tags approach 128, because Vercel's behaviour past 128 on route entries is unknown (open question
3).

**Escape hatch:** fields whose output depends on data the walker cannot see (afterRead hooks that
query other collections, virtual fields) declare
`custom: { cache: { dependsOn: ['collection' | (doc) => tags] } }`. The plugin also exports `tags.*`
builders for manual `cacheTag` calls.

### 2. Read side (`payload-data-cache/next`)

```ts
import config from '@payload-config'
// lib/cms.ts — one-time setup in the app
import { createReader } from 'payload-data-cache/next'

export const cms = createReader({ config }) // access: anonymous by default

// anywhere in a Server Component / data layer
export async function getPost(slug: string) {
	'use cache' // or 'use cache: remote' behind Suspense
	cacheLife('days')
	return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } }, depth: 2 })
}
```

`cms.find`, `findByID`, `findOne`, `findGlobal` and `count` call the Payload Local API, walk the
result against the sanitized schema, and call `cacheTag()` with the computed tags. Outside a cache
scope they are plain reads, because the `cacheTag` call is guarded. The `"use cache"` directive
stays in user code: the compiler transform and cache key belong to the caller's function, and the
library is not exposed to whether Next transforms directives inside `node_modules` (open question
1). If that transform turns out to work, a `cms.cached.*` zero-directive convenience can ship on
top.

Defaults and guards:

- **Access** is explicitly `overrideAccess: false` with no user, i.e. public. That is identical on
  v3 and v4, so nothing per-user lands in a shared cache. Opting out requires `access: 'override'`.
- **Depth and locale** are always passed explicitly (v3 and v4 defaults differ). They are part of
  the arguments and therefore the cache key.
- **Draft mode:** the reader checks `(await draftMode()).isEnabled` inside the scope and reads with
  `draft: true`. Next does not store the result, so previews never pollute the public cache.
- **Size guard:** warn when a serialized result nears 2 MB, because Vercel silently skips caching
  it.
- **Serialization:** results are plain JSON. Errors are returned as values (Next strips custom error
  properties across cache boundaries).

Backends, all sharing the same tags:

| Backend                                                    | When                                                                            | Tag precision                                                                                                        | Page (ISR) tagging                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **directive** (`cacheTag` inside the user's `"use cache"`) | Next 16 + `cacheComponents` (Payload 4; Payload 3 where the admin tolerates it) | exact, from the result                                                                                               | automatic propagation                                      |
| **vercel-runtime** (`getCache().set(key, v, { tags })`)    | need cross-deploy persistence or explicit keys; route handlers                  | exact                                                                                                                | none; page must be dynamic or tag itself via `addCacheTag` |
| **unstable_cache**                                         | Payload 3 apps that cannot enable `cacheComponents`                             | coarse: query tags + `c:` for every collection reachable at the requested depth (tags must be known before the call) | propagates (classic ISR)                                   |

### 3. Write side (Payload plugin, `payload-data-cache`)

A plain `Plugin` function, not `definePlugin` (its signature differs between v3 and v4), with a high
`order` so it sees every collection. It is framework-neutral: no top-level `next/*` import.

Hooks per collection (opt-out map, default all):

- `beforeOperation`: record `draft` / `autosave` / publish-locale args into `req.context`.
- `beforeChange` / `beforeDelete`: when the write can change public state (anything except a pure
  draft save or autosave), read the **published** snapshot (`draft: false`, `depth: 0`, one indexed
  read). Never trust `previousDoc` on drafts-enabled collections. Captured in a WeakMap keyed by
  `req`.
- `afterChange` / `afterDelete`, and global `afterChange`:
  - Diff the before and after public snapshots, per locale when status or fields are localized.
  - Emit tags per the table above.
  - Trash/restore and unpublish count as visibility changes.
  - Add everything to a **per-request change set** deduplicated in that WeakMap, so bulk
    `update({ where })` produces one batched flush.
- Skip with `context: { pdc: false }`, the same loop-breaker convention as the templates'
  `disableRevalidate`.

**Profiles:** content edits use `revalidateTag(tag, 'max')` (stale-while-revalidate, no stampede).
Unpublish, trash and delete use `{ expire: 0 }`, so taken-down content is never served again, not
even once. Both are configurable per collection.

**Transports** (pluggable; choice is automatic by default):

1. **next-inline (default):**
   - Calls `revalidateTag` inside the hook. Next flushes when the route handler or server action
     finishes, which is after Payload's commit.
   - Wraps in `after()` so streaming handlers (MCP) do not drop tags.
   - Detects a missing request scope by catching the Next invariant and falls back to (2).
2. **deferred:** for jobs, scripts, seeds and migrations.
   - Inside a transaction: enqueue a Payload job with the same `req`. The job row commits or rolls
     back with the write. It is coalesced with `concurrency.supersedes`, and its handler invalidates
     via (3).
   - Without the jobs queue: an explicit `withCacheFlush(async () => …)` scope for scripts, plus a
     warning.
3. **remote:** for split deployments (separate admin or project), or as the fallback above. Either:
   - Vercel REST `invalidate-by-tags`: chunks of 16 tags, backoff on 429, target environment,
     project ID; or
   - a signed POST to a route handler the package ships (`createRevalidateRoute()`), which calls
     `revalidateTag` in-app.

- **Server Action helper:** `invalidateNow(changeSet)` uses `updateTag` for read-your-own-writes
  when user code mutates through the Local API inside an action.

### 4. Ops and admin

- Admin "Purge cache" panel: by collection, document, global or everything. CSRF and origin checks
  follow ExtantApe's pattern. The admin component is behind the `/client` entry and stays out of the
  Next-only server path.
- `onInvalidate` callback plus debug logging (`PDC_DEBUG=1`) that prints tags per read and per
  write. A dev-only inspector lists tags per route.
- Preflight warnings at init: `cacheComponents` off on Next 16; Payload 3 with `cacheComponents`;
  Hobby without a namespace; tags over budget.
- Later: tag Payload's own REST/GraphQL GET responses with `Vercel-Cache-Tag` +
  `Vercel-CDN-Cache-Control` so headless, non-Next consumers get CDN caching with the same exact
  invalidation. Only for anonymous requests, since the CDN won't cache when `Authorization` or
  `set-cookie` is present.

### 5. Version strategy

|                      | Payload 3.x                                                 | Payload 4 beta                                          |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| Next                 | 16.x (15.x out of scope initially)                          | ≥16.4.5 (Payload's floor)                               |
| Read backend default | `unstable_cache`; directive if `cacheComponents` is enabled | directive                                               |
| Plugin definition    | plain `Plugin` fn                                           | plain `Plugin` fn (optional `RegisteredPlugins` typing) |
| Per-locale status    | only with `experimental.localizeStatus`                     | automatic; must be detected from the sanitized config   |
| Local API defaults   | pass `overrideAccess` / `depth` explicitly                  | same                                                    |
| Schema walk          | `afterInit` on the sanitized config                         | `beforeBuild` / `afterInit`                             |

Version-specific code lives in a thin `compat/` module, selected at init from `payload` version and
config shape. CI matrix: Payload 3 latest + Payload 4 beta × Postgres, Mongo, SQLite × Next 16.4 and
16.5. One real `next build && next start` run per cell, plus a Vercel preview deploy for the
platform tests.

### Package layout

```text
payload-data-cache            Payload plugin (framework-neutral), tags, schema walker, change-set
payload-data-cache/next       createReader, next-inline transport, createRevalidateRoute, invalidateNow
payload-data-cache/vercel     REST transport, runtime-cache backend
payload-data-cache/client     admin purge UI
```

One package with subpath exports (no monorepo publish overhead). The repo hosts
`apps/payload3-next16` and `apps/payload4-next16` as integration fixtures.

## Open questions to settle with spikes

Ordered by how much of the design depends on each:

1. **Does Next transform `"use cache"` in published packages?** This decides whether `cms.cached.*`
   can exist. The design does not depend on it. _Answer:_ yes when bundled (the default), but not
   when the package is in `serverExternalPackages`; there, `cacheTag()` throws. The reader detects
   this and logs a notice. `cms.cached.*` was not built: the directive stays in user code.
2. **On Vercel, does one `revalidateTag` expire `"use cache: remote"` entries, the ISR route entry
   and `getCache().set({tags})` entries together?** Vercel's function reference says no for
   `getCache`; the purge docs and blog imply yes. _Answer:_ yes, all three. So do
   `getCache().expireTag` and the REST API.
3. **Route entries with more than 128 propagated tags.** Does Next or Vercel truncate silently? This
   sets the tag budget default and whether route-level collapsing is needed. _Answer:_ ISR routes
   aren't truncated (3,000 tags worked). A single `cacheTag` call keeps at most 128 (129 in
   practice). A remote entry with more than 128 tags in total is rejected (HTTP 400) and never
   cached. Defaults: 32 document tags per read, 64 tags per read.
4. **Rate-limit accounting.** Does Next flush a request's queued tags to Vercel as one call, or one
   call per tag? A visibility change can emit 30+ tags. _Answer:_ one call per request and profile.
   No rate limit was hit at about 300 requests per second.
5. **Commit ordering.** Confirm that the Next flush runs after Payload's commit for admin REST saves
   on Postgres and Mongo. Confirm the request shape of unpublish and autosave (`?draft=true`?).
   _Answer:_ calling `revalidateTag` before the commit is safe. Next.js queues tags and applies them
   after the handler returns, after Payload's commit; a 300 ms pre-commit delay produced no stale
   pages on SQLite or Postgres. A different race was found and fixed: Next stamps ISR entries when
   they are stored, so a render in flight across a write stayed stale. The fix repeats each
   invalidation after `raceWindowMs`. Unpublish is a PATCH with `_status: 'draft'`. Draft saves and
   autosave use `?draft=true` and invalidate nothing.
6. **Next 16.5 durable `"use cache: remote"` with Skew Protection.** Does `deploymentId` still enter
   the key? _Answer:_ no. Entries survive deployments with Skew Protection on or off, and are
   re-keyed only when the cached code or its imports change.
7. **Payload 3 admin with `cacheComponents`.** Decide whether to recommend it or default v3 users to
   the `unstable_cache` backend. _Answer:_ the admin works with Cache Components on Payload 3.94.2
   and 4.0.0-beta.12, through `withPayload`. Cache Components is recommended on both; the reader
   falls back automatically when it's off.

## Milestones

1. **Spikes:** questions 1–5 on a real Vercel project. Throwaway fixtures, results recorded in
   `docs/spikes.md`.
2. **Core:** tag vocabulary, schema/result walker (relationship, upload, join, blocks, Lexical),
   change-set diffing (drafts, locales, trash), next-inline transport, directive reader. Payload 4 +
   Postgres first, then Payload 3.
3. **Coverage:** `unstable_cache` and runtime-cache backends, deferred/job transport, Vercel REST
   and webhook transports, Mongo/SQLite, preflight warnings.
4. **DX:** admin purge panel, debug inspector, docs and a migration guide from the website
   template's `revalidatePage` / `unstable_cache` pattern.
5. **Later:** REST/GraphQL CDN tagging, Next 15 support if demanded.

## References

- Next.js: [caching](https://nextjs.org/docs/app/getting-started/caching),
  [use cache](https://nextjs.org/docs/app/api-reference/directives/use-cache),
  [use cache: remote](https://nextjs.org/docs/app/api-reference/directives/use-cache-remote),
  [cacheTag](https://nextjs.org/docs/app/api-reference/functions/cacheTag),
  [revalidateTag](https://nextjs.org/docs/app/api-reference/functions/revalidateTag),
  [updateTag](https://nextjs.org/docs/app/api-reference/functions/updateTag),
  [cacheHandlers](https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheHandlers),
  [ISR with Cache Components](https://nextjs.org/docs/app/guides/incremental-static-regeneration-cache-components),
  [16.5 release](https://nextjs.org/blog/next-16-5)
- Vercel: [Runtime Cache](https://vercel.com/docs/runtime-cache),
  [purging](https://vercel.com/docs/caching/cdn-cache/purge),
  [ISR](https://vercel.com/docs/incremental-static-regeneration),
  [REST invalidate-by-tag](https://vercel.com/docs/rest-api/edge-cache/invalidate-by-tag),
  [Runtime caching blog, 2026-10-30](https://vercel.com/blog/simplifying-runtime-caching-on-vercel)
- Payload:
  [v4 migration guide](https://github.com/payloadcms/payload/blob/main/docs/migration-guide/v4.mdx),
  [plugin API](https://payloadcms.com/docs/plugins/overview),
  [drafts](https://payloadcms.com/docs/versions/drafts), issues
  [#16392](https://github.com/payloadcms/payload/issues/16392),
  [#18490](https://github.com/payloadcms/payload/issues/18490), PRs
  [#19561](https://github.com/payloadcms/payload/pull/19561),
  [#18702](https://github.com/payloadcms/payload/pull/18702)
