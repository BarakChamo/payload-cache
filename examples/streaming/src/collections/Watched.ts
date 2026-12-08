import type { CollectionBeforeChangeHook, CollectionConfig } from 'payload'

import { editorsOnly, editorsOrOwn } from './access'

/** @description A viewer can only ever write rows for themselves, whatever the request says. */
const ownedByViewer: CollectionBeforeChangeHook = ({ data, req }) => {
	if (req.user?.collection === 'viewers') {
		data.viewer = req.user.id
	}
	return data
}

/**
 * @description One row per episode a viewer has watched. Private to that viewer, and never cached:
 * the payloadCache() plugin does not track this collection (see payload.config.ts).
 */
export const Watched: CollectionConfig = {
	slug: 'watched',
	admin: { defaultColumns: ['viewer', 'episode', 'createdAt'] },
	access: {
		read: editorsOrOwn('viewer'),
		create: ({ req }) => Boolean(req.user),
		update: editorsOnly,
		delete: editorsOrOwn('viewer'),
	},
	fields: [
		{ name: 'viewer', type: 'relationship', relationTo: 'viewers', required: true, index: true },
		{ name: 'episode', type: 'relationship', relationTo: 'episodes', required: true },
	],
	hooks: { beforeChange: [ownedByViewer] },
}
