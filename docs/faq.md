# Limits and FAQ

## Limits

- **Reads must go through `cms`, be tagged by the opt-in
  [`read.tag`](without-the-reader.md#tag-plain-local-api-reads), or be tagged by hand** to be
  invalidated. Without one of those, `payload.find` called directly inside `"use cache"` is cached
  but never tagged, so it's only refreshed by `cacheLife` expiry.
- **Data Payload can't see**: values computed in `afterRead` hooks from other collections, external
  APIs, environment. Declare them with [`dependsOn`](invalidation.md#dependson) or custom tags.
- **Direct database writes** (`payload.db.*`, SQL, migrations that bypass the Local API) run no
  hooks and invalidate nothing. Purge afterwards.
- **Polymorphic `hasMany` and Lexical-only queries** (`where` on a field inside rich text) fall back
  to membership and field tags. Still correct, but broader.
- **Tag budget**: very large reads collapse to collection tags. See
  [tag budget](concepts.md#tag-budget).
- **Remote cache entries** hold at most 128 tags in total on Vercel.
- **Soft profile**: one visitor may see the previous version once after an edit. Use `immediate`
  where that matters.

## FAQ

**Does it cache the admin panel or Payload's `/api`?** No. The admin, `/api` and `/api/graphql`
are never cached. By default only reads through `cms`, and the pages that contain them, are cached.
REST and GraphQL are cached only on routes you mount: anonymous reads at the CDN with
[`read.http`](without-the-reader.md#cdn-caching-for-rest) and `createPublicApiRoute`, and signed-in
reads per caller with [`read.users`](signed-in-users.md#rest-and-graphql-for-signed-in-callers) and
`createApiRoute`.

**Which feature do I need?** See [Which feature do I need?](capabilities.md).

**Do I have to replace my `payload.find()` calls with `cms`?** No. Turn on
[`read.tag`](without-the-reader.md#tag-plain-local-api-reads) and keep them inside `"use cache"`,
with `overrideAccess: false` for anything access-controlled. `cms` remains the safer default for new
code: it reads as the public, handles draft mode and works without Cache Components.

**Do I still need `generateStaticParams`?** Not for correctness. Use it to prerender known pages at
build time. Pages not prerendered are rendered and cached on first request.

**What happens on deploy?** ISR and in-memory entries start fresh on each deployment.
`"use cache: remote"` and Runtime Cache entries survive until the code that produced them changes.

**Can two apps share a cache?**
Yes. Give each its own `namespace` so their tags don't collide.

**How many tags does a write send?** Typically 5–15. A publish or unpublish of a document with many
indexed fields can send 30–60. Next.js sends them in one platform call.

**What about GraphQL on the frontend?** Payload's `/api/graphql` takes POST, which CDNs don't cache.
Mount the [public route](without-the-reader.md#graphql) with `graphql: GRAPHQL_POST` and send
queries over GET to `/public-api/graphql`: they're cached at the CDN and purged by tag like REST
reads, for collections and globals with `read.http`. For server-rendered pages, the reader or plain
Local API reads with [`read.tag`](without-the-reader.md#tag-plain-local-api-reads) are simpler.

**Is it safe to cache with `access: 'override'`?** Only if everything those reads can return is
meant to be public. With `'public'` (the default), the cache can never contain more than an
anonymous visitor may read.

**Does it work with Payload's `select` and `populate`?**
Yes. Tags follow the shape of what the read returned.

**Does it work without Next.js?** The plugin works with any transport, e.g. a webhook to another
framework or a custom store. The reader's `"use cache"` integration is Next.js-specific; with a
`store` it works anywhere.
