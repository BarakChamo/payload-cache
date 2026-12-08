# Opt-in read caching

For apps that keep calling `payload.find()` directly, the plugin can tag or cache those reads
itself; all three modes are off until enabled globally or per collection via `read`.

Coordinated by [[packages/payload-cache/src/plugin/reads.ts#ReadCaching]]; options resolved by
[[packages/payload-cache/src/core/options.ts#resolveReadOptions]]. User guide:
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
via [[packages/payload-cache/src/core/read-tags.ts#coarseTags]].

## Experimental Local API caching

`read.localApi`: Local API reads made while rendering a page, without any cache directive, are
wrapped in `unstable_cache` with collection-level tags.

[[packages/payload-cache/src/plugin/local-api.ts#LocalApiCache]] patches the Payload instance's read
methods once at `onInit`. Reads that depend on who asks or run inside another operation (with `req`,
in Server Actions, route handlers or admin renders) bypass the cache. Inside a cache scope the read
is tagged instead of wrapped.
