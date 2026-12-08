import { cacheLife } from 'next/cache'
import Link from 'next/link'

import { RenderedAt } from '@/components/RenderedAt'
import { getLatestPosts } from '@/lib/queries'

/**
 * @description The whole list is one cached component: it re-renders only when a listed post
 * changes.
 */
async function LatestPosts() {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const posts = await getLatestPosts()
	return (
		<section>
			<h1>Latest posts</h1>
			<ul className="posts" data-testid="post-list">
				{posts.map((post) => (
					<li key={post.id} data-slug={post.slug}>
						<Link href={`/posts/${post.slug}`}>{post.title}</Link>
						{typeof post.author === 'object' && post.author !== null ? (
							<span> by {post.author.name}</span>
						) : null}
						{(post.excerpt ?? '') === '' ? null : <p>{post.excerpt}</p>}
					</li>
				))}
			</ul>
			<RenderedAt id="home" at={Date.now()} />
		</section>
	)
}

export default function HomePage() {
	return <LatestPosts />
}
