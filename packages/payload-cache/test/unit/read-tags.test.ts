import { beforeAll, describe, expect, it } from 'vitest'

import { dedupeTags } from '../../src/core/coarse-tags.js'
import type { ReadTagContext } from '../../src/core/read-tags.js'
import {
	coarseTags,
	computeReadTags,
	preReadTags,
	queryTags,
	signedInTags,
} from '../../src/core/read-tags.js'
import { getSchemaIndex } from '../../src/core/schema.js'
import { createTagger } from '../../src/core/tags.js'
import { normalizeValue } from '../../src/core/values.js'
import { makeConfig } from '../fixtures/config.js'
import { must } from './helpers.js'

const t = createTagger()
let ctx: ReadTagContext

beforeAll(async () => {
	const config = await makeConfig({ name: 'unit_read' })
	ctx = { index: getSchemaIndex(config), locale: 'en', localeTags: true, tagger: t }
})

describe('queryTags', () => {
	// @lat: [[tests#Read tags#Equality queries yield value tags only]]
	it('equality on an indexable path yields value tags only', () => {
		const tags = queryTags(ctx, 'posts', { slug: { equals: 'hello' } }, '-createdAt')
		expect(tags).toContain(t.value('posts', 'slug', 'hello'))
		expect(tags).not.toContain(t.membership('posts'))
		expect(tags).toContain(t.field('posts', 'createdAt'))
	})

	// @lat: [[tests#Read tags#In and AND-ed equality tag every value]]
	it('`in` yields one value tag per value; AND-ed equality tags every constraint', () => {
		const tags = queryTags(
			ctx,
			'posts',
			{ and: [{ author: { equals: 3 } }, { categories: { in: [1, '2'] } }] },
			[],
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.value('posts', 'author', '3'),
				t.value('posts', 'categories', '1'),
				t.value('posts', 'categories', '2'),
			]),
		)
		expect(tags).not.toContain(t.membership('posts'))
	})

	// @lat: [[tests#Read tags#Numbers and numeric strings normalize alike]]
	it('numbers and numeric strings normalize alike', () => {
		expect(queryTags(ctx, 'posts', { author: { equals: 3 } }, [])).toStrictEqual(
			queryTags(ctx, 'posts', { author: { equals: '3' } }, []),
		)
	})

	// @lat: [[tests#Read tags#Localized equality is scoped to the read locale]]
	it('localized equality is scoped to the read locale', () => {
		expect(queryTags(ctx, 'posts', { title: { equals: 'Hi' } }, [])).toContain(
			t.value('posts', 'title', 'Hi', 'en'),
		)
		expect(
			queryTags({ ...ctx, locale: 'all' }, 'posts', { title: { equals: 'Hi' } }, []),
		).toContain(t.value('posts', 'title', 'Hi'))
		expect(
			queryTags({ ...ctx, localeTags: false }, 'posts', { title: { equals: 'Hi' } }, []),
		).toContain(t.value('posts', 'title', 'Hi'))
	})

	// @lat: [[tests#Read tags#Other operators fall back to membership and field tags]]
	it('other operators fall back to membership + field tags', () => {
		const tags = queryTags(ctx, 'posts', { views: { greater_than: 3 } }, [])
		expect(tags).toStrictEqual(
			expect.arrayContaining([t.membership('posts'), t.field('posts', 'views')]),
		)
	})

	// @lat: [[tests#Read tags#Multi-branch or is not equality-only]]
	it('`or` with several branches is not equality-only; single-branch `or` is', () => {
		const multi = queryTags(
			ctx,
			'posts',
			{ or: [{ slug: { equals: 'a' } }, { slug: { equals: 'b' } }] },
			[],
		)
		expect(multi).toStrictEqual(
			expect.arrayContaining([t.membership('posts'), t.field('posts', 'slug')]),
		)
		const single = queryTags(ctx, 'posts', { or: [{ slug: { equals: 'a' } }] }, [])
		expect(single).toStrictEqual([t.value('posts', 'slug', 'a')])
	})

	// @lat: [[tests#Read tags#Relationship traversal tags both collections]]
	it('relationship traversal tags both collections', () => {
		const tags = queryTags(ctx, 'posts', { 'author.slug': { equals: 'ada' } }, [])
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.membership('posts'),
				t.field('posts', 'author'),
				t.field('authors', 'slug'),
				t.membership('authors'),
			]),
		)
	})

	// @lat: [[tests#Read tags#Empty where is a list query]]
	it('empty where is a list query; default sort from the collection', () => {
		const tags = queryTags(ctx, 'posts', undefined, undefined)
		expect(tags).toStrictEqual(
			expect.arrayContaining([t.membership('posts'), t.field('posts', 'publishedAt')]),
		)
	})

	// @lat: [[tests#Read tags#Too many equality values degrade to a list query]]
	it('too many equality values degrade to a list query', () => {
		const tags = queryTags(
			{ ...ctx, maxValueTags: 3 },
			'posts',
			{ slug: { in: ['a', 'b', 'c', 'd'] } },
			[],
		)
		expect(tags).toContain(t.membership('posts'))
		expect(tags.some((x) => x.startsWith('pc:v:'))).toBe(false)
	})

	// @lat: [[tests#Read tags#Trash reads depend on membership]]
	it('trash reads depend on membership', () => {
		expect(queryTags(ctx, 'posts', { slug: { equals: 'a' } }, [], { trash: true })).toContain(
			t.membership('posts'),
		)
	})
})

describe('computeReadTags', () => {
	// @lat: [[tests#Read tags#findByID tags populated relations and bare references]]
	it('findByID tags the document, its populated relations and bare references', () => {
		const result = {
			author: { avatar: 7, id: 2, name: 'Ada' },
			categories: [{ id: 5, title: 'x' }, 6],
			content: {
				root: {
					children: [
						{ relationTo: 'posts', type: 'relationship', value: { id: 9, title: 'linked' } },
						{ relationTo: 'media', type: 'upload', value: 11 },
						{
							children: [],
							fields: {
								doc: { relationTo: 'pages', value: { id: 3, title: 'p' } },
								linkType: 'internal',
							},
							type: 'link',
						},
						{
							fields: { blockType: 'callout', relatedPost: { id: 12, title: 'c' }, text: 'hi' },
							type: 'block',
						},
					],
				},
			},
			id: 1,
			layout: [
				{ blockType: 'hero', heading: 'h', image: { alt: 'a', id: 8 } },
				{ blockType: 'related', posts: [{ id: 13 }] },
			],
			meta: { image: { id: 14 } },
		}
		const { tags } = computeReadTags(ctx, { collection: 'posts', id: 1, kind: 'findByID' }, result)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.all(),
				t.doc('posts', 1, 'en'),
				// Authors are not localized: no locale suffix
				t.doc('authors', 2),
				// Avatar left unpopulated
				t.existence('media', 7),
				t.doc('categories', 5, 'en'),
				t.existence('categories', 6),
				// Lexical relationship node
				t.doc('posts', 9, 'en'),
				// Lexical upload node, unpopulated
				t.existence('media', 11),
				// Lexical link
				t.doc('pages', 3),
				// Lexical block field
				t.doc('posts', 12, 'en'),
				// Blocks field upload
				t.doc('media', 8),
				t.doc('posts', 13, 'en'),
				// Group field
				t.doc('media', 14),
				t.scope('posts'),
				t.scope('media'),
			]),
		)
	})

	// @lat: [[tests#Read tags#Joins depend on the joined collection]]
	it('joins depend on the joined collection via the `on` field', () => {
		const result = {
			id: 4,
			name: 'Ada',
			posts: { docs: [{ id: 21, title: 'a' }, 22], hasNextPage: false },
		}
		const { tags } = computeReadTags(
			ctx,
			{ collection: 'authors', id: 4, kind: 'findByID' },
			result,
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.value('posts', 'author', '4'),
				t.doc('posts', 21, 'en'),
				t.existence('posts', 22),
			]),
		)
	})

	// @lat: [[tests#Read tags#Polymorphic relationships record the right collections]]
	it('polymorphic relationships record the right collections', () => {
		const result = {
			highlights: [
				{ relationTo: 'authors', value: { id: 1 } },
				{ relationTo: 'posts', value: 2 },
			],
			id: 1,
			linked: { relationTo: 'categories', value: { id: 3 } },
		}
		const { tags } = computeReadTags(ctx, { collection: 'pages', id: 1, kind: 'findByID' }, result)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.doc('authors', 1),
				t.existence('posts', 2),
				t.doc('categories', 3, 'en'),
			]),
		)
	})

	// @lat: [[tests#Read tags#Find tags the query and every document]]
	it('find tags query membership plus every document', () => {
		const result = { docs: [{ id: 1 }, { id: 2 }], totalDocs: 2 }
		const { tags } = computeReadTags(
			ctx,
			{ collection: 'posts', kind: 'find', where: { featured: { equals: true } } },
			result,
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.value('posts', 'featured', 'true'),
				t.doc('posts', 1, 'en'),
				t.doc('posts', 2, 'en'),
			]),
		)
	})

	// @lat: [[tests#Read tags#Globals carry their global tag]]
	it('globals', () => {
		const result = { nav: [{ label: 'Home', page: { id: 1, parent: 2, title: 'Home' } }] }
		const { tags } = computeReadTags(ctx, { kind: 'findGlobal', slug: 'header' }, result)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.global('header', 'en'),
				t.doc('pages', 1),
				t.existence('pages', 2),
			]),
		)
		const settings = computeReadTags(
			ctx,
			{ kind: 'findGlobal', slug: 'settings' },
			{ featuredPost: 3 },
		)
		// Not localized
		expect(settings.tags).toContain(t.global('settings'))
	})

	// @lat: [[tests#Read tags#Over-budget reads collapse to collection tags]]
	it('collapses over-budget collections into collection tags', () => {
		const docs = Array.from({ length: 30 }, (_, i) => ({ author: { id: 1000 + i }, id: i + 1 }))
		const { collapsed, tags } = computeReadTags(
			{ ...ctx, tagBudget: 40 },
			{ collection: 'posts', kind: 'find' },
			{ docs },
		)
		expect(collapsed.length).toBeGreaterThan(0)
		expect(tags.length).toBeLessThanOrEqual(128)
		expect(tags).toContain(t.collection(must(collapsed[0], 'a collapsed collection')))
	})

	// @lat: [[tests#Read tags#Reads never exceed 128 tags]]
	it('never exceeds 128 tags', () => {
		const docs = Array.from({ length: 500 }, (_, i) => ({
			author: { id: 5000 + i },
			categories: [{ id: 9000 + i }],
			id: i + 1,
		}))
		const { tags } = computeReadTags(
			ctx,
			{
				collection: 'posts',
				kind: 'find',
				where: { slug: { in: docs.map((d) => `s${d.id}`).slice(0, 30) } },
			},
			{ docs },
		)
		expect(tags.length).toBeLessThanOrEqual(128)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.collection('posts'),
				t.collection('authors'),
				t.collection('categories'),
			]),
		)
	})
})

describe('collapsing and trimming', () => {
	// @lat: [[tests#Read tags#Collapsing keeps every collection a tag depends on]]
	it('keeps empty joins, traversed paths, bare references and foreign tags when collapsing', () => {
		const collapsed = coarseTags([
			t.all(),
			t.doc('authors', 4),
			// A join that returned no rows leaves only its value tag.
			t.value('posts', 'author', '4'),
			// A where clause across a relationship.
			t.field('categories', 'title'),
			t.existence('media', 7),
			t.global('header', 'en'),
			t.custom('navigation'),
			'not-ours',
		])
		expect(collapsed.toSorted()).toStrictEqual(
			[
				t.all(),
				t.collection('authors'),
				t.scope('authors'),
				t.collection('posts'),
				t.scope('posts'),
				t.collection('categories'),
				t.scope('categories'),
				t.collection('media'),
				t.scope('media'),
				// Deleting a document that was never public sends only existence tags.
				t.existence('media'),
				t.global('header', 'en'),
				t.custom('navigation'),
				'not-ours',
			].toSorted(),
		)
		const namespaced = createTagger({ namespace: 'web' })
		expect(coarseTags([namespaced.all(), namespaced.doc('posts', 1)])).toStrictEqual([
			namespaced.all(),
			namespaced.collection('posts'),
			namespaced.scope('posts'),
		])
		// Without an `all` tag the base is unknown: nothing is guessed.
		expect(coarseTags([t.doc('posts', 1)])).toStrictEqual([t.doc('posts', 1)])
	})

	// @lat: [[tests#Read tags#An over-cap read keeps its empty joins]]
	it('an over-cap read still depends on a join that returned no rows', () => {
		const docs = Array.from({ length: 80 }, (_, i) => ({
			avatar: 3000 + i,
			id: i + 1,
			posts: { docs: [], hasNextPage: false },
		}))
		const { tags } = computeReadTags(
			{ ...ctx, maxTags: 6 },
			{ collection: 'authors', kind: 'find' },
			{ docs },
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.collection('authors'),
				t.collection('posts'),
				t.scope('posts'),
				t.collection('media'),
				t.existence('media'),
			]),
		)
	})

	// @lat: [[tests#Read tags#Every dependent collection carries its scope tag]]
	it('adds the scope tag of joined, referenced and traversed collections', () => {
		const { tags } = computeReadTags(
			ctx,
			{ collection: 'authors', kind: 'find', where: { 'avatar.alt': { like: 'a' } } },
			{ docs: [{ avatar: 7, id: 4, posts: { docs: [], hasNextPage: false } }] },
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([t.scope('authors'), t.scope('posts'), t.scope('media')]),
		)
	})

	// @lat: [[tests#Read tags#Many joins fall back to membership and field tags]]
	it('collapses per-owner join tags before the whole read collapses', () => {
		const docs = Array.from({ length: 30 }, (_, i) => ({
			id: i + 1,
			posts: { docs: [], hasNextPage: false },
		}))
		const { tags } = computeReadTags(
			{ ...ctx, maxTags: 48 },
			{ collection: 'authors', kind: 'find' },
			{ docs },
		)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.membership('posts'),
				t.field('posts', 'author'),
				// The documents keep their exact tags.
				t.doc('authors', 1),
				t.doc('authors', 30),
			]),
		)
		expect(tags).not.toContain(t.value('posts', 'author', '1'))
		expect(tags).not.toContain(t.collection('authors'))
	})

	// @lat: [[tests#Read tags#Untracked collections get no tags]]
	it('skips documents, references and joins of untracked collections, but walks into them', () => {
		const untracked = { ...ctx, tracked: (c: string) => !['authors', 'media'].includes(c) }
		const { tags } = computeReadTags(
			untracked,
			{ collection: 'posts', id: 1, kind: 'findByID' },
			{ author: { avatar: 7, id: 2 }, id: 1, meta: { image: 14 } },
		)
		expect(tags.filter((tag) => /:(?:authors|media)/u.test(tag))).toStrictEqual([])
		const nested = computeReadTags(
			{ ...ctx, tracked: (c: string) => c !== 'posts' },
			{ collection: 'authors', id: 4, kind: 'findByID' },
			{ id: 4, posts: { docs: [{ author: { id: 9 }, id: 21 }], hasNextPage: false } },
		)
		expect(nested.tags).toContain(t.doc('authors', 9))
		expect(nested.tags.filter((tag) => tag.includes(':posts'))).toStrictEqual([])
	})

	// @lat: [[tests#Read tags#A collection tag replaces the finer tags of its collection]]
	it('drops tags a collection tag covers, keeping scope and existence tags', () => {
		const docs = Array.from({ length: 30 }, (_, i) => ({ author: { id: 1000 + i }, id: i + 1 }))
		const { collapsed, tags } = computeReadTags(
			{ ...ctx, tagBudget: 40 },
			{ collection: 'posts', kind: 'find', where: { title: { like: 'a' } } },
			{ docs },
		)
		const whole = must(collapsed[0], 'a collapsed collection')
		expect(tags).toContain(t.collection(whole))
		expect(tags).toContain(t.scope(whole))
		expect(tags.filter((tag) => tag.startsWith(`pc:d:${whole}:`))).toStrictEqual([])
		expect(
			dedupeTags([t.all(), t.collection('posts'), t.membership('posts'), t.existence('posts', 3)]),
		).toStrictEqual([t.all(), t.collection('posts'), t.existence('posts', 3)])
	})
})

describe('signedInTags (read.users)', () => {
	// @lat: [[tests#Read tags#Signed-in reads carry the signed-in tag of every touched collection]]
	it('adds the signed-in tag of the read collection, populated collections and read globals', () => {
		const op = { collection: 'posts', kind: 'find' as const }
		const result = { docs: [{ author: { id: 7, name: 'a' }, id: 1, slug: 's' }] }
		const tags = computeReadTags(ctx, op, result).tags
		const own = signedInTags(t, ctx.index.collections.keys(), op, tags)
		expect(own).toContain(t.signedIn('collection', 'posts'))
		expect(own).toContain(t.signedIn('collection', 'authors'))
		expect(own).not.toContain(t.signedIn('collection', 'categories'))
		expect(
			signedInTags(t, ctx.index.collections.keys(), { kind: 'findGlobal', slug: 'header' }, []),
		).toStrictEqual([t.signedIn('global', 'header')])
	})

	// @lat: [[tests#Read tags#Collapsing keeps signed-in tags]]
	it('keeps signed-in tags when a response collapses to collection tags', () => {
		const collapsed = coarseTags([
			t.all(),
			t.doc('posts', 1),
			t.scope('posts'),
			t.signedIn('collection', 'posts'),
		])
		expect(collapsed).toContain(t.signedIn('collection', 'posts'))
		expect(collapsed).toContain(t.collection('posts'))
	})
})

describe('preReadTags (unstable_cache backend)', () => {
	// @lat: [[tests#Read tags#Up-front tags reach the requested depth]]
	it('tags reachable collections at the requested depth', () => {
		const depth0 = preReadTags(ctx, { collection: 'authors', id: 1, kind: 'findByID' }, 0)
		expect(depth0).toStrictEqual(expect.arrayContaining([t.doc('authors', 1), t.scope('authors')]))
		expect(depth0).not.toContain(t.collection('media'))
		const depth1 = preReadTags(ctx, { collection: 'authors', id: 1, kind: 'findByID' }, 1)
		expect(depth1).toStrictEqual(
			expect.arrayContaining([t.collection('media'), t.collection('posts')]),
		)
		const list = preReadTags(ctx, { collection: 'posts', kind: 'find' }, 0)
		expect(list).toStrictEqual(
			expect.arrayContaining([t.collection('posts'), t.membership('posts')]),
		)
	})

	// @lat: [[tests#Read tags#Up-front tags include join fields at depth 0]]
	it('join fields depend on their collection even at depth 0 (they return IDs)', () => {
		// Authors has a join to posts: unpublishing a post changes every author list.
		expect(preReadTags(ctx, { collection: 'authors', kind: 'find' }, 0)).toContain(
			t.collection('posts'),
		)
	})

	// @lat: [[tests#Read tags#Up-front tags include existence tags]]
	it('every covered collection gets its existence tag (permanent deletes of trashed documents)', () => {
		const tags = preReadTags(ctx, { collection: 'posts', kind: 'find' }, 1)
		expect(tags).toStrictEqual(
			expect.arrayContaining([t.existence('posts'), t.existence('authors')]),
		)
	})

	// @lat: [[tests#Read tags#Up-front tags collapse instead of being cut off]]
	it('too many tags collapse to collection tags instead of being cut off', () => {
		const where = { or: Array.from({ length: 80 }, (_, i) => ({ slug: { equals: `s${i}` } })) }
		const tags = preReadTags(ctx, { collection: 'posts', kind: 'find', where }, 1)
		expect(tags.length).toBeLessThanOrEqual(64)
		expect(tags).toStrictEqual(
			expect.arrayContaining([
				t.all(),
				t.collection('posts'),
				t.existence('posts'),
				t.collection('authors'),
			]),
		)
		expect(tags.some((x) => x.startsWith(`${t.base}:v:`))).toBe(false)
	})
})

describe('normalizeValue', () => {
	// @lat: [[tests#Read tags#Values normalize across representations]]
	it('relationships, dates and primitives', () => {
		expect(normalizeValue({ id: 3, title: 'x' })).toBe('3')
		expect(normalizeValue({ relationTo: 'posts', value: { id: 3 } })).toBe('posts:3')
		expect(normalizeValue(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00.000Z')
		expect(normalizeValue(true)).toBe('true')
		expect(normalizeValue(null)).toBe('null')
		expect(normalizeValue(undefined)).toBe('null')
	})
})
