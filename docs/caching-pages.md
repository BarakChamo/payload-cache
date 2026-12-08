# Caching your pages

Next.js caches pages; payload-cache makes sure each cached page carries the tags of the data it
shows, so writes re-render exactly the pages that showed the change. Your part is telling Next.js
what to cache. This page has the recipes.

**How tags reach a page.** A read inside a cache scope (`"use cache"`, or `unstable_cache` on
classic ISR) gets tags from `cms`, or from the plugin with
[`read.tag`](without-the-reader.md#tag-plain-local-api-reads) or
[`read.localApi`](without-the-reader.md#local-api-caching-experimental). Next.js copies those tags
onto every enclosing cache entry, up to the prerendered page. A write invalidates the tags; the next
visit gets the old page while it re-renders in the background (edits), or a fresh render
(takedowns).

**A read outside any cache scope isn't cached**, so the page that contains it renders on every
request. It's never stale, just never cached. With `read.tag` on, the plugin says so once per route
and collection in development:

```text
[payload-cache] find(posts) on /(frontend)/posts/[slug]/page ran outside "use cache", so it is not cached …
```

## With Cache Components

### A page per document

```tsx
// app/(frontend)/posts/[slug]/page.tsx
import { cacheLife } from 'next/cache'
import { notFound } from 'next/navigation'

import { cms } from '@/lib/cms'

async function getPost(slug: string) {
	'use cache'
	cacheLife('max') // a safety net; writes invalidate it
	return cms.findOne({ collection: 'posts', depth: 2, where: { slug: { equals: slug } } })
}

export async function generateStaticParams() {
	const slugs = await getPublishedSlugs() // a "use cache" function, like getPost
	return slugs.map((slug) => ({ slug }))
}

export default async function PostPage({ params }: PageProps<'/posts/[slug]'>) {
	const { slug } = await params
	const post = await getPost(slug)
	if (!post) notFound()
	return <Post post={post} />
}
```

- The page is prerendered with `getPost`'s tags: the post, its author and categories (`depth: 2`),
  and the slug query.
- `generateStaticParams` is optional. Slugs it doesn't list render on the first visit and are cached
  from then on.
- A cached "not found" carries the slug query's tags, so publishing a post with that slug replaces
  the 404.
- Unpublishing, trashing or deleting expires the page immediately.
- `getPost` reads through `cms`, so its `'max'` is lowered to `read.maxAge` (a day). A component
  that wraps `getPost` in its own `"use cache"` keeps the `cacheLife` it sets: use `'days'` or less
  there, or a missed purge can outlive the cap.

With plain Local API calls and `read.tag`, write `getPost` the same way with
`(await getPayload({ config })).find(...)` and `overrideAccess: false`.

### Lists and pagination

Cache the list as a function of plain arguments, so every page of results is its own entry:

```tsx
async function getPage(page: number) {
	'use cache'
	cacheLife('max')
	return cms.find({ collection: 'posts', depth: 1, limit: 10, page, sort: '-publishedAt' })
}
```

`searchParams` make a page dynamic. To prerender page 2, 3…, put the number in the path
(`/blog/page/[n]`). To keep `?page=2`, read `searchParams` in the page and pass the number to
`getPage` inside `<Suspense>`. The list itself is still cached; only the page shell renders per
request.

A list is invalidated when a document joins or leaves it (publish, unpublish, trash, a filter value
changing), when a listed document changes, or when a sort field changes.

### Shared layout data

Data every page shows, such as a header global or the navigation, belongs in a cached function used
by the layout. `"use cache: remote"` shares the entry across server instances (on Vercel: the
Runtime Cache):

```tsx
async function getHeader() {
	'use cache: remote'
	cacheLife('max')
	return cms.findGlobal({ slug: 'header', depth: 1 })
}
```

Editing the header re-renders every page, which is correct since every page shows it.

### Pages with personal parts

Cookies, headers and `searchParams` can't be read inside `"use cache"`. Keep them out of the cached
parts and wrap the dynamic part in `<Suspense>`:

```tsx
export default async function PostPage({ params }: PageProps<'/posts/[slug]'>) {
	const { slug } = await params
	return (
		<>
			<CachedPost slug={slug} /> {/* "use cache" inside: prerendered, invalidated by tags */}
			<Suspense fallback={null}>
				<Greeting /> {/* reads cookies(): renders per request */}
			</Suspense>
		</>
	)
}
```

With Partial Prerendering the cached parts are served as a static shell and the dynamic parts stream
in. To cache the personal part too, per user, see [Signed-in users](signed-in-users.md).

### Drafts and preview

Next.js draft mode skips every cache, so previews always render fresh. `cms` reads drafts in draft
mode on its own. Plain Local API reads need `draft: true` there, and must not run with `draft: true`
inside `"use cache"` outside draft mode. See
[Drafts, preview and localization](drafts-and-localization.md).

## With classic ISR (Cache Components off)

```tsx
export const revalidate = 86400 // a safety net; writes invalidate earlier

export default async function PostPage({ params }: PageProps<'/posts/[slug]'>) {
	const { slug } = await params
	const post = await cms.findOne({
		collection: 'posts',
		depth: 1,
		where: { slug: { equals: slug } },
	})
	if (!post) notFound()
	return <Post post={post} />
}
```

`cms` wraps each read in `unstable_cache` with collection-level tags, and the ISR page inherits
them. Plain `payload.find()` works the same with the experimental
[`read.localApi`](without-the-reader.md#local-api-caching-experimental). Either way, editing any
post refreshes every page that read posts. That's coarser than with Cache Components, but still
correct.

## Checking that a page is cached

Caching only behaves like production after `next build && next start`.

- **Render markers.** Render `Date.now()` inside a cached component (as the examples do with
  `data-rendered-at`). The same value on reload means the page came from the cache; a new value
  after an edit means it was invalidated.
- **Headers.** `x-nextjs-cache: HIT` locally; on Vercel, `x-vercel-cache: HIT` or `PRERENDER`.
- **Logs.** `PAYLOAD_CACHE_DEBUG=1` logs every read with its tags, and every write with the tags it
  invalidated. With `read.tag`, uncached page reads are logged too.

## Converting an existing app

Turning on Cache Components makes Next.js report every page whose data isn't cached or behind
`<Suspense>` at build time. Next.js's
[Migrating to Cache Components guide](https://nextjs.org/docs/app/guides/migrating-to-cache-components)
walks through fixing them. Do it route by route:

1. Turn on `read.tag` for the collections those routes read, so your existing `payload.find()` calls
   are tagged as soon as they're inside `"use cache"`.
2. Mark the data functions or components `"use cache"`, and add `overrideAccess: false`.
3. Build, and fix what's left: the plugin's development notice lists reads that are still uncached.
