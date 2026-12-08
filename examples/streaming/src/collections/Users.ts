import type { CollectionConfig } from 'payload'

import { editorsOnly } from './access'

/** @description Editors: the only collection that can sign in to the admin. */
export const Users: CollectionConfig = {
	slug: 'users',
	admin: { useAsTitle: 'email' },
	auth: true,
	access: { create: editorsOnly, read: editorsOnly, update: editorsOnly, delete: editorsOnly },
	fields: [{ name: 'name', type: 'text' }],
}
