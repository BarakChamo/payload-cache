import type { Access, CollectionConfig } from 'payload'

/** Visitors see published posts; logged-in editors see everything (drafts included). */
const publishedOrLoggedIn: Access = ({ req }) => (req.user ? true : { _status: { equals: 'published' } })

export const Posts: CollectionConfig = {
  slug: 'posts',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'author', '_status', 'publishedAt'],
    // "Preview" in the admin opens the draft-mode route, which shows unpublished changes.
    preview: (doc) => `/api/preview?path=${encodeURIComponent(`/posts/${String(doc.slug ?? '')}`)}`,
  },
  access: { read: publishedOrLoggedIn },
  versions: { drafts: true },
  // Deleting moves posts to the trash first (restorable from the admin).
  trash: true,
  fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, unique: true, index: true },
    { name: 'excerpt', type: 'textarea' },
    { name: 'content', type: 'textarea' },
    { name: 'author', type: 'relationship', relationTo: 'authors' },
    { name: 'categories', type: 'relationship', relationTo: 'categories', hasMany: true },
    { name: 'publishedAt', type: 'date', index: true, admin: { position: 'sidebar' } },
    // Written by the "Like" Server Action on the post page.
    { name: 'likes', type: 'number', defaultValue: 0, admin: { position: 'sidebar', readOnly: true } },
  ],
  hooks: {
    beforeChange: [
      ({ data, originalDoc }) => {
        if (data._status === 'published' && !data.publishedAt && !originalDoc?.publishedAt) {
          data.publishedAt = new Date().toISOString()
        }
        return data
      },
    ],
  },
}
