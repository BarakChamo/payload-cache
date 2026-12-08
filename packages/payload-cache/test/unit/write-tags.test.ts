import { beforeAll, describe, expect, it } from 'vitest'

import type { SchemaIndex } from '../../src/core/schema.js'
import { getSchemaIndex } from '../../src/core/schema.js'
import { createTagger } from '../../src/core/tags.js'
import type { WriteTagContext } from '../../src/core/write-tags.js'
import { computeWriteTags, visibilityOf } from '../../src/core/write-tags.js'
import { makeConfig } from '../fixtures/config.js'
import { must } from './helpers.js'

const t = createTagger()
let index: SchemaIndex
let ctx: WriteTagContext

beforeAll(async () => {
	index = getSchemaIndex(await makeConfig({ name: 'unit_write' }))
	ctx = { index, localeTags: true, tagger: t }
})

const post = (over: Record<string, unknown> = {}) => ({
	_status: 'published',
	author: 1,
	categories: [1],
	featured: false,
	id: 10,
	layout: [],
	meta: { image: null, title: { de: null, en: 'Meta', fr: null } },
	slug: 'hello',
	tags: [{ id: 'r1', tag: 'a' }],
	title: { de: null, en: 'Hello', fr: 'Bonjour' },
	updatedAt: '2026-01-01T00:00:00.000Z',
	views: 1,
	...over,
})

const entityOf = (slug: string) =>
	must(index.collections.get(slug) ?? index.globals.get(slug), `entity ${slug}`)

const run = (
	before: null | object,
	after: null | object,
	slug = 'posts',
	id: number | string = 10,
) => computeWriteTags(ctx, { after, before, entity: entityOf(slug), id })

describe('computeWriteTags', () => {
	// @lat: [[tests#Write tags#Scalar edits emit soft document, field and value tags]]
	it('scalar edit: doc, field and old/new value tags, soft', () => {
		const r = run(post(), post({ views: 2 }))
		expect([...r.soft]).toStrictEqual(
			expect.arrayContaining([
				t.doc('posts', 10),
				t.field('posts', 'views'),
				t.value('posts', 'views', '1'),
				t.value('posts', 'views', '2'),
				t.collection('posts'),
			]),
		)
		expect(r.hard.size).toBe(0)
		expect(r.soft.has(t.membership('posts'))).toBe(false)
		expect(r.event).toMatchObject({ kind: 'update', paths: ['views'] })
	})

	// @lat: [[tests#Write tags#Localized edits reach only the locale and its fallback dependents]]
	it('localized edit only reaches the edited locale and its fallback dependents', () => {
		const r = run(post(), post({ title: { de: null, en: 'Hello', fr: 'Salut' } }))
		expect([...r.soft]).toStrictEqual(
			expect.arrayContaining([
				t.field('posts', 'title', 'fr'),
				t.field('posts', 'title', 'de'),
				t.doc('posts', 10, 'fr'),
				t.doc('posts', 10, 'de'),
			]),
		)
		expect(r.soft.has(t.field('posts', 'title', 'en'))).toBe(false)
		expect(r.soft.has(t.doc('posts', 10, 'en'))).toBe(false)
		// 'all' readers
		expect(r.soft.has(t.doc('posts', 10))).toBe(true)
		expect(r.event?.locales.toSorted()).toStrictEqual(['de', 'fr'])
	})

	// @lat: [[tests#Write tags#Default-locale edits reach every fallback locale]]
	it('editing the default locale reaches every locale that falls back to it', () => {
		const r = run(post(), post({ title: { de: null, en: 'Hi', fr: 'Bonjour' } }))
		for (const l of ['en', 'fr', 'de']) {
			expect(r.soft.has(t.doc('posts', 10, l))).toBe(true)
		}
	})

	// @lat: [[tests#Write tags#Non-localized edits reach every locale]]
	it('non-localized edit reaches every locale', () => {
		const r = run(post(), post({ slug: 'hello-2' }))
		for (const l of ['en', 'fr', 'de']) {
			expect(r.soft.has(t.doc('posts', 10, l))).toBe(true)
		}
		expect(r.soft.has(t.value('posts', 'slug', 'hello'))).toBe(true)
		expect(r.soft.has(t.value('posts', 'slug', 'hello-2'))).toBe(true)
	})

	// @lat: [[tests#Write tags#hasMany edits emit only added and removed values]]
	it('hasMany only emits values that were added or removed', () => {
		const r = run(post({ categories: [1, 2] }), post({ categories: [2, 3] }))
		expect(r.soft.has(t.value('posts', 'categories', '1'))).toBe(true)
		expect(r.soft.has(t.value('posts', 'categories', '3'))).toBe(true)
		expect(r.soft.has(t.value('posts', 'categories', '2'))).toBe(false)
	})

	// @lat: [[tests#Write tags#Array rows emit child paths and row count]]
	it('array rows: child paths and row count', () => {
		const r = run(
			post(),
			post({
				tags: [
					{ id: 'r1', tag: 'a' },
					{ id: 'r2', tag: 'b' },
				],
			}),
		)
		expect(r.soft.has(t.field('posts', 'tags.tag'))).toBe(true)
		expect(r.soft.has(t.value('posts', 'tags.tag', 'b'))).toBe(true)
		expect(r.soft.has(t.field('posts', 'tags'))).toBe(true)
	})

	// @lat: [[tests#Write tags#Publishing emits membership, existence and every value]]
	it('publishing: membership, existence and every value, no field tags', () => {
		const r = run(post({ _status: 'draft' }), post())
		expect([...r.soft]).toStrictEqual(
			expect.arrayContaining([
				t.membership('posts'),
				t.existence('posts', 10),
				t.value('posts', 'slug', 'hello'),
				t.value('posts', 'title', 'Hello', 'en'),
			]),
		)
		expect([...r.soft].some((x) => x.startsWith('pc:f:'))).toBe(false)
		expect(r.event?.kind).toBe('publish')
	})

	// @lat: [[tests#Write tags#Unpublishing expires the document immediately]]
	it('unpublishing expires the document immediately', () => {
		const r = run(post(), post({ _status: 'draft' }))
		expect(r.hard.has(t.doc('posts', 10))).toBe(true)
		expect(r.hard.has(t.doc('posts', 10, 'fr'))).toBe(true)
		expect(r.hard.has(t.collection('posts'))).toBe(true)
		expect(r.soft.has(t.membership('posts'))).toBe(true)
		expect(r.event?.kind).toBe('unpublish')
	})

	// @lat: [[tests#Write tags#Draft-only changes emit nothing]]
	it('draft-only changes emit nothing', () => {
		expect(run(post({ _status: 'draft' }), post({ _status: 'draft', views: 99 })).event).toBeNull()
		expect(run(null, post({ _status: 'draft' })).event).toBeNull()
	})

	// @lat: [[tests#Write tags#Identical snapshots emit nothing]]
	it('identical snapshots emit nothing', () => {
		const r = run(post(), post())
		expect(r.event).toBeNull()
		expect(r.soft.size + r.hard.size).toBe(0)
	})

	// @lat: [[tests#Write tags#Deletes are hard and invisible deletes still emit existence]]
	it('deleting: hard doc tags; deleting an invisible doc still emits existence', () => {
		const r = run(post(), null)
		expect(r.hard.has(t.doc('posts', 10))).toBe(true)
		expect(r.event?.kind).toBe('delete')
		const hidden = run(post({ _status: 'draft' }), null)
		expect([...hidden.soft]).toStrictEqual([t.existence('posts', 10), t.existence('posts')])
	})

	// @lat: [[tests#Write tags#Trash and restore change visibility]]
	it('trash and restore', () => {
		const trashed = run(post(), post({ deletedAt: '2026-01-02T00:00:00.000Z' }))
		expect(trashed.event?.kind).toBe('trash')
		expect(trashed.hard.has(t.doc('posts', 10))).toBe(true)
		const restored = run(post({ deletedAt: '2026-01-02T00:00:00.000Z' }), post({ deletedAt: null }))
		expect(restored.event?.kind).toBe('restore')
		expect(restored.soft.has(t.membership('posts'))).toBe(true)
	})

	// @lat: [[tests#Write tags#Unpublishing one locale is a takedown for that locale]]
	it('per-locale status (Payload 4): unpublishing one locale', () => {
		const before = post({ _status: { de: 'published', en: 'published', fr: 'published' } })
		const after = post({ _status: { de: 'published', en: 'published', fr: 'draft' } })
		const r = run(before, after)
		expect(r.hard.has(t.doc('posts', 10, 'fr'))).toBe(true)
		expect(r.hard.has(t.doc('posts', 10, 'en'))).toBe(false)
		expect(r.event?.kind).toBe('unpublish')
	})

	// @lat: [[tests#Write tags#Globals never emit membership]]
	it('globals use the global tag and never membership', () => {
		const r = run(
			{ nav: [{ id: 'a', label: { en: 'Home', fr: 'Accueil', de: null }, page: 1 }] },
			{ nav: [{ id: 'a', label: { en: 'Home', fr: 'Maison', de: null }, page: 1 }] },
			'header',
		)
		expect([...r.soft]).toStrictEqual(
			expect.arrayContaining([
				t.global('header'),
				t.global('header', 'fr'),
				t.global('header', 'de'),
			]),
		)
		expect(r.soft.has(t.global('header', 'en'))).toBe(false)
		expect([...r.soft].some((x) => /^pc:[mf]:/u.test(x))).toBe(false)
	})

	// @lat: [[tests#Write tags#Disabled locale tags emit locale-neutral tags]]
	it('localeTags: false emits only locale-neutral tags', () => {
		const r = computeWriteTags(
			{ ...ctx, localeTags: false },
			{
				after: post({ views: 5 }),
				before: post(),
				entity: entityOf('posts'),
				id: 10,
			},
		)
		expect([...r.soft].some((x) => x.includes('@'))).toBe(false)
	})
})

describe('visibilityOf', () => {
	// @lat: [[tests#Write tags#Collections without drafts are always visible]]
	it('collections without drafts are always visible', () => {
		expect(visibilityOf(entityOf('authors'), { id: 1 }, index)).toStrictEqual({ all: true })
		expect(visibilityOf(entityOf('authors'), null, index)).toStrictEqual({
			all: false,
			locales: new Set(),
		})
	})
})
