import { cms } from './cms'

// Plain async functions: the reader caches each call with unstable_cache (no 'use cache').

export async function getLatestPosts(limit = 10) {
  const { docs } = await cms.find({
    collection: 'posts',
    depth: 1,
    limit,
    sort: '-publishedAt',
    select: { title: true, slug: true, excerpt: true, author: true, publishedAt: true },
  })
  return docs
}

export async function getPostBySlug(slug: string) {
  return cms.findOne({ collection: 'posts', depth: 2, where: { slug: { equals: slug } } })
}

export async function getAuthorBySlug(slug: string) {
  return cms.findOne({ collection: 'authors', where: { slug: { equals: slug } } })
}

export async function getPostsByAuthor(authorId: number | string) {
  const { docs } = await cms.find({
    collection: 'posts',
    depth: 0,
    limit: 50,
    sort: '-publishedAt',
    where: { author: { equals: authorId } },
    select: { title: true, slug: true, publishedAt: true },
  })
  return docs
}

export async function getPublishedSlugs(collection: 'authors' | 'posts') {
  const { docs } = await cms.find({ collection, depth: 0, limit: 100, pagination: false, select: { slug: true } })
  return docs.map((d) => d.slug)
}

export async function getHeader() {
  return cms.findGlobal({ slug: 'header', depth: 0 })
}
