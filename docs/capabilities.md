# Which feature do I need?

payload-cache does several jobs. Most apps need one or two of them. Find your situation below: each
entry gives the short answer, the names to use, what you wire by hand, the example app that shows
it, and the page with the details.

Every feature beyond the plugin and `cms` is off until you turn it on.

## At a glance

| Your situation                                          | Use                                                                     | Details                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Payload inside your Next.js app, Cache Components on    | `payloadCache()` + `cms` in `"use cache"`                               | [Getting started](getting-started.md)                                        |
| Cache Components off (classic ISR)                      | the same `cms`, no directive                                            | [Reading data](reading.md#without-cache-components)                          |
| You want to keep your `payload.find()` calls            | `read.tag` (or experimental `read.localApi`)                            | [Caching without `cms`](without-the-reader.md)                               |
| REST or GraphQL for anonymous visitors, cached at a CDN | `read.http` + `createPublicApiRoute`                                    | [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest)           |
| Signed-in pages                                         | split the page: shared part in `"use cache"`, personal part per request | [Signed-in users](signed-in-users.md#split-the-page)                         |
| Per-user data worth caching                             | `read.users` + `cms.as(user)` in `"use cache: remote"`                  | [Signed-in users](signed-in-users.md#cache-per-user-data)                    |
| REST or GraphQL for signed-in callers                   | `read.users` + `createApiRoute`                                         | [Signed-in users](signed-in-users.md#rest-and-graphql-for-signed-in-callers) |
| A separate frontend app without Payload                 | `createApiRoute` in the CMS + `createRemoteClient` in the frontend      | [A separate frontend](separate-frontend.md)                                  |
| Mobile apps or SPAs that keep data locally              | `versionMap` + `createCheckRoute`                                       | [Version map](configuration.md#version-map)                                  |
| Deploying on Vercel                                     | a fallback; the Runtime Cache store needs its transport                 | [Deploying on Vercel](vercel.md)                                             |

## Payload inside your Next.js app, with Cache Components

The default, and the most precise.

- **Use:** `payloadCache()` in the Payload config, `createCache({ config })` from
  `payload-cache/next`, and read through `cms` inside `"use cache"` functions or components.
- **Wire by hand:** `cacheComponents: true` and `partialPrefetching: false` in `next.config`. Each
  read must sit inside a `"use cache"` scope. Writes need nothing: the default `nextTransport()`
  invalidates in-process.
- **Example:** [`examples/website`](../examples/website).
- **Details:** [Getting started](getting-started.md), [Reading data](reading.md),
  [Caching your pages](caching-pages.md).

## Without Cache Components (classic ISR)

- **Use:** the same `cms`. Without Cache Components it wraps each read in `unstable_cache` with
  collection-level tags. Your pages keep `export const revalidate` and `generateStaticParams`.
- **Wire by hand:** nothing beyond the plugin and the reader. Expect coarser refreshes: any edit to
  posts refreshes every page that read posts.
- **Example:** [`examples/without-cache-components`](../examples/without-cache-components).
- **Details:** [Reading without Cache Components](reading.md#without-cache-components),
  [classic ISR recipe](caching-pages.md#with-classic-isr-cache-components-off).

## Keeping your `payload.find()` calls

- **Use:** `payloadCache({ read: { tag: true } })`, plugin-wide or per collection. Plain
  `payload.find()`, `findByID`, `count`, `findDistinct` and `findGlobal` inside `"use cache"` get
  the same tags as `cms`.
- **Wire by hand:** pass `overrideAccess: false` on access-controlled reads (Payload 3 skips access
  by default, and a cached result is shared by every visitor). Never pass `user` or `draft: true`
  inside `"use cache"`.
- **Without Cache Components:** the experimental `read: { localApi: true }` caches those calls
  while a page renders, with no directive, using collection-level tags.
- **Example:** `/plain`, `/plain/[slug]` and `/plain-render` in
  [`examples/website`](../examples/website); `/plain` in
  [`examples/without-cache-components`](../examples/without-cache-components).
- **Details:** [Caching without `cms`](without-the-reader.md).

## REST or GraphQL for anonymous visitors, cached at a CDN

- **Use:** `read: { http: true }` on the collections and globals to serve, and mount
  `createPublicApiRoute({ config })` (from `payload-cache/next`) as a catch-all GET route, for
  example `app/(frontend)/public-api/[...slug]/route.ts`. Add `graphql: GRAPHQL_POST` for GraphQL
  queries over GET.
- **Wire by hand:** the route file, and clients that call `/public-api/…` instead of `/api/…`. The
  route removes credentials, so every answer is anonymous. It answers 400 to unknown query
  parameters, `depth` above 2 and `limit` above 100.
- **Example:** `/public-api` in both blog examples.
- **Details:** [CDN caching for REST](without-the-reader.md#cdn-caching-for-rest).

## Signed-in pages

Most of a signed-in page is the same for everyone. Cache that part once, and render only the
personal part per request.

- **Use:** a `"use cache"` component for the shared part, and a component inside `<Suspense>` that
  reads the session (`payload.auth({ headers: await headers() })`) for the personal part.
- **Personal marks inside a cached list** (a "watched" mark on each episode): pass the marks into
  the cached component as JSX props. A `"use cache"` component passes JSX props through without
  adding them to its key, so the list stays one shared entry. Keep the per-viewer collection out of
  the plugin (`collections: { watched: false }`), so a click expires nothing.
- **Wire by hand:** the split itself. Nothing personal may be read inside the cached part.
- **Example:** [`examples/streaming`](../examples/streaming); `/account` in
  [`examples/website`](../examples/website).
- **Details:** [Split the page](signed-in-users.md#split-the-page),
  [Personal marks inside a cached list](signed-in-users.md#personal-marks-inside-a-cached-list).

## Per-user data worth caching

For data that depends on the user, is read often and changes rarely: drafts, orders, entitlements.

- **Use:** `read: { users: true }` on the collections read, and `cms.as({ collection, id })` inside
  a `"use cache: remote"` function that takes the user's id as an argument.
- **Wire by hand:** take the id from a verified session, never from a raw cookie. The id must be an
  argument of the cached function, so it is part of the cache key.
- **Freshness:** these entries expire on every write to any collection they read (not only public
  changes), and when the user document changes.
- **Example:** `/account` in [`examples/website`](../examples/website).
- **Details:** [Cache per-user data](signed-in-users.md#cache-per-user-data).

## REST or GraphQL for signed-in callers

- **Use:** `read: { users: true }` on the collections and globals signed-in callers read, and mount
  `createApiRoute({ config })` as a catch-all GET route, for example
  `app/(frontend)/cms-api/[...slug]/route.ts`. It answers anonymous and signed-in callers, each with
  their own access, privately, with ETags and 304s.
- **Optional store:** `store: vercelRuntimeStore()` answers a matching `If-None-Match` with a 304
  without querying the database. It needs `vercelRuntimeCacheTransport()` in the plugin's transport.
- **Wire by hand:** the route file. Collections without `read.users` or `read.http` answer 404
  there.
- **Example:** `/cms-api` in [`examples/website`](../examples/website).
- **Details:**
  [REST and GraphQL for signed-in callers](signed-in-users.md#rest-and-graphql-for-signed-in-callers).

## A separate frontend app

The Next.js site is another app (another project or team) and reads Payload over HTTP.

- **Use:** in the CMS, `createApiRoute` with `read.http` (visitors) or `read.users` (signed-in
  visitors) on what the frontend reads. In the frontend, `createRemoteClient({ url })` from
  `payload-cache/remote` inside `"use cache"`. The frontend doesn't need Payload installed.
- **Staying fresh, pick one:**
  - **Push (edits show on the next request):** `webhookTransport({ url, secret })` in the CMS and
    `createRevalidateRoute({ secret })` in the frontend. On the same Vercel team with rare edits,
    `vercelTransport({ projectId })` also works.
  - **Timer (nothing between the apps):** a short `cacheLife({ revalidate: 60 })`. Each refresh is
    usually a 304.
- **Wire by hand:** both route files, the shared secret (32+ characters) on both sides, and a token
  argument on cached functions that read as a signed-in visitor.
- **Example:** [`examples/streaming-cms`](../examples/streaming-cms) and
  [`examples/streaming-web`](../examples/streaming-web).
- **Details:** [A separate frontend](separate-frontend.md),
  [webhook transport](transports.md#webhook-separate-cms-and-frontend).

## Mobile apps and SPAs that keep data locally

For clients that keep Payload data on the device and need to learn what went stale without
fetching everything again.

- **Use:** `versionMap: { collections, globals, store }` in the plugin, with
  `memoryVersionStore()` (from `payload-cache`) or `vercelRuntimeVersionStore()` (from
  `payload-cache/vercel/runtime-cache`), and `createCheckRoute({ store, tagPrefix: 'pc:' })` from
  `payload-cache/next`. Clients POST the versions they hold and get back the tags that changed.
- **Wire by hand:** the route file, one store instance shared by the plugin and the route, and
  client code that keeps the returned versions. Without a `secret` the route is public, so track
  only public collections; server callers can pass a `secret` (32+ characters) instead.
- **Details:** [Version map](configuration.md#version-map).

## Deploying on Vercel

No Vercel-specific setup is needed to start. What to know:

- **Writes outside a request** (seeds, migrations, jobs, scheduled publishing) need a `fallback`:
  `vercelTransport()`, `webhookTransport()` or `'job'`. The default only logs the tags.
- **The Runtime Cache store needs its transport.** `vercelRuntimeStore()` (on `createCache`,
  `createApiRoute` or `createPublicApiRoute`) is expired only by `vercelRuntimeCacheTransport()`
  with the same namespace:
  `transport: combineTransports(nextTransport(), vercelRuntimeCacheTransport())`. Without it, the
  store is left unused and a warning says why.
- **Vercel removes `If-None-Match`** before a function runs. `createApiRoute` and
  `createPublicApiRoute` also read `X-Payload-If-None-Match`, which `payload-cache/remote` sends.
  A browser sends only the standard header: it saves the download, not the query.
- **The purge REST API is rate-limited** (5 calls per minute per endpoint, observed). Use
  `vercelTransport()` as a fallback or for rare writes, never for editors in the admin panel.
- **A `"use cache: remote"` entry holds at most 128 tags.** Keep remote scopes to one or two reads,
  or tag lists per collection (`tags: 'coarse'` on the remote client).
- **Example:** both blog examples were deployed to Vercel with Neon Postgres.
- **Details:** [Deploying on Vercel](vercel.md).

## Never cached, and not offered

Never cached:

- the admin panel, and Payload's own `/api` and `/api/graphql`;
- reads in Next.js draft mode through `cms`, and `draft=true` on the public and API routes;
- reads outside any cache scope (`"use cache"`, or `unstable_cache` on classic ISR).

Not offered, on purpose:

- **Caching by role** (one copy for every user with the same access): a field access rule or an
  `afterRead` hook that personalizes a document would leak it.
- **Whole pages cached per user:** split the page instead.
- **A CDN-cached personal answer:** CDNs leave cookies out of the cache key.
- **`"use cache: private"` as a server cache:** it caches in the browser only.
- **Part of a GraphQL answer** (public fields shared, private fields live, in one query): it was
  prototyped, and a store lookup per level cost about as much as the query it replaced. Send the
  public part to the public route and the private part to Payload's `/api/graphql` instead. See
  [the spike notes](spikes.md#partial-graphql-caching-tried-2026-12-09-not-shipped).

## Guarantees and their limits

- **Anonymous by default.** `cms`, `createPublicApiRoute` and anonymous answers of `createApiRoute`
  hold only what an anonymous visitor may read. `read.tag` and `read.localApi` hold whatever the
  call returns, so pass `overrideAccess: false`.
- **Edits are served stale once, takedowns never.** The first request after an edit may get the
  old page while it re-renders. Unpublish, trash and delete expire at once. On Vercel the previous
  version can still reappear for about a second.
- **At most a day without a refresh** (`read.maxAge`, default `86400`). This caps the `"use cache"`
  scope that reads through `cms` or `read.tag`. A wrapping `"use cache"` with a longer `cacheLife`
  keeps its own, so give wrappers `cacheLife('days')` or less.
- **Signed-in entries refresh more often.** They expire on every write to the collections they read,
  and when the user changes. Anonymous entries are not affected.
- **Only writes through Payload invalidate.** Direct database writes (`payload.db.*`, SQL) don't.
  Purge afterwards with `purgeCache()`.
- **Data Payload can't see** (external APIs, values computed from other collections in hooks)
  needs [custom tags or `dependsOn`](invalidation.md).

## Entry points

| Import                               | Main exports                                                                                                                                    | Needs Payload installed                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `payload-cache`                      | `payloadCache`, `purgeCache`, `getTags`, `nextTransport`, `webhookTransport`, `combineTransports`, `waitForInvalidations`, `memoryVersionStore` | Yes: it configures Payload                             |
| `payload-cache/next`                 | `createCache`, `createPublicApiRoute`, `createApiRoute`, `createRevalidateRoute`, `createCheckRoute`, `nextTransport`                           | For `createCache` and the API routes; not for the rest |
| `payload-cache/remote`               | `createRemoteClient`, `coarseTags`                                                                                                              | No                                                     |
| `payload-cache/vercel`               | `vercelTransport`, `vercelEdgeCacheTransport`                                                                                                   | No                                                     |
| `payload-cache/vercel/runtime-cache` | `vercelRuntimeStore`, `vercelRuntimeCacheTransport`, `vercelRuntimeVersionStore` (need `@vercel/functions`)                                     | No                                                     |
| `payload-cache/testing`              | `memoryTransport`, `waitForInvalidations`, `isInvalidatedBy`                                                                                    | In practice: it tests the plugin                       |
| `payload-cache/client`               | `CachePanel` (the plugin registers it)                                                                                                          | It runs in the Payload admin                           |

Every export: [Packages](packages.md). Every option: [Configuration](configuration.md).

## Using a coding agent?

[`docs/agents.md`](agents.md) is a self-contained guide for AI coding agents: rules for choosing a
feature, minimal code for each, wiring checklists, common mistakes and how to verify a setup. It
ships in the npm package, so an agent in your project can read the guide for your installed version
at `node_modules/payload-cache/docs/agents.md`.
