import type { Access, CollectionBeforeChangeHook, CollectionConfig } from 'payload'

import type { Post } from '../payload-types'

/** @description Visitors see published posts; logged-in editors see everything (drafts included). */
const publishedOrLoggedIn: Access = ({ req }) =>
	req.user ? true : { _status: { equals: 'published' } }

/** @description Stamps `publishedAt` the first time a post is published without one. */
const setPublishedAt: CollectionBeforeChangeHook<Post> = ({ data, originalDoc }) => {
	const hasDate = Boolean(data.publishedAt) || Boolean(originalDoc?.publishedAt)
	if (data._status === 'published' && !hasDate) {
		data.publishedAt = new Date().toISOString()
	}
	return data
}

export const Posts: CollectionConfig = {
	slug: 'posts',
	admin: {
		useAsTitle: 'title',
		defaultColumns: ['title', 'author', '_status', 'publishedAt'],
		// "Preview" in the admin opens the draft-mode route, which shows unpublished changes.
		preview: (doc) => {
			const slug = typeof doc.slug === 'string' ? doc.slug : ''
			return `/api/preview?path=${encodeURIComponent(`/posts/${slug}`)}`
		},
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
		{
			name: 'likes',
			type: 'number',
			defaultValue: 0,
			admin: { position: 'sidebar', readOnly: true },
		},
	],
	hooks: { beforeChange: [setPublishedAt] },
}
