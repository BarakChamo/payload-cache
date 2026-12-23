# Reading data

The recommended way to read is one object, created once per app. To cache existing `payload.find()`
calls or REST reads without it, see [Caching without `cms`](without-the-reader.md).

```ts
// src/lib/cms.ts
import config from '@payload-config'
import { createCache } from 'payload-cache/next'

export const cms = createCache({ config })
```

## Methods

| Method                 | Same as                                           | Returns                                                 |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| `cms.find(args)`       | `payload.find`                                    | paginated docs                                          |
| `cms.findOne(args)`    | `payload.find` with `limit: 1, pagination: false` | the first match or `null`                               |
| `cms.findByID(args)`   | `payload.findByID`                                | the document or `null` (not found or not readable)      |
| `cms.findGlobal(args)` | `payload.findGlobal`                              | the global                                              |
| `cms.count(args)`      | `payload.count`                                   | `{ totalDocs }`                                         |
| `cms.tag(...tags)`     | `cacheTag`                                        | attaches your own tags to the current cache scope       |
| `cms.tags()`           | —                                                 | tag builders matching the plugin's prefix and namespace |
| `cms.payload()`        | `getPayload({ config })`                          | the Payload instance                                    |
| `cms.as(user)`         | —                                                 | the same reader, reading as that signed-in user         |

Arguments are the Local API's: `depth`, `locale`, `fallbackLocale`, `select`, `populate`, `joins`,
`where`, `sort`, `limit`, `page`, `pagination`, `trash` and, except on `count`, `context`. `context`
reaches other plugins' hooks as `req.context` (`{ skipKV: true }` for payload-kv) and is part of the
cache key. The reader's own marker in it always wins. `user`, `draft` and `req` are left out on
purpose: the reader decides those so that shared cache entries never hold private data. Types come
from your generated `payload-types.ts`.

`cms.as({ collection, id })` needs `read.users` and belongs in a cached function that takes the id
as an argument. See [Cache per-user data](signed-in-users.md#cache-per-user-data).

`findOne` tags only the document it returns, plus the query tags. That's tighter than `find` with
`limit: 1`.

## Inside `"use cache"` (Cache Components)

Call the reader inside any `"use cache"` function, component or page. It attaches the tags to that
scope, and Next.js carries them up to every enclosing cache entry, including the prerendered route.

```tsx
import { cacheLife } from 'next/cache'

import { cms } from '@/lib/cms'

export async function LatestPosts() {
	'use cache'
	cacheLife('days')
	const { docs } = await cms.find({
		collection: 'posts',
		depth: 1,
		limit: 10,
		sort: '-publishedAt',
	})
	return (
		<ul>
			{docs.map((p) => (
				<li key={p.id}>{p.title}</li>
			))}
		</ul>
	)
}
```

Notes:

- **`cacheLife` is a safety net.** Invalidation is driven by writes, so long lifetimes are fine and
  give the best hit rates. Short lifetimes only add re-renders. In a scope that reads, anything
  above `read.maxAge` (a day) is lowered to it. A scope that only wraps one keeps its own
  `cacheLife`, so use `'days'` or less there.
- **Arguments are part of the cache key.** Pass plain values (slug, locale, page), not objects with
  functions.
- **Several reads in one scope** are fine. Their tags add up.
- **Partial Prerendering** comes with Cache Components. Static shells and cached components are
  prerendered with their tags. Dynamic holes (cookies, headers, `searchParams`) render per request.
  A cached component inside a dynamic page is still cached and invalidated precisely.

### `"use cache: remote"`

On Vercel, plain `"use cache"` entries live in the function instance's memory and in the prerendered
route (ISR). `"use cache: remote"` stores the entry in the regional Runtime Cache, shared by all
instances, and keeps it across deployments when the function's code didn't change. Use it for:

- expensive reads used by many dynamic pages, e.g. a navigation tree or the latest posts on a
  personalized page;
- data read from Route Handlers or dynamic routes, where there is no prerendered route to cache.

Mind the limit: a remote entry with more than **128 tags in total** (all reads inside it plus nested
scopes) is rejected by Vercel and never cached. You only see an info-level `Failed to set … 400`
log. Keep the reads in one remote scope few and small, or lower `tagBudget` for that reader:

```ts
export const remoteCms = createCache({ config, tagBudget: 16 })
```

### `"use cache: private"`

Private caches are per user and per request. The reader still reads as an anonymous visitor, which
is fine for public data inside a personalized component. For user-specific data, call the Local API
directly with the user; it doesn't belong in a shared cache.

## Access

```ts
createCache({ config, access: 'public' }) // default: overrideAccess: false, no user
createCache({ config, access: 'override' }) // bypass access control
```

`'public'` means a cached read can only ever contain what an anonymous visitor may read. Your
collection `read` access is what decides that, and it's also what the write side uses to decide
visibility. If your access rules deny anonymous reads but the frontend shows the data anyway (common
in Payload 3 projects, where the Local API overrode access by default), use `'override'`, or pass
`overrideAccess: true` on individual calls.

## Draft mode

When Next.js draft mode is on, reads use `draft: true` and `overrideAccess: true`, attach no tags
and skip any store. Next.js doesn't cache in draft mode. See
[Drafts, preview and localization](drafts-and-localization.md). Turn this off with
`draftMode: false`.

## Without Cache Components

When `cacheComponents` is off, `cacheTag` isn't available. The reader detects this, logs a notice
once, and wraps each read in `unstable_cache` instead:

- the cache key is the method and its arguments;
- tags are computed _before_ the read, so they're coarser: the document tag for `findByID`, query
  tags plus the collection tag for `find`, and collection tags for every collection reachable at the
  requested `depth`;
- invalidation is still automatic and correct, but edits to related collections refresh more
  entries.

This works with ISR (`export const revalidate`, `generateStaticParams`) on the pages that use it,
because `unstable_cache` tags propagate to the route. Set a time-based fallback with
`createCache({ config, revalidate: 3600 })`.

Choose the backend explicitly with `backend`:

| `backend`          | Behaviour                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `'auto'` (default) | exact tags inside `"use cache"`; `unstable_cache` when Cache Components are off; a plain read (with a one-time warning) when called outside any cache scope with Cache Components on |
| `'unstable_cache'` | always `unstable_cache`                                                                                                                                                              |
| `'none'`           | never cache; tags are still attached inside `"use cache"`                                                                                                                            |

## Key-value stores (Runtime Cache)

`store` adds a second, explicit cache layer with exact tags. It's useful in Route Handlers and other
code without `"use cache"`, or when entries must survive deployments without `"use cache: remote"`:

```ts
import { createCache } from 'payload-cache/next'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache' // needs @vercel/functions

export const cms = createCache({ config, store: vercelRuntimeStore({ ttl: 86_400 }) })
```

```ts
// payload.config.ts: writes must expire the store's entries
import { combineTransports, nextTransport, payloadCache } from 'payload-cache'
import { vercelRuntimeCacheTransport } from 'payload-cache/vercel/runtime-cache'

payloadCache({ transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport()) })
```

- A hit returns the stored result without touching Payload. Inside `"use cache"` it re-attaches the
  stored tags.
- The store needs `vercelRuntimeCacheTransport()`, with the same namespace, in the plugin's
  transport. Without it the reader warns once (in production too) and doesn't use the store, so
  reads stay correct, only slower. See [Stores](configuration.md#stores).
- Off Vercel, `getCache()` falls back to an in-memory cache per process.
- Store errors never fail a read; they're logged as warnings.
- Keys are SHA-256 hashes of the operation and its arguments.

Implement `CacheStore` (`name`, `get(key)`, `set(key, value, { tags, ttl })`, and optionally
`expiredBy`) to use another store such as Redis. Your transport must then expire the same tags in
that store.

## Data the reader doesn't read

Tag your own cached functions with the builders, so plugin invalidation covers them too:

```ts
async function getMenu() {
	'use cache'
	const tags = await cms.tags()
	await cms.tag(tags.global('header'), tags.collection('pages'))
	const payload = await cms.payload()
	return payload.db.find(/* ... */)
}
```

From a non-cms context, use `getTags(payload)` from `payload-cache` with `cacheTag` from
`next/cache`. For data that depends on something Payload can't see, use
[custom tags](invalidation.md#custom-tags) or [`dependsOn`](invalidation.md#dependson).

## Debugging reads

Set `PAYLOAD_CACHE_DEBUG=1` or `debug: true` to log every read with its mode (`scope`,
`unstable_cache`, `store-hit`, `store-miss`, `uncached`, `draft`) and tags. See
[Testing and debugging](testing-and-debugging.md).
