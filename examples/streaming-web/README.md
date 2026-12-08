# payload-cache example: streaming (frontend)

A small TV catalogue in two apps: this one is the frontend, a plain Next.js 16 app with Cache
Components that does **not** run Payload. The CMS is [`../streaming-cms`](../streaming-cms), a
separate Next.js + Payload app. This is the setup of
[A separate frontend](../../docs/separate-frontend.md).

The frontend depends on `payload-cache` for two things only: `payload-cache/remote` (the client
that reads the CMS) and `createRevalidateRoute` from `payload-cache/next` (the route that receives
the CMS's pushes). Neither loads Payload.

## What is cached, and what isn't

**Cached once, for everyone: the catalogue.** The home page (all shows) and each show page (the
show and its episode list) read the CMS through `payload-cache/remote` inside `"use cache"`
functions (`src/lib/cms.ts`). The CMS's `/cms-api` lists each answer's cache tags, and the client
tags the cache entry with them. Both pages are prerendered (Partial Prerendering): anonymous
visitors, Alice and Bob get the same cached HTML.

**Per viewer, not cached: which episodes you've watched.** Each episode on a show page leaves a
small `<Suspense>` hole. Per request, it asks the CMS's own `/api/watched` with the viewer's
token, and fills the hole with a "Watched ✓" or "Mark watched" button. The CMS's access rules
return only that viewer's rows. The cached list never depends on the viewer; only the marks do.

Why the marks aren't cached: they're tiny, personal, and change every time someone clicks. A
cached copy would be one entry per viewer, refreshed on every click, so it would save almost
nothing. Reading them on each request is simpler and always correct. They're read from Payload's
`/api` (which nothing caches), not through the remote client, because `/cms-api` only serves
collections the cache tracks, and `watched` deliberately isn't tracked (see the CMS's config).

## How an edit reaches the frontend

1. An editor changes an episode in the CMS admin.
2. The CMS works out which cache tags the change affects (that episode, its changed fields) and
   `webhookTransport` posts them to this app's `/api/payload-cache`, signed with the shared
   `PAYLOAD_CACHE_SECRET`.
3. `createRevalidateRoute` (`src/app/api/payload-cache/route.ts`) checks the signature and calls
   `revalidateTag` for each tag. Exactly the cached reads that showed the episode expire: its
   show page, not the home page, not the other shows.
4. The next visitor still gets the old page once (stale-while-revalidate) while it renders again;
   the request after that shows the edit.

`cacheLife('hours')` is the fallback: if a push is ever lost, the page refreshes within the hour.

Toggling "watched" sends nothing to the frontend: the CMS doesn't track that collection, and the
toggle's Server Action only calls `refresh()`, which re-renders the page without expiring any
cache entry.

## Signing in

The frontend has its own sign-in form (`src/app/layout.tsx`, `src/app/actions.ts`). Its Server
Action posts the email and password to the CMS's `/api/viewers/login` and keeps the returned token
in an httpOnly cookie on the frontend's own origin, so the two apps need no shared domain. Every
per-viewer request sends it to the CMS as `Authorization: JWT <token>`, and the CMS checks it.

## Run both

The frontend prerenders its pages from the CMS while it builds, so **the CMS must be running when
you build the frontend** (otherwise `next build` fails on the first read).

```sh
# from the repository root: install the workspace and build the library (the examples link it)
bun install
bun run build

# 1. the CMS, on http://localhost:3220
cd examples/streaming-cms
cp .env.example .env          # set PAYLOAD_CACHE_SECRET to a random value of 32+ characters
bun run seed                  # admin, alice and bob (password: password), 3 shows
bun run build && bun run start

# 2. the frontend, on http://localhost:3221 (in another terminal)
cd examples/streaming-web
cp .env.example .env          # the same PAYLOAD_CACHE_SECRET as the CMS
bun run build && bun run start

# 3. check it (with both running)
bun run smoke
```

After re-seeding the CMS, rebuild the frontend: the seed sends no pushes.

Outside this repository, depend on the published `payload-cache` instead of `workspace:*`. Payload
is an optional peer dependency, so it isn't installed into this app.

## What to click

Each cached part shows `rendered <time>` at the bottom (`data-rendered-at`): it stays the same
while the page comes from the cache.

1. Open <http://localhost:3221/shows/lighthouse-keepers>. No buttons: you're signed out.
2. Sign in as `alice@example.com` / `password`. Episodes 1 and 2 show "Watched ✓". The `rendered`
   time hasn't changed: the list is the same cached copy.
3. Click "Mark watched" on episode 4. Its mark flips; the `rendered` time still doesn't change.
4. Sign out and sign in as `bob@example.com`: only episode 3 is watched.
5. In the CMS admin (<http://localhost:3220/admin>, `admin@example.com` / `password`), rename an
   episode of this show. Reload the show page twice: the new title, and a new `rendered` time, for
   everyone. The other shows and the home page keep theirs.

## Files

| File                                 | What it shows                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `src/lib/cms.ts`                     | `createRemoteClient` in `"use cache"` functions for the catalogue; per-request reads of the viewer and their marks |
| `src/app/shows/[slug]/page.tsx`      | The cached episode list with a per-request `<Suspense>` hole for each episode's mark                               |
| `src/app/page.tsx`                   | The cached home page                                                                                               |
| `src/app/actions.ts`                 | Sign in (token in an httpOnly cookie), sign out, and the watched toggle (`refresh()`, no cache expiry)             |
| `src/app/api/payload-cache/route.ts` | `createRevalidateRoute`: receives the CMS's signed pushes                                                          |
| `scripts/smoke.ts`                   | Checks all of the above over HTTP                                                                                  |
