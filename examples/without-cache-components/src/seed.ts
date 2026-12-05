/**
 * @description Seed the example: `npm run seed` (runs with `payload run`). Idempotent: clears and recreates
 * everything. Writes pass `context: { payloadCache: false }`: a script runs outside any Next.js
 * request, so there is nothing to invalidate in-process (and nothing is cached yet).
 */
import config from '@payload-config'
import { getPayload } from 'payload'

const ctx = { payloadCache: false } as const

const payload = await getPayload({ config })

for (const collection of ['posts', 'authors', 'categories', 'users'] as const) {
	await payload.delete({
		collection,
		where: { id: { exists: true } },
		trash: true,
		overrideAccess: true,
		context: ctx,
	})
}

await payload.create({
	collection: 'users',
	data: {
		email: process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com',
		password: process.env.SEED_ADMIN_PASSWORD ?? 'password',
		name: 'Admin',
	},
	overrideAccess: true,
	context: ctx,
})

const author = async (name: string, slug: string, bio: string) =>
	payload.create({
		collection: 'authors',
		data: { name, slug, bio },
		overrideAccess: true,
		context: ctx,
	})
const alice = await author('Alice Adams', 'alice', 'Writes about caching.')
const bob = await author('Bob Brown', 'bob', 'Writes about databases.')
const carol = await author('Carol Chen', 'carol', 'Has not published anything yet.')

const category = async (title: string, slug: string) =>
	payload.create({
		collection: 'categories',
		data: { title, slug },
		overrideAccess: true,
		context: ctx,
	})
const news = await category('News', 'news')
const tech = await category('Tech', 'tech')

const posts = [
	{ slug: 'hello-world', title: 'Hello world', author: alice.id, categories: [news.id], day: 1 },
	{
		slug: 'tagging-reads',
		title: 'Tagging reads precisely',
		author: alice.id,
		categories: [tech.id],
		day: 2,
	},
	{
		slug: 'postgres-commits',
		title: 'When does Postgres commit?',
		author: bob.id,
		categories: [tech.id, news.id],
		day: 3,
	},
	{
		slug: 'stale-while-revalidate',
		title: 'Stale while revalidate',
		author: bob.id,
		categories: [tech.id],
		day: 4,
	},
]
for (const p of posts) {
	await payload.create({
		collection: 'posts',
		data: {
			title: p.title,
			slug: p.slug,
			excerpt: `Excerpt of “${p.title}”.`,
			content: `Body of “${p.title}”.`,
			author: p.author,
			categories: p.categories,
			publishedAt: new Date(Date.UTC(2026, 0, p.day)).toISOString(),
			_status: 'published',
		},
		overrideAccess: true,
		context: ctx,
	})
}
// A draft that visitors must never see.
await payload.create({
	collection: 'posts',
	data: { title: 'Unpublished draft', slug: 'draft-post', author: carol.id, _status: 'draft' },
	draft: true,
	overrideAccess: true,
	context: ctx,
})

await payload.updateGlobal({
	slug: 'header',
	data: {
		siteName: 'payload-cache example',
		nav: [
			{ label: 'Home', url: '/' },
			{ label: 'Alice', url: '/authors/alice' },
			{ label: 'Bob', url: '/authors/bob' },
		],
	},
	overrideAccess: true,
	context: ctx,
})

payload.logger.info(
	'Seeded: admin@example.com / password, 3 authors, 2 categories, 4 posts + 1 draft',
)
process.exit(0)
