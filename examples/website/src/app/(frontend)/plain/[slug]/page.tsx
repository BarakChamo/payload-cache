import config from '@payload-config'
import { cacheLife } from 'next/cache'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'

import { RenderedAt } from '@/components/RenderedAt'

// The same post page as /posts/[slug], written with the plain Local API instead of `cms`.
// payload.config.ts opts posts in with `read: { tag: true }`, so payload-cache tags these reads
// from its hooks and edits refresh this page as precisely as the `cms` version.
//
// `overrideAccess: false` reads as a visitor would. The Local API skips access control by
// default, and whatever a "use cache" function returns is shared with every visitor.

async function getPost(slug: string) {
	'use cache'
	cacheLife('max')
	const payload = await getPayload({ config })
	const { docs } = await payload.find({
		collection: 'posts',
		depth: 1,
		limit: 1,
		overrideAccess: false,
		where: { slug: { equals: slug } },
	})
	return docs.at(0) ?? null
}

export async function generateStaticParams() {
	const payload = await getPayload({ config })
	const { docs } = await payload.find({
		collection: 'posts',
		depth: 0,
		limit: 100,
		overrideAccess: false,
		select: { slug: true },
	})
	return docs.length > 0 ? docs.map((d) => ({ slug: d.slug })) : [{ slug: '__none__' }]
}

async function PlainPostView({ slug }: { slug: string }) {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const post = await getPost(slug)
	if (!post) {
		return null
	}
	const author = typeof post.author === 'object' ? post.author : null
	return (
		<article data-testid="plain-post">
			<h1 data-testid="post-title">{post.title}</h1>
			{author ? <p data-testid="post-author">{author.name}</p> : null}
			<RenderedAt id="plain" at={Date.now()} />
		</article>
	)
}

export default async function PlainPostPage({ params }: PageProps<'/plain/[slug]'>) {
	const { slug } = await params
	if (!(await getPost(slug))) {
		notFound()
	}
	return <PlainPostView slug={slug} />
}
