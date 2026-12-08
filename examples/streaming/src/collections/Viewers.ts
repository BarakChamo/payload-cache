import type { CollectionConfig } from 'payload'

import { editorsOnly, editorsOrOwn } from './access'

/** @description The people who watch shows. They sign in on the site, never in the admin. */
export const Viewers: CollectionConfig = {
	slug: 'viewers',
	admin: { useAsTitle: 'name' },
	auth: true,
	access: {
		create: editorsOnly,
		read: editorsOrOwn('id'),
		update: editorsOrOwn('id'),
		delete: editorsOnly,
	},
	fields: [{ name: 'name', type: 'text', required: true }],
}
