import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'

import { RenderedAt } from '@/components/RenderedAt'

// The same post page as /posts/[slug], written with the plain Local API instead of `cms` and
// without any cache directive. payload.config.ts opts posts in with the experimental
// `read: { localApi: true }`: while a page renders, payload-cache serves these reads through
// `unstable_cache` with collection-level tags, so edits refresh this ISR page.

export const revalidate = 86400

export async function generateStaticParams() {
  const payload = await getPayload({ config })
  const { docs } = await payload.find({ collection: 'posts', depth: 0, limit: 100, overrideAccess: false, select: { slug: true } })
  return docs.map((d) => ({ slug: d.slug }))
}

export default async function PlainPostPage({ params }: PageProps<'/plain/[slug]'>) {
  const { slug } = await params
  const payload = await getPayload({ config })
  const { docs } = await payload.find({
    collection: 'posts',
    depth: 1,
    limit: 1,
    overrideAccess: false,
    where: { slug: { equals: slug } },
  })
  const post = docs[0]
  if (!post) notFound()
  const author = typeof post.author === 'object' ? post.author : null
  return (
    <article data-testid="plain-post">
      <h1 data-testid="post-title">{post.title}</h1>
      {author ? <p data-testid="post-author">{author.name}</p> : null}
      <RenderedAt id="plain" at={Date.now()} />
    </article>
  )
}
