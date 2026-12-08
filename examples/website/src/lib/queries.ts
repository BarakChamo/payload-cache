import { cacheLife } from 'next/cache'

import { cms } from './cms'

// Each function below is its own cache entry, keyed by its arguments and tagged by `cms`.
// payload-cache invalidates them on every relevant write, so the time-based profile is only a
// safety net: these scopes read through `cms`, which lowers 'max' to read.maxAge (one day).
// Components that wrap them keep their own cacheLife, so those use 'days'.

export async function getLatestPosts(limit = 10) {
	'use cache'
	cacheLife('max')
	const { docs } = await cms.find({
		collection: 'posts',
		depth: 1,
		limit,
		sort: '-publishedAt',
		select: { title: true, slug: true, excerpt: true, author: true, publishedAt: true },
	})
	return docs
}

export async function getPostBySlug(slug: string) {
	'use cache'
	cacheLife('max')
	// Depth: 2 populates the author and categories; their edits invalidate this entry too.
	return cms.findOne({ collection: 'posts', depth: 2, where: { slug: { equals: slug } } })
}

export async function getAuthorBySlug(slug: string) {
	'use cache'
	cacheLife('max')
	return cms.findOne({ collection: 'authors', where: { slug: { equals: slug } } })
}

export async function getPostsByAuthor(authorId: number | string) {
	'use cache'
	cacheLife('max')
	const { docs } = await cms.find({
		collection: 'posts',
		depth: 0,
		limit: 50,
		sort: '-publishedAt',
		where: { author: { equals: authorId } },
		select: { title: true, slug: true, publishedAt: true },
	})
	return docs
}

export async function getPublishedSlugs(collection: 'authors' | 'posts') {
	'use cache'
	cacheLife('max')
	const { docs } = await cms.find({
		collection,
		depth: 0,
		limit: 100,
		pagination: false,
		select: { slug: true },
	})
	return docs.map((d) => d.slug)
}

/**
 * @description The header is read by the root layout on every page, so it uses the remote cache
 * handler.
 *
 * Prefer `'use cache: remote'` when the same entry is read across many requests and server
 * instances (serverless): on Vercel it lives in the shared Runtime Cache and survives deploys,
 * where plain `'use cache'` is per-instance memory (plus the page's ISR entry). It costs a
 * network round trip per read, and Vercel drops a remote entry with more than 128 tags
 * (including tags from nested cached functions), so keep remote scopes small.
 * With `next start` (self-hosted) both use the in-memory default handler unless you configure
 * `cacheHandlers.remote`.
 */
export async function getHeader() {
	'use cache: remote'
	cacheLife('max')
	return cms.findGlobal({ slug: 'header', depth: 0 })
}
