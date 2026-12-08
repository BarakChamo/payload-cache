import config from '@payload-config'
import { cacheLife } from 'next/cache'
import { headers } from 'next/headers'
import { getPayload } from 'payload'
import { Suspense } from 'react'

import { RenderedAt } from '@/components/RenderedAt'
import { cms } from '@/lib/cms'
import { getLatestPosts } from '@/lib/queries'

/**
 * @description A page for signed-in visitors, split for caching (Partial Prerendering): the shell and the
 * shared part are prerendered and cached once for everyone; only the signed-in part renders per
 * request, and its data is cached per user.
 */

/** @description The same for every visitor: cached once, refreshed when a listed post changes. */
async function Shared() {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const posts = await getLatestPosts()
	return (
		<section>
			<h2>Latest posts</h2>
			<p data-testid="account-shared">{posts.length} published posts</p>
			<RenderedAt id="account-shared" at={Date.now()} />
		</section>
	)
}

/**
 * @description The signed-in user's unpublished drafts, read with their access. The user's id is an
 * argument, so it is part of the cache key: one entry per user, refreshed by any write to posts
 * (read.users) or to the user.
 */
async function draftsOf(userId: number | string) {
	'use cache: remote'
	cacheLife('max')
	const drafts = await cms.as({ collection: 'users', id: userId }).find({
		collection: 'posts',
		depth: 0,
		limit: 20,
		sort: 'title',
		where: { _status: { equals: 'draft' } },
	})
	return { at: Date.now(), titles: drafts.docs.map((d) => d.title) }
}

/** @description Renders per request: who is signed in comes from the session cookie. */
async function Mine() {
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: await headers() })
	if (!user) {
		return <p data-testid="account-mine">signed out</p>
	}
	const { at, titles } = await draftsOf(user.id)
	return (
		<section>
			<h2>Your drafts</h2>
			<p data-testid="account-mine">{titles.join(' | ')}</p>
			<RenderedAt id="account-mine" at={at} />
		</section>
	)
}

export default function AccountPage() {
	return (
		<main>
			<h1>Account</h1>
			<Shared />
			<Suspense fallback={<p data-testid="account-mine">loading</p>}>
				<Mine />
			</Suspense>
		</main>
	)
}
