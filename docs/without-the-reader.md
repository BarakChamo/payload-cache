# Caching without `cms`

`cms` (the reader from `createCache`) is the safest way to read: it reads as the public, handles
draft mode and works with or without Cache Components. But an existing project already calls the
Local API in hundreds of places, and some data is fetched over REST. These options cache those reads
too, invalidated by the same writes. **All of them are off by default.**

| Option                                                              | Caches                                                             | Needs                                    |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------- |
| [`read.tag`](#tag-plain-local-api-reads)                            | `payload.find()` & co. inside `"use cache"`                        | Cache Components                         |
| [`read.http`](#cdn-caching-for-rest)                                | anonymous REST reads, and GraphQL queries over GET, at the CDN     | a route you mount, a CDN with cache tags |
| [`read.localApi`](#local-api-caching-experimental) **experimental** | `payload.find()` & co. while a page renders, without `"use cache"` | nothing else                             |
| [`read.users`](signed-in-users.md)                                  | signed-in reads, per caller or per user                            | `createApiRoute` or `cms.as(user)`       |

## Turning them on

Set an option for every collection and global with the plugin's `read`, and override it per
collection or global with their own `read`. Each key resolves separately: an entity's value wins
when it's set.

```ts
payloadCache({
	// Every collection and global:
	read: { tag: true },

	// Or per collection and global:
	collections: {
		posts: { read: { tag: true, http: true } },
		authors: { read: { tag: true } },
		users: { read: { tag: false } },
	},
	globals: {
		header: { read: { http: { maxAge: 3600 } } },
	},
})
```

Collections the plugin doesn't track (`collections: { slug: false }`, Payload's internal
collections) are never cached by these options.

## Tag plain Local API reads

With `read: { tag: true }`, the plugin tags `find`, `findByID`, `count`, `findDistinct` and
`findGlobal` whenever they run inside a `"use cache"` scope, with the same tags `cms` would attach.
Existing code works as is:

```tsx
import config from '@payload-config'
import { cacheLife } from 'next/cache'
import { getPayload } from 'payload'

async function getPost(slug: string) {
	'use cache'
	cacheLife('max')
	const payload = await getPayload({ config })
	const { docs } = await payload.find({
		collection: 'posts',
		depth: 1,
		overrideAccess: false, // read as a visitor: see below
		where: { slug: { equals: slug } },
	})
	return docs[0] ?? null
}
```

Edit the post and this entry is invalidated as precisely as the `cms` version. So are pages that
only populated it, lists it could join or leave, and queries on the fields you changed. Reads
outside a cache scope are untouched, and reads through `cms` are left to `cms`.

**What it doesn't do.** Tagging decides when an entry is invalidated, not what goes into it:

- **Access control.** On Payload 3 the Local API skips access control by default
  (`overrideAccess: true`; Payload 4 defaults to `false`). Inside `"use cache"` the result is shared
  with every visitor, so pass `overrideAccess: false` for anything with read access rules. `cms`
  does this for you. The plugin warns once per collection or global when a cached read skipped
  access rules that don't let an anonymous visitor read everything; collections anyone may read
  (`access.read` returns `true` without a user) stay quiet.
- **Drafts and users.** A read with `draft: true` or a logged-in `user` is cached for everyone, too.
  The plugin warns once per collection in that case. Read drafts in Next.js draft mode, which skips
  the cache.
- **Classic ISR.** Without Cache Components there's no `cacheTag`, so nothing is tagged. Use `cms`,
  or try `read.localApi`.
- **Reads outside `"use cache"`.** They aren't cached, so their page renders on every request. In
  development the plugin logs this once per route and collection; with `debug` on, also in
  production. See [Caching your pages](caching-pages.md).

Tagging a read costs one tag computation, the same work `cms` does. Reads outside a cache scope pay
one lookup of the current Next.js work context.

## CDN caching for REST

With `read: { http: true }`, Payload's REST API can be cached by a CDN and purged by tag. Mount the
public route next to your pages:

```ts
// app/(frontend)/public-api/[...slug]/route.ts
import config from '@payload-config'
import { createPublicApiRoute } from 'payload-cache/next'

export const GET = createPublicApiRoute({ config })
```

`/public-api/posts?where[slug][equals]=hello` answers like `/api/posts?…` would for a visitor who
isn't logged in, with these headers:

| Header             | On Vercel                                                                | Elsewhere                           |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------- |
| CDN cache lifetime | `Vercel-CDN-Cache-Control: max-age=86400, stale-while-revalidate=604800` | `CDN-Cache-Control`                 |
| Cache tags         | `Vercel-Cache-Tag: pc:all,pc:d:posts:42,…`                               | `Cache-Tag` (Cloudflare and others) |
| Browser            | `Cache-Control: public, max-age=0, must-revalidate`                      | same                                |

Writes invalidate the same tags as everywhere else. On Vercel, `revalidateTag` (the default
transport) and the Vercel REST transport purge tagged CDN responses as well as pages.

Why a separate route and not `/api` itself:

- **CDNs leave cookies out of the cache key.** Payload's admin panel calls the same `/api` URLs with
  a session cookie; a cached public response would be served to editors.
- **Only reads.** `GET` only; only a collection's list, `count` and documents by ID, and globals.
  Auth, versions and custom endpoints answer 404.
- **Only what you opt in.** Collections and globals without `read.http` answer 404.
- **Always anonymous.** `Authorization` and `Cookie` are removed before Payload sees the request.
  Responses with drafts, errors or more than 128 tags get `Cache-Control: private, no-store` and no
  CDN headers. Populated relationships are tagged like any other read, so editing an author purges
  the post responses that embed it.

Options, under `http`: `maxAge`, `staleWhileRevalidate`, `clientMaxAge`,
`clientStaleWhileRevalidate` and `headers: { cacheControl, tags }`. `clientMaxAge` (default 0) lets
browsers and apps reuse an answer for that many seconds; no purge reaches them, so it is how stale a
client may be after a write. If several reads in one response have different settings, the shortest
lifetimes win.

### What the route accepts

Every distinct URL is its own CDN entry, so a made-up query string (`?nocache=123`) would go
straight to your database. The route only accepts what a page needs:

| Route option | Default                                                                                                                                  | Effect                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `params`     | `PUBLIC_API_PARAMS`: `depth`, `fallback-locale`, `joins`, `limit`, `locale`, `page`, `pagination`, `populate`, `select`, `sort`, `where` | Any other query parameter answers 400. `draft` and `trash` aren't in the list.  |
| `maxDepth`   | `2`                                                                                                                                      | A larger `depth` answers 400.                                                   |
| `maxLimit`   | `100`                                                                                                                                    | A larger `limit`, `limit=0` or `pagination=false` (every document) answers 400. |

```ts
export const GET = createPublicApiRoute({ config, maxDepth: 3, maxLimit: 50 })
```

Varying values of allowed parameters (`where[slug][equals]=…`) still reach the database on a CDN
miss, like any page would. Put rate limiting in front of the route if that matters for your site (on
Vercel: a Firewall rate-limit rule on `/public-api`).

### Why a response wasn't cached

Every response carries `X-Payload-Cache`:

- `cacheable`: the CDN may cache it, tagged per document.
- `not-modified; store` and `not-modified; revalidated`: a 304. The first came from the `store`
  without running the query; the second ran the query and found the same body.
- `cacheable; collapsed to collection tags`: the response read more than 128 tags' worth of
  documents, so it's tagged per collection instead. Any write to those collections purges it. Lower
  `depth` or `limit` for precise purges.
- `skipped; <reason>`: not cached, with the reason. For example `status 404`,
  `draft read of collection posts`, `collection categories has no read.http` (also on the 404 of a
  collection the route doesn't serve), or `the GraphQL response has errors`.

In development the plugin also logs, once, every reason a 200 response wasn't cached precisely.

### GraphQL

Pass Payload's GraphQL handler to serve queries over GET at `/public-api/graphql`:

```ts
// app/(frontend)/public-api/[...slug]/route.ts
import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createPublicApiRoute } from 'payload-cache/next'

export const GET = createPublicApiRoute({ config, graphql: GRAPHQL_POST })
```

Then `GET /public-api/graphql?query={Posts{docs{title author{name}}}}` (URL-encoded, with optional
`variables` as JSON and `operationName`) answers like Payload's `/api/graphql` would for an
anonymous visitor, and is cached and purged like a REST read.

- **Queries only.** Mutations over GET are refused (GraphQL over HTTP forbids them), and so are
  other query parameters.
- **Every read must opt in.** A response is cached only when every collection and global it read has
  `read.http`; otherwise it's `skipped; collection … has no read.http`.
- **Errors aren't cached.** GraphQL answers errors with status 200; those responses get `no-store`.
- **Complexity** is Payload's to limit: set `graphQL.maxComplexity` in your Payload config.

Your existing `/api/graphql` (POST) is unchanged and never cached.

**Fewer tags with `select: true`.** Payload reads whole documents for a GraphQL query, joins
included, unless the query passes `select: true` (`Posts(select: true) { docs { title } }`). The
tags follow what Payload read, so without it an answer is also tagged for fields and joins the
query never asked for.

### Content that changes on a clock

A release time or a promotion window changes what visitors see without any write, so nothing
purges the old answer. Tell the route how long an answer is good for:

```ts
export const GET = createPublicApiRoute({
	config,
	graphql: GRAPHQL_POST,
	// Seconds until the next release among the documents in this answer, or undefined.
	lifetime: ({ body }) => secondsUntilNextRelease(JSON.parse(body)),
})
```

The CDN `max-age` and the `store` entry then end at that moment, and `stale-while-revalidate` is
off for that answer. A fixed limit needs no function: set `read: { http: { maxAge: 60 } }` on the
collection. A frontend that caches the answer in its own `"use cache"` scope still has to give
that scope a `cacheLife` no longer than this.

## Local API caching (experimental)

`read: { localApi: true }` caches Local API reads made while a page renders, even outside
`"use cache"`. It's for projects that can't add cache directives yet, such as classic ISR pages that
call `payload.find()` directly.

The plugin wraps `payload.find`, `findByID`, `count` and `findGlobal`. A read is cached with
`unstable_cache` and collection-level tags only when all of these hold:

- the collection or global has `localApi` on;
- the call has no `req`, `user`, `draft: true` or `showHiddenFields: true`;
- Next.js is rendering a page or layout that isn't under the admin route.

With Cache Components on, such a page still prerenders: Next.js treats the `unstable_cache` reads as
cached data. The website example's `/plain-render` page shows this.

Everything else reads fresh data, every time: server actions and route handlers (writes happen
there), hooks that pass `req` (as Payload recommends), scripts, jobs and the admin panel. Inside
`"use cache"`, reads are tagged precisely instead, so `localApi` implies `tag`. Results come back
through `unstable_cache`, so they're JSON (dates as strings, which is what Payload returns anyway).

| Option                | Default               | Description                                                                                                                                 |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `localApi.revalidate` | `read.maxAge` (1 day) | Time-based expiry in seconds, never above `read.maxAge`. `false` means tags only, but `read.maxAge` still applies unless it is `false` too. |

Access control works as with `read.tag`: pass `overrideAccess: false` for content with read access
rules, and the plugin warns when a cached read skipped them.

Why experimental: it changes what `payload.find()` returns on the instance, so anything that reads
during a render without passing `req` gets cached data, possibly served stale once after an edit
(the soft profile). It relies on Next.js internals to know whether it runs in a render, an action or
a cache scope. If a Next.js release moves them, nothing is cached and reads go to the database. Tags
are coarser than `cms`'s: any edit to a collection refreshes every cached read of it.
