import { cacheLife } from 'next/cache'
import Link from 'next/link'

import { RenderedAt } from '@/components/RenderedAt'
import { getShows } from '@/lib/queries'

/**
 * @description The catalogue: the same for every viewer, cached once, refreshed when a show
 * changes.
 */
export default async function HomePage() {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const shows = await getShows()
	return (
		<>
			<h1>Shows</h1>
			<ul className="shows">
				{shows.map((show) => (
					<li key={show.id}>
						<Link href={`/shows/${show.slug}`}>{show.title}</Link>
						<p>{show.description}</p>
					</li>
				))}
			</ul>
			<RenderedAt id="home" at={Date.now()} />
		</>
	)
}
