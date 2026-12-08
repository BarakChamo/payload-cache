# Reader

[[packages/payload-cache/src/next/reader.ts#createCache]] returns `cms`, a typed subset of the Local
API (`find`, `findOne`, `findByID`, `findGlobal`, `count`) that caches and tags every read.

User guide: [[docs/reading.md]]. Reads are marked with
[[packages/payload-cache/src/next/reader-support.ts#READER_CONTEXT]] so the plugin's own read hooks
skip them and nothing is tagged twice.

## Backend selection

Every read probes where it runs and picks one path; the logic is in
[[packages/payload-cache/src/next/reader-run.ts#createRun]].

[[packages/payload-cache/src/next/reader-support.ts#probe]] calls `cacheTag` with the `all` tag and
classifies the outcome from the thrown message: inside a cache scope, outside one, Cache Components
disabled, or `next/cache` unavailable. Then:

1. Inside `"use cache"` (any variant): read, compute exact tags, attach them with `cacheTag`.
2. Else, with a `store` (key-value backend such as
   [[packages/payload-cache/src/vercel/runtime-cache.ts#vercelRuntimeStore]]): read through the
   store, keyed by a hash of the operation and arguments.
3. Else, when Cache Components is off (or `backend: 'unstable_cache'`): wrap in `unstable_cache`
   with [[packages/payload-cache/src/core/pre-read-tags.ts#preReadTags|collection-level tags]], so
   classic ISR apps work with the same code.
4. Else read uncached and warn once that the call ran outside a cache scope.

Classifying by error message is deliberate (see [[docs/spikes.md]]): it is how the reader tells
"plain read outside a scope" from "Cache Components misconfigured, tags would be lost", for example
when the package is listed in `serverExternalPackages`.

## Public-only by default

Cached entries are shared by all visitors, so the reader reads as an anonymous visitor and never
caches drafts.

Reads use `overrideAccess: false` with no user unless `access: 'override'` is set. When Next.js
draft mode is on, reads fetch drafts with access overridden and attach no tags; Next.js bypasses
caches in draft mode, so these results are never shared.
