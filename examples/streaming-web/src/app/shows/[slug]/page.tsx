import { notFound } from 'next/navigation'
import { Suspense } from 'react'

import { toggleWatched } from '@/app/actions'
import { RenderedAt } from '@/components/RenderedAt'
import { getShowPage, getShows, getWatched } from '@/lib/cms'

/**
 * @description A show and its episodes (Partial Prerendering). The show and the episode list are in
 * the prerendered shell, cached once for everyone; each episode leaves a small hole, filled per
 * request with the signed-in viewer's watched mark. The list itself never depends on the viewer.
 */

export async function generateStaticParams() {
	const { shows } = await getShows()
	return shows.map((show) => ({ slug: show.slug }))
}

/** @description Per request: this viewer's mark and toggle for one episode; nothing when signed out. */
async function WatchedToggle({ episode }: { episode: number }) {
	const watched = await getWatched()
	if (!watched) {
		return null
	}
	const seen = watched.has(episode)
	return (
		<form action={toggleWatched} data-watched={seen ? episode : undefined}>
			<input type="hidden" name="episode" value={episode} />
			<button type="submit">{seen ? 'Watched ✓' : 'Mark watched'}</button>
		</form>
	)
}

export default async function ShowPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params
	const page = await getShowPage(slug)
	if (!page) {
		notFound()
	}
	const { at, episodes, show } = page
	return (
		<>
			<h1>{show.title}</h1>
			<p>{show.description}</p>
			<ol>
				{episodes.map((episode) => (
					<li key={episode.id} data-episode={episode.id}>
						<span>{episode.title}</span>{' '}
						<Suspense fallback={null}>
							<WatchedToggle episode={episode.id} />
						</Suspense>
					</li>
				))}
			</ol>
			<RenderedAt id="show" at={at} />
		</>
	)
}
