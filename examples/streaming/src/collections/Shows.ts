import type { CollectionConfig } from 'payload'

import { editorsOnly } from './access'

/** @description The catalogue: public to read, edited in the admin. */
export const Shows: CollectionConfig = {
	slug: 'shows',
	admin: { useAsTitle: 'title' },
	access: { read: () => true, create: editorsOnly, update: editorsOnly, delete: editorsOnly },
	fields: [
		{ name: 'title', type: 'text', required: true },
		{ name: 'slug', type: 'text', required: true, unique: true, index: true },
		{ name: 'description', type: 'textarea' },
	],
}
