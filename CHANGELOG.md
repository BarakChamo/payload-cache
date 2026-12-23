# Changelog

All notable changes to `payload-cache`. Versions follow [semver](https://semver.org): before 1.0,
a minor version adds features or changes behavior, and a patch version only fixes bugs.

## 0.8.1

Fixes the version map added in 0.8.0. If you don't use `versionMap` or `createCheckRoute`, this
release changes nothing for you.

### Fixed

- **`createCheckRoute` no longer becomes public when its secret is missing.** With `tagPrefix` set,
  a `secret` that was undefined, empty or shorter than 32 characters (an unset environment variable)
  turned signature checks off, and anyone could read the tracked tags and versions. The route now
  answers 500, like `createRevalidateRoute`. It is public only when the `secret` option is left out,
  so remove `secret: undefined` if you pass it on purpose.
- **Clients no longer keep stale data after a version store loses its versions.** Counters restarted
  from 1 after a restart or an expiry (one day after a tag's last write on Vercel), so a client that
  held version 5 was told version 1 was fresh. Versions are now the time of the write in
  milliseconds, and any difference counts as stale. Existing clients refetch each tag once after its
  next write. **Read versions as 64-bit integers or doubles: they no longer fit in 32 bits.**
- **Writes delivered by the fallback, or by its queued job, raise versions.** Edits from scripts,
  seeds and other places outside a request updated the pages but were never reported to clients.
- **`GET` on the check route lists every live tag on Vercel.** The Runtime Cache entry that lists
  the tags expired a day after the last _new_ tag, even while its tags were still in use.
- **A `POST` body of `null` or with a `tags` list answers 400.** `null` threw, and a list was
  accepted as empty.

### Changed

- Docs: which transport to use when Payload and the frontend are
  [two services of one Vercel project](docs/vercel.md#several-services-in-one-project). The default
  one works.
- Tested against Payload 4.0.0-beta.15 (was beta.12). No code change was needed.

## 0.8.0

Published to npm by hand, without provenance. 0.7.0 and 0.7.1 were tagged but never published, so
their changes first shipped here.

### Added

- **Version map** (tagged as 0.7.0). `payloadCache({ versionMap: { collections, globals, store } })`
  tracks a version per document, collection and global tag. Mobile apps and SPAs send the versions
  they hold to `createCheckRoute` and learn which of their cached data is stale. Off by default.
  Stores: `memoryVersionStore()` and `vercelRuntimeVersionStore()`. See
  [Version map](docs/configuration.md#version-map).
- **Public check route** ([#30](https://github.com/BarakChamo/payload-cache/pull/30)). Leave
  `secret` out and set `tagPrefix` for clients that can't hold a secret. `cache: { maxAge }` lets
  the CDN serve `GET` answers.

### Fixed

- Version map fixes tagged as 0.7.1 ([#29](https://github.com/BarakChamo/payload-cache/pull/29)): a
  tag the server no longer knows is reported as stale, the Vercel store reads and writes tags in
  parallel, and `maxTags` (default 256) caps the tags one request may check.

## 0.6.1

### Fixed

- **`vercelEdgeCacheTransport()` no longer logs an error on every write off Vercel**
  ([#27](https://github.com/BarakChamo/payload-cache/issues/27)). Outside a Vercel Function, with
  the `VERCEL` env variable unset (local development, CI, tests), it now does nothing and says so
  at debug level. On Vercel it still reports a missing purge API. The new `outsideRequest: 'ignore'
  | 'report'` option overrides either default.
- **The reader passes `context` to Payload**
  ([#26](https://github.com/BarakChamo/payload-cache/issues/26)). `find`, `findOne`, `findByID`
  and `findGlobal` accept `context`, which reaches other plugins' hooks as `req.context` (for
  example `{ skipKV: true }` for payload-kv). The reader's own marker still wins, and reads with
  different context are cached apart.

## 0.6.0

Two additions for apps whose clients read `createPublicApiRoute` through Vercel's CDN.

### Added

- **`vercelEdgeCacheTransport()`** in `payload-cache/vercel`
  ([#23](https://github.com/BarakChamo/payload-cache/issues/23)). Purges the CDN and ISR through
  the running Vercel Function's purge API (what `invalidateByTag` and `dangerouslyDeleteByTag` from
  `@vercel/functions` call): soft tags are marked stale, hard and immediate ones deleted. No token,
  no REST rate limit, no package needed. Outside a Vercel Function it reports itself unavailable,
  so the fallback runs, instead of resolving without purging.
- **`read.http.clientMaxAge` and `clientStaleWhileRevalidate`**
  ([#24](https://github.com/BarakChamo/payload-cache/issues/24)). The browser `Cache-Control` of
  `createPublicApiRoute` answers was always `public, max-age=0, must-revalidate`; these let
  browsers and app HTTP caches reuse an answer briefly, saving a round-trip per screen on slow
  networks. No purge reaches a client, so the value is how stale a client may be after a write.
  Capped by `maxAge` and `read.maxAge`, the smallest across a response's reads wins, and a route
  `lifetime` lowers it. Defaults keep the old header.

### Upgrading

- Nothing to change. The `/payload-cache/status` endpoint lists the two new options per
  collection.

## 0.5.0

Fixes found while running the plugin in a two-service app (a Payload CMS and a separate Next.js
frontend on Payload 4 beta), plus the options that app had to build around. Three of the fixes
close ways a cached answer could miss a write.

### Upgrading

- **`X-Payload-Cache` on a 304 changed** from `not-modified` to `not-modified; store` or
  `not-modified; revalidated`. Match on the `not-modified` prefix if you read it.
- **Responses carry different tags** (fewer, and scope tags for joined and referenced
  collections). Nothing to do unless you assert on exact tag lists. Entries cached by 0.4.0 keep
  their old tags until they are next refreshed.
- **A startup warning may appear** naming collections or globals added to the config after
  `payloadCache()` ran. Their writes never expired anything; move the plugin that adds them before
  `payloadCache()`, or stop tracking them.
- No option was removed or renamed.

### Fixed

- **A global that nobody may read yet is tagged.** Payload answers an empty global without running
  its read hooks when access is a query no row matches (a drafts-enabled global never published).
  The answer had no tags (`skipped; no tagged read`), so a frontend cached it without tags and the
  first publish did not expire it. Globals are now tagged before the read.
- **Collapsing to collection tags no longer loses dependencies.** A read or response above its
  tag cap kept only the collections that had documents in the result. It now keeps every
  collection its tags name: joins that returned no rows, bare references and `where` or `sort`
  paths across relationships, plus global, custom and `dependsOn` tags. Before, creating the first
  joined document (the first season of a series) did not expire a collapsed response.
- **Every collection a read depends on carries its scope tag**, so a manual purge of a collection
  and a write whose snapshot could not be read expire reads that hold it only through a join or a
  reference.
- **The ETag `store` entry of the API routes lives no longer than the answer's
  `read.http.maxAge`.** It used `read.maxAge` (a day), so a collection with
  `http: { maxAge: 60 }` kept answering 304 from the store for a day.
- **The remote client no longer cuts tags off above 128.** It warned once and dropped the rest,
  so writes behind the dropped tags did not expire the entry. It now tags per collection instead.
- **The admin panel calls its endpoints under the Next.js `basePath`.**
- **`payload-llm-instructions` is not tracked by default.** Payload 4 adds this internal collection
  after plugins run, so it was listed as tracked without having the plugin's hooks.

### Changed

- A 304 says where it came from: `X-Payload-Cache` is `not-modified; store` (the query did not
  run) or `not-modified; revalidated` (it ran and the body was the same).
- Reads carry fewer tags, with the same or wider invalidation:
  - documents, references and joins of untracked collections (`collections: { staff: false }`)
    get none, since no write sends them (an audit field pointing at an untracked users collection
    no longer adds a tag to every response);
  - next to a collection tag, the document, value, field and membership tags of that collection
    are dropped;
  - when per-owner join tags would push a read over its cap, the largest joins use the joined
    collection's membership and field tags, and the documents keep their exact tags.
- The plugin warns at startup when a tracked collection or global was added to the config after it
  ran (by a plugin that runs later) and so has no write hooks.

### Added

- **`trackByDefault: false`**: track only the collections and globals listed in the options, so a
  collection another plugin adds is left alone until you list it.
- **`lifetime` on `createPublicApiRoute` and `createApiRoute`**: how long one answer may be kept,
  for content that changes on a clock without a write, such as a release time
  ([docs](docs/without-the-reader.md#content-that-changes-on-a-clock)). It lowers the CDN
  `max-age` and the store entry's lifetime and turns `stale-while-revalidate` off for that answer.
- **Remote client, several reads in one cache scope**
  ([docs](docs/separate-frontend.md#many-reads-in-one-cache-scope)): `tags: 'coarse'` tags a read
  with one pair of tags per collection, and `maxTags` gives a read its share of the scope's 128
  tags and falls back to coarse tags above it. Both work per client and per call. `coarseTags` is
  exported for your own tagging.
- **`cms.graphql(query, variables)`** on the remote client: a GraphQL query over GET, cached and
  tagged like `get`. Returns `data`, throws on `errors`, and removes comments and extra whitespace
  from the query to keep the URL short.
- **`nextTransport({ outsideRequest: 'ignore' })`**: treat a write outside a request (seeds,
  migrations) as sent, for an app with no cached pages of its own that combines it with another
  transport.

### Docs

- GraphQL: pass `select: true` so Payload reads, and the answer is tagged for, only what the query
  asks for.
- Which transport a CMS without cached pages should use; `memoryTransport()` instead of mocking
  `next/cache` in tests; the note on the partial GraphQL caching experiment
  ([spikes](docs/spikes.md)).

## 0.4.0

### Changed

- **What the plugin reads into a cache goes at most a day without a refresh** (`read.maxAge`,
  default `86400` seconds; `false` turns it off), so a missed purge can't leave content stale for
  longer.
  - `"use cache"` scopes that read through `cms` or `read.tag` are lowered to it when they would be
    kept longer (`cacheLife('max')` revalidated after 30 days; now after one). Shorter lifetimes
    are never raised.
  - Only the scope that reads is capped. A component or function that wraps it in its own
    `"use cache"` and sets a longer `cacheLife` keeps that lifetime (Next.js gives a scope no handle
    on its parent, and a parent's explicit `cacheLife` wins), so give wrappers `cacheLife('days')`
    or less. The website example now does.
  - The `unstable_cache` backend (`createCache` without Cache Components, `read.localApi`)
    revalidates after a day by default instead of never.
  - `read.http`'s CDN `max-age` and store entries (`CacheStore.set` now receives `ttl`) never
    exceed it.
- Cacheable `createPublicApiRoute` responses carry an `ETag` (a request whose `If-None-Match`
  matches gets a 304) and list their tags in `X-Payload-Cache-Tags`. It still strips credentials and
  serves only `read.http` collections and globals.
- `vercelRuntimeCacheTransport` expires its tags again after `raceWindowMs` (default 2 s), like the
  other transports, so an entry stored from old content during a write is expired too.
- `vercelRuntimeCacheTransport({ namespace })` with a namespace other than the default is named
  `vercel-runtime-cache:<namespace>`, so a store on another namespace is detected.

### Added

- **Caching for signed-in users** ([docs](docs/signed-in-users.md)), off by default:
  - `read.users`: signed-in reads of a collection or global may be cached. Their entries carry a
    signed-in tag that every write expires, because a signed-in user may see drafts and
    documents an anonymous visitor can't. With `read.users` on anywhere, every tracked write
    sends that one extra tag.
  - `createApiRoute` (from `payload-cache/next`): Payload's REST API and GraphQL queries over GET
    for anonymous and signed-in callers, each with their own access. Answers are private (never
    CDN-cached) and carry an ETag. With a `store` (`vercelRuntimeStore()`), a repeat request whose
    `If-None-Match` still matches answers 304 without querying the database. Vercel removes
    `If-None-Match` before a function runs, so the route also reads `X-Payload-If-None-Match`,
    which `payload-cache/remote` sends.
  - `CacheStore.expiredBy` names the transport that expires a store (`vercelRuntimeStore` sets
    it). When the plugin's transport lacks it, `createApiRoute`, `createPublicApiRoute` and
    `createCache` warn once, in production too, and leave the store unused instead of serving
    stale 304s and reads; the routes add `store unused: no transport expires it` to
    `X-Payload-Cache`.
  - `cms.as({ collection, id })`: the reader, reading as a signed-in user, for
    `"use cache: remote"` functions keyed by the user's id. It throws when `read.users` is off
    everywhere, because its entries would never be expired.
- **`payload-cache/remote`** ([docs](docs/separate-frontend.md)): `createRemoteClient` for a
  separate Next.js app. It reads `createApiRoute` with conditional requests, keeps bodies (in
  Runtime Cache on Vercel), and tags its cache scopes with the CMS's tags so a push from the CMS
  expires exactly the right pages. It doesn't depend on Payload. It warns once per path and
  reason (`onWarn`, `console.warn` by default) when an answer has no cache tags, quoting the CMS's
  `X-Payload-Cache`, or more tags than `cacheTag` keeps. It throws for an expired token (by its
  `exp` claim), keeps a body no longer than its token lives, and includes the CMS's error message
  in errors.
- The example app has `/cms-api` (`createApiRoute`) and `/account`, a signed-in page split into
  a shared cached part and per-user drafts read with `cms.as`.
- New examples of a streaming service: `examples/streaming` (one app) and `examples/streaming-cms`
  with `examples/streaming-web` (a separate frontend). Shows are cached for everyone; each viewer's
  watched episodes render per request.
- Docs: [Which feature do I need?](docs/capabilities.md), a map from common situations to features,
  and a [guide for coding agents](docs/agents.md), which ships in the package at
  `node_modules/payload-cache/docs/agents.md`. The repository has an `llms.txt` index of the docs.

### Fixed

- `webhookTransport` no longer throws when `url` or `secret` is missing, which broke tools that
  load the Payload config without its environment. The plugin logs an error at startup, and each
  push fails with it so the fallback runs.
- A 404 from `createPublicApiRoute` or `createApiRoute` says why in `X-Payload-Cache`, for
  example `skipped; collection watched has no read.http or read.users`.
- On SQLite, `webhookTransport` and `vercelTransport` sent a write's tags 30 seconds late when the
  write populated a relationship: Payload leaves a value on the request that was mistaken for an
  open transaction.
- `payload` is now an optional peer dependency, so an app that uses only `payload-cache/remote`
  or the revalidate route doesn't get Payload installed.

## 0.3.1

### Fixed

- A write whose before/after snapshot cannot be read now expires every read it could affect.
  Previously equality reads that did not contain the document (`where: { slug: { equals } }`) and
  reads of a localized global in a non-default locale were missed and could stay stale.
- A bulk operation that throws before reaching its documents (access denied, invalid query) no
  longer defers every later write on the same request object, and an autosave that throws no
  longer hides a later edit to that collection on the same request.
- After-commit transports (`webhookTransport`, `vercelTransport`) log a warning when they stop
  waiting for the database commit (after 30 s) instead of invalidating before it silently.

## 0.3.0

### Changed

- Stricter public types, replacing `any`. Runtime behavior is unchanged.
  - `cms.payload()` returns `Promise<Payload>`.
  - `createCache({ payload })` accepts a Payload instance or a function that returns one.
  - `createPublicApiRoute({ config })` takes the sanitized config or a promise of it.
  - `getTags()` takes the sanitized config or `{ config }`.
  - `purgeCache()` takes `Payload` and an optional `PayloadRequest`.
  - Custom transports: `TransportContext.payload` is `unknown` (narrow it before use) and
    `TransportContext.req` is `PayloadRequest | undefined`.
  - `admin.access` receives `{ req: PayloadRequest }`.
  - `extraTags` callbacks receive `{ doc, previousDoc }` as `JsonObject | undefined`.
- `createRevalidateRoute` answers a signed body that isn't an object with 400 instead of throwing.

### Development

- The repository is a bun workspace with oxlint (type-aware), oxfmt, rumdl, knip, typechecks of the
  e2e runner, the examples and Payload 4, and a pre-commit hook. CI runs all of them.
- The examples depend on the workspace package; the end-to-end suite still installs the packed
  tarball.

## 0.2.0

Everything here is opt-in: with no new options set, the plugin behaves like 0.1.0 apart from the
fixes.

### Added

- **Caching for reads that don't go through `cms`**, off by default, set plugin-wide or per
  collection and global with `read` ([docs](docs/without-the-reader.md)):
  - `read.tag`: plain `payload.find()`, `findByID`, `count`, `findDistinct` and `findGlobal`
    inside `"use cache"` get the same precise tags as `cms`.
  - `read.http`: `createPublicApiRoute` (from `payload-cache/next`) serves anonymous REST reads
    with CDN cache headers and tags, so a CDN caches them and writes purge them.
  - `read.localApi` (experimental): Local API reads made while a page renders are cached with
    `unstable_cache` and collection-level tags, without any cache directive.
- **GraphQL over GET** on the public route: pass `graphql: GRAPHQL_POST`. Queries are cached and
  purged like REST reads; mutations are refused.
- **Public route limits**: unknown query parameters, `depth` above `maxDepth` (2) and `limit`
  above `maxLimit` (100) answer 400, so made-up URLs can't bypass the CDN.
- **`X-Payload-Cache` header** on every public route response: `cacheable`, or `skipped` with
  the reason. In development the reason is also logged once.
- **Access control warning**: a cached plain Local API read that skipped access rules hiding
  something from anonymous visitors is reported once per collection.
- **Uncached page notice**: with `read.tag`, a read outside `"use cache"` during a page render is
  reported once per route and collection in development.
- `/api/payload-cache/status` lists the read modes of each collection and global.
- `collections` and `globals` options are type-checked against your generated Payload types;
  `GlobalCacheOptions` type.
- A startup warning when `read.tagBudget` is above its effective maximum (48).
- Docs: [Caching your pages](docs/caching-pages.md),
  [Caching without `cms`](docs/without-the-reader.md).

### Fixed

These affect `cms` without Cache Components (the `unstable_cache` backend) in 0.1.0:

- A collection reached through a join field at the last populated level wasn't tagged, so
  unpublishing a post could leave pages listing it stale.
- Permanently deleting a trashed document didn't invalidate reads that populated it.
- A read with more than 64 tags was truncated (possibly dropping tags it needed); it now
  collapses to collection tags.

### Changed

- A public route response with more than 128 tags is cached with collection tags instead of
  not at all.

## 0.1.0

First release.
