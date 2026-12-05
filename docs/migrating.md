# Migrating

## From the Payload website template

The official website template revalidates by hand. `afterChange` and `afterDelete` hooks on each
collection call `revalidatePath` (and `revalidateTag('posts-sitemap')`), globals use
`unstable_cache` helpers with `revalidateTag('global_header')`, and pages call `getPayload()`
directly.

1. **Install the plugin** and remove the hand-written revalidation hooks:
   - `src/collections/Posts/hooks/revalidatePost.ts`
   - `src/collections/Pages/hooks/revalidatePage.ts`
   - `src/Header/hooks/revalidateHeader.ts`, `src/Footer/hooks/revalidateFooter.ts`
   - and the `hooks: { afterChange: [...], afterDelete: [...] }` entries that use them.

   You can also drop `context: { disableRevalidate: true }` from the seed script. With a
   [fallback](transports.md#fallbacks), seeding invalidates correctly; without one it only logs.

2. **Create the reader** in `src/lib/cms.ts` (see
   [Getting started](getting-started.md#4-create-the-reader)).

3. **Replace reads.** For example, `src/app/(frontend)/posts/[slug]/page.tsx`:

   ```ts
   // before
   const queryPostBySlug = cache(async ({ slug }: { slug: string }) => {
   	const { isEnabled: draft } = await draftMode()
   	const payload = await getPayload({ config: configPromise })
   	const result = await payload.find({
   		collection: 'posts',
   		draft,
   		limit: 1,
   		overrideAccess: draft,
   		pagination: false,
   		where: { slug: { equals: slug } },
   	})
   	return result.docs?.[0] || null
   })

   // after
   async function queryPostBySlug({ slug }: { slug: string }) {
   	'use cache'
   	return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } } })
   }
   ```

   Draft mode, access and tagging are handled by the reader.

4. **Globals.** Replace `getCachedGlobal('header', 1)()` with a cached call:

   ```ts
   async function getHeader() {
   	'use cache'
   	return cms.findGlobal({ slug: 'header', depth: 1 })
   }
   ```

5. **Sitemaps and feeds.** Read through `cms`, which tags list queries with membership, or use
   [custom tags](invalidation.md#custom-tags) such as `extraTags: ['posts-sitemap']`.

6. **Turn on Cache Components** if you can (`cacheComponents: true`). Then remove
   `export const dynamic = 'force-static'` and `export const revalidate = …` from pages. Without it,
   everything above still works through the `unstable_cache` fallback.

## From `revalidatePath` hooks

Path-based revalidation needs you to know every URL that shows a document. With payload-cache,
remove those hooks, read through `cms` inside `"use cache"`, and let the reads' tags decide. If some
paths depend on data that isn't read through `cms`, tag those reads with `cms.tag(...)` and use
`extraTags`, rather than mixing in `revalidatePath`.

## From other revalidation plugins

Plugins that map collections to paths or tags, such as `payload-revalidate`,
`payload-next-cache-revalidate-plugin`, `payload-plugin-cache-refresh` and `payload-isr`, can be
removed in favour of `payloadCache()`:

| Their concept                          | Here                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------- |
| Per-collection path lists              | Not needed: reads are tagged automatically                                |
| Per-collection tag lists               | Not needed; or `extraTags` for hand-written reads                         |
| "Revalidate related documents" options | Automatic: relationships, uploads, joins, blocks and Lexical are followed |
| Webhook to a separate frontend         | `webhookTransport` + `createRevalidateRoute`                              |
| Manual purge button                    | Built-in dashboard panel and `POST /api/payload-cache/purge`              |

Run both side by side while you migrate if you like. Extra invalidations are harmless, only less
efficient.
