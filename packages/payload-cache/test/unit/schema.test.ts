import { beforeAll, describe, expect, test } from 'vitest'

import type { SchemaIndex } from '../../src/core/schema.js'

import { getSchemaIndex, resolvePath } from '../../src/core/schema.js'
import { makeConfig } from '../fixtures/config.js'

let index: SchemaIndex

beforeAll(async () => {
  // buildConfig sanitizes without connecting to the database.
  const config = await makeConfig({ name: 'unit_schema' })
  index = getSchemaIndex(config)
})

describe('getSchemaIndex', () => {
  test('indexes collections and globals', () => {
    expect([...index.collections.keys()]).toEqual(expect.arrayContaining(['posts', 'authors', 'pages', 'media', 'categories', 'users']))
    expect([...index.globals.keys()]).toEqual(['header', 'settings'])
  })

  test('maps nested paths the way where-clauses address them', () => {
    const posts = index.collections.get('posts')!
    const paths = [...posts.paths.keys()]
    expect(paths).toEqual(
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
        'summary', // unnamed tab: hoisted
        'seo.canonical', // named tab: nested
      ]),
    )
  })

  test('flags localized, indexable and relational paths', () => {
    const posts = index.collections.get('posts')!
    expect(posts.localized).toBe(true)
    expect(posts.drafts).toBe(true)
    expect(posts.trash).toBe(true)
    expect(posts.defaultSort).toBe('-publishedAt')
    expect(posts.paths.get('title')).toMatchObject({ indexable: true, localized: true })
    expect(posts.paths.get('meta.title')).toMatchObject({ localized: true })
    expect(posts.paths.get('slug')).toMatchObject({ indexable: true, localized: false })
    expect(posts.paths.get('author')).toMatchObject({ indexable: true, kind: 'relationship', relationTo: 'authors' })
    expect(posts.paths.get('categories')).toMatchObject({ hasMany: true, indexable: true })
    expect(posts.paths.get('content')).toMatchObject({ indexable: false, kind: 'richText' })
    expect(posts.paths.get('summary')).toMatchObject({ indexable: false, kind: 'unstructured' })
    const pages = index.collections.get('pages')!
    expect(pages.paths.get('linked')).toMatchObject({ indexable: false, polymorphic: true })
    expect(pages.localized).toBe(false)
    expect(index.collections.get('authors')!.paths.get('posts')).toMatchObject({ kind: 'join' })
  })

  test('collects block definitions, including Lexical blocks', () => {
    expect(index.blocks.has('hero')).toBe(true)
    expect(index.blocks.has('related')).toBe(true)
    expect(index.blocks.has('callout')).toBe(true)
  })

  test('computes fallback dependents across chains', () => {
    const deps = index.locales!.dependents
    expect([...deps.get('en')!].sort()).toEqual(['de', 'en', 'fr'])
    expect([...deps.get('fr')!].sort()).toEqual(['de', 'fr'])
    expect([...deps.get('de')!]).toEqual(['de'])
  })

  test('caches per config object', async () => {
    const config = await makeConfig({ name: 'unit_schema_2' })
    expect(getSchemaIndex(config)).toBe(getSchemaIndex(config))
  })
})

describe('resolvePath', () => {
  test('stays in the collection for local paths', () => {
    expect(resolvePath(index, 'posts', 'meta.title').map((l) => [l.collection, l.path])).toEqual([['posts', 'meta.title']])
  })

  test('follows relationships', () => {
    expect(resolvePath(index, 'posts', 'author.slug').map((l) => [l.collection, l.path])).toEqual([
      ['posts', 'author'],
      ['authors', 'slug'],
    ])
    expect(resolvePath(index, 'posts', 'author.avatar.alt').map((l) => [l.collection, l.path])).toEqual([
      ['posts', 'author'],
      ['authors', 'avatar'],
      ['media', 'alt'],
    ])
  })

  test('stops at polymorphic relationships and unknown sub-paths', () => {
    expect(resolvePath(index, 'pages', 'linked.value').map((l) => l.path)).toEqual(['linked'])
    expect(resolvePath(index, 'posts', 'tags.0.tag').map((l) => l.path)).toEqual(['tags.tag'])
    expect(resolvePath(index, 'posts', 'nope.deeper').map((l) => l.path)).toEqual(['nope'])
  })
})
