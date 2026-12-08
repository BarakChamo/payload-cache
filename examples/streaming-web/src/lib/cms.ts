import { cacheLife } from 'next/cache'
import { cookies } from 'next/headers'
import { createRemoteClient } from 'payload-cache/remote'
import { cache } from 'react'

export const CMS_URL = process.env.CMS_URL ?? 'http://localhost:3220'
/** @description The viewer's Payload token, in an httpOnly cookie on this app's own origin. */
export const TOKEN_COOKIE = 'viewer-token'

export interface Show {
	id: number
	slug: string
	title: string
	description?: null | string
}

export interface Episode {
	id: number
	number: number
	title: string
}

/*
 * The catalogue: the same for everyone, so it is cached once and shared. Reads go through the CMS's
 * createApiRoute (/cms-api), which lists each answer's cache tags; inside "use cache" the client
 * tags the entry with them. When an editor changes a show or an episode, the CMS posts the write's
 * tags to /api/payload-cache, and exactly the entries (and pages) that showed it are refreshed.
 * cacheLife is only the fallback, should a push be lost.
 */
const catalogue = createRemoteClient({ url: `${CMS_URL}/cms-api` })

export async function getShows() {
	'use cache'
	cacheLife('hours')
	const { docs } = await catalogue.get<{ docs: Show[] }>('/shows?sort=title&depth=0&limit=100')
	return { at: Date.now(), shows: docs }
}

export async function getShowPage(slug: string) {
	'use cache'
	cacheLife('hours')
	const shows = await catalogue.get<{ docs: Show[] }>(
		`/shows?where[slug][equals]=${encodeURIComponent(slug)}&depth=0&limit=1`,
	)
	const show = shows.docs.at(0)
	if (show === undefined) {
		// Cached too, tagged with the slug: creating a show with this slug expires it.
		return null
	}
	const { docs: episodes } = await catalogue.get<{ docs: Episode[] }>(
		`/episodes?where[show][equals]=${show.id}&sort=number&depth=0&limit=100`,
	)
	return { at: Date.now(), episodes, show }
}

/*
 * Per viewer: never cached. These run on every request, outside any cache scope, against Payload's
 * own /api (which no layer caches) with the viewer's token; the CMS's access rules return only the
 * viewer's own rows. React's cache() only shares one answer between the components of one request.
 */

/** @description A request to the CMS's Payload REST API as the signed-in viewer. */
export async function asViewer(token: string, path: string, init: RequestInit = {}) {
	const res = await fetch(`${CMS_URL}/api${path}`, {
		...init,
		cache: 'no-store',
		headers: { authorization: `JWT ${token}`, 'content-type': 'application/json' },
	})
	if (!res.ok) {
		throw new Error(`CMS ${init.method ?? 'GET'} /api${path} answered ${res.status}`)
	}
	return res
}

/** @description The signed-in viewer, checked by the CMS; null when signed out or expired. */
export const getViewer = cache(async () => {
	const jar = await cookies()
	const token = jar.get(TOKEN_COOKIE)?.value
	if (token === undefined || token === '') {
		return null
	}
	const res = await fetch(`${CMS_URL}/api/viewers/me`, {
		cache: 'no-store',
		headers: { authorization: `JWT ${token}` },
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from Payload's /me endpoint
	const { user } = (await res.json()) as { user: { email: string } | null }
	return user ? { email: user.email, token } : null
})

/** @description Ids of the episodes the viewer has watched, or null when signed out. */
export const getWatched = cache(async () => {
	const viewer = await getViewer()
	if (!viewer) {
		return null
	}
	const res = await asViewer(viewer.token, '/watched?depth=0&limit=1000')
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from Payload's REST API
	const { docs } = (await res.json()) as { docs: { episode: number }[] }
	return new Set(docs.map((d) => d.episode))
})
