/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * @description Invalidation oracle.
 *
 * Seeds a structurally complete content graph, runs a catalog of cached reads twice, through the
 * real reader (`createCache`) and as plain Local API calls tagged by the plugin's opt-in read
 * hooks (`read: { tag: true }`), to obtain their results and tags. Then applies random writes
 * through the Local API and checks, for every read:
 *
 * Result changed => read tags ∩ written tags ≠ ∅ (correctness: never stale)
 *
 * It also measures precision: how many reads whose result did NOT change were invalidated.
 */
import { isDeepStrictEqual } from 'node:util'

import { stringify } from 'qs-esm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPublicApiRoute } from '../../src/next/public-api.js'
import { createCache } from '../../src/next/reader.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { setNextEnvForTests } from '../../src/plugin/next-env.js'
import type { Seeded } from '../fixtures/content.js'
import { createMedia, lexical, rng, seed } from '../fixtures/content.js'
import type { TestPayload } from '../fixtures/payload.js'
import { startPayload } from '../fixtures/payload.js'

const ITERATIONS = Number(process.env.PC_ORACLE_ITERATIONS ?? 120)
const SEED = Number(process.env.PC_ORACLE_SEED ?? 1)
const LOCALES = ['en', 'fr', 'de'] as const

let t: TestPayload
let data: Seeded
let collector: null | string[] = null
/**
 * @description What the fake Next.js reports: outside Next, inside "use cache", or rendering a
 * page.
 */
let nextMode = 'none' as 'cache-scope' | 'none' | 'render'
let route: ReturnType<typeof createPublicApiRoute>

const push = (tags: string[]) => {
	if (!collector) {
		throw new Error('tags attached outside a read')
	}
	collector.push(...tags)
}

/** @description The reader inside "use cache" (Cache Components). */
const cms = () =>
	createCache(
		{ payload: t.payload },
		{
			loadNextCache: async () => ({
				cacheTag: (...tags: string[]) => {
					push(tags)
				},
			}),
			loadNextHeaders: async () => ({ draftMode: async () => ({ isEnabled: false }) }),
		},
	)

/**
 * @description The reader on classic ISR: cacheTag reports Cache Components off, reads go through
 * unstable_cache.
 */
const cmsUnstable = () =>
	createCache(
		{ payload: t.payload },
		{
			loadNextCache: async () => ({
				cacheTag: () => {
					throw new Error('`cacheTag()` is only available with the `cacheComponents` config.')
				},
				unstable_cache: ((fn: () => Promise<unknown>, _key: string[], o: { tags: string[] }) =>
					async () => {
						push(o.tags)
						return fn()
					}) as any,
			}),
			loadNextHeaders: async () => ({ draftMode: async () => ({ isEnabled: false }) }),
		},
	)

/**
 * @description The reader with a key-value store, outside "use cache". Entries are dropped when a write's tags
 * intersect theirs, like a real store; every read is then compared with a fresh read, so a store
 * entry that outlives the data it holds fails the test.
 */
const storeEntries = new Map<string, { t: string[]; v: unknown }>()
const cmsStore = () =>
	createCache(
		{
			payload: t.payload,
			store: {
				get: async (k: string) => {
					const hit = storeEntries.get(k)
					if (hit) {
						push(hit.t)
					} // A hit is still a read that depends on these tags
					return hit
				},
				name: 'oracle-store',
				set: async (k: string, v: any, o: { tags: string[] }) => {
					push(o.tags)
					storeEntries.set(k, v)
				},
			},
		},
		{
			loadNextCache: async () => ({
				cacheTag: () => {
					throw new Error(
						'Route "/": `cacheTag()` can only be called inside a "use cache" function.',
					)
				},
			}),
			loadNextHeaders: async () => ({ draftMode: async () => ({ isEnabled: false }) }),
		},
	)

type Cms = Pick<ReturnType<typeof cms>, 'count' | 'find' | 'findByID' | 'findGlobal' | 'findOne'>

/**
 * @description The same reads as plain Local API calls, as an app would write them. Public access
 * (`overrideAccess: false`), so results match the reader's. Tags come from the plugin: the read
 * hooks (`read.tag`, run with nextMode 'cache-scope') or the Local API wrapper (`read.localApi`,
 * run with nextMode 'render').
 */
const localApi = (): Cms => {
	const p = t.payload as any
	return {
		count: (args: any) => p.count({ ...args, overrideAccess: false }),
		find: (args: any) => p.find({ ...args, overrideAccess: false }),
		findByID: (args: any) =>
			p
				.findByID({ ...args, disableErrors: true, overrideAccess: false })
				.then((d: any) => d ?? null),
		findGlobal: (args: any) => p.findGlobal({ ...args, overrideAccess: false }),
		findOne: (args: any) =>
			p
				.find({ ...args, limit: 1, overrideAccess: false, pagination: false })
				.then((r: any) => r.docs[0] ?? null),
	}
}

/** @description Not cached: e.g. a 404 from the public route. Such reads can never be served stale. */
const UNCACHED = Symbol('uncached')

/**
 * @description The same reads over REST, through createPublicApiRoute (`read.http`). Tags come from the
 * response's Cache-Tag header; responses without one are not cacheable.
 */
const http = (): Cms => {
	const call = async (path: string, query: Record<string, unknown>) => {
		const qs = stringify(query, { addQueryPrefix: true })
		const res = await route(new Request(`http://localhost/public-api/${path}${qs}`), {
			params: { slug: path.split('/') },
		})
		const body = res.status === 200 ? await res.json() : null
		const tags = res.headers.get('Cache-Tag')
		if (tags) {
			push(tags.split(','))
		} else {
			collector?.push(UNCACHED as any)
		}
		return body
	}
	const q = ({ collection: _c, id: _i, slug: _s, ...rest }: any) => rest
	return {
		count: async (args: any) => call(`${args.collection}/count`, q(args)),
		find: async (args: any) => call(args.collection, q(args)),
		findByID: async (args: any) => call(`${args.collection}/${args.id}`, q(args)),
		findGlobal: async (args: any) => call(`globals/${args.slug}`, q(args)),
		findOne: async (args: any) =>
			call(args.collection, { ...q(args), limit: 1 }).then((r: any) => r?.docs?.[0] ?? null),
	}
}

const READERS: { make: () => Cms; mode: typeof nextMode; name: string }[] = [
	{ make: cms, mode: 'cache-scope', name: 'cms' },
	{ make: cmsUnstable, mode: 'none', name: 'cms unstable_cache' },
	{ make: cmsStore, mode: 'none', name: 'cms store' },
	{ make: localApi, mode: 'cache-scope', name: 'read.tag' },
	{ make: localApi, mode: 'render', name: 'read.localApi' },
	{ make: http, mode: 'none', name: 'read.http' },
]

interface Query {
	name: string
	run: (c: Cms) => Promise<unknown>
}

function buildQueries(): Query[] {
	const q: Query[] = []
	const add = (name: string, run: Query['run']) => q.push({ name, run })
	for (const locale of LOCALES) {
		add(`posts list ${locale}`, async (c) => c.find({ collection: 'posts', depth: 1, locale }))
		add(`posts featured ${locale}`, async (c) =>
			c.find({ collection: 'posts', depth: 0, locale, where: { featured: { equals: true } } }),
		)
		add(`posts title like ${locale}`, async (c) =>
			c.find({ collection: 'posts', depth: 0, locale, where: { title: { like: 'Titre' } } }),
		)
		add(`posts page2 by views ${locale}`, async (c) =>
			c.find({ collection: 'posts', depth: 0, limit: 2, locale, page: 2, sort: 'views' }),
		)
		for (const slug of [...data.slugs, 'ghost', 'renamed-0']) {
			add(`post ${slug} ${locale} d2`, async (c) =>
				c.findOne({ collection: 'posts', depth: 2, locale, where: { slug: { equals: slug } } }),
			)
		}
		add(`header ${locale}`, async (c) => c.findGlobal({ depth: 2, locale, slug: 'header' }))
		add(`categories ${locale}`, async (c) =>
			c.find({ collection: 'categories', depth: 0, locale, sort: 'slug' }),
		)
	}
	add('posts all-locales', async (c) => c.find({ collection: 'posts', depth: 0, locale: 'all' }))
	for (const id of data.posts) {
		add(`post byID ${id} d0`, async (c) =>
			c.findByID({ collection: 'posts', depth: 0, id, locale: 'en' }),
		)
	}
	for (const id of data.authors) {
		add(`author ${id} d1 (join)`, async (c) => c.findByID({ collection: 'authors', depth: 1, id }))
	}
	for (const id of data.pages) {
		add(`page ${id} d2`, async (c) => c.findByID({ collection: 'pages', depth: 2, id }))
	}
	add('pages list d1', async (c) => c.find({ collection: 'pages', depth: 1, sort: 'slug' }))
	add('posts by author.slug=ada', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { 'author.slug': { equals: 'ada' } } }),
	)
	add('posts by author[0]', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { author: { equals: data.authors[0] } } }),
	)
	add('posts in category[0]', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { categories: { in: [data.categories[0]] } } }),
	)
	add('posts tag even', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { 'tags.tag': { equals: 'even' } } }),
	)
	add('posts hero heading', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { 'layout.heading': { like: 'Hero' } } }),
	)
	add('posts views>5', async (c) =>
		c.find({ collection: 'posts', depth: 0, where: { views: { greater_than: 5 } } }),
	)
	add('posts featured or views>9', async (c) =>
		c.find({
			collection: 'posts',
			depth: 0,
			where: { or: [{ featured: { equals: true } }, { views: { greater_than: 9 } }] },
		}),
	)
	add('posts count featured', async (c) =>
		c.count({ collection: 'posts', where: { featured: { equals: true } } }),
	)
	add('posts count all', async (c) => c.count({ collection: 'posts' }))
	add('settings d1', async (c) => c.findGlobal({ depth: 1, slug: 'settings' }))
	add('media list', async (c) => c.find({ collection: 'media', depth: 0 }))
	add('authors list d0', async (c) => c.find({ collection: 'authors', depth: 0, sort: 'name' }))
	return q
}

async function runAll(queries: Query[]) {
	const out = new Map<string, { cached: boolean; result: unknown; tags: Set<string> }>()
	for (const reader of READERS) {
		const c = reader.make()
		for (const query of queries) {
			collector = []
			nextMode = reader.mode
			let result: unknown
			try {
				result = await query.run(c)
			} finally {
				nextMode = 'none'
			}
			const cached = !collector.includes(UNCACHED as any)
			const tags = new Set(collector.filter((x) => typeof x === 'string'))
			collector = null
			if (cached && tags.size === 0) {
				throw new Error(`[${reader.name}] read "${query.name}" attached no tags`)
			}
			out.set(`[${reader.name}] ${query.name}`, {
				cached,
				result: JSON.parse(JSON.stringify(result ?? null)),
				tags,
			})
		}
	}
	return out
}

function firstDiff(a: any, b: any, path = ''): string {
	if (isDeepStrictEqual(a, b)) {
		return ''
	}
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
			if (!isDeepStrictEqual(a[k], b[k])) {
				return firstDiff(a[k], b[k], `${path}.${k}`)
			}
		}
	}
	return `${path}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`
}

/**
 * @description Every reader must return what the reader without any cache returns (catches stale
 * store hits).
 */
function compareReaders(
	out: Awaited<ReturnType<typeof runAll>>,
	queries: Query[],
	failures: string[],
	at: string,
) {
	for (const query of queries) {
		const truth = out.get(`[cms] ${query.name}`)!.result
		for (const reader of READERS) {
			const got = out.get(`[${reader.name}] ${query.name}`)!
			if (reader.name === 'read.http' && !got.cached) {
				continue
			} // A 404 body, not a document
			if (!isDeepStrictEqual(got.result, truth)) {
				failures.push(
					`${at}: [${reader.name}] "${query.name}" returned something else than a fresh read: ${firstDiff(got.result, truth)}`,
				)
			}
		}
	}
}

interface Write {
	name: string
	run: (r: ReturnType<typeof rng>) => Promise<string | void>
}

function buildWrites(): Write[] {
	const { payload } = t
	const live = () => data.posts
	const pickPost = (r: ReturnType<typeof rng>) => r.pick(live())
	let slugCounter = 0
	const upd = async (
		collection: string,
		id: any,
		d: Record<string, unknown>,
		extra: Record<string, unknown> = {},
	) =>
		payload.update({
			overrideAccess: true,
			collection: collection as any,
			data: d,
			id,
			...extra,
		} as any)

	return [
		{
			name: 'edit post title',
			run: async (r) => {
				const id = pickPost(r)
				const l = r.pick(LOCALES)
				await upd('posts', id, { title: `T${r.int(0, 999)}` }, { locale: l })
				return `${id}@${l}`
			},
		},
		{
			name: 'edit post views',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { views: r.int(0, 20) })
				return String(id)
			},
		},
		{
			name: 'toggle featured',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { featured: r.bool() })
				return String(id)
			},
		},
		{
			name: 'change slug',
			run: async (r) => {
				const id = pickPost(r)
				const slug = r.bool(0.3) ? 'ghost' : `renamed-${slugCounter++ % 2}`
				const clash = await payload.find({
					overrideAccess: true,
					collection: 'posts',
					draft: true,
					limit: 1,
					trash: true,
					where: { slug: { equals: slug } },
				} as any)
				if (clash.docs.length > 0) {
					return 'skipped (slug taken)'
				}
				await upd('posts', id, { slug })
				return `${id} -> ${slug}`
			},
		},
		{
			name: 'change author',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { author: r.pick(data.authors) })
				return String(id)
			},
		},
		{
			name: 'change categories',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { categories: r.sample(data.categories, r.int(0, 3)) })
				return String(id)
			},
		},
		{
			name: 'edit content links',
			run: async (r) => {
				const id = pickPost(r)
				const other = pickPost(r)
				const l = r.pick(LOCALES)
				await upd(
					'posts',
					id,
					{ content: lexical.root(lexical.paragraph('new body', lexical.link('posts', other))) },
					{ locale: l },
				)
				return `${id}@${l} -> ${other}`
			},
		},
		{
			name: 'edit layout',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, {
					layout: [
						{ blockType: 'hero', heading: `Hero ${r.int(0, 9)}`, image: r.pick(data.media) },
						{ blockType: 'related', posts: r.sample(live(), 2) },
					],
				})
				return String(id)
			},
		},
		{
			name: 'edit tags array',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { tags: [{ tag: r.pick(['even', 'odd', 'x']) }] })
				return String(id)
			},
		},
		{
			name: 'edit meta title',
			run: async (r) => {
				const id = pickPost(r)
				const l = r.pick(LOCALES)
				await upd('posts', id, { meta: { title: `M${r.int(0, 99)}` } }, { locale: l })
				return `${id}@${l}`
			},
		},
		{
			name: 'publish',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { _status: 'published' })
				return String(id)
			},
		},
		{
			name: 'unpublish',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { _status: 'draft' })
				return String(id)
			},
		},
		{
			name: 'draft save',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { title: `Draft ${r.int(0, 99)}` }, { draft: true })
				return String(id)
			},
		},
		{
			name: 'autosave',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { views: r.int(100, 200) }, { autosave: true, draft: true })
				return String(id)
			},
		},
		{
			name: 'create post',
			run: async (r) => {
				const published = r.bool(0.7)
				const slug = `new-${slugCounter++}`
				const doc = await payload.create({
					overrideAccess: true,
					collection: 'posts',
					data: {
						_status: published ? 'published' : 'draft',
						author: r.pick(data.authors),
						featured: r.bool(),
						slug,
						tags: [{ tag: 'even' }],
						title: `New ${slug}`,
						views: r.int(0, 20),
					},
					locale: 'en',
				})
				data.posts.push(doc.id)
				return `${doc.id} ${published ? 'published' : 'draft'}`
			},
		},
		{
			name: 'create ghost',
			run: async () => {
				const clash = await payload.find({
					overrideAccess: true,
					collection: 'posts',
					draft: true,
					limit: 1,
					trash: true,
					where: { slug: { equals: 'ghost' } },
				} as any)
				if (clash.docs.length > 0) {
					return 'skipped'
				}
				const doc = await payload.create({
					overrideAccess: true,
					collection: 'posts',
					data: { _status: 'published', slug: 'ghost', title: 'Boo' },
					locale: 'en',
				})
				data.posts.push(doc.id)
				return String(doc.id)
			},
		},
		{
			name: 'delete post',
			run: async (r) => {
				if (live().length < 4) {
					return 'skipped'
				}
				const id = pickPost(r)
				await payload.delete({ overrideAccess: true, collection: 'posts', id, trash: true })
				data.posts = data.posts.filter((p) => p !== id)
				return String(id)
			},
		},
		{
			name: 'trash post',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { deletedAt: new Date().toISOString() }, { trash: true })
				return String(id)
			},
		},
		{
			name: 'restore post',
			run: async (r) => {
				const id = pickPost(r)
				await upd('posts', id, { deletedAt: null }, { trash: true })
				return String(id)
			},
		},
		{
			name: 'edit author name',
			run: async (r) => {
				const id = r.pick(data.authors)
				await upd('authors', id, { name: `N${r.int(0, 99)}` })
				return String(id)
			},
		},
		{
			name: 'edit author slug',
			run: async (r) => {
				const id = r.pick(data.authors)
				await upd('authors', id, {
					slug: r.pick(['ada', 'grace', 'linus', `x${r.int(0, 99)}`]),
				}).catch(() => {})
				return String(id)
			},
		},
		{
			name: 'edit media alt',
			run: async (r) => {
				const id = r.pick(data.media)
				await upd('media', id, { alt: `alt ${r.int(0, 99)}` })
				return String(id)
			},
		},
		{
			name: 'create media',
			run: async (r) => {
				const m = await createMedia(t.payload, `m${r.int(0, 999)}`, true)
				data.media.push(m.id)
				return String(m.id)
			},
		},
		{
			name: 'edit category title',
			run: async (r) => {
				const id = r.pick(data.categories)
				const l = r.pick(LOCALES)
				await upd('categories', id, { title: `C${r.int(0, 99)}` }, { locale: l })
				return `${id}@${l}`
			},
		},
		{
			name: 'edit page title',
			run: async (r) => {
				const id = r.pick(data.pages)
				await upd('pages', id, { title: `P${r.int(0, 99)}` })
				return String(id)
			},
		},
		{
			name: 'edit page links',
			run: async (r) => {
				const id = r.pick(data.pages)
				await upd('pages', id, {
					highlights: [
						{ relationTo: 'authors', value: r.pick(data.authors) },
						{ relationTo: 'posts', value: pickPost(r) },
					],
					linked: r.bool()
						? { relationTo: 'posts', value: pickPost(r) }
						: { relationTo: 'categories', value: r.pick(data.categories) },
				})
				return String(id)
			},
		},
		{
			name: 'edit header label',
			run: async (r) => {
				const l = r.pick(LOCALES)
				const header: any = await payload.findGlobal({
					overrideAccess: true,
					depth: 0,
					locale: l,
					slug: 'header',
				})
				await payload.updateGlobal({
					overrideAccess: true,
					data: { nav: header.nav.map((row: any) => ({ ...row, label: `L${r.int(0, 99)}` })) },
					locale: l,
					slug: 'header',
				})
				return l
			},
		},
		{
			name: 'edit header pages',
			run: async (r) => {
				const header: any = await payload.findGlobal({
					overrideAccess: true,
					depth: 0,
					slug: 'header',
				})
				await payload.updateGlobal({
					overrideAccess: true,
					data: { nav: header.nav.map((row: any) => ({ ...row, page: r.pick(data.pages) })) },
					slug: 'header',
				})
			},
		},
		{
			name: 'settings publish',
			run: async (r) => {
				await payload.updateGlobal({
					overrideAccess: true,
					data: { _status: 'published', featuredPost: pickPost(r), siteName: `S${r.int(0, 9)}` },
					slug: 'settings',
				})
			},
		},
		{
			name: 'settings draft',
			run: async (r) => {
				await payload.updateGlobal({
					overrideAccess: true,
					data: { siteName: `D${r.int(0, 9)}` },
					draft: true,
					slug: 'settings',
				})
			},
		},
		{
			name: 'bulk update featured views',
			run: async (r) => {
				await payload.update({
					overrideAccess: true,
					collection: 'posts',
					data: { views: r.int(0, 30) },
					where: { featured: { equals: true } },
				})
			},
		},
		{
			name: 'bulk publish',
			run: async (r) => {
				await payload.update({
					overrideAccess: true,
					collection: 'posts',
					data: { _status: r.pick(['draft', 'published']) },
					where: { id: { in: r.sample(live(), 2) } },
				})
			},
		},
	]
}

const VARIANTS: { name: string; iterations: number; options: Record<string, unknown> }[] = [
	{ iterations: ITERATIONS, name: 'default', options: {} },
	// A custom prefix and namespace, and locale-neutral tags.
	{
		iterations: Math.ceil(ITERATIONS / 2),
		name: 'prefix+namespace, localeTags off',
		options: { localeTags: false, namespace: 'site', prefix: 'cms' },
	},
]

describe.each(VARIANTS)(
	`invalidation oracle (${process.env.PC_DB ?? 'sqlite'}, $name)`,
	({ iterations, name, options }) => {
		beforeAll(async () => {
			setNextEnvForTests({
				loadCache: async () => ({
					cacheTag: (...tags: string[]) => {
						if (nextMode !== 'cache-scope') {
							throw new Error('cacheTag outside scope')
						}
						push(tags)
					},
					unstable_cache: ((fn: () => Promise<unknown>, _key: string[], o: { tags: string[] }) =>
						async () => {
							push(o.tags)
							return fn()
						}) as any,
				}),
				work: async () => ({ kind: nextMode, route: '/(frontend)/oracle/page' }),
			})
			// Every opt-in read mode on, for every collection and global.
			t = await startPayload(`oracle_${name === 'default' ? 'a' : 'b'}`, {
				read: { http: true, localApi: true, tag: true },
				...options,
			})
			route = createPublicApiRoute({ config: t.payload.config, payloadInstanceCacheKey: t.key })
			storeEntries.clear()
			await t.reset()
			data = await seed(t.payload, rng(SEED))
			t.transport.clear()
		})

		afterAll(async () => {
			setNextEnvForTests()
			await t?.destroy()
		})

		it(`random writes never leave a changed read un-invalidated (${iterations} writes, ${READERS.length} read paths)`, async () => {
			const r = rng(SEED * 7919)
			const writes = buildWrites()
			const failures: string[] = []
			const stats = {
				changed: 0,
				invalidatedUnchanged: 0,
				reads: 0,
				tagsPerWrite: [] as number[],
				unchanged: 0,
			}
			const perWrite = new Map<
				string,
				{ changed: number; invalidatedUnchanged: number; unchanged: number }
			>()

			let queries = buildQueries()
			let before = await runAll(queries)
			compareReaders(before, queries, failures, 'initial')

			for (let i = 0; i < iterations; i++) {
				const write = r.pick(writes)
				t.transport.clear()
				let detail: string | void
				try {
					detail = await write.run(r)
				} catch (error) {
					detail = `threw: ${String(error).slice(0, 120)}`
				}
				await waitForInvalidations()
				const written = t.transport.all
				stats.tagsPerWrite.push(written.size)
				// The store expires entries by tag, as a real one would on the transport's invalidation.
				for (const [k, e] of storeEntries) {
					if (e.t.some((tag) => written.has(tag))) storeEntries.delete(k)
				}

				queries = buildQueries()
				const after = await runAll(queries)
				compareReaders(after, queries, failures, `#${i} ${write.name} (${detail ?? ''})`)
				const w = perWrite.get(write.name) ?? { changed: 0, invalidatedUnchanged: 0, unchanged: 0 }
				for (const [key, a] of after) {
					const b = before.get(key)
					if (!b || !b.cached) {
						continue
					} // Never cached: cannot be served stale
					stats.reads++
					const changed = !isDeepStrictEqual(a.result, b.result)
					const invalidated = [...b.tags].some((tag) => written.has(tag))
					if (changed) {
						stats.changed++
						w.changed++
						if (!invalidated) {
							failures.push(
								`#${i} ${write.name} (${detail ?? ''}) changed "${key}" without invalidating it.\n` +
									`   read tags: ${[...b.tags].join(' ')}\n   written:   ${[...written].join(' ')}`,
							)
						}
					} else {
						stats.unchanged++
						w.unchanged++
						if (invalidated) {
							stats.invalidatedUnchanged++
							w.invalidatedUnchanged++
						}
					}
				}
				perWrite.set(write.name, w)
				before = after
			}

			const precision = stats.unchanged ? 1 - stats.invalidatedUnchanged / stats.unchanged : 1
			const avgTags =
				stats.tagsPerWrite.reduce((a, b) => a + b, 0) / Math.max(1, stats.tagsPerWrite.length)
			const table = [...perWrite.entries()]
				.map(
					([n, x]) =>
						`  ${n.padEnd(28)} changed ${String(x.changed).padStart(4)}  spared ${String(x.unchanged - x.invalidatedUnchanged).padStart(5)}/${String(x.unchanged).padEnd(5)}`,
				)
				.join('\n')
			console.log(
				`oracle (${name}): ${stats.reads} read checks, ${stats.changed} changed, precision ${(precision * 100).toFixed(1)}% ` +
					`(unchanged reads spared), avg ${avgTags.toFixed(1)} tags/write, max ${Math.max(...stats.tagsPerWrite)}\n${table}`,
			)
			expect(failures.slice(0, 10).join('\n\n')).toBe('')
		})
	},
)
