# payload-cache

Precise, automatic caching for [Payload CMS](https://payloadcms.com) on Next.js 16 and Vercel.

- **Cache data, not just pages.** Every Payload read on your frontend is tagged with exactly the documents, fields and queries it depends on. It works with `"use cache"`, `"use cache: remote"`, ISR, Partial Prerendering and the Vercel Runtime Cache.
- **Invalidation you don't write.** A plugin watches every create, update, publish, unpublish, trash, restore and delete. It works out which cached reads the write could have changed and invalidates only those, through `revalidateTag`, a signed webhook or the Vercel API.
- **Correct by default.** Cached reads run as an anonymous visitor, drafts are never cached, and access rules are respected. Writes that can't be invalidated in-process fall back to a job or a remote transport, never silently.
- **Payload 3 and Payload 4 beta**, on SQLite, Postgres and MongoDB. Next.js 16 with or without Cache Components.

```ts
// payload.config.ts
import { payloadCache } from 'payload-cache'

export default buildConfig({
  // ...
  plugins: [payloadCache()],
})
```

```ts
// lib/cms.ts
import config from '@payload-config'
import { createCache } from 'payload-cache/next'

export const cms = createCache({ config })
```

```tsx
// app/posts/[slug]/page.tsx
import { cms } from '@/lib/cms'

async function getPost(slug: string) {
  'use cache'
  return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } }, depth: 1 })
}

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
  const post = await getPost((await params).slug)
  // ...
}
```

That's the whole setup. Edit the post and its page refreshes. So does the home page listing it, and every page showing its author if you rename the author. A page showing an unrelated post stays cached.

## How it compares

| | payload-cache | Typical `revalidatePath` hooks / existing plugins |
|---|---|---|
| What gets cached | Data reads and pages | Pages |
| How dependencies are found | Automatically, from what each read returned and queried, including relationships, uploads, joins, blocks and Lexical | You list paths or tags by hand per collection |
| Invalidation granularity | Document, field, query value, locale | Path or collection |
| Unrelated edits | Leave cached entries alone (field and value tags) | Usually purge the collection or the whole site |
| Publish/unpublish, trash, drafts | Handled, including list membership | Often missed (stale lists, leaked drafts) |
| Writes outside a request (seeds, jobs) | Fall back to a job, webhook or Vercel API | Throw or are silently lost |
| Next.js 16 `"use cache"` / Cache Components | Native, with an `unstable_cache` fallback when off | Mostly `revalidatePath` |

## Documentation

1. [Getting started](docs/getting-started.md)
2. [How it works](docs/concepts.md): tags, soft and hard invalidation, what each write expires
3. [Reading data](docs/reading.md): `createCache`, `"use cache"`, remote and private caches, without Cache Components, key-value stores
4. [Invalidation](docs/invalidation.md): request flags, custom tags, `dependsOn`, purging, the admin panel
5. [Transports](docs/transports.md): in-process, webhook, Vercel API, fallbacks and jobs
6. [Drafts, preview and localization](docs/drafts-and-localization.md)
7. [Deploying on Vercel](docs/vercel.md)
8. [Configuration reference](docs/configuration.md)
9. [Payload 3 and Payload 4](docs/payload-versions.md)
10. [Testing and debugging](docs/testing-and-debugging.md)
11. [Migrating](docs/migrating.md) from the website template, `revalidatePath` hooks or other plugins
12. [Limits and FAQ](docs/faq.md)

## Examples

- [`examples/website`](examples/website): Payload + Next.js 16 with Cache Components. It shows cached pages and components, `"use cache: remote"`, draft preview, a Server Action with read-your-own-writes, and a webhook fallback for scripts.
- [`examples/without-cache-components`](examples/without-cache-components): classic ISR with the automatic `unstable_cache` fallback.

## Verified

- **Unit tests** cover tag computation, the reader in every mode, transports, the dispatcher and the plugin wiring.
- **Integration tests** run against real Payload 3.94 and 4.0 beta, each on SQLite, Postgres and MongoDB. They include a randomized invalidation oracle: no stale read across thousands of checks.
- **End-to-end tests** run both examples under `next build && next start`, on SQLite, Postgres and MongoDB, with Payload 3 and Payload 4. They include a concurrency "race hammer" for in-flight renders.
- **On Vercel**, both examples were deployed with Neon Postgres and passed the full suite, with the in-process transport and with `vercelTransport` (REST API). See [`e2e/`](e2e) and [Deploying on Vercel](docs/vercel.md#behaviour-observed-on-vercel).

Background is in the [design proposal](docs/proposal.md) and the [Vercel platform spike report](docs/spikes.md).

## Packages

| Import | For |
|---|---|
| `payload-cache` | The Payload plugin, `purgeCache`, `getTags`, transports |
| `payload-cache/next` | `createCache` (the cached reader), `createRevalidateRoute`, `nextTransport` |
| `payload-cache/vercel` | `vercelTransport` (REST API) |
| `payload-cache/vercel/runtime-cache` | `vercelRuntimeStore` / `vercelRuntimeCacheTransport` (needs `@vercel/functions`) |
| `payload-cache/testing` | `memoryTransport`, `waitForInvalidations`, `isInvalidatedBy` |
| `payload-cache/client` | The admin dashboard panel (registered automatically) |

## Requirements

- `payload` 3.80+ or 4.0 beta
- `next` 16.x (Cache Components recommended)
- `react` 19
- Node.js 20.9+

## Development

```bash
cd packages/payload-cache
npm install
npm run typecheck
npm run test:unit
PC_DB=sqlite npm run test:integration     # also: postgres, mongo (see test/fixtures/config.ts)
cd ../../compat/payload4 && npm install && PC_DB=sqlite npm test   # Payload 4 beta
```

The integration suite includes a randomized **invalidation oracle**. It runs about 75 cached queries over many locales and shapes, makes random writes of 33 kinds, and checks that every read whose result changed was invalidated. It runs on Payload 3 and Payload 4 against all three databases.

## License

MIT
