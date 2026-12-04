import Link from 'next/link'

import { RenderedAt } from '@/components/RenderedAt'
import { getLatestPosts } from '@/lib/queries'

// ISR: the page is static and re-renders when a tag it used is invalidated (or after a day).
export const revalidate = 86400

async function LatestPosts() {
  const posts = await getLatestPosts()
  return (
    <section>
      <h1>Latest posts</h1>
      <ul className="posts" data-testid="post-list">
        {posts.map((post) => (
          <li key={post.id} data-slug={post.slug}>
            <Link href={`/posts/${post.slug}`}>{post.title}</Link>
            {post.author && typeof post.author === 'object' ? <span> by {post.author.name}</span> : null}
            {post.excerpt ? <p>{post.excerpt}</p> : null}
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
