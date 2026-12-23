# payload-cache: guide for coding agents

This guide is for AI coding agents working in a project that uses `payload-cache`. It is
self-contained: rules for choosing a feature, the import paths, minimal correct code, what to wire,
the mistakes to avoid and how to check the result. It ships in the npm package at
`node_modules/payload-cache/docs/agents.md`, matching the installed version. The full docs are at
<https://github.com/BarakChamo/payload-cache/tree/main/docs>.

payload-cache tags every cached Payload CMS read with what it returned and queried, and invalidates
exactly the tags a write changed, on Next.js 16. It has two halves:

- the **plugin**, `payloadCache()` in `payload.config.ts`, which watches writes and sends tags
  through a **transport**;
- the **readers**, which tag reads: `cms` (from `createCache`), opt-in tagging of plain Local API
  calls, two API routes, and a client for a separate frontend.

Requirements: `payload` 3.80+ or 4 beta, `next` 16, `react` 19, Node.js 20.9+.

## Choose a feature

Work through these rules in order. Several can apply to one app.

1. **Always:** add `payloadCache()` to the Payload config of the app that runs Payload.
2. **Payload runs inside the Next.js app** (the `create-payload-app` layout):
   - Cache Components on (`cacheComponents: true`): read through `cms` inside `"use cache"`.
   - Cache Components off: read through `cms` with no directive; ISR pages keep
     `export const revalidate`. Tags are per collection.
   - The project already calls `payload.find()` in many places and you shouldn't rewrite them: turn
     on `read: { tag: true }` and put those calls inside `"use cache"` with
     `overrideAccess: false`. Without Cache Components, `read: { localApi: true }` (experimental).
3. **Anonymous REST or GraphQL clients** need CDN caching: `read: { http: true }` +
   `createPublicApiRoute`.
4. **A page shows signed-in content:**
   - Split it: the shared part in `"use cache"`, the personal part in `<Suspense>`, read per
     request.
   - Personal data that is read often and changes rarely: `read: { users: true }` +
     `cms.as({ collection, id })` in `"use cache: remote"` with the id as an argument.
   - Small personal data that changes on every click (likes, watched marks): don't cache it. Read
     it per request and keep that collection out of the plugin (`collections: { slug: false }`).
5. **Signed-in REST or GraphQL clients:** `read: { users: true }` + `createApiRoute`.
6. **The frontend is a separate app** that reads Payload over HTTP: `createApiRoute` in the CMS,
   `createRemoteClient` in the frontend, and either a webhook push (`webhookTransport` +
   `createRevalidateRoute`) or a short `cacheLife`.
7. **Writes happen outside a request** (seeds, migrations, scripts, jobs, scheduled publishing):
   set `fallback` to `vercelTransport()`, `webhookTransport()` or `'job'`.
8. **On Vercel, using `vercelRuntimeStore()`** anywhere in the CMS app: add
   `vercelRuntimeCacheTransport()` with the same namespace to the plugin's transport.
9. **Mobile/SPA clients need to know what's stale** without re-fetching everything:
   `versionMap: { collections: ['posts'], store: memoryVersionStore() }` +
   `createCheckRoute({ store, tagPrefix: 'pc:' })` for clients that can't hold a secret, or
   `createCheckRoute({ secret, store })` for server callers. See
   [Version map](configuration.md#version-map).

Never cache: the admin panel, Payload's own `/api`, drafts. Never build caching by role or whole
pages per user; payload-cache doesn't support them.

## Entry points

| Import                               | Exports you will use                                                                                                                            | Needs Payload installed              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `payload-cache`                      | `payloadCache`, `purgeCache`, `getTags`, `nextTransport`, `webhookTransport`, `combineTransports`, `waitForInvalidations`, `memoryVersionStore` | Yes                                  |
| `payload-cache/next`                 | `createCache`, `createPublicApiRoute`, `createApiRoute`, `createRevalidateRoute`, `createCheckRoute`, `nextTransport`                           | For `createCache` and the API routes |
| `payload-cache/remote`               | `createRemoteClient`, `coarseTags`                                                                                                              | No                                   |
| `payload-cache/vercel`               | `vercelTransport`, `vercelEdgeCacheTransport`                                                                                                   | No                                   |
| `payload-cache/vercel/runtime-cache` | `vercelRuntimeStore`, `vercelRuntimeCacheTransport`, `vercelRuntimeVersionStore` (need `@vercel/functions`)                                     | No                                   |
| `payload-cache/testing`              | `memoryTransport`, `waitForInvalidations`, `isInvalidatedBy`                                                                                    | With the plugin, in tests            |
| `payload-cache/client`               | `CachePanel`; the plugin registers it, don't import it                                                                                          | Payload admin                        |

Don't import `vercelRuntimeStore` from `payload-cache/vercel`: it lives in
`payload-cache/vercel/runtime-cache`.

## Capabilities: code and wiring

### The plugin

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { payloadCache } from 'payload-cache'

export default buildConfig({
	// ...
	plugins: [payloadCache()],
})
```

Every collection and global is tracked without being listed. List one only to configure it or to
stop tracking it (`false`). Defaults: in-process `nextTransport()`, fallback `'log'`, edits served
stale-while-revalidate, takedowns expired at once. `trackByDefault: false` reverses the first rule:
only listed collections and globals are tracked (`collections: { posts: true }`).

### `cms` with Cache Components

```ts
// next.config.ts
import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({ cacheComponents: true, partialPrefetching: false })
```

```ts
// src/lib/cms.ts
import config from '@payload-config'
import { createCache } from 'payload-cache/next'

export const cms = createCache({ config })
```

```tsx
// src/app/(frontend)/posts/[slug]/page.tsx
import { cacheLife } from 'next/cache'
import { notFound } from 'next/navigation'

import { cms } from '@/lib/cms'

async function getPost(slug: string) {
	'use cache'
	cacheLife('max') // a safety net; writes invalidate, and read.maxAge caps it at a day
	return cms.findOne({ collection: 'posts', depth: 1, where: { slug: { equals: slug } } })
}

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params
	const post = await getPost(slug)
	if (!post) notFound()
	return <h1>{post.title}</h1>
}
```

- Methods: `find`, `findOne`, `findByID`, `findGlobal`, `count`, with the Local API's arguments
  except `user`, `draft` and `req`. `cms.tag(...)` and `cms.tags()` add your own tags.
- `cms` reads as an anonymous visitor (`overrideAccess: false`). Use
  `createCache({ config, access: 'override' })` only if everything those reads return is public.
- In Next.js draft mode `cms` reads drafts and caches nothing.
- Checklist: `cacheComponents: true`; `partialPrefetching: false`; `payload-cache` not in
  `serverExternalPackages`; every read inside a `"use cache"` scope; arguments are plain values.

### `cms` without Cache Components

The same `createCache({ config })`, called from ISR pages with no directive:

```tsx
export const revalidate = 86400 // a safety net; writes invalidate earlier

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params
	const post = await cms.findOne({ collection: 'posts', where: { slug: { equals: slug } } })
	if (!post) notFound()
	return <h1>{post.title}</h1>
}
```

Each read is wrapped in `unstable_cache`, tagged per collection: any edit to posts refreshes every
page that read posts.

### Plain Local API reads (`read.tag`)

```ts
payloadCache({ read: { tag: true } }) // or per collection: collections: { posts: { read: { tag: true } } }
```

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
		overrideAccess: false, // required: the result is shared by every visitor
		where: { slug: { equals: slug } },
	})
	return docs[0] ?? null
}
```

Tagged: `find`, `findByID`, `count`, `findDistinct`, `findGlobal`. Needs Cache Components. Never
pass `user` or `draft: true` inside `"use cache"`. `read: { localApi: true }` (experimental) also
caches such calls during a page render without any directive, per collection; calls with `req`,
`user`, `draft: true` or `showHiddenFields: true` stay uncached.

### Anonymous REST and GraphQL at the CDN (`read.http`)

```ts
// payload.config.ts
payloadCache({ collections: { posts: { read: { http: true } } } })
```

```ts
// src/app/(frontend)/public-api/[...slug]/route.ts
import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createPublicApiRoute } from 'payload-cache/next'

export const GET = createPublicApiRoute({ config, graphql: GRAPHQL_POST })
```

- Clients call `/public-api/posts?where[slug][equals]=hello` and
  `/public-api/graphql?query=…`, not `/api`.
- Credentials are removed: every answer is anonymous. Only reads of `read.http` collections and
  globals; others answer 404.
- Allowed query parameters: `depth`, `fallback-locale`, `joins`, `limit`, `locale`, `page`,
  `pagination`, `populate`, `select`, `sort`, `where`. Anything else, `depth` above `maxDepth` (2)
  or `limit` above `maxLimit` (100) answers 400.
- Headers: `Vercel-CDN-Cache-Control` and `Vercel-Cache-Tag` on Vercel, `CDN-Cache-Control` and
  `Cache-Tag` elsewhere; an `ETag`; `X-Payload-Cache-Tags`.
- In GraphQL, pass `select: true` (`Posts(select: true) { docs { title } }`): without it Payload
  reads whole documents, joins included, and the answer is tagged for all of it.
- Content that changes on a clock without a write (a release time): give the route
  `lifetime: ({ body }) => secondsUntilNextChange`, or set `read: { http: { maxAge } }`.

### Signed-in page, split

```tsx
// src/app/(frontend)/account/page.tsx
import config from '@payload-config'
import { cacheLife } from 'next/cache'
import { headers } from 'next/headers'
import { getPayload } from 'payload'
import { Suspense } from 'react'

import { cms } from '@/lib/cms'

async function LatestPosts() {
	'use cache'
	cacheLife('days')
	const { docs } = await cms.find({ collection: 'posts', limit: 10 })
	return (
		<ul>
			{docs.map((p) => (
				<li key={p.id}>{p.title}</li>
			))}
		</ul>
	)
}

async function Greeting() {
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: await headers() })
	return user ? <p>Welcome back</p> : <a href="/login">Sign in</a>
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

Personal marks inside a cached list: pass them in as JSX props. A `"use cache"` component passes
JSX props through without adding them to its key:

```tsx
async function EpisodeList({ show, marks }: { show: string; marks: Record<string, ReactNode> }) {
	'use cache'
	cacheLife('days')
	const { docs } = await cms.find({ collection: 'episodes', where: { show: { equals: show } } })
	return docs.map((e) => (
		<li key={e.id}>
			{e.title} {marks[e.id]}
		</li>
	))
}
// The page builds marks per request: { [id]: <Suspense><WatchedMark episode={id} /></Suspense> }
```

Keep the per-viewer collection untracked (`collections: { watched: false }`) and read it per
request with the viewer's access.

### Per-user cached data (`cms.as`)

```ts
// payload.config.ts: on every collection cms.as reads
payloadCache({ collections: { posts: { read: { users: true } } } })
```

```tsx
import { cacheLife } from 'next/cache'

async function myDrafts(userId: number | string) {
	'use cache: remote'
	cacheLife('max')
	return cms.as({ collection: 'users', id: userId }).find({
		collection: 'posts',
		where: { _status: { equals: 'draft' } },
	})
}

async function MyDrafts() {
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: await headers() })
	return user ? <List posts={(await myDrafts(user.id)).docs} /> : null
}
```

- The user's id must be an argument of the cached function, taken from `payload.auth`.
- `cms.as` loads the user by id and reads with that user's access. A missing user reads as a
  visitor.
- Writes expire these entries only through the signed-in tags, which the plugin sends only when
  `read.users` is on somewhere. Turn it on for the collections `cms.as` reads.

### Signed-in REST and GraphQL (`createApiRoute`)

```ts
// src/app/(frontend)/cms-api/[...slug]/route.ts
import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createApiRoute } from 'payload-cache/next'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'

export const GET = createApiRoute({ config, graphql: GRAPHQL_POST, store: vercelRuntimeStore() })
```

```ts
// payload.config.ts: the store's entries must be expired by writes
import { combineTransports, nextTransport, payloadCache } from 'payload-cache'
import { vercelRuntimeCacheTransport } from 'payload-cache/vercel/runtime-cache'

payloadCache({
	collections: { posts: { read: { users: true } } },
	transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport()),
})
```

- Serves collections and globals with `read.users` or `read.http`. Signed-in answers are cacheable
  only for `read.users` ones; others answer `skipped; collection … has no read.users`.
- Answers are private (`Cache-Control: private, no-cache`) with an ETag. With the store, a
  matching `If-None-Match` or `X-Payload-If-None-Match` answers 304 without querying.
- The store is optional. Without it, omit `vercelRuntimeCacheTransport()`.
- The same query limits as `createPublicApiRoute`, and `draft=true` is refused.

### Separate frontend (`payload-cache/remote`)

CMS app: mount `createApiRoute` as above, turn on `read.http` (visitors) or `read.users` (signed-in
visitors) for what the frontend reads, and push each write's tags:

```ts
// CMS payload.config.ts
import { combineTransports, nextTransport, payloadCache, webhookTransport } from 'payload-cache'

payloadCache({
	collections: { posts: { read: { http: true } } },
	transport: combineTransports(
		nextTransport(),
		webhookTransport({
			url: 'https://www.example.com/api/payload-cache',
			secret: process.env.PAYLOAD_CACHE_SECRET!, // 32+ characters, the same in the frontend
		}),
	),
})
```

Frontend app (no Payload installed):

```ts
// src/lib/cms.ts
import { createRemoteClient } from 'payload-cache/remote'

export const cms = createRemoteClient({ url: process.env.CMS_API_URL! }) // e.g. https://cms.example.com/cms-api
```

`cms.get(path, options?)` reads REST; `cms.graphql(query, variables?, options?)` reads GraphQL
over GET (the CMS route needs its `graphql` option) and throws on `errors`. A cache scope holds 128
tags in all: with several reads in one scope, pass `{ tags: 'coarse' }` on lists (one pair of tags
per collection) or `{ maxTags: n }` to give each read its share.

```ts
// src/app/api/payload-cache/route.ts
import { createRevalidateRoute } from 'payload-cache/next'

export const POST = createRevalidateRoute({
	secret: process.env.PAYLOAD_CACHE_SECRET,
	tagPrefix: 'pc:',
})
```

```tsx
async function getPost(slug: string) {
	'use cache'
	cacheLife('hours') // the fallback if a push is lost
	const { docs } = await cms.get<{ docs: Post[] }>(
		`/posts?where[slug][equals]=${encodeURIComponent(slug)}&depth=1`,
	)
	return docs[0] ?? null
}

async function myOrders(token: string) {
	'use cache: remote'
	cacheLife('minutes') // short: the frontend's own cache doesn't re-check a revoked token
	return cms.get('/orders?depth=0', { token })
}
```

- `get` throws on any status other than 200 and 304, and for an expired token.
- Without a push, give scopes a short `cacheLife({ revalidate: 60 })`; refreshes are usually 304s.
- On Vercel, pass `store: vercelRuntimeStore({ namespace: 'cms-bodies' })` to share kept bodies
  across instances. With deployment protection on the frontend, pass the bypass header in
  `webhookTransport({ headers })`.
- Per-viewer data that changes constantly: read it per request from Payload's `/api` with the
  token, outside any cache scope.

### Writes outside a request

```ts
import { vercelTransport } from 'payload-cache/vercel'

payloadCache({ fallback: vercelTransport() }) // reads VERCEL_TOKEN, VERCEL_PROJECT_ID, VERCEL_TEAM_ID
// or: fallback: webhookTransport({ url, secret })
// or: fallback: 'job' (trigger /api/payload-jobs/run from a cron; not autoRun)
```

In scripts, `await waitForInvalidations()` before exiting. For bulk imports, write with
`context: { payloadCache: { skip: true } }` and call `purgeCache(payload, { collection })` once at
the end.

### Read-your-own-writes in a Server Action

```ts
await payload.update({
	collection: 'posts',
	id,
	data,
	context: { payloadCache: { immediate: true } },
})
```

The action's response already shows the new value.

### Version map for mobile and SPA clients

When a mobile app or SPA caches Payload data locally (in SQLite, AsyncStorage, or an HTTP cache the
app controls), the version map lets it check what's stale without re-fetching everything.

Turn on tracking in the plugin:

```ts
import { payloadCache, memoryVersionStore } from 'payload-cache'

payloadCache({
	versionMap: {
		collections: ['posts', 'categories'],
		globals: ['header'],
		store: memoryVersionStore(), // or vercelRuntimeVersionStore() on Vercel
	},
})
```

Mount the check route, in public mode for mobile and browser clients:

```ts
// app/api/payload-cache/check/route.ts
import { createCheckRoute } from 'payload-cache/next'

// The store instance must be the same one the plugin uses.
// In practice, export it from a shared module (e.g. src/lib/version-store.ts).
import { store } from '@/lib/version-store'

// Public: no secret needed. tagPrefix is required to scope accessible tags.
export const POST = createCheckRoute({ store, tagPrefix: 'pc:' })

// GET with CDN caching — mobile clients on slow networks get the full map from the Edge.
export const GET = createCheckRoute({
	store,
	tagPrefix: 'pc:',
	cache: { maxAge: 60 },
})
```

For server-to-server callers, pass `secret` for HMAC authentication:

```ts
export const POST = createCheckRoute({
	secret: process.env.PAYLOAD_CACHE_SECRET,
	store,
})
```

With a `secret`, every request must be signed with `signWebhook` from `payload-cache`; unsigned or
older than five minutes answers 401. A `POST` sends the signature of its exact body in the
`x-payload-cache-signature` header. A `GET` has no body, so it signs the timestamp and passes both
in the query:

```ts
import { signWebhook } from 'payload-cache'

const body = JSON.stringify({ tags })
await fetch(url, {
	method: 'POST',
	headers: {
		'content-type': 'application/json',
		'x-payload-cache-signature': await signWebhook(secret, body),
	},
	body,
})

const t = String(Math.floor(Date.now() / 1000))
const sig = (await signWebhook(secret, t, Number(t))).split('v1=')[1]
await fetch(`${url}?t=${t}&sig=${sig}`) // the full version map
```

On the client, check and re-fetch only what changed:

```ts
// No signing needed in public mode — just POST with the tags.
const response = await fetch('/api/payload-cache/check', {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({
		// The versions the last check returned; 0 for a tag you have no version for.
		tags: { 'pc:c:posts': 1798761600000, 'pc:d:posts:1': 1798761600000, 'pc:g:header': 0 },
	}),
})
const { stale, versions } = await response.json()
// stale: ['pc:d:posts:1'] — only this tag's version differs
// versions: { 'pc:c:posts': 1798761600000, 'pc:d:posts:1': 1798765200000, 'pc:g:header': 0 }
// → re-fetch only posts:1; the rest is still fresh
```

Best practices:

- **List only collections clients actually cache.** Every listed collection adds tags to track;
  unlisted ones cost nothing. Don't track collections clients read per request.
- **Check at coarse granularity first.** Send collection tags (`pc:c:posts`) before document tags.
  If the collection tag is fresh, so is every document in it, and you can skip the document-level
  check. If it's stale, send the document tags to find exactly which ones changed.
- **Use `vercelRuntimeVersionStore()` on Vercel** for persistence across cold starts and instances.
  `memoryVersionStore()` forgets every version on restart, so clients refetch what they hold. That's
  fine for development, not for production with multiple instances.
- **Share the store instance** between the plugin and the check route. Two separate
  `memoryVersionStore()` calls create two separate maps, and the route would never see the plugin's
  increments. Export one instance from a shared module.
- **Use public mode for mobile and browser clients.** Don't ship `PAYLOAD_CACHE_SECRET` in a
  client bundle: anyone can extract it. Leave `secret` out and set `tagPrefix` instead. The route
  then shows anyone the tracked tags (they contain document ids) and when each was last written, so
  track only public collections. Don't pass an undefined `secret`: the route answers 500.
- **Add `cache` on the GET route for slow networks.** `cache: { maxAge: 60 }` lets the CDN serve
  the full version map without running the function.
- **Store client versions locally.** After each check, persist the returned `versions` object.
  Send it back on the next check. Versions are opaque: compare nothing yourself, and store them as
  64-bit integers or doubles, because they are millisecond timestamps.
- **Drop client data older than `vercelRuntimeVersionStore()`'s `ttl`** (1 day by default), or
  raise `ttl`. Past it the server has forgotten the write, and a client holding version 0 for that
  tag looks fresh.
- **GET for cold starts.** A client with no stored versions can `GET /api/payload-cache/check`
  to receive the full version map, then POST diffs from there.

## Mistakes to avoid

- **Reading with a user inside `"use cache"` without the user in the key**, such as
  `payload.find({ user })` in a function with no user argument. Every visitor gets that user's
  result. Use `cms.as` with the id as an argument, or read per request.
- **Reading cookies or headers inside `"use cache"`.** Next.js forbids it. Read the session outside
  and pass the id or token in as an argument.
- **Plain `payload.find()` in `"use cache"` without `overrideAccess: false`** on Payload 3. The
  result skips access control and is shared by everyone.
- **A plain `payload.find()` in `"use cache"` without `read.tag`.** It is cached but never tagged,
  so it refreshes only when its `cacheLife` ends.
- **`cacheLife('max')` (or any lifetime above a day) on a wrapper.** Only the scope that reads is
  capped at `read.maxAge`; a wrapping `"use cache"` keeps its own lifetime, so a missed purge could
  outlive the cap. Use `cacheLife('days')` or less on wrappers.
- **A store without its transport.** `vercelRuntimeStore()` on `createCache`, `createApiRoute` or
  `createPublicApiRoute` needs `vercelRuntimeCacheTransport()` with the same namespace in the
  plugin's transport. Otherwise the store is unused and a warning is logged. The remote client's
  store doesn't need it.
- **Reading the per-viewer collection through a cached scope**, or tracking it. Each click would
  expire entries for nobody's benefit. Untrack it (`collections: { watched: false }`) and read it
  per request.
- **Forgetting `read.http` or `read.users`** on a collection served by `createPublicApiRoute` or
  `createApiRoute`. It answers 404, or `skipped; … has no read.users` for signed-in callers.
- **Forgetting `read.users` with `cms.as`.** Writes then don't send signed-in tags, and a draft or
  other non-public change won't expire `cms.as` entries.
- **Expecting `If-None-Match` to reach a function on Vercel.** Vercel removes it. Send
  `X-Payload-If-None-Match` (`payload-cache/remote` does).
- **`vercelTransport()` as the main transport for editors.** The purge API allows about 5 calls per
  minute per endpoint. Keep `nextTransport()` (same app, or two services of one Vercel project) or
  `webhookTransport()` (separate projects).
- **Several `cms.get` calls in one `"use cache: remote"` scope with exact tags.** Their tags add up,
  and above 128 Vercel does not store the entry. Use `tags: 'coarse'` or `maxTags` (see above).
- **A plugin that adds collections after `payloadCache()` ran.** Those collections have no write
  hooks; the plugin warns at startup. Run that plugin first, or untrack the collection.
- **`combineTransports(nextTransport(), …)` in a CMS with no cached pages.** Every write outside a
  request logs a fallback warning. Use the other transport alone, or
  `nextTransport({ outsideRequest: 'ignore' })`.
- **Adding `payload-cache` to `serverExternalPackages`.** Tags are then never attached.
- **Pointing clients at Payload's `/api` and expecting caching.** Only the routes you mount cache.
- **`"use cache: private"` for per-user server caching.** It caches in the browser only.
- **Testing caching under `next dev`.** Caching behaves like production only after
  `next build && next start`.
- **Two separate `memoryVersionStore()` calls for the plugin and the check route.** Each call
  creates a new, independent store. The check route would never see the plugin's increments.
  Export one instance from a shared module and pass it to both.
- **Tracking every collection in `versionMap`.** Only list collections whose data clients cache
  locally. Tracking collections clients read per request wastes memory and increment cycles.
- **`memoryVersionStore()` in production with multiple instances.** Each instance has its own map;
  a client hitting a different instance sees version 0. Use `vercelRuntimeVersionStore()` on
  Vercel, or a custom store backed by Redis or a database for multi-instance self-hosted setups.

## Verify a setup

- **Build output.** `next build` lists routes: `○` static, `◐` partial prerender with a cached
  shell, `ƒ` dynamic. A page you meant to cache showing `ƒ` reads something outside a cache scope.
- **Debug logs.** `PAYLOAD_CACHE_DEBUG=1` (or `payloadCache({ debug: true })`) logs every read with
  its mode (`scope`, `unstable_cache`, `store-hit`, `store-miss`, `uncached`, `draft`) and tags, and
  every write with its soft and hard tags. `uncached` means the read was outside a cache scope.
- **Development notices.** With `read.tag`, a read outside `"use cache"` during a page render is
  reported once per route and collection.
- **`X-Payload-Cache` header** on every answer of `createPublicApiRoute` and `createApiRoute`:
  `cacheable`, `cacheable; per caller` (signed-in), `cacheable; collapsed to collection tags`,
  `not-modified; store` or `not-modified; revalidated` (a 304, without or after running the
  query), or `skipped; <reason>`. `; store unused: no transport expires it` means the store's
  transport is missing. Check with `curl -i <url>`, adding
  `-H 'Authorization: JWT <token>'` for a signed-in answer.
- **Status endpoint.** `GET /api/payload-cache/status`, as an admin user, lists the tracked
  collections and globals, the transport, the prefix, namespace and `localeTags` setting, and each
  one's read modes (`tag`, `http`, `localApi`, `users`).
- **Render markers.** Render `Date.now()` inside a cached component. The same value on reload means
  a cache hit; a new value after a relevant edit means it was invalidated.
- **Response headers.** `x-nextjs-cache: HIT` locally; `x-vercel-cache: HIT` or `PRERENDER` on
  Vercel.
- **Remote client warnings.** `answered without cache tags (X-Payload-Cache: skipped; …)` means the
  CMS didn't mark the answer cacheable, usually a signed-in read of a collection without
  `read.users`.
- **Tests.** `memoryTransport()` from `payload-cache/testing` records every batch;
  `await waitForInvalidations()` before asserting on `transport.all`.

## Examples

The repository has five runnable apps under
<https://github.com/BarakChamo/payload-cache/tree/main/examples>:

| Example                                    | Shows                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `examples/website`                         | Cache Components, `read.tag`, `read.localApi`, `/public-api`, `/cms-api`, `/account` with `cms.as` |
| `examples/without-cache-components`        | Classic ISR with `unstable_cache`, `read.localApi`, `/public-api`                                  |
| `examples/streaming`                       | A cached catalogue with per-viewer marks streamed per request, uncached                            |
| `examples/streaming-cms` + `streaming-web` | A separate frontend: `createRemoteClient`, webhook push, per-viewer reads from `/api`              |

## Where to read more

- [Which feature do I need?](capabilities.md): the same map, for people.
- [Configuration](configuration.md): every option.
- [Signed-in users](signed-in-users.md), [A separate frontend](separate-frontend.md),
  [Caching without `cms`](without-the-reader.md), [Deploying on Vercel](vercel.md),
  [Transports](transports.md), [Testing and debugging](testing-and-debugging.md).
