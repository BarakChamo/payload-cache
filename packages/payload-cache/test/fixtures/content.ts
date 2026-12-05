import type { Payload } from 'payload'

/** @description Returns the value, or throws when it is missing (for indexes known to be in range). */
export function defined<T>(value: T | undefined, what = 'value'): T {
	if (value === undefined) {
		throw new Error(`Expected ${what} to be defined`)
	}
	return value
}

/** @description Deterministic PRNG (mulberry32). */
export function rng(seedValue: number) {
	let a = seedValue >>> 0
	const nextFloat = () => {
		a = (a + 0x6d_2b_79_f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
	}
	return {
		bool: (p = 0.5) => nextFloat() < p,
		int: (min: number, max: number) => Math.floor(nextFloat() * (max - min + 1)) + min,
		next: nextFloat,
		pick: <T>(list: readonly T[]): T =>
			defined(list[Math.floor(nextFloat() * list.length)], 'list item'),
		sample: <T>(list: readonly T[], n: number): T[] => {
			const copy = [...list]
			const out: T[] = []
			while (copy.length > 0 && out.length < n) {
				const index = Math.floor(nextFloat() * copy.length)
				const [item] = copy.splice(index, 1)
				out.push(defined(item, 'sampled item'))
			}
			return out
		},
	}
}

export type Rng = ReturnType<typeof rng>

const text = (t: string) => ({
	detail: 0,
	format: 0,
	mode: 'normal',
	style: '',
	text: t,
	type: 'text',
	version: 1,
})

export const lexical = {
	block: (fields: Record<string, unknown>) => ({ fields, format: '', type: 'block', version: 2 }),
	link: (relationTo: string, id: number | string, label = 'link') => ({
		children: [text(label)],
		direction: null,
		fields: { doc: { relationTo, value: id }, linkType: 'internal', newTab: false },
		format: '',
		id: `l${String(id)}`,
		indent: 0,
		type: 'link',
		version: 3,
	}),
	paragraph: (...children: unknown[]) => ({
		children: children.map((c) => (typeof c === 'string' ? text(c) : c)),
		direction: null,
		format: '',
		indent: 0,
		textFormat: 0,
		type: 'paragraph',
		version: 1,
	}),
	relationship: (relationTo: string, id: number | string) => ({
		format: '',
		relationTo,
		type: 'relationship',
		value: id,
		version: 2,
	}),
	root: (...children: unknown[]) => ({
		root: { children, direction: null, format: '', indent: 0, type: 'root', version: 1 },
	}),
	upload: (relationTo: string, id: number | string) => ({
		fields: null,
		format: '',
		id: `u${String(id)}`,
		relationTo,
		type: 'upload',
		value: id,
		version: 3,
	}),
}

export interface Seeded {
	authors: (number | string)[]
	categories: (number | string)[]
	media: (number | string)[]
	posts: (number | string)[]
	pages: (number | string)[]
	slugs: string[]
}

const SKIP = { payloadCache: false } as const

export async function createMedia(payload: Payload, alt: string, track = false) {
	const data = Buffer.from(`file ${alt} ${Math.random()}`)
	return payload.create({
		overrideAccess: true,
		collection: 'media',
		context: track ? {} : SKIP,
		data: { alt },
		file: {
			data,
			mimetype: 'text/plain',
			name: `${alt.replaceAll(/\W/gu, '-')}-${Date.now()}.txt`,
			size: data.length,
		},
	})
}

type Id = number | string

/**
 * @description The lexical body of the i-th seeded post; links to the previous post when there is
 * one.
 */
function postContent(i: number, slug: string, related: Id | undefined, media: Id[]) {
	const hasRelated = related !== undefined
	return lexical.root(
		lexical.paragraph(`Body of ${slug}`, ...(hasRelated ? [lexical.link('posts', related)] : [])),
		...(i % 2 === 0 ? [lexical.upload('media', defined(media[i % media.length], 'media'))] : []),
		...(hasRelated && i % 3 === 0 ? [lexical.relationship('posts', related)] : []),
		...(hasRelated && i % 3 === 1
			? [
					lexical.block({
						blockName: '',
						blockType: 'callout',
						id: `cb${i}`,
						relatedPost: related,
						text: 'see also',
					}),
				]
			: []),
	)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/**
 * @description Rows of an array field (e.g. a global's `nav`), each with `patch(row, index)` merged in.
 * Anything that is not an array of objects yields no rows.
 */
export function patchRows(
	value: unknown,
	patch: (row: Record<string, unknown>, index: number) => Record<string, unknown>,
): Record<string, unknown>[] {
	const rows: Record<string, unknown>[] = []
	for (const row of Array.isArray(value) ? value : []) {
		if (isRecord(row)) {
			rows.push({ ...row, ...patch(row, rows.length) })
		}
	}
	return rows
}

/** @description Seed a small but structurally complete content graph. Writes are not tracked. */
export async function seed(payload: Payload, r: Rng): Promise<Seeded> {
	const out: Seeded = { authors: [], categories: [], media: [], pages: [], posts: [], slugs: [] }
	const create = async (
		collection: string,
		data: Record<string, unknown>,
		extra: Record<string, unknown> = {},
	) =>
		payload.create({
			overrideAccess: true,
			collection,
			context: SKIP,
			data,
			...extra,
		})

	for (const alt of ['one', 'two', 'three']) {
		const media = await createMedia(payload, alt)
		out.media.push(media.id)
	}

	for (const [i, name] of ['Ada', 'Grace', 'Linus'].entries()) {
		const a = await create('authors', {
			avatar: out.media[i % out.media.length],
			bio: `bio ${name}`,
			name,
			slug: name.toLowerCase(),
		})
		out.authors.push(a.id)
	}

	for (const [i, slug] of ['news', 'tech', 'life'].entries()) {
		const c = await create('categories', { slug, title: `${slug} en` }, { locale: 'en' })
		await payload.update({
			overrideAccess: true,
			collection: 'categories',
			context: SKIP,
			data: { title: `${slug} fr` },
			id: c.id,
			locale: 'fr',
		})
		if (i === 0) {
			await payload.update({
				overrideAccess: true,
				collection: 'categories',
				context: SKIP,
				data: { title: `${slug} de` },
				id: c.id,
				locale: 'de',
			})
		}
		out.categories.push(c.id)
	}

	const slugs = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf']
	for (const [i, slug] of slugs.entries()) {
		const published = i !== 5
		const related = out.posts.at(-1)
		const doc = await create(
			'posts',
			{
				_status: published ? 'published' : 'draft',
				author: out.authors[i % out.authors.length],
				categories: r.sample(out.categories, r.int(0, 2)),
				content: postContent(i, slug, related, out.media),
				featured: i % 3 === 0,
				layout: [
					{
						blockType: 'hero',
						heading: `Hero ${slug}`,
						image: out.media[(i + 1) % out.media.length],
					},
					...(related === undefined ? [] : [{ blockType: 'related', posts: [related] }]),
				],
				meta: { image: out.media[i % out.media.length], title: `Meta ${slug}` },
				publishedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
				seo: { canonical: `https://example.com/${slug}` },
				slug,
				summary: `Summary ${slug}`,
				tags: [{ tag: i % 2 ? 'odd' : 'even' }, { tag: `t${i}` }],
				title: `Title ${slug}`,
				views: i * 3,
			},
			{ locale: 'en' },
		)
		if (i % 2 === 0) {
			await payload.update({
				overrideAccess: true,
				collection: 'posts',
				context: SKIP,
				data: { title: `Titre ${slug}` },
				id: doc.id,
				locale: 'fr',
			})
		}
		out.posts.push(doc.id)
		out.slugs.push(slug)
	}

	const home = await create('pages', {
		linked: { relationTo: 'posts', value: out.posts[0] },
		slug: 'home',
		title: 'Home',
	})
	const about = await create('pages', {
		highlights: [
			{ relationTo: 'posts', value: out.posts[1] },
			{ relationTo: 'authors', value: out.authors[0] },
		],
		linked: { relationTo: 'categories', value: out.categories[0] },
		parent: home.id,
		slug: 'about',
		title: 'About',
	})
	const contact = await create('pages', { parent: about.id, slug: 'contact', title: 'Contact' })
	out.pages.push(home.id, about.id, contact.id)

	await payload.updateGlobal({
		overrideAccess: true,
		context: SKIP,
		data: {
			nav: [
				{ label: 'Home', page: home.id },
				{ label: 'About', page: about.id },
			],
		},
		locale: 'en',
		slug: 'header',
	})
	const header = await payload.findGlobal({
		overrideAccess: true,
		depth: 0,
		locale: 'en',
		slug: 'header',
	})
	const labels = ['Accueil', 'À propos']
	const nav = patchRows(header.nav, (_row, i) => ({ label: labels[i] }))
	await payload.updateGlobal({
		overrideAccess: true,
		context: SKIP,
		data: { nav },
		locale: 'fr',
		slug: 'header',
	})
	await payload.updateGlobal({
		overrideAccess: true,
		context: SKIP,
		data: { _status: 'published', featuredPost: out.posts[0], siteName: 'Site' },
		slug: 'settings',
	})

	return out
}
