import config from '@payload-config'
import { cacheLife } from 'next/cache'
import Link from 'next/link'
import { getPayload } from 'payload'

import { RenderedAt } from '@/components/RenderedAt'

// The home page again, with plain Local API calls (find, count, findGlobal) instead of `cms`.
// payload.config.ts opts posts and the header in with `read: { tag: true }`, so each read below
// is tagged by the plugin: publishing, unpublishing or editing a listed post, and editing the
// header, refresh this page; edits to unlisted fields do not.

export default async function PlainHome() {
  'use cache'
  cacheLife('max')
  const payload = await getPayload({ config })
  const [{ docs }, { totalDocs }, header] = await Promise.all([
    payload.find({
      collection: 'posts',
      depth: 1,
      limit: 10,
      overrideAccess: false,
      select: { author: true, slug: true, title: true },
      sort: '-publishedAt',
    }),
    payload.count({ collection: 'posts', overrideAccess: false }),
    payload.findGlobal({ overrideAccess: false, slug: 'header' }),
  ])
  return (
    <section>
      <h1>Latest posts (plain Local API)</h1>
      <p>
        <span data-testid="plain-site-name">{header.siteName}</span> · <span data-testid="post-count">{totalDocs}</span> posts
      </p>
      <ul className="posts" data-testid="post-list">
        {docs.map((post) => (
          <li key={post.id} data-slug={post.slug}>
            <Link href={`/plain/${post.slug}`}>{post.title}</Link>
            {typeof post.author === 'object' && post.author ? <> by {post.author.name}</> : null}
          </li>
        ))}
      </ul>
      <RenderedAt id="plain" at={Date.now()} />
    </section>
  )
}
