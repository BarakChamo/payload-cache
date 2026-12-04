import config from '@payload-config'
import { getPayload } from 'payload'

// Plain Local API reads with no "use cache" at all. The experimental `read: { localApi: true }` on
// posts and the header (payload.config.ts) caches them while the page renders, with
// collection-level tags, so Next.js still prerenders this page and any post or header edit
// refreshes it. Compare /plain, which marks its reads "use cache" and gets precise tags.

export default async function PlainRender() {
  const payload = await getPayload({ config })
  const [{ docs }, header] = await Promise.all([
    payload.find({
      collection: 'posts',
      depth: 0,
      limit: 10,
      overrideAccess: false,
      select: { slug: true, title: true },
      sort: '-publishedAt',
    }),
    payload.findGlobal({ overrideAccess: false, slug: 'header' }),
  ])
  return (
    <section>
      <h1>Latest posts (no cache directive)</h1>
      <p>
        <span data-testid="plain-site-name">{header.siteName}</span>
      </p>
      <ul className="posts" data-testid="post-list">
        {docs.map((post) => (
          <li key={post.id} data-slug={post.slug}>
            {post.title}
          </li>
        ))}
      </ul>
    </section>
  )
}
