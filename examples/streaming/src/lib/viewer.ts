import config from '@payload-config'
import { headers } from 'next/headers'
import { getPayload } from 'payload'
import { cache } from 'react'

/**
 * @description The signed-in viewer, verified from the session cookie by Payload, or null. Editors
 * signed in to the admin are not viewers. Request data: call it only inside `<Suspense>`.
 */
export const getViewer = cache(async () => {
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: await headers() })
	return user?.collection === 'viewers' ? user : null
})

/**
 * @description The ids of the episodes the signed-in viewer has watched, read per request with
 * their own access (`overrideAccess: false`). Never cached. React's cache() runs it once per
 * request, however many marks ask.
 */
export const getWatchedEpisodeIds = cache(async () => {
	const viewer = await getViewer()
	if (!viewer) {
		return null
	}
	const payload = await getPayload({ config })
	// Shortcut: loads the viewer's whole history; filter by show once histories get long.
	const { docs } = await payload.find({
		collection: 'watched',
		depth: 0,
		pagination: false,
		select: { episode: true },
		user: viewer,
		overrideAccess: false,
	})
	return new Set(
		docs.map((row) => (typeof row.episode === 'object' ? row.episode.id : row.episode)),
	)
})
