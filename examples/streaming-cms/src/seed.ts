/**
 * @description Seed the example: `bun run seed` (runs with `payload run`). Idempotent: clears and
 * recreates everything. Writes pass `context: { payloadCache: false }`: a script runs outside any
 * request, and the frontend has cached nothing yet. scripts/smoke.mjs in examples/streaming-web
 * relies on this data.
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
		title: 'The Lighthouse Keepers',
		slug: 'lighthouse-keepers',
		description: 'Two keepers, one island, a light that must never go out.',
		episodes: ['First Night', 'The Fog', 'Supply Boat', 'Storm Season'],
	},
	{
		title: 'Orbit Diner',
		slug: 'orbit-diner',
		description: 'A roadside diner on a space station, open all hours.',
		episodes: ['Grand Opening', 'Zero-G Pancakes', 'The Inspector'],
	},
	{
		title: 'Paper Cities',
		slug: 'paper-cities',
		description: 'An architect builds a city out of paper, one street at a time.',
		episodes: ['Blueprints', 'Rain', 'The Bridge'],
	},
]

/** @description Episode ids by `<show slug>/<number>`, for the watched rows below. */
const episodeIds = new Map<string, number>()
for (const { episodes, ...show } of catalogue) {
	const { id } = await payload.create({ collection: 'shows', data: show, ...opts })
	for (const [i, title] of episodes.entries()) {
		const episode = await payload.create({
			collection: 'episodes',
			data: { show: id, number: i + 1, title },
			...opts,
		})
		episodeIds.set(`${show.slug}/${i + 1}`, episode.id)
	}
}

const watched = {
	alice: ['lighthouse-keepers/1', 'lighthouse-keepers/2', 'orbit-diner/1'],
	bob: ['lighthouse-keepers/3', 'paper-cities/1', 'paper-cities/2'],
}
for (const [name, episodes] of Object.entries(watched)) {
	const viewer = await payload.create({
		collection: 'viewers',
		data: { email: `${name}@example.com`, password: 'password', name },
		...opts,
	})
	for (const key of episodes) {
		await payload.create({
			collection: 'watched',
			data: { viewer: viewer.id, episode: episodeIds.get(key) ?? 0 },
			...opts,
		})
	}
}

payload.logger.info(
	'Seeded: admin@example.com / password (admin), alice@example.com and bob@example.com / password (viewers), 3 shows',
)
process.exit(0)
