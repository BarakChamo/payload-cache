# payload-cache example: streaming (CMS)

The CMS half of a small TV catalogue in two apps: Next.js + Payload (admin, REST API) with
SQLite. The frontend is [`../streaming-web`](../streaming-web), a separate Next.js app without
Payload. Its [README](../streaming-web/README.md) explains the whole setup, how to run both and
what to click.

## What this app does for the frontend

- **Serves the catalogue for caching.** `src/app/cms-api/[...slug]/route.ts` mounts
  `createApiRoute`. Each answer lists its cache tags (`X-Payload-Cache-Tags`) and carries an ETag,
  so the frontend's `payload-cache/remote` client can tag its cached pages and get 304s. Answers
  are private: no CDN keeps them. It serves only `shows` and `episodes`, which have
  `read: { http: true }`; anything else gets a 404.
- **Pushes every catalogue edit.** `webhookTransport` (`src/payload.config.ts`) posts each write's
  tags to the frontend's `/api/payload-cache`, signed with `PAYLOAD_CACHE_SECRET`, after the write
  commits. The frontend then refreshes exactly the pages that showed what changed.
- **Keeps per-viewer data out of the cache.** `viewers` (who signs in on the frontend) and
  `watched` (one row per episode a viewer has watched) aren't tracked
  (`collections: { watched: false, viewers: false }`). The frontend reads and writes them per
  request through Payload's own `/api`, which is never cached, so a click on "watched" or a
  sign-in pushes nothing.

The route has no `store`. A store would answer a repeat request with a 304 without running the
query, but the frontend only asks again when one of its cache entries refreshes, so it would save
little here. It would also need a matching transport (`vercelRuntimeCacheTransport()`) next to the
webhook.

## Collections and access

| Collection | Who reads                                   | Who writes                                     |
| ---------- | ------------------------------------------- | ---------------------------------------------- |
| `shows`    | anyone                                      | editors                                        |
| `episodes` | anyone                                      | editors                                        |
| `viewers`  | editors; a viewer reads only themselves     | editors; a viewer updates only themselves      |
| `watched`  | editors; a viewer reads only their own rows | any signed-in user; a viewer's rows are theirs |
| `users`    | editors (they sign in to the admin)         | editors                                        |

A `beforeValidate` hook writes the signed-in viewer into each `watched` row, so a viewer can't
create rows for someone else.

## Run

See the frontend's [README](../streaming-web/README.md#run-both). In short: `cp .env.example
.env`, `bun run seed`, `bun run build && bun run start` (port 3220), before building the frontend.
The seed creates `admin@example.com`, `alice@example.com` and `bob@example.com`, all with the
password `password`.
