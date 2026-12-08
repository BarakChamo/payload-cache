import Link from 'next/link'

import { RenderedAt } from '@/components/RenderedAt'
import { getShows } from '@/lib/cms'

/** @description The catalogue home: prerendered, the same for everyone. */
export default async function Home() {
	const { at, shows } = await getShows()
	return (
		<>
			<h1>Shows</h1>
			<ul>
				{shows.map((show) => (
					<li key={show.id}>
						<Link href={`/shows/${show.slug}`}>{show.title}</Link>
					</li>
				))}
			</ul>
			<RenderedAt id="shows" at={at} />
		</>
	)
}
