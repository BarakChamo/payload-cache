# payload-cache example: streaming

A tiny TV streaming service on Payload 3 + Next.js 16 with Cache Components, in one app. It shows
how to cache what everyone sees once, while each viewer still sees their own progress on the same
page.

- **Cached once, for everyone:** the catalogue (`/`) and each show page with its episode list
  (`/shows/[slug]`). They're read through the `cms` reader inside `"use cache"`, tagged with
  exactly the shows and episodes they show, and refreshed when an editor changes one of them.
- **Per viewer, not cached:** which episodes the signed-in viewer has watched, and the
  "Mark watched" buttons. This renders on every request inside `<Suspense>`, from the viewer's
  session, with a plain Local API read that uses the viewer's own access.

Watch history changes on every click and only matters to one person. Caching it per viewer would
save one small indexed query per page view and add an invalidation path to get right. So it's
read fresh, and the plugin doesn't track the `watched` collection at all: a click sends no
invalidation, and the cached catalogue stays cached.

## Run it

```sh
# from the repository root: install the workspace and build the library (the example links it)
bun install
bun run build

cd examples/streaming
cp .env.example .env          # SQLite
bun run seed                  # admin, two viewers, 3 shows
bun run build && bun run start  # http://localhost:3210; caching only behaves like this after a build
bun run smoke                 # in another terminal: checks everything below over HTTP
```

Accounts (all with password `password`):

- `alice@example.com`: a viewer who watched Night Shift S1E1 and S1E2, and Deep Field S1E1;
- `bob@example.com`: a viewer who watched Night Shift S1E3;
- `admin@example.com`: an editor, for the admin at `/admin`.

Outside this repository, replace `"payload-cache": "workspace:*"` in `package.json` with the
published version.

## How the page is split

`/shows/[slug]` is a Partial Prerendering page. `next build` lists it as `◐` with a one-day
revalidate:

1. The static shell and the cached `ShowView` (show, description, every episode) are prerendered
   and served the same to everyone. Its `data-rendered-at` timestamp is the same for every
   visitor.
2. Each episode row has an empty slot. The page fills it with a `<Suspense>`-wrapped
   `WatchedMark` and passes the slots into `ShowView` as a prop. A `"use cache"` component passes
   JSX props through without rendering them or adding them to its cache key, so the list stays one
   shared entry while the marks stream into it, per request.
3. `WatchedMark` reads the session (`payload.auth`), loads the viewer's watched episodes with
   `overrideAccess: false` (once per request, through React's `cache()`), and renders
   "✓ Watched" or "Mark watched". Anonymous visitors get nothing.

No client JavaScript is involved: the marks are server-rendered HTML streamed into place. The
alternative, a separate "watched" strip next to the list, is simpler still but doesn't put the mark
on the episode.

## What to look at

| File                                       | What it shows                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `src/payload.config.ts`                    | `payloadCache({ collections: { watched: false } })`: shows and episodes tracked, watch history not |
| `src/lib/queries.ts`                       | The catalogue reads: `cms` inside `"use cache"`                                                    |
| `src/app/(frontend)/shows/[slug]/page.tsx` | The cached `ShowView`, the per-request `WatchedMark` slots, and how they're combined               |
| `src/lib/viewer.ts`                        | The session check and the uncached, per-viewer watch history read                                  |
| `src/app/(frontend)/actions.ts`            | Sign in and out (`login` and `logout` from `@payloadcms/next/auth`), and the "watched" toggle      |
| `src/collections/Watched.ts`               | Access rules: a viewer reads, creates and deletes only their own rows                              |
| `scripts/smoke.mjs`                        | The HTTP checks, against a running `next start`                                                    |

## Try it

1. Open `/shows/night-shift` signed out, then sign in as alice, then as bob (sign out between). The
   episode list's `rendered …` timestamp is the same each time; only the buttons differ.
2. As alice, click "Mark watched". The button flips; the timestamp doesn't. With
   `PAYLOAD_CACHE_DEBUG=1` the server logs no invalidation for the click.
3. In the admin, rename a Night Shift episode. Reload `/shows/night-shift`: the first reload may
   still show the old title while the page re-renders (stale-while-revalidate), the next shows the
   new one with a new timestamp, for everyone. `/shows/small-claims` keeps its timestamp.
