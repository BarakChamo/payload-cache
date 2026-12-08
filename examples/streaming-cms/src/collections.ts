import type { Access, CollectionBeforeValidateHook, CollectionConfig } from 'payload'

/** @description Editors sign in to the admin with the `users` collection; viewers cannot. */
const isEditor: Access = ({ req }) => req.user?.collection === 'users'

/** @description Editors see every row; a viewer only rows whose `field` is themselves. */
const editorOrOwn =
	(field: string): Access =>
	({ req }) => {
		if (!req.user) {
			return false
		}
		return req.user.collection === 'users' || { [field]: { equals: req.user.id } }
	}

/** @description Admin editors. */
export const Users: CollectionConfig = {
	slug: 'users',
	admin: { useAsTitle: 'email' },
	auth: true,
	access: { create: isEditor, delete: isEditor, read: isEditor, update: isEditor },
	fields: [{ name: 'name', type: 'text' }],
}

/** @description People who watch: they sign in on the frontend, never in the admin. */
export const Viewers: CollectionConfig = {
	slug: 'viewers',
	admin: { useAsTitle: 'email' },
	auth: true,
	access: {
		create: isEditor,
		delete: isEditor,
		read: editorOrOwn('id'),
		update: editorOrOwn('id'),
	},
	fields: [{ name: 'name', type: 'text' }],
}

/** @description The catalogue: anyone may read it, only editors change it. */
export const Shows: CollectionConfig = {
	slug: 'shows',
	admin: { useAsTitle: 'title' },
	access: { create: isEditor, delete: isEditor, read: () => true, update: isEditor },
	fields: [
		{ name: 'title', type: 'text', required: true },
		{ name: 'slug', type: 'text', required: true, unique: true, index: true },
		{ name: 'description', type: 'textarea' },
	],
}

export const Episodes: CollectionConfig = {
	slug: 'episodes',
	admin: { useAsTitle: 'title', defaultColumns: ['title', 'show', 'number'] },
	access: { create: isEditor, delete: isEditor, read: () => true, update: isEditor },
	fields: [
		{ name: 'show', type: 'relationship', relationTo: 'shows', required: true, index: true },
		{ name: 'number', type: 'number', required: true },
		{ name: 'title', type: 'text', required: true },
	],
}

/** @description A viewer's rows are always theirs: the signed-in viewer is written into `viewer`. */
const ownedByViewer: CollectionBeforeValidateHook = ({ data, req }) => {
	if (req.user?.collection === 'viewers') {
		return { ...data, viewer: req.user.id }
	}
	return data
}

/** @description One row per episode a viewer has watched. Each viewer reads and writes only theirs. */
export const Watched: CollectionConfig = {
	slug: 'watched',
	access: {
		create: ({ req }) => Boolean(req.user),
		delete: editorOrOwn('viewer'),
		read: editorOrOwn('viewer'),
		update: editorOrOwn('viewer'),
	},
	fields: [
		{ name: 'viewer', type: 'relationship', relationTo: 'viewers', required: true, index: true },
		{ name: 'episode', type: 'relationship', relationTo: 'episodes', required: true },
	],
	hooks: { beforeValidate: [ownedByViewer] },
}
