import type { CollectionConfig } from 'payload'

import { editorsOnly } from './access'

export const Episodes: CollectionConfig = {
	slug: 'episodes',
	admin: { useAsTitle: 'title', defaultColumns: ['title', 'show', 'season', 'number'] },
	access: { read: () => true, create: editorsOnly, update: editorsOnly, delete: editorsOnly },
	fields: [
		{ name: 'title', type: 'text', required: true },
		{ name: 'show', type: 'relationship', relationTo: 'shows', required: true, index: true },
		{ name: 'season', type: 'number', required: true, defaultValue: 1 },
		{ name: 'number', type: 'number', required: true },
	],
}
