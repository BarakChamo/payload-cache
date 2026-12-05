/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'

/** @description Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
	let a = seed >>> 0
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	return {
		bool: (p = 0.5) => next() < p,
		int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
		next,
		pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
		sample: <T>(list: readonly T[], n: number): T[] => {
			const copy = [...list]
			const out: T[] = []
			while (copy.length && out.length < n)
				out.push(copy.splice(Math.floor(next() * copy.length), 1)[0]!)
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
	authors: Array<number | string>
	categories: Array<number | string>
	media: Array<number | string>
	posts: Array<number | string>
	pages: Array<number | string>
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
			name: `${alt.replace(/\W/g, '-')}-${Date.now()}.txt`,
			size: data.length,
		},
	} as any)
}

/** @description Seed a small but structurally complete content graph. Writes are not tracked. */
export async function seed(payload: Payload, r: Rng): Promise<Seeded> {
	const out: Seeded = { authors: [], categories: [], media: [], pages: [], posts: [], slugs: [] }
	const create = (
		collection: string,
		data: Record<string, unknown>,
		extra: Record<string, unknown> = {},
	) =>
		payload.create({
			overrideAccess: true,
			collection: collection as any,
			context: SKIP,
			data,
			...extra,
		} as any)

	for (const alt of ['one', 'two', 'three']) out.media.push((await createMedia(payload, alt)).id)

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
		} as any)
		if (i === 0) {
			await payload.update({
				overrideAccess: true,
				collection: 'categories',
				context: SKIP,
				data: { title: `${slug} de` },
				id: c.id,
				locale: 'de',
			} as any)
		}
		out.categories.push(c.id)
	}

	const slugs = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf']
	for (const [i, slug] of slugs.entries()) {
		const published = i !== 5
		const related = out.posts.length ? out.posts[out.posts.length - 1] : undefined
		const doc = await create(
			'posts',
			{
				_status: published ? 'published' : 'draft',
				author: out.authors[i % out.authors.length],
				categories: r.sample(out.categories, r.int(0, 2)),
				content: lexical.root(
					lexical.paragraph(
						`Body of ${slug}`,
						...(related ? [lexical.link('posts', related)] : []),
					),
					...(i % 2 === 0 ? [lexical.upload('media', out.media[i % out.media.length]!)] : []),
					...(related && i % 3 === 0 ? [lexical.relationship('posts', related)] : []),
					...(related && i % 3 === 1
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
				),
				featured: i % 3 === 0,
				layout: [
					{
						blockType: 'hero',
						heading: `Hero ${slug}`,
						image: out.media[(i + 1) % out.media.length],
					},
					...(related ? [{ blockType: 'related', posts: [related] }] : []),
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
			} as any)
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
	} as any)
	const header: any = await payload.findGlobal({
		overrideAccess: true,
		depth: 0,
		locale: 'en',
		slug: 'header',
	} as any)
	await payload.updateGlobal({
		overrideAccess: true,
		context: SKIP,
		data: {
			nav: header.nav.map((row: any, i: number) => ({ ...row, label: ['Accueil', 'À propos'][i] })),
		},
		locale: 'fr',
		slug: 'header',
	} as any)
	await payload.updateGlobal({
		overrideAccess: true,
		context: SKIP,
		data: { _status: 'published', featuredPost: out.posts[0], siteName: 'Site' },
		slug: 'settings',
	} as any)

	return out
}
