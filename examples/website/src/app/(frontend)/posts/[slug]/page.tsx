import type { Metadata } from 'next'
import { cacheLife } from 'next/cache'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { RenderedAt } from '@/components/RenderedAt'
import { getPostBySlug, getPublishedSlugs } from '@/lib/queries'

import { likePost } from './actions'

// Prerender the published posts at build time; other slugs render on first visit and are cached.
// With cacheComponents, generateStaticParams must return at least one entry.
export async function generateStaticParams() {
	const slugs = await getPublishedSlugs('posts')
	return slugs.length > 0 ? slugs.map((slug) => ({ slug })) : [{ slug: '__none__' }]
}

export async function generateMetadata({ params }: PageProps<'/posts/[slug]'>): Promise<Metadata> {
	const { slug } = await params
	const post = await getPostBySlug(slug)
	return { title: post?.title ?? 'Not found' }
}

async function PostView({ slug }: { slug: string }) {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const post = await getPostBySlug(slug)
	if (!post) {
		return null
	}
	const author = typeof post.author === 'object' ? post.author : null
	const categories = (post.categories ?? []).filter((c) => typeof c === 'object')
	return (
		<article data-testid="post">
			<h1 data-testid="post-title">{post.title}</h1>
			<p className="meta">
				{author ? (
					<>
						By{' '}
						<Link href={`/authors/${author.slug}`} data-testid="post-author">
							{author.name}
						</Link>
					</>
				) : null}
				{categories.length > 0 ? <> in {categories.map((c) => c.title).join(', ')}</> : null}
			</p>
			{(post.content ?? '') === '' ? null : <p>{post.content}</p>}
			<form action={likePost}>
				<input type="hidden" name="id" value={String(post.id)} />
				<input type="hidden" name="slug" value={post.slug} />
				<button type="submit">
					Like (<span data-testid="likes">{post.likes ?? 0}</span>)
				</button>
			</form>
			<RenderedAt id="post" at={Date.now()} />
		</article>
	)
}

export default async function PostPage({ params }: PageProps<'/posts/[slug]'>) {
	// Awaited outside <Suspense> so each slug gets its own fully static (ISR) entry.
	const { slug } = await params
	const post = await getPostBySlug(slug)
	if (!post) {
		notFound()
	}
	return <PostView slug={slug} />
}
