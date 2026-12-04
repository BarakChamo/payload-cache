import type { Metadata } from 'next'

import Link from 'next/link'
import { notFound } from 'next/navigation'

import { RenderedAt } from '@/components/RenderedAt'
import { getPostBySlug, getPublishedSlugs } from '@/lib/queries'

import { likePost } from './actions'

// ISR: published posts are prerendered at build time; other slugs render on first visit and
// are cached. Pages re-render when a tag they used is invalidated (or after a day).
export const revalidate = 86400

export async function generateStaticParams() {
  const slugs = await getPublishedSlugs('posts')
  return slugs.map((slug) => ({ slug }))
}

export async function generateMetadata({ params }: PageProps<'/posts/[slug]'>): Promise<Metadata> {
  const post = await getPostBySlug((await params).slug)
  return { title: post?.title ?? 'Not found' }
}

async function PostView({ slug }: { slug: string }) {
  const post = await getPostBySlug(slug)
  if (!post) return null
  const author = typeof post.author === 'object' ? post.author : null
  const categories = (post.categories ?? []).filter((c) => typeof c === 'object')
  return (
    <article data-testid="post">
      <h1 data-testid="post-title">{post.title}</h1>
      <p className="meta">
        {author ? (
          <>
            By <Link href={`/authors/${author.slug}`} data-testid="post-author">{author.name}</Link>
          </>
        ) : null}
        {categories.length ? <> in {categories.map((c) => c.title).join(', ')}</> : null}
      </p>
      {post.content ? <p>{post.content}</p> : null}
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
  const { slug } = await params
  const post = await getPostBySlug(slug)
  if (!post) notFound()
  return <PostView slug={slug} />
}
