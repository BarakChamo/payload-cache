# A separate frontend

When the Next.js site is a different app from Payload (another project, another team), it reads
Payload over HTTP. `payload-cache/remote` gives it the same precise caching:

1. The CMS mounts [`createApiRoute`](signed-in-users.md#rest-and-graphql-for-signed-in-callers).
   Every cacheable answer carries an ETag and lists its cache tags in `X-Payload-Cache-Tags`.
2. The frontend reads through `createRemoteClient`. It keeps the last body of each URL and caller,
   asks again with `If-None-Match`, and reuses the kept body on a 304. Inside `"use cache"` it tags
   the scope with the CMS's tags.
3. The frontend refreshes either on a timer (cheap: each refresh is usually a 304) or when the CMS
   pushes the tags of each write.

`payload-cache/remote` doesn't depend on Payload: the frontend needs only Next.js.

Payload and the frontend as two services of **one** Vercel project need no push at all: see
[Several services in one project](vercel.md#several-services-in-one-project).

Runnable example: [a TV catalogue in two apps](examples.md#two-apps-a-separate-frontend).

## The client

```ts
// lib/cms.ts (in the frontend)
import { createRemoteClient } from 'payload-cache/remote'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'

export const cms = createRemoteClient({
	url: process.env.CMS_API_URL!, // e.g. https://cms.example.com/cms-api
	store: vercelRuntimeStore({ namespace: 'cms-bodies' }), // optional; in memory by default
})
```

```tsx
// app/posts/[slug]/page.tsx
async function Post({ slug }: { slug: string }) {
	'use cache'
	cacheLife({ revalidate: 60 })
	const { docs } = await cms.get<{ docs: Post[] }>(
		`/posts?where[slug][equals]=${encodeURIComponent(slug)}&depth=1`,
	)
	return <Article post={docs[0]} />
}
```

`get` throws on any status other than 200 and 304, with the CMS's error message. On Vercel, pass a
Runtime Cache store so every function instance shares the kept bodies.

Options: [Remote client](configuration.md#remote-client-createremoteclient-url-).

## Staying fresh

### On a timer (no push)

Give the cached scope a short `revalidate`. When it runs out, Next.js serves the page once more
and regenerates it in the background. The client's request then usually gets a 304: the CMS answers
it from its store without querying the database, and the frontend reuses the body it kept. An edit
appears within the window plus one request.

This needs nothing on the CMS side beyond the route, and nothing between the two apps.

### When the CMS pushes

For edits that must show on the next request, send each write's tags to the frontend. The client
tagged its cached scopes with the same tags, so exactly the affected pages refresh.

- **Webhook (recommended).** The CMS sends signed batches with
  [`webhookTransport`](transports.md#webhook-separate-cms-and-frontend), and the frontend receives
  them with `createRevalidateRoute`, which calls `revalidateTag` in-process.
- **Vercel REST API.** On the same Vercel team, the CMS can purge the frontend project's cache
  directly: `vercelTransport({ projectId: 'my-frontend' })`. It clears the CDN, ISR and Runtime
  Cache, and the next request was fresh in tests (about 0.5 to 2 seconds to propagate). The API
  allows only a few calls per minute, so use it when edits are rare.

```ts
// payload.config.ts (in the CMS)
payloadCache({
	transport: combineTransports(
		nextTransport(),
		vercelRuntimeCacheTransport(), // the route's ETag store
		webhookTransport({
			url: 'https://www.example.com/api/payload-cache',
			secret: process.env.PAYLOAD_CACHE_SECRET!, // the same secret as the frontend's route
		}),
	),
})
```

### Many reads in one cache scope

A cache scope holds 128 tags in all, and on Vercel a `"use cache: remote"` entry with more is not
stored. Every `cms.get` adds its answer's tags to the scope, and Next.js gives the client no way
to count what is already there, so a page that makes several reads has to share the room out:

```ts
async function getHome() {
	'use cache: remote'
	const page = await cms.get('/pages?where[slug][equals]=home', { maxTags: 60 })
	// Lists change with any write to their collections anyway: tag them per collection.
	const latest = await cms.get('/posts?limit=10&sort=-publishedAt', { tags: 'coarse' })
	const genres = await cms.get('/genres?limit=50', { tags: 'coarse' })
	return { genres, latest, page }
}
```

- `tags: 'coarse'` uses one pair of tags per collection, however many documents the answer has.
  Any write to one of those collections then refreshes the entry.
- `maxTags` keeps a read exact while it fits and falls back to coarse tags when it doesn't. A read
  above the limit is never cut off.
- Both can be set for the whole client: `createRemoteClient({ url, tags: 'coarse' })`.

### GraphQL

With the route's `graphql` option on the CMS, `cms.graphql(query, variables)` sends the query over
GET, so it is cached and tagged like `get`:

```ts
const data = await cms.graphql<{ Posts: { docs: Post[] } }>(
	`query ($slug: String) { Posts(where: { slug: { equals: $slug } }) { docs { title } } }`,
	{ slug },
)
```

It returns `data` and throws when the answer has `errors`. Comments and extra whitespace are
removed from the query to keep the URL short.

## Signed-in visitors

Pass the visitor's Payload token, and the CMS answers with that visitor's access:

```tsx
async function myOrders(token: string) {
	'use cache: remote'
	cacheLife('minutes')
	return cms.get('/orders?depth=0', { token })
}

async function Orders() {
	const token = (await cookies()).get('payload-token')?.value
	return token ? <OrderList orders={await myOrders(token)} /> : <SignIn />
}
```

A cached function can't read cookies, so the token is an argument, and so part of the cache key.
Entries are therefore per session: a new token starts a new entry. Outside a cache scope (a page
rendered per request), the client still saves work with conditional requests.

The client sends it as `Authorization: JWT <token>`. The frontend sees the `payload-token` cookie
only when the two apps share a parent domain and Payload's cookie is set for it
(`auth.cookies.domain` on the users collection).

The frontend doesn't verify the token (it would need Payload's secret); the CMS does, on every
request. What that means for how long a session's data stays cached:

- **Kept bodies are safe.** The client never returns a kept body without asking the CMS first
  (with `If-None-Match`), and the CMS checks the token each time. A logged-out or revoked token
  gets the CMS's anonymous answer, never the kept one.
- **Expired tokens are refused.** The client reads the token's `exp` claim (without checking the
  signature: it only uses it to bound lifetimes) and throws for a token that has expired. A kept
  body never outlives its token.
- **The frontend's own cache is not checked.** An entry of `myOrders(token)` is served by Next.js
  without calling the client, so a token revoked before it expires (a logout, with Payload's
  sessions) still gets that entry until its `cacheLife` ends. Keep `cacheLife` short for
  signed-in data, or read it outside a cache scope (each request then asks the CMS, usually
  getting a 304).

## Checklist

- The CMS mounts `createApiRoute` and the collections the frontend reads have `read.http` (for
  visitors) or `read.users` (for signed-in visitors).
- With a `store` on the route, the CMS's transport includes `vercelRuntimeCacheTransport()` with
  the same namespace as the store. Otherwise the route warns once and doesn't use the store.
- Signed-in reads pass the token as an argument of the cached function, with a short `cacheLife`.
- For edits on the next request, the CMS pushes tags (webhook or `vercelTransport`).

## Troubleshooting

Each answer from `createApiRoute` says in `X-Payload-Cache` whether it may be cached and, if not,
why: `cacheable; per caller`, `not-modified; store` or `not-modified; revalidated` (a 304, without
or after running the query), or `skipped; <reason>`. A route whose store no transport expires adds
`; store unused: no transport expires it`. Check it with `curl -i <url>` (add
`-H 'Authorization: JWT <token>'` for a signed-in answer).

The client warns once per path and reason (through `onWarn`, `console.warn` by default):

- **`answered without cache tags (X-Payload-Cache: skipped; …)`**: the CMS didn't mark the answer
  cacheable, for the reason quoted. Inside `"use cache"` that entry is refreshed only by its
  `cacheLife`, not by pushes from the CMS. The usual reason is a signed-in read of a collection
  without `read.users`. `X-Payload-Cache: missing` means the url doesn't point at
  `createApiRoute`.
- **`the answer has N cache tags even per collection`**: one request read more than 64
  collections. Read fewer in one request.

## What's not supported

These were tried and left out:

- **A proxy (middleware) that checks ETags before each page.** On Vercel the proxy runs in the
  region nearest the visitor, while the check needs the function's region. It added about 360 ms to
  every request, and still wasn't fresh on the same request every time.
- **A cache handler that pulls changed tags from the CMS.** Next.js doesn't consult it for
  prerendered pages, and it needs a log of changed tags on the CMS.
- **An HTTP cache in `fetch` (undici's cache interceptor).** It needs a positive `max-age`, and
  mismatched undici versions silently truncated cached bodies.
