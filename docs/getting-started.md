# Getting started

This guide assumes a Payload app running inside Next.js 16 (the standard `create-payload-app`
layout, with Payload's admin and your frontend in one Next app). For a separate CMS and frontend,
see [A separate frontend](separate-frontend.md). To find the feature for another situation, see
[Which feature do I need?](capabilities.md).

## 1. Install

```bash
npm install payload-cache
```

## 2. Add the plugin

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { payloadCache } from 'payload-cache'

export default buildConfig({
	// ...collections, globals, db, editor
	plugins: [
		// Put it anywhere: it orders itself last so it sees collections other plugins add.
		payloadCache(),
	],
})
```

The defaults track every collection and global except Payload's internal ones. Writes invalidate
in-process with `revalidateTag`, and the admin dashboard gets a small cache panel. See the
[configuration reference](configuration.md) for everything you can change.

## 3. Turn on Cache Components (recommended)

```ts
// next.config.ts
import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
	cacheComponents: true,
	// Recommended for now; see the note below.
	partialPrefetching: false,
})
```

With Cache Components, every read is tagged with exactly what it returned. Without it, the reader
falls back to `unstable_cache` with coarser, collection-level tags. That is still correct but
invalidates more; see [Reading without Cache Components](reading.md#without-cache-components).

> **Never add `payload-cache` to `serverExternalPackages`.** Next.js only enables `cacheTag()` in
> bundled code. An externalized copy can't tag cache entries, so they would never be invalidated.
> The reader detects this and logs a notice once.

**The Payload admin works with Cache Components** on Payload 3.94+ and the 4.0 betas, with the
standard generated `(payload)` route files and `withPayload`. `withPayload` tells the admin layout
to wrap itself in `<Suspense>`.

**Set `partialPrefetching: false` for now.** Next.js 16.5 warns when it's unset. In our end-to-end
tests with it on:

- a page taken down (unpublished, trashed) first answered 200 and streamed the not-found UI;
- an unknown slug answered 200 on its first visit;
- the first request after an `immediate` write served the route's build-time content.

With it off, all three behaved correctly.

Cache Components also has page rules worth knowing:

- `generateStaticParams` must return at least one entry. Return a placeholder when the database is
  empty, e.g. during the first build.
- Await `params` outside any `<Suspense>` boundary, so each URL gets its own prerendered entry.
- Read `draftMode()` inside its own `<Suspense>` boundary.
- `Date.now()` and other non-deterministic values only work inside `"use cache"`.

[`examples/website`](../examples/website) follows all of these.

## 4. Create the reader

```ts
// src/lib/cms.ts
import config from '@payload-config'
import { createCache } from 'payload-cache/next'

export const cms = createCache({ config })
```

`cms` has the same read methods as the Local API: `find`, `findOne`, `findByID`, `findGlobal` and
`count`. Their arguments and return types come from your generated Payload types.

## 5. Read inside `"use cache"`

```tsx
// src/app/(frontend)/posts/[slug]/page.tsx
import { cacheLife } from 'next/cache'
import { notFound } from 'next/navigation'

import { cms } from '@/lib/cms'

async function getPost(slug: string) {
	'use cache'
	cacheLife('days') // a safety net: edits invalidate it long before this expires
	return cms.findOne({ collection: 'posts', depth: 1, where: { slug: { equals: slug } } })
}

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params
	const post = await getPost(slug)
	if (!post) notFound()
	return (
		<article>
			<h1>{post.title}</h1>
		</article>
	)
}
```

You can also put `'use cache'` on the page or a component itself. Tags travel up from any read
inside it to the enclosing cache entries, including the prerendered page.

## 6. Edit something

Open `/admin`, change the post's title and save. The post page and every list showing that post
refresh; with the default soft profile that happens on the next request, in the background. Pages
that don't show the post stay cached.

Turn on debug logging to see the exact tags for every read and write:

```bash
PAYLOAD_CACHE_DEBUG=1 npm run dev
```

## Already using the Local API?

You don't have to switch every read to `cms`. Turn on tagging for plain Local API reads, for all
collections or only some:

```ts
payloadCache({ read: { tag: true } }) // everything
payloadCache({ collections: { posts: { read: { tag: true } } } }) // just posts
```

Then a `payload.find()` inside `"use cache"` is tagged like `cms.find()`. Pass
`overrideAccess: false` so the cached result holds only what visitors may see. See
[Caching without `cms`](without-the-reader.md), which also covers CDN caching for REST and an
experimental mode for pages without `"use cache"`.

## What next

- Lists, layouts, pages with personal parts, classic ISR: see
  [Caching your pages](caching-pages.md).
- Scripts, seeds and jobs write outside a request. Choose a [fallback](transports.md#fallbacks) so
  their changes still invalidate.
- Deploying to Vercel? Read [Deploying on Vercel](vercel.md).
- Using draft previews or localization? Read
  [Drafts, preview and localization](drafts-and-localization.md).
