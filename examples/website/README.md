# payload-cache example: website (Cache Components)

A small blog on Payload 3 + Next.js 16 with `cacheComponents: true`. Every page is fully static and
cached; every write in the admin (or REST, GraphQL, Local API) invalidates exactly the pages that
show what changed.

## Run it

```sh
# from the repository root: install the workspace and build the library (the example links it)
bun install
bun run build

cd examples/website
cp .env.example .env          # SQLite by default
bun run seed                  # admin@example.com / password, 3 authors, 4 posts, 1 draft
bun run build && bun run start  # caching only behaves like production in `next build && next start`
```

Outside this repository, replace `"payload-cache": "workspace:*"` in `package.json` with the
published version and install with your package manager.

Open <http://localhost:3000> and the admin at <http://localhost:3000/admin>.

Postgres: set `DATABASE_URI=postgres://…` in `.env`. Run `bun run seed` against it once from your
machine (outside production, Payload pushes the schema), then build. This is also how to deploy
it to Vercel with Neon or Supabase; use migrations for a real project.

MongoDB: set `DATABASE_URI=mongodb://…` (or `mongodb+srv://…` for Atlas) and seed the same way.
Payload needs a replica set for transactions.

## What to look at

| File                                               | What it shows                                                                                                                                                                                                                                              |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/payload.config.ts`                            | `payloadCache()` plugin; SQLite, Postgres or MongoDB from `DATABASE_URI` / `DATABASE_URL`; webhook fallback for scripts; opt-in `read: { tag, http, users }` (and `localApi` for posts and the header); a transport that also expires the `/cms-api` store |
| `src/app/(frontend)/api/payload-cache/route.ts`    | `createRevalidateRoute`: receives invalidations from writes made outside a request                                                                                                                                                                         |
| `src/lib/cms.ts`                                   | `createCache({ config })`: the one reader you import everywhere                                                                                                                                                                                            |
| `src/lib/queries.ts`                               | `'use cache'` + `cacheLife('max')` data functions; `getHeader` uses `'use cache: remote'` (with notes on when to prefer it)                                                                                                                                |
| `src/app/(frontend)/layout.tsx`                    | header global read by a cached component; draft-mode banner in its own `<Suspense>`                                                                                                                                                                        |
| `src/app/(frontend)/posts/[slug]/page.tsx`         | `generateStaticParams` + per-slug static pages; `notFound()` for unpublished posts                                                                                                                                                                         |
| `src/app/(frontend)/posts/[slug]/actions.ts`       | Server Action writing with `context: { payloadCache: { immediate: true } }` (read-your-own-writes)                                                                                                                                                         |
| `src/app/(frontend)/api/preview/route.ts`          | draft mode for logged-in editors; drafts are never stored in the cache                                                                                                                                                                                     |
| `src/collections/Posts.ts`                         | drafts, trash, public read access (`_status: published`) and the admin preview link                                                                                                                                                                        |
| `src/app/(frontend)/plain/page.tsx`                | the home page with plain `payload.find`, `count` and `findGlobal` in `'use cache'`, tagged by `read.tag` instead of `cms`                                                                                                                                  |
| `src/app/(frontend)/plain/[slug]/page.tsx`         | a post page with plain `payload.find`, tagged by `read.tag`                                                                                                                                                                                                |
| `src/app/(frontend)/plain-render/page.tsx`         | plain `payload.find` and `findGlobal` with no directive, cached by the experimental `read.localApi` (collection-level tags)                                                                                                                                |
| `src/app/(frontend)/public-api/[...slug]/route.ts` | `createPublicApiRoute`: anonymous REST reads and GraphQL queries (GET) with CDN cache headers and tags (`read.http`)                                                                                                                                       |
| `src/app/(frontend)/cms-api/[...slug]/route.ts`    | `createApiRoute`: REST and GraphQL for anonymous and signed-in callers, private, with ETags and 304s from a Runtime Cache store (`read.users`)                                                                                                             |
| `src/app/(frontend)/account/page.tsx`              | a signed-in page split for caching: the shared part cached for everyone, the editor's drafts cached per user with `cms.as(user)` in `'use cache: remote'`                                                                                                  |
| `next.config.mjs`                                  | `cacheComponents: true`, `partialPrefetching: false` (see the comment), no `serverExternalPackages`                                                                                                                                                        |

Each cached component renders `<small data-rendered-at="…" data-marker="…">`: the time it last
ran. Reload a page and the value stays the same; edit something it shows and it changes.

Try it:

1. Edit a post title in the admin: that post, `/` and the author's page update (the first reload
   may still show the old title while the new page renders in the background:
   stale-while-revalidate). Other posts keep their `data-rendered-at`.
2. Rename an author: every post by that author updates, the others do not.
3. Unpublish or trash a post: it disappears immediately (take-downs expire hard instead of
   serving stale; on Vercel a request or two may still see it within about a second, see
   `docs/vercel.md`).
4. Edit the Header global: every page updates.
5. Save a draft, then use "Preview" in the admin: you see the draft, visitors still see the
   published post.
6. Click "Like" on a post: the response already shows the new count.
7. Open `/plain` and `/plain/<slug>`: the same pages with plain Local API calls. Every step above
   refreshes them the same way. `/plain-render` has no cache directive at all; `read.localApi`
   caches its reads, and any post or header edit refreshes it.
8. Open `/public-api/posts?where[slug][equals]=hello-world`: the REST answer for a visitor, with
   `CDN-Cache-Control` and `Cache-Tag` headers (on Vercel, `Vercel-CDN-Cache-Control` and
   `Vercel-Cache-Tag`, which the CDN uses and removes).

## Deploy to Vercel

1. Copy the example out of this repository and depend on the published `payload-cache` (see
   above), or deploy the repository with the project's root directory set to `examples/website`.
2. Create a project and add a Postgres database from the Vercel Marketplace (e.g. Neon). The
   example reads its `DATABASE_URL`.
3. Add `PAYLOAD_SECRET` (and, for the webhook fallback, `PAYLOAD_CACHE_SECRET`) as sensitive
   environment variables.
4. From your machine, seed the database once. A non-production `payload run` pushes the
   schema; use migrations for a real project:
   `DATABASE_URI=<unpooled url> PAYLOAD_SECRET=… SEED_ADMIN_PASSWORD=<strong password> bun run seed`
5. Deploy (`vercel deploy --prod`). Set the framework preset to Next.js if the project was
   created before its code.

To invalidate the deployed site from scripts and migrations, run them with
`PAYLOAD_CACHE_WEBHOOK_URL=https://<your-site>/api/payload-cache` and the same
`PAYLOAD_CACHE_SECRET`. Without these, such writes only log their tags.

This exact setup was validated on Vercel; see `e2e/README.md`.

## Payload admin and Cache Components

Payload 3.94 (and the 4.0 betas) support `cacheComponents`: `withPayload` sets
`PAYLOAD_CACHE_COMPONENTS_ENABLED` and the admin root layout wraps itself in `<Suspense>`, so
`next build` accepts the dynamic admin routes. Keep the generated `(payload)` route files as they
are.

## End-to-end tests

`node e2e/run.ts` from the repository root builds this example in a scratch copy and checks all of
the above over HTTP. See `e2e/README.md`.
