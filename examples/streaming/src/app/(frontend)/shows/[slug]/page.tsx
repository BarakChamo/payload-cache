import type { Metadata } from 'next'
import { cacheLife } from 'next/cache'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { Suspense } from 'react'

import { RenderedAt } from '@/components/RenderedAt'
import { episodeCode, getEpisodes, getShowBySlug, getShows } from '@/lib/queries'
import { getWatchedEpisodeIds } from '@/lib/viewer'

import { toggleWatched } from '../../actions'

// Prerender every show at build time; new shows render on first visit and are cached.
// With cacheComponents, generateStaticParams must return at least one entry.
export async function generateStaticParams() {
	const shows = await getShows()
	return shows.length > 0 ? shows.map((show) => ({ slug: show.slug })) : [{ slug: '__none__' }]
}

export async function generateMetadata({ params }: PageProps<'/shows/[slug]'>): Promise<Metadata> {
	const { slug } = await params
	const show = await getShowBySlug(slug)
	return { title: show?.title ?? 'Not found' }
}

/**
 * @description The show and its episodes: cached once for everyone. `marks` holds one slot per
 * episode, rendered by the page outside this cache scope. A cached component passes JSX props
 * through without rendering them or adding them to its cache key, so the list stays shared while
 * each viewer's marks stream into it.
 */
async function ShowView({ slug, marks }: { slug: string; marks: Record<number, ReactNode> }) {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
	const show = await getShowBySlug(slug)
	if (!show) {
		return null
	}
	const episodes = await getEpisodes(show.id)
	return (
		<article>
			<h1 data-testid="show-title">{show.title}</h1>
			<p>{show.description}</p>
			<ol className="episodes">
				{episodes.map((episode) => (
					<li key={episode.id}>
						<span className="code">{episodeCode(episode)}</span>{' '}
						<span data-testid="episode-title">{episode.title}</span> {marks[episode.id]}
					</li>
				))}
			</ol>
			<RenderedAt id="show" at={Date.now()} />
		</article>
	)
}

/**
 * @description Per request, never cached: whether the signed-in viewer watched this episode, as a
 * toggle button. Anonymous visitors get nothing.
 */
async function WatchedMark({ episodeId, code }: { episodeId: number; code: string }) {
	const watched = await getWatchedEpisodeIds()
	if (!watched) {
		return null
	}
	const isWatched = watched.has(episodeId)
	return (
		<form action={toggleWatched} className="mark">
			<input type="hidden" name="episode" value={episodeId} />
			<button type="submit" data-episode={code} data-watched={isWatched}>
				{isWatched ? '✓ Watched' : 'Mark watched'}
			</button>
		</form>
	)
}

export default async function ShowPage({ params }: PageProps<'/shows/[slug]'>) {
	// Awaited outside <Suspense> so each show gets its own prerendered shell.
	const { slug } = await params
	const show = await getShowBySlug(slug)
	if (!show) {
		notFound()
	}
	const episodes = await getEpisodes(show.id)
	const marks = Object.fromEntries(
		episodes.map((episode) => [
			episode.id,
			<Suspense key={episode.id} fallback={null}>
				<WatchedMark episodeId={episode.id} code={episodeCode(episode)} />
			</Suspense>,
		]),
	)
	return <ShowView slug={slug} marks={marks} />
}
