# Examples

Five example apps show payload-cache end to end: two blogs that differ in how Next.js caches them,
and a TV catalogue with signed-in viewers, in one app and split into a CMS and a separate frontend.
To pick a feature first, see [Which feature do I need?](capabilities.md).

The two blogs have the same content model, seed script and pages:

- posts, authors and categories, with drafts and trash;
- a header global;
- a home page, post pages and author pages.

How each example caches:

| Example                                                                     | Next.js caching                                                                            | Tags                                    | Pick it when                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------- |
| [`examples/website`](../examples/website)                                   | Cache Components: `"use cache"`, `"use cache: remote"`, Partial Prerendering               | Precise: document, field and value tags | You're starting a project or can turn on Cache Components |
| [`examples/without-cache-components`](../examples/without-cache-components) | Classic ISR (`generateStaticParams` + `revalidate`), reads wrapped in `unstable_cache`     | Collection-level                        | You can't turn on Cache Components yet                    |
| [`examples/streaming`](../examples/streaming)                               | Cache Components, Partial Prerendering; a per-viewer part streamed per request, not cached | Precise                                 | Shared content and a small per-user part on one page      |
| [`examples/streaming-cms` + `-web`](#two-apps-a-separate-frontend)          | Cache Components in a frontend without Payload; the CMS pushes edits by webhook            | Precise                                 | The frontend is a separate app (another project or team)  |

The data-access code is the same in both blogs. Moving from the second to the first takes a config
change and some `"use cache"` directives.

## Run one

```bash
# from the repository root: install the workspace and build the library (the examples link it)
bun install
bun run build

cd examples/website           # or examples/without-cache-components
cp .env.example .env          # SQLite by default
bun run seed                  # admin@example.com / password
bun run build && bun run start  # caching only behaves like production after a build
```

The examples depend on `payload-cache` as `workspace:*`. In a copy outside this repository, depend
on the published version instead. The end-to-end suite installs the packed tarball, exactly as
users do.

Open <http://localhost:3000>, and the admin at `/admin`.

**Databases.** `DATABASE_URI` chooses the database:

- `file:` for SQLite;
- `postgres://` for Postgres, e.g. Neon or Supabase;
- `mongodb://` or `mongodb+srv://` for MongoDB, which needs a replica set.

On Vercel the examples also read the `DATABASE_URL` that the Neon integration sets.

## `examples/website`

| File                                               | What it shows                                                                                                                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/payload.config.ts`                            | `payloadCache()` with the opt-in `read` options; `combineTransports(nextTransport(), vercelRuntimeCacheTransport())` for the `/cms-api` store; a webhook fallback for scripts |
| `src/lib/cms.ts`                                   | `createCache({ config })`: the one reader you import everywhere                                                                                                               |
| `src/lib/queries.ts`                               | `"use cache"` data functions, and a `"use cache: remote"` header read                                                                                                         |
| `src/app/(frontend)/posts/[slug]/page.tsx`         | Static pages per slug; `notFound()` for unpublished posts                                                                                                                     |
| `src/app/(frontend)/posts/[slug]/actions.ts`       | A Server Action with `immediate: true`, so its response shows the new value                                                                                                   |
| `src/app/(frontend)/api/preview/route.ts`          | Draft mode for logged-in editors; drafts never enter the cache                                                                                                                |
| `src/app/(frontend)/api/payload-cache/route.ts`    | `createRevalidateRoute`: receives invalidations from writes outside a request                                                                                                 |
| `src/app/(frontend)/plain/page.tsx`                | The home page with plain `payload.find()`, `count()` and `findGlobal()` in `"use cache"`, tagged by the opt-in `read: { tag: true }`                                          |
| `src/app/(frontend)/plain/[slug]/page.tsx`         | The post page with plain `payload.find()` in `"use cache"`, tagged by the opt-in `read: { tag: true }`                                                                        |
| `src/app/(frontend)/plain-render/page.tsx`         | Plain `payload.find()` and `findGlobal()` with no cache directive at all, cached by the experimental `read: { localApi: true }`; Next.js still prerenders it                  |
| `src/app/(frontend)/public-api/[...slug]/route.ts` | `createPublicApiRoute`: anonymous REST reads and GraphQL queries (GET) with CDN cache headers (`read: { http: true }`)                                                        |
| `src/app/(frontend)/cms-api/[...slug]/route.ts`    | `createApiRoute`: REST and GraphQL for anonymous and signed-in callers, private, with ETags and 304s from Runtime Cache (`read: { users: true }`)                             |
| `src/app/(frontend)/account/page.tsx`              | A signed-in page split for caching: the shared part cached for everyone, the editor's drafts cached per user with `cms.as(user)` in `"use cache: remote"`                     |
| `next.config.mjs`                                  | `cacheComponents: true`, `partialPrefetching: false`                                                                                                                          |

Every cached component renders a `data-rendered-at` timestamp. Reload a page and it stays the same;
edit something the component shows and it changes. Try these:

1. **Edit a post title.** That post, the home page and the author's page update. Other posts keep
   their timestamps.
2. **Rename an author.** Every post by that author updates; the others don't.
3. **Unpublish or trash a post.** It disappears right away.
4. **Edit the header global.** Every page updates.
5. **Preview a draft from the admin.** You see the draft, while visitors still get the published
   page.
6. **Click "Like" on a post.** The response already shows the new count.

The example's [README](../examples/website/README.md) covers deploying to Vercel and the webhook
fallback.

## `examples/without-cache-components`

The same blog with `cacheComponents` off. The reader notices that `cacheTag` isn't available and
caches each read with `unstable_cache`, tagged per collection and global. Writes invalidate those
tags, and the ISR pages that used them re-render. Any post edit refreshes every page that read
posts. That's coarser, but still correct.

`/plain` and `/plain/[slug]` show the experimental `read: { localApi: true }`: ISR pages that call
`payload.find()`, `count()` and `findGlobal()` directly, with no `cms` and no cache directive, and
still refresh on edits. `/public-api` works here too: `read.http` doesn't need Cache Components.

See its [README](../examples/without-cache-components/README.md).

## `examples/streaming`

A third, smaller app with a different content model: a TV catalogue of shows and episodes, with
viewers who sign in and mark episodes watched. It runs on <http://localhost:3210>.

- **The catalogue is cached once for everyone.** The home page and each show page with its
  episode list read through `cms` inside `"use cache"`.
- **Each viewer's watched marks are not cached.** They render per request inside `<Suspense>`,
  from the session, with a plain Local API read under the viewer's access. The page passes them
  into the cached episode list as JSX slots, so the list stays one shared entry.
- **A "watched" click invalidates nothing.** The plugin doesn't track the `watched` collection
  (`collections: { watched: false }`). An editor's change to a show or episode refreshes exactly
  the pages that show it.

`bun run smoke` checks all of this over HTTP against `next start`. See its
[README](../examples/streaming/README.md).

## Two apps: a separate frontend

The same catalogue split in two, as in [A separate frontend](separate-frontend.md):
[`examples/streaming-cms`](../examples/streaming-cms) runs Payload (admin and API, port 3220), and
[`examples/streaming-web`](../examples/streaming-web) is a plain Next.js app without Payload, on
port 3221, that depends only on `payload-cache/remote` and `createRevalidateRoute`.

- **The catalogue is cached once for everyone** in the frontend: `payload-cache/remote` reads the
  CMS's `createApiRoute` inside `"use cache"` and tags the entries with the CMS's tags.
- **Edits are pushed.** The CMS's `webhookTransport` posts each write's tags to the frontend's
  `createRevalidateRoute`, which expires exactly the affected pages.
- **Watched marks are per request, not cached.** The frontend signs viewers in against the CMS,
  keeps the token in an httpOnly cookie on its own origin, and reads and writes each viewer's
  rows through Payload's `/api` with it.

The frontend prerenders from the CMS while it builds, so start the CMS first:

```bash
# from the repository root, after `bun install && bun run build`
cd examples/streaming-cms && cp .env.example .env    # set PAYLOAD_CACHE_SECRET
bun run seed && bun run build && bun run start
# in another terminal
cd examples/streaming-web && cp .env.example .env    # the same PAYLOAD_CACHE_SECRET
bun run build && bun run start
# in a third terminal, from examples/streaming-web
bun run smoke                                        # checks it over HTTP
```

See the frontend's [README](../examples/streaming-web/README.md) for what to click.

## Tested

Both blogs, including the `/plain` pages and `/public-api`, run in CI under
`next build && next start` on Payload 3, Payload 4 beta (website only), SQLite, Postgres and
MongoDB, through the [end-to-end suite](../e2e/README.md). Both were also deployed to Vercel with
Neon Postgres and passed the same suite. The streaming examples aren't run in CI; check them with
their `bun run smoke` scripts.
