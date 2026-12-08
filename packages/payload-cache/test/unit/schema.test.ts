import { beforeAll, describe, expect, it } from 'vitest'

import type { SchemaIndex } from '../../src/core/schema.js'
import { getSchemaIndex, resolvePath } from '../../src/core/schema.js'
import { makeConfig } from '../fixtures/config.js'
import { must } from './helpers.js'

let index: SchemaIndex

beforeAll(async () => {
	// BuildConfig sanitizes without connecting to the database.
	const config = await makeConfig({ name: 'unit_schema' })
	index = getSchemaIndex(config)
})

describe('getSchemaIndex', () => {
	// @lat: [[tests#Schema index#Collections and globals are indexed]]
	it('indexes collections and globals', () => {
		expect([...index.collections.keys()]).toStrictEqual(
			expect.arrayContaining(['posts', 'authors', 'pages', 'media', 'categories', 'users']),
		)
		expect([...index.globals.keys()]).toStrictEqual(['header', 'settings'])
	})

	// @lat: [[tests#Schema index#Nested paths match where clauses]]
	it('maps nested paths the way where-clauses address them', () => {
		const posts = must(index.collections.get('posts'), 'posts')
		const paths = [...posts.paths.keys()]
		expect(paths).toStrictEqual(
			expect.arrayContaining([
				'id',
				'title',
				'slug',
				'author',
				'categories',
				'meta.title',
				'meta.image',
				'tags.tag',
				'layout',
				'layout.blockType',
				'layout.heading',
				'layout.image',
				'layout.posts',
				// Unnamed tab: hoisted
				'summary',
				// Named tab: nested
				'seo.canonical',
			]),
		)
	})

	// @lat: [[tests#Schema index#Paths carry localized, indexable and relational flags]]
	it('flags localized, indexable and relational paths', () => {
		const posts = must(index.collections.get('posts'), 'posts')
		expect(posts.localized).toBe(true)
		expect(posts.drafts).toBe(true)
		expect(posts.trash).toBe(true)
		expect(posts.defaultSort).toBe('-publishedAt')
		expect(posts.paths.get('title')).toMatchObject({ indexable: true, localized: true })
		expect(posts.paths.get('meta.title')).toMatchObject({ localized: true })
		expect(posts.paths.get('slug')).toMatchObject({ indexable: true, localized: false })
		expect(posts.paths.get('author')).toMatchObject({
			indexable: true,
			kind: 'relationship',
			relationTo: 'authors',
		})
		expect(posts.paths.get('categories')).toMatchObject({ hasMany: true, indexable: true })
		expect(posts.paths.get('content')).toMatchObject({ indexable: false, kind: 'richText' })
		expect(posts.paths.get('summary')).toMatchObject({ indexable: false, kind: 'unstructured' })
		const pages = must(index.collections.get('pages'), 'pages')
		expect(pages.paths.get('linked')).toMatchObject({ indexable: false, polymorphic: true })
		expect(pages.localized).toBe(false)
		expect(must(index.collections.get('authors'), 'authors').paths.get('posts')).toMatchObject({
			kind: 'join',
		})
	})

	// @lat: [[tests#Schema index#Block definitions include Lexical blocks]]
	it('collects block definitions, including Lexical blocks', () => {
		expect(index.blocks.has('hero')).toBe(true)
		expect(index.blocks.has('related')).toBe(true)
		expect(index.blocks.has('callout')).toBe(true)
	})

	// @lat: [[tests#Schema index#Fallback dependents follow chains]]
	it('computes fallback dependents across chains', () => {
		const deps = must(index.locales, 'locales').dependents
		expect([...must(deps.get('en'), 'en')].toSorted()).toStrictEqual(['de', 'en', 'fr'])
		expect([...must(deps.get('fr'), 'fr')].toSorted()).toStrictEqual(['de', 'fr'])
		expect([...must(deps.get('de'), 'de')]).toStrictEqual(['de'])
	})

	// @lat: [[tests#Schema index#The index is cached per config]]
	it('caches per config object', async () => {
		const config = await makeConfig({ name: 'unit_schema_2' })
		expect(getSchemaIndex(config)).toBe(getSchemaIndex(config))
	})
})

describe('resolvePath', () => {
	// @lat: [[tests#Schema index#Local paths stay in the collection]]
	it('stays in the collection for local paths', () => {
		expect(
			resolvePath(index, 'posts', 'meta.title').map((l) => [l.collection, l.path]),
		).toStrictEqual([['posts', 'meta.title']])
	})

	// @lat: [[tests#Schema index#Paths follow relationships]]
	it('follows relationships', () => {
		expect(
			resolvePath(index, 'posts', 'author.slug').map((l) => [l.collection, l.path]),
		).toStrictEqual([
			['posts', 'author'],
			['authors', 'slug'],
		])
		expect(
			resolvePath(index, 'posts', 'author.avatar.alt').map((l) => [l.collection, l.path]),
		).toStrictEqual([
			['posts', 'author'],
			['authors', 'avatar'],
			['media', 'alt'],
		])
	})

	// @lat: [[tests#Schema index#Resolution stops at polymorphic and unknown paths]]
	it('stops at polymorphic relationships and unknown sub-paths', () => {
		expect(resolvePath(index, 'pages', 'linked.value').map((l) => l.path)).toStrictEqual(['linked'])
		expect(resolvePath(index, 'posts', 'tags.0.tag').map((l) => l.path)).toStrictEqual(['tags.tag'])
		expect(resolvePath(index, 'posts', 'nope.deeper').map((l) => l.path)).toStrictEqual(['nope'])
	})
})
