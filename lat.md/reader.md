# Reader

[[packages/payload-cache/src/next/reader.ts#createCache]] returns `cms`, a typed subset of the Local
API (`find`, `findOne`, `findByID`, `findGlobal`, `count`) that caches and tags every read.

User guide: [[docs/reading.md]]. Reads are marked with
[[packages/payload-cache/src/next/reader-support.ts#READER_CONTEXT]] so the plugin's own read hooks
skip them and nothing is tagged twice. A caller's `context` (for other plugins' hooks, such as
payload-kv's `skipKV`) is merged under that marker, which always wins, and is part of the cache key
because the arguments are.

## Backend selection

Every read probes where it runs and picks one path; the logic is in
[[packages/payload-cache/src/next/reader-run.ts#createRun]].

[[packages/payload-cache/src/next/reader-support.ts#probe]] calls `cacheTag` with the `all` tag and
classifies the outcome from the thrown message: inside a cache scope, outside one, Cache Components
disabled, or `next/cache` unavailable. Then:

1. Inside `"use cache"` (any variant): read, compute exact tags, attach them with `cacheTag`.
2. Else, with a `store` (key-value backend such as
   [[packages/payload-cache/src/vercel/runtime-cache.ts#vercelRuntimeStore]]): read through the
   store, keyed by a hash of the operation and arguments. A store that no configured transport
   expires is skipped, with a warning ([[transports#Store expiry check]]).
3. Else, when Cache Components is off (or `backend: 'unstable_cache'`): wrap in `unstable_cache`
   with [[packages/payload-cache/src/core/pre-read-tags.ts#preReadTags|collection-level tags]], so
   classic ISR apps work with the same code.
4. Else read uncached and warn once that the call ran outside a cache scope.

Classifying by error message is deliberate (see [[docs/spikes.md]]): it is how the reader tells
"plain read outside a scope" from "Cache Components misconfigured, tags would be lost", for example
when the package is listed in `serverExternalPackages`.

## Reading as a user

`cms.as({ collection, id })` returns the same reader reading as a signed-in user, for `"use cache: remote"` functions that take the user's id as an argument so it is part of the key.

Each read loads the user fresh by id at the collection's auth depth
([[packages/payload-cache/src/next/reader-support.ts#loadUser]]; a missing user reads as an
anonymous visitor; a collection without auth throws, and so does a plugin with `read.users` off
everywhere, because writes would then never send the signed-in tag) and runs with `overrideAccess: false` and that
user. Its tags add the user document's tag and the
[[packages/payload-cache/src/core/read-tags.ts#signedInTags|signed-in tags]] of every collection
it touched; store and `unstable_cache` keys add the user, so no two users share an entry. See
[[write-side#Signed-in reads]].

## Lifetime cap

`read.maxAge` (default one day) bounds how long a scope that reads through the plugin goes without a refresh, so a missed purge cannot leave it stale for longer.

Inside a cache scope the reader (and `read.tag`) call
[[packages/payload-cache/src/plugin/next-env.ts#capScopeLifetime]] after tagging: it reads the
scope's current `revalidate` from Next.js's work-unit store and calls `cacheLife({ revalidate })`
only when that value is above the cap. `cacheLife` keeps the lowest of its calls but an explicit
value overrides the lower ones nested scopes propagate, so calling it unconditionally would lengthen
short-lived scopes.

Only the reading scope is capped. Next.js creates each `"use cache"` store without a reference to
the enclosing one and propagates a nested entry's lifetime into the parent's non-explicit
`revalidate`, which the parent's own explicit `cacheLife` overrides. A wrapper component with
`cacheLife('max')` therefore stays at 30 days; the docs tell users to give wrappers `'days'` or less,
the website example does, and the e2e run fails if any prerendered page of it revalidates later
than a day.

The work-unit fields are private. When a cache scope exposes no numeric `revalidate`,
[[packages/payload-cache/src/plugin/next-env.ts#scopeRevalidate]] answers null and the cap
logs a one-time warning instead of failing silently; a unit test runs the real `cacheLife` against
the installed Next.js to catch a rename. `unstable_cache` revalidation and store TTLs are capped with
[[packages/payload-cache/src/core/read-options.ts#capLifetime]], and `read.http`'s CDN `max-age` by
[[packages/payload-cache/src/core/read-options.ts#resolveReadOptions]].

## Public-only by default

Cached entries are shared by all visitors, so the reader reads as an anonymous visitor and never
caches drafts.

Reads use `overrideAccess: false` with no user unless `access: 'override'` is set. When Next.js
draft mode is on, reads fetch drafts with access overridden and attach no tags; Next.js bypasses
caches in draft mode, so these results are never shared.
