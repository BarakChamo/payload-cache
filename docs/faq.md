# Limits and FAQ

## Limits

- **Reads must go through `cms`** (or be tagged by hand) to be invalidated. `payload.find` called directly inside `"use cache"` is cached but never tagged, so it's only refreshed by `cacheLife` expiry.
- **Data Payload can't see**: values computed in `afterRead` hooks from other collections, external APIs, environment. Declare them with [`dependsOn`](invalidation.md#dependson) or custom tags.
- **Direct database writes** (`payload.db.*`, SQL, migrations that bypass the Local API) run no hooks and invalidate nothing. Purge afterwards.
- **Polymorphic `hasMany` and Lexical-only queries** (`where` on a field inside rich text) fall back to membership and field tags. Still correct, but broader.
- **Tag budget**: very large reads collapse to collection tags. See [tag budget](concepts.md#tag-budget).
- **Remote cache entries** hold at most 128 tags in total on Vercel.
- **Soft profile**: one visitor may see the previous version once after an edit. Use `immediate` where that matters.

## FAQ

**Does it cache the admin panel or authenticated API requests?**
No. Only reads through `cms`, and the pages that contain them, are cached. Admin, REST and GraphQL are untouched.

**Do I still need `generateStaticParams`?**
Not for correctness. Use it to prerender known pages at build time. Pages not prerendered are rendered and cached on first request.

**What happens on deploy?**
ISR and in-memory entries start fresh on each deployment. `"use cache: remote"` and Runtime Cache entries survive until the code that produced them changes.

**Can two apps share a cache?**
Yes. Give each its own `namespace` so their tags don't collide.

**How many tags does a write send?**
Typically 5–15. A publish or unpublish of a document with many indexed fields can send 30–60. Next.js sends them in one platform call.

**What about GraphQL on the frontend?**
Cached GraphQL queries over HTTP aren't tagged. Use the reader (Local API) for server-rendered pages. Client-side GraphQL isn't cached by Next.js anyway.

**Is it safe to cache with `access: 'override'`?**
Only if everything those reads can return is meant to be public. With `'public'` (the default), the cache can never contain more than an anonymous visitor may read.

**Does it work with Payload's `select` and `populate`?**
Yes. Tags follow the shape of what the read returned.

**Does it work without Next.js?**
The plugin works with any transport, e.g. a webhook to another framework or a custom store. The reader's `"use cache"` integration is Next.js-specific; with a `store` it works anywhere.
