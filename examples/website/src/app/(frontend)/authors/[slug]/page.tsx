import { cacheLife } from 'next/cache'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { RenderedAt } from '@/components/RenderedAt'
import { getAuthorBySlug, getPostsByAuthor, getPublishedSlugs } from '@/lib/queries'

export async function generateStaticParams() {
	const slugs = await getPublishedSlugs('authors')
	return slugs.length > 0 ? slugs.map((slug) => ({ slug })) : [{ slug: '__none__' }]
}

async function AuthorView({ slug }: { slug: string }) {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const author = await getAuthorBySlug(slug)
	if (!author) {
		return null
	}
	const posts = await getPostsByAuthor(author.id)
	return (
		<section data-testid="author">
			<h1 data-testid="author-name">{author.name}</h1>
			{(author.bio ?? '') === '' ? null : <p>{author.bio}</p>}
			<h2>Posts</h2>
			<ul className="posts" data-testid="post-list">
				{posts.map((post) => (
					<li key={post.id} data-slug={post.slug}>
						<Link href={`/posts/${post.slug}`}>{post.title}</Link>
					</li>
				))}
			</ul>
			<RenderedAt id="author" at={Date.now()} />
		</section>
	)
}

export default async function AuthorPage({ params }: PageProps<'/authors/[slug]'>) {
	const { slug } = await params
	if (!(await getAuthorBySlug(slug))) {
		notFound()
	}
	return <AuthorView slug={slug} />
}
