# Testing and debugging

## Debug logging

```bash
PAYLOAD_CACHE_DEBUG=1 next dev
```

or `payloadCache({ debug: true })`. Every write logs its change kind, changed paths, and soft and
hard tags:

```text
[payload-cache] update collection posts:42 { soft: ['pc:d:posts:42', 'pc:f:posts:title', …], hard: [], paths: ['title'] }
```

Every read logs its mode and tags:

```text
[payload-cache] read find(posts) [scope] 5 tags { tags: ['pc:all', 'pc:p:posts', 'pc:v:posts:slug=hello', 'pc:d:posts:42', 'pc:d:authors:7'], notes: [] }
```

`notes` explains decisions such as a collapsed tag budget.

Modes:

| Mode                       | Meaning                                                         |
| -------------------------- | --------------------------------------------------------------- |
| `scope`                    | inside `"use cache"`: tags attached                             |
| `unstable_cache`           | Cache Components off: wrapped in `unstable_cache`               |
| `store-hit` / `store-miss` | key-value store layer                                           |
| `uncached`                 | called outside any cache scope: a plain read (also warned once) |
| `draft`                    | draft mode: drafts read, nothing cached                         |

## Route headers and the status endpoint

- Every answer of `createPublicApiRoute` and `createApiRoute` says in `X-Payload-Cache` whether it
  may be cached: `cacheable`, `cacheable; per caller`, `not-modified; store` or
  `not-modified; revalidated` (a 304, without or after running the query), or `skipped; <reason>`.
  A cacheable answer with more tags than the CDN accepts adds `; collapsed to collection tags`, and
  `; store unused: no transport expires it` means the store's transport is missing. See
  [Why a response wasn't cached](without-the-reader.md#why-a-response-wasnt-cached).
- `GET /api/payload-cache/status`, as an admin user, lists the tracked collections and globals, the
  transport, the prefix, namespace and `localeTags` setting, and each one's read modes.

## Common problems

**Edits don't show up.**

1. Is the read inside `"use cache"`? Look for `uncached` in debug logs or the one-time warning.
2. Is `payload-cache` in `serverExternalPackages`? Remove it. The reader logs a notice when
   `cacheTag` is unavailable.
3. Did the write happen outside a request? Look for `fallback` warnings and configure a
   [fallback](transports.md#fallbacks).
4. With the soft profile, the first request after an edit may still be stale. Refresh again.
5. Does the page depend on data not read through `cms`? Use
   [custom tags or `dependsOn`](invalidation.md).

**Pages show records that no longer exist after reseeding or restoring the database.** Cache entries
outlive the database they came from. Writes invalidate entries, but replacing the database doesn't
go through Payload, so nothing invalidates them. With MongoDB every seed creates new IDs, so a
cached author can point at posts that are gone, and the page shows an empty list. After a reseed,
restore or migration done outside Payload, run `purgeCache(payload, { all: true })` from a request.
Or delete `.next/cache` locally, or use `vercel cache invalidate --tag pc:all` on Vercel.

**Too much gets invalidated.** Look at the read's tags. A `pc:c:<collection>` tag means the read
exceeded the tag budget. Lower `limit`, `depth` or `select`, or raise `tagBudget`. A `pc:m:` tag
means the query isn't a plain equality, so any visibility change in that collection refreshes it.

**`Failed to set … 400` in Vercel logs.** A `"use cache: remote"` entry has more than 128 tags; see
[limits](vercel.md#limits-that-matter).

## Testing your app

`payload-cache/testing` lets you assert invalidation in your own integration tests without Next.js:

```ts
import { payloadCache } from 'payload-cache'
import { memoryTransport, waitForInvalidations } from 'payload-cache/testing'

const transport = memoryTransport()
const config = buildConfig({ /* ... */ plugins: [payloadCache({ transport })] })

test('renaming an author refreshes their posts', async () => {
	await payload.update({ collection: 'authors', id: author.id, data: { name: 'New' } })
	await waitForInvalidations() // after-commit transports run in the background
	expect(transport.all.has(`pc:d:authors:${author.id}`)).toBe(true)
})
```

Use `memoryTransport()` in tests instead of mocking `next/cache`: `nextTransport()` imports
`next/cache.js`, which `vi.mock('next/cache')` does not replace.

`memoryTransport()` records `batches` and the `soft`, `hard` and `all` tag sets; `clear()` resets
them. To check that a particular cached read would be refreshed, compute its tags with
`computeReadTags` (from `payload-cache`) and test them with
`isInvalidatedBy(readTags, transport.all)`.

## Running this repository's tests

`bun run check:dependencies` audits production dependencies and ignores two advisories in the
MongoDB driver (GHSA-qmhq-mh7j-xr7c, GHSA-77w5-j825-v4qm). Only the examples and tests install
that driver, through `@payloadcms/db-mongodb`; the published package does not depend on it.

From the repository root, after `bun install`:

```bash
bun run check:tests:unit
PC_DB=sqlite bun run check:tests:integration
PC_DB=postgres PC_POSTGRES_URL=postgres://… bun run check:tests:integration
PC_DB=mongo PC_MONGO_URL=mongodb://…?replicaSet=rs0 bun run check:tests:integration
bun run check:tests:e2e         # see e2e/README.md

# one suite, from packages/payload-cache
PC_ORACLE_ITERATIONS=500 PC_ORACLE_SEED=42 PC_DB=sqlite bunx vitest run test/integration/oracle.test.ts

# the same integration suite against Payload 4, from compat/payload4
bun install && bunx vitest run
```

MongoDB needs a replica set, which transactions require.

What the suites cover:

- **Unit** (`test/unit`): tag building, schema indexing, read and write tags, option resolution,
  transports, the reader's backends, the remote client, and the version map with its stores and
  `createCheckRoute`.
- **Invalidation oracle** (`test/integration/oracle.test.ts`): seeds a content graph, runs ~150
  reads through six read paths, then applies random writes and checks every read whose result
  changed was invalidated. The six paths are `cms` in `"use cache"`, `cms` on `unstable_cache`,
  `cms` with a key-value store, plain Local API with `read.tag`, plain Local API with
  `read.localApi`, and REST through `createPublicApiRoute`. It also checks that every path returns
  the same data as a fresh read. It runs twice: with defaults, and with a custom `prefix`, a
  `namespace` and `localeTags: false`.
- **Scenarios** (`test/integration/scenarios.test.ts`): request context flags, collection options,
  purging, transports and fallbacks.
- **Read caching** (`test/integration/read-caching.test.ts`): the opt-in `read` options. Defaults
  off, per-collection and plugin-wide settings, the public route's guards, the Local API mode's
  bypasses, the uncached-page notice, a disabled plugin, and all modes combined.
- **Signed-in users** (`test/integration/signed-in.test.ts`): `createApiRoute` answering each
  caller with their own access, privately, with ETags and 304s from a tagged store; writes expiring
  signed-in answers; `cms.as(user)` reading with that user's access.
- **End to end** ([`e2e/`](../e2e/README.md)): both blog examples under `next build && next start`,
  every page (`cms` and plain Local API) through edits, publish, unpublish, trash, restore, delete,
  global edits, preview and Server Actions, plus the public REST route, a page with no cache
  directive (`read.localApi` under Cache Components) and a concurrency race hammer. Both examples
  were also run on Vercel, where the public route is checked at the CDN.
