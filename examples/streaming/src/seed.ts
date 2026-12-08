/**
 * @description Seed the example: `bun run seed` (runs with `payload run`). Idempotent: clears and
 * recreates everything. Writes pass `context: { payloadCache: false }`: a script runs outside any
 * Next.js request, so there is nothing to invalidate in-process (and nothing is cached yet).
 */
import config from '@payload-config'
import { getPayload } from 'payload'

const ctx = { payloadCache: false } as const
const opts = { overrideAccess: true, context: ctx } as const

const payload = await getPayload({ config })

for (const collection of ['watched', 'episodes', 'shows', 'viewers', 'users'] as const) {
	await payload.delete({ collection, where: { id: { exists: true } }, ...opts })
}

await payload.create({
	collection: 'users',
	data: { email: 'admin@example.com', password: 'password', name: 'Admin' },
	...opts,
})

const catalogue = [
	{
		title: 'Night Shift',
		slug: 'night-shift',
		description: 'A hospital after midnight.',
		episodes: ['Pilot', 'Code Blue', 'Graveyard', 'Sunrise'],
	},
	{
		title: 'Deep Field',
		slug: 'deep-field',
		description: 'A crew at the edge of the solar system.',
		episodes: ['Launch', 'Drift', 'Signal'],
	},
	{
		title: 'Small Claims',
		slug: 'small-claims',
		description: 'Tiny disputes, enormous egos.',
		episodes: ['The Fence', 'The Parrot', 'The Casserole'],
	},
]
// Episode ids by code, e.g. episodeIds['night-shift S1E2'].
const episodeIds: Record<string, number> = {}
for (const { episodes, ...data } of catalogue) {
	const show = await payload.create({ collection: 'shows', data, ...opts })
	for (const [index, title] of episodes.entries()) {
		const episode = await payload.create({
			collection: 'episodes',
			data: { title, show: show.id, season: 1, number: index + 1 },
			...opts,
		})
		episodeIds[`${data.slug} S1E${index + 1}`] = episode.id
	}
}

const viewers = {
	alice: ['night-shift S1E1', 'night-shift S1E2', 'deep-field S1E1'],
	bob: ['night-shift S1E3'],
}
for (const [name, watched] of Object.entries(viewers)) {
	const viewer = await payload.create({
		collection: 'viewers',
		data: { name, email: `${name}@example.com`, password: 'password' },
		...opts,
	})
	for (const code of watched) {
		await payload.create({
			collection: 'watched',
			data: { viewer: viewer.id, episode: episodeIds[code] ?? 0 },
			...opts,
		})
	}
}

payload.logger.info(
	'Seeded: admin@example.com (admin), alice@ and bob@example.com (viewers), all with password "password"',
)
process.exit(0)
