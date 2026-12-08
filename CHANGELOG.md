# Changelog

All notable changes to `payload-cache`. Versions follow [semver](https://semver.org): before 1.0,
a minor version adds features or changes behavior, and a patch version only fixes bugs.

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
