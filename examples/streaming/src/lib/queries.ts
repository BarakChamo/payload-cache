import { cacheLife } from 'next/cache'

import { cms } from './cms'

// The catalogue, cached once for everyone. Each function is its own cache entry, keyed by its
// arguments and tagged by `cms`; edits invalidate them, so cacheLife is only a safety net
// (`cms` lowers 'max' to read.maxAge, one day). Components wrapping them use 'days'.

export async function getShows() {
	'use cache'
	cacheLife('max')
	const { docs } = await cms.find({
		collection: 'shows',
		depth: 0,
		limit: 50,
		sort: 'title',
		select: { title: true, slug: true, description: true },
	})
	return docs
}

export async function getShowBySlug(slug: string) {
	'use cache'
	cacheLife('max')
	return cms.findOne({ collection: 'shows', depth: 0, where: { slug: { equals: slug } } })
}

export async function getEpisodes(showId: number) {
	'use cache'
	cacheLife('max')
	const { docs } = await cms.find({
		collection: 'episodes',
		depth: 0,
		limit: 100,
		pagination: false,
		sort: ['season', 'number'],
		where: { show: { equals: showId } },
		select: { title: true, season: true, number: true },
	})
	return docs
}

/** @description A short code such as S1E2, shared by the cached list and the per-viewer strip. */
export function episodeCode(episode: { season: number; number: number }) {
	return `S${episode.season}E${episode.number}`
}
