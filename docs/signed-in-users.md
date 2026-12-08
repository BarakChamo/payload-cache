# Signed-in users

Most pages of a large app look personal, but most of what they show is the same for everyone: the
article, the product, the navigation. Only a small part depends on who is signed in. Cache the
shared part once for everyone and keep the personal part small. Where the personal part is worth
caching, cache it per user.

| What                                         | How                                                             | Cached                         |
| -------------------------------------------- | --------------------------------------------------------------- | ------------------------------ |
| Shared content on a signed-in page           | [`"use cache"` + `<Suspense>`](#split-the-page)                 | once, for everyone, at the CDN |
| Per-user data (drafts, orders, entitlements) | [`cms.as(user)` in `"use cache: remote"`](#cache-per-user-data) | per user, shared by servers    |
| REST and GraphQL for signed-in callers       | [`createApiRoute`](#rest-and-graphql-for-signed-in-callers)     | per caller: ETags and 304s     |
| Anything else personal                       | render per request                                              | not cached                     |

The admin panel and Payload's own `/api` are never cached.

## Turn on `read.users`

`createApiRoute` caches signed-in answers only for collections and globals with `read.users`. Turn
it on for the collections `cms.as` reads too. Writes send the signed-in tag that `cms.as` entries
depend on only when `read.users` is on somewhere, so with it off everywhere `cms.as` throws.

```ts
payloadCache({
	collections: {
		posts: { read: { users: true } },
		orders: { read: { users: true } },
	},
})
```

A signed-in user may see what an anonymous visitor can't: drafts, documents their access rules
allow. The plugin works out what changed from the public state of each document, so it can't tell
whether such state changed. Instead, signed-in entries carry a **signed-in tag** for every
collection and global they read (populated ones included), and every write to that collection or
global expires it. As soon as `read.users` is on anywhere, every tracked write sends that one extra
tag.

Each signed-in entry also carries the user document's tag, so a change to the user (a new role, a
removed permission) expires everything cached for them.

So signed-in entries refresh on more writes than anonymous ones: precisely for public changes,
per collection for everything else. That is the price of correctness. Anonymous entries are not
affected.

## Split the page

The shell and the shared part are prerendered and cached for everyone. The part that reads the
session renders per request inside `<Suspense>`:

```tsx
// app/account/page.tsx
async function LatestPosts() {
	'use cache'
	cacheLife('max')
	return <List posts={await cms.find({ collection: 'posts', limit: 10 })} />
}

async function Greeting() {
	const { user } = await payload.auth({ headers: await headers() })
	return user ? <p>Welcome back, {user.name}</p> : <SignIn />
}

export default function AccountPage() {
	return (
		<>
			<LatestPosts />
			<Suspense fallback={null}>
				<Greeting />
			</Suspense>
		</>
	)
}
```

On Vercel this was measured with three visitors (two signed in, one anonymous). All three got the
same cached copy of the shared part from the CDN and their own greeting. After an edit, the first
request showed it. See [Pages with personal parts](caching-pages.md#pages-with-personal-parts).

### Personal marks inside a cached list

When the personal part sits inside the shared part (a "watched" mark on each episode of a cached
list), pass it in as a prop. A `"use cache"` component passes JSX props through without rendering
them or adding them to its cache key, so the list stays one shared entry:

```tsx
async function EpisodeList({ slug, marks }: { slug: string; marks: Record<string, ReactNode> }) {
	'use cache'
	cacheLife('days')
	const episodes = await getEpisodes(slug)
	return episodes.map((e) => (
		<li key={e.id}>
			{e.title} {marks[e.id]}
		</li>
	))
}

// In the page, per request: one <Suspense><WatchedMark episode={id} /></Suspense> per episode.
```

Keep the per-viewer collection out of the plugin (`collections: { watched: false }`), so marking an
episode expires nothing. [`examples/streaming`](../examples/streaming) is the full version, and
[`examples/streaming-web`](../examples/streaming-web) does the same from a separate frontend.

## Cache per-user data

For data that depends on the user, is read often and changes rarely, use `cms.as(user)` inside a
`"use cache: remote"` function that takes the user's id as an argument:

```tsx
async function myDrafts(userId: number | string) {
	'use cache: remote'
	cacheLife('max')
	return cms.as({ collection: 'users', id: userId }).find({
		collection: 'posts',
		where: { _status: { equals: 'draft' } },
	})
}

async function MyDrafts() {
	const { user } = await payload.auth({ headers: await headers() })
	if (!user) return null
	return <List posts={await myDrafts(user.id)} />
}
```

- **The id is part of the cache key**, because it's an argument: one entry per user.
- **Reads run with the user's access.** `cms.as` loads the user by id on every read, at the
  collection's auth depth, and reads with `overrideAccess: false`. If the user no longer exists,
  the read runs as an anonymous visitor.
- **Take the id from a verified session** (`payload.auth`), never from a raw cookie value.
- **`"use cache: remote"`** keeps one entry per user that every server shares (Runtime Cache on
  Vercel). Plain `"use cache"` works too, but each server keeps its own entries.

On Vercel, purging one user's tag refreshed only that user, and a write to the collection refreshed
everyone's entries. Twelve parallel requests for one user shared one entry.

`"use cache: private"` is not a substitute: it caches in the browser's memory only, so it saves
nothing on the server.

## REST and GraphQL for signed-in callers

`createApiRoute` mirrors Payload's REST API (and GraphQL queries over GET) for anonymous and
signed-in callers alike, each with their own access:

```ts
// app/(frontend)/cms-api/[...slug]/route.ts
import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createApiRoute } from 'payload-cache/next'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'

export const GET = createApiRoute({ config, graphql: GRAPHQL_POST, store: vercelRuntimeStore() })
```

```ts
// payload.config.ts: writes must also expire the store's entries
payloadCache({
	transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport()),
})
```

- **Who asks** comes from the request's own session (cookie or `Authorization`), verified with
  Payload's auth on every request.
- **Answers are private.** `Cache-Control: private, no-cache` and `Vary: Cookie, Authorization`:
  no CDN or shared cache keeps them.
- **Every cacheable answer has an ETag.** The store remembers it per URL and caller, tagged with
  the answer's cache tags. A repeat request whose `If-None-Match` still matches gets a 304 without
  querying the database. Writes expire the entries like any other cached read.
- **Without a store**, a matching request still runs, and still answers 304 without a body.
- **On Vercel, send `X-Payload-If-None-Match` too.** Vercel removes `If-None-Match` before the
  function runs and answers 304 itself by comparing ETags, so the query still runs. The route
  reads the same value from `X-Payload-If-None-Match`, which Vercel passes on.
  [`payload-cache/remote`](separate-frontend.md) sends both; a browser sends only the standard
  header, and saves the download but not the query.
- **The store must be expired by the transport.** `vercelRuntimeStore()` needs
  `vercelRuntimeCacheTransport()` (same namespace) in the plugin's transport. Without it, the
  route warns once (in production too) and doesn't use the store, so answers stay correct, only
  slower. `createCache({ store })` does the same.
- **`X-Payload-Cache-Tags`** lists the answer's tags, for a separate app that reads through
  [`payload-cache/remote`](separate-frontend.md).
- **What it serves:** collections and globals with `read.users` or `read.http`. Signed-in answers
  are cacheable for `read.users` ones, anonymous answers for both. Limits and refusals are those of
  [`createPublicApiRoute`](without-the-reader.md#what-the-route-accepts), and `draft=true` is
  refused.

For anonymous traffic at CDN scale, keep `createPublicApiRoute`: its answers are cached at the edge,
and it ignores credentials. CDNs leave cookies out of the cache key, so one URL can't be both
CDN-cached and personal.

A 304 is about three times cheaper than a full answer, for visitors and signed-in callers alike
(measured locally).

## Checklist

- `read.users` on every collection and global signed-in callers read through the cache.
- `cms.as(user)` inside a cached function that takes the user's id as an argument, with the id
  from a verified session.
- With a `store` (on `createApiRoute` or `createCache`), the matching transport:
  `vercelRuntimeStore()` needs `vercelRuntimeCacheTransport()` with the same namespace.

## Troubleshooting

- **A signed-in answer says `X-Payload-Cache: skipped; collection posts has no read.users`.**
  Turn on `read.users` for it. Every answer from the route says in `X-Payload-Cache` whether it
  may be cached and why not; check it with `curl -i -H 'Authorization: JWT <token>' <url>`.
- **The route answers 404.** `X-Payload-Cache` says why, for example
  `skipped; collection watched has no read.http or read.users`.
- **`store 'vercel-runtime-cache' is expired only by the 'vercel-runtime-cache' transport`** in
  the logs: add the transport, as above. Until then the store is not used, and answers from the
  route say `store unused: no transport expires it`.
- **Every user sees the same data.** A read with a user inside `"use cache"` without the user in
  the arguments; see below.

## What not to do

- **Cache by role** (one copy for every user whose access returns the same result). A field-level
  access rule or an `afterRead` hook that personalizes a document would leak it to the others.
- **Cache whole pages per user.** Each user's hit rate is low, and the entries pile up. Split the
  page instead.
- **Read with a user inside plain `"use cache"` without the user in the key**, e.g.
  `payload.find({ user })` in a function that takes no user argument. The result would be cached
  for every visitor. With `read.tag`, the plugin warns about it once per collection.

## Limits

- Signed-in entries refresh on every write to the collections they read. A collection written to
  constantly gains little from caching signed-in reads.
- An access rule that depends on more than the user (the time, a header, a tenant cookie) isn't part
  of the key. Don't turn on `read.users` for such collections.
- Every scope that reads through the plugin is refreshed at least once a day
  ([`read.maxAge`](configuration.md)), so a missed purge can't leave it stale for longer. A
  `"use cache"` component that wraps such a scope keeps its own `cacheLife`; use `'days'` or less
  there.
