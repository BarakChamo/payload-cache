# Payload 3 and Payload 4

payload-cache supports Payload `^3.80.0` and Payload `4.0.0` betas with one package. The test suite,
including the invalidation oracle, runs against both (3.94.2 and 4.0.0-beta.12) on SQLite, Postgres
and MongoDB.

## Differences that affect you

|                                 | Payload 3                                                  | Payload 4                                             |
| ------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| Local API access default        | `overrideAccess: true`                                     | `overrideAccess: false`                               |
| What the reader does            | reads as an anonymous visitor (`access: 'public'`) on both | same                                                  |
| Per-locale publishing           | no                                                         | yes: visibility is tracked per locale                 |
| Running jobs (`'job'` fallback) | no access check by default                                 | give `jobs.access.run` to the caller (e.g. your cron) |

Because the reader defaults to public access on both versions, upgrading from 3 to 4 doesn't change
what your cached pages contain. The plugin's own snapshot reads always override access, because they
must see every change.

If your Payload 3 frontend relied on the Local API overriding access (collections with restrictive
`read` access shown on public pages), use `createCache({ config, access: 'override' })`. Better,
give those collections a `read` rule that allows anonymous reads of public documents.

## Next.js and Cache Components

Both versions run on Next.js 16. The reader detects whether `cacheComponents` is on:

- **On:** exact tags through `cacheTag` inside `"use cache"`.
- **Off:** `unstable_cache` with coarser tags, plus a one-time notice in the server log.

The Payload admin works with `cacheComponents: true` on both 3.94.2 and 4.0.0-beta.12, unchanged;
see [Getting started](getting-started.md#3-turn-on-cache-components-recommended). The website
example runs on both versions by changing only the version numbers, and the end-to-end suite passes
on both with SQLite, Postgres and MongoDB.

| Verified combination                               | Unit + integration (oracle)                            | End-to-end (`next build && next start`) | On Vercel         |
| -------------------------------------------------- | ------------------------------------------------------ | --------------------------------------- | ----------------- |
| Payload 3.94.2, SQLite / Postgres / MongoDB        | ✓ / ✓ / ✓                                              | ✓ / ✓ / ✓                               | Postgres (Neon) ✓ |
| Payload 4.0.0-beta.12, SQLite / Postgres / MongoDB | ✓ / ✓ / ✓                                              | ✓ / ✓ / ✓                               | —                 |
| Payload 3.94.2 without Cache Components            | ✓ (oracle: `unstable_cache` and `read.localApi` paths) | ✓ / ✓ / ✓                               | Postgres (Neon) ✓ |

The opt-in `read` options (`tag`, `http`, `localApi`) are covered in every row above, Vercel
included: both examples passed the end-to-end suite on Vercel with them on, including CDN caching
and purging of `/public-api` (see [e2e/README.md](../e2e/README.md#results-on-vercel-2026-12-04)).
