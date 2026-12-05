# payload-cache example: without Cache Components

The same blog as [`../website`](../website), with `cacheComponents` **off**: classic ISR pages
(`generateStaticParams` + `revalidate`) and no `'use cache'`. The `cms` reader notices that
`cacheTag` is unavailable and caches each read with `unstable_cache`, tagged per collection and
global. Writes invalidate those tags and the ISR pages that used them re-render.

Use this when you cannot turn on Cache Components yet. The trade-off is granularity: any post
edit refreshes every page that read posts (in the Cache Components example only the pages that
show the edited post do). The data-access code is the same, so switching later is a config change
plus `'use cache'` directives.

## Run it

```sh
bun install && bun run build   # from the repository root: the workspace and the library
cd examples/without-cache-components
cp .env.example .env
bun run seed
bun run build && bun run start
```

Outside this repository, depend on the published `payload-cache` instead of `workspace:*`.

## What to look at

- `next.config.mjs`: no `cacheComponents`.
- `src/lib/queries.ts`: plain async functions calling `cms.*` (no directives).
- `src/app/(frontend)/posts/[slug]/page.tsx`: `generateStaticParams` + `export const revalidate`.
- `src/app/(frontend)/plain/page.tsx` and `plain/[slug]/page.tsx`: the same pages with plain
  `payload.find`, `count` and `findGlobal` and no directive. The experimental
  `read: { localApi: true }` in `src/payload.config.ts` caches those reads while the page renders,
  with collection-level tags, so the ISR pages refresh on edits like the `cms` ones.
- `src/app/(frontend)/public-api/[...slug]/route.ts`: `createPublicApiRoute` (`read.http`), with
  GraphQL over GET, works without Cache Components too.
- Each page renders `data-rendered-at`: the time the ISR page was generated.

End-to-end: `node e2e/run.ts --example without-cache-components` from the repository root.
