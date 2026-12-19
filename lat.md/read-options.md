# Opt-in read caching

For apps that keep calling `payload.find()` directly, the plugin can tag or cache those reads
itself; every mode is off until enabled globally or per collection via `read`.

Coordinated by [[packages/payload-cache/src/plugin/reads.ts#ReadCaching]]; options resolved by
[[packages/payload-cache/src/core/read-options.ts#resolveReadOptions]]. User guide:
[[docs/without-the-reader.md]]. The reader (`cms`) remains the recommended default because it reads
as the public and handles draft mode itself.

## Tagging plain Local API reads

`read.tag`: Local API reads inside `"use cache"` get the same exact tags the reader would compute,
via collection read hooks.

Implemented by [[packages/payload-cache/src/plugin/read-tagging.ts#ReadTagging]]. Because plain
reads may run with access overridden, the plugin warns once when a cached read used
`overrideAccess: true` on a collection an anonymous visitor can only partly read
([[packages/payload-cache/src/plugin/read-support.ts#anonymousCanRead]]). Reads outside a cache
scope are left untouched.

## CDN caching for REST and GraphQL

`read.http`: [[packages/payload-cache/src/next/public-api.ts#createPublicApiRoute]] mounts a
separate anonymous route that serves REST and GraphQL-over-GET reads with CDN cache headers and
tags; Payload's own `/api` is never cached.

The route strips credentials
([[packages/payload-cache/src/next/public-api-request.ts#anonymousRequest]]), refuses drafts,
mutations and over-limit queries before running them
([[packages/payload-cache/src/next/public-api-request.ts#checkRestQuery]],
[[packages/payload-cache/src/next/public-api-request.ts#checkGraphqlQuery]]), and marks a response
uncacheable if it touched any collection without `read.http`. Response tags above the cap collapse
via [[packages/payload-cache/src/core/coarse-tags.ts#coarseTags]].

Globals are tagged before the read as well as after it
([[packages/payload-cache/src/plugin/reads.ts#ReadCaching#globalBeforeOperation]]): Payload answers
an empty global without running `afterRead` when access is a query no row matches, and that
answer must expire on the first publish.

Browsers get `max-age=0, must-revalidate` unless `read.http.clientMaxAge` allows reuse; no purge
reaches a client, so it is capped by the CDN `maxAge` and merged by minimum across a response's
reads ([[packages/payload-cache/src/next/public-api-response.ts#clientCacheControl]]).

The routes' `lifetime` option bounds one answer by a clock (a release time): it lowers the CDN and
client `max-age` and the ETag entry's lifetime and turns both `stale-while-revalidate`s off. The ETag entry
never outlives the `http.maxAge` the CDN was given.

## Signed-in reads and conditional requests

`read.users`: [[packages/payload-cache/src/next/public-api.ts#createApiRoute]] answers anonymous and signed-in callers with their own access, privately, with ETags; signed-in answers are cacheable for `read.users` entities.

The route verifies the caller with Payload's auth on every request, forwards their credentials
([[packages/payload-cache/src/next/public-api-request.ts#callerRequest]]) and runs the handler in an
HTTP scope that allows users
([[packages/payload-cache/src/plugin/read-support.ts#uncachedReason]]). Payload's lookup of the
caller during auth is not recorded as a read; the route tags the caller's document itself, and each
signed-in read adds its [[write-side#Signed-in reads|signed-in tags]]. Answers are
`Cache-Control: private, no-cache` with `Vary: Cookie, Authorization` and never carry CDN headers:
CDNs leave cookies out of the cache key, so one URL cannot be both CDN-cached and personal, which is
why `createPublicApiRoute` stays the anonymous CDN route.

Both routes give every cacheable answer an ETag of its body and list its tags in
[[packages/payload-cache/src/next/public-api-response.ts#CACHE_TAGS_HEADER]]. With a `store`,
[[packages/payload-cache/src/next/public-api-conditional.ts#conditional]] keeps the ETag under the
request key (path, sorted query, caller) tagged with the answer's tags, and
[[packages/payload-cache/src/next/public-api-conditional.ts#fromStore]] answers a matching
`If-None-Match` with a 304 before running the query. ETags compare weakly because Vercel weakens
them, and a 304 repeats `Cache-Control`, `Vary` and the tags header. Vercel removes `If-None-Match`
before a function runs and answers 304 itself from the function's 200, so
[[packages/payload-cache/src/next/public-api-conditional.ts#validatorOf]] also reads
[[packages/payload-cache/src/next/public-api-conditional.ts#IF_NONE_MATCH_HEADER]], which the remote
client sends with the same value.

A store whose transport is not configured is not used ([[transports#Store expiry check]]).

A 304 says in `X-Payload-Cache` whether it came from the store or after running the query.

[[packages/payload-cache/src/remote/index.ts#createRemoteClient]] is the consumer side: it keeps
bodies per URL and token, revalidates with `If-None-Match`, and tags the surrounding cache scope
with the CMS's tags so a push expires exactly the right pages. Next.js gives a scope no way to
count its tags, so the client cannot add up several reads: each read may be given its share
(`maxTags`), a read above it is tagged per collection instead of being cut off, and
`tags: 'coarse'` does that always. `graphql()` sends a query over GET through the same path. User guides:
[[docs/signed-in-users.md]], [[docs/separate-frontend.md]].

The client warns once per path and reason (`onWarn`) when an answer has no cache tags, quoting the
CMS's `X-Payload-Cache`: inside `"use cache"` such an entry is expired only by its lifetime. Errors
carry the CMS's error message.

Tokens are not verified by the client (the CMS does that on every request, so a kept body is never
returned to a revoked token): [[packages/payload-cache/src/remote/token.ts#tokenSecondsLeft]] reads
the unverified `exp` claim only to throw for expired tokens and to bound a kept body's ttl. The
frontend's own cache entries keyed by a token are not checked, so a token revoked before it expires
keeps them until their `cacheLife` ends; the guide says to keep it short.

## Experimental Local API caching

`read.localApi`: Local API reads made while rendering a page, without any cache directive, are
wrapped in `unstable_cache` with collection-level tags.

[[packages/payload-cache/src/plugin/local-api.ts#LocalApiCache]] patches the Payload instance's read
methods once at `onInit`. Reads that depend on who asks or run inside another operation (with `req`,
in Server Actions, route handlers or admin renders) bypass the cache. Inside a cache scope the read
is tagged instead of wrapped.
