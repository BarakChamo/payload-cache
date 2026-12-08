import { describe, expect, it } from 'vitest'

import { hash, stableStringify } from '../../src/core/hash.js'
import { createTagger, MAX_TAG_LENGTH } from '../../src/core/tags.js'

describe('hash', () => {
	// @lat: [[tests#Tags#Hashes are deterministic and short]]
	it('is deterministic and short', () => {
		expect(hash('hello')).toBe(hash('hello'))
		expect(hash('hello')).not.toBe(hash('hellp'))
		expect(hash('x'.repeat(10_000)).length).toBeLessThanOrEqual(14)
		expect(hash('')).toMatch(/^[0-9a-z]+$/u)
	})

	// @lat: [[tests#Tags#Stable stringify ignores key order]]
	it('stableStringify ignores key order and handles dates', () => {
		expect(stableStringify({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(
			stableStringify({ b: { d: [1, 2], c: 2 }, a: 1 }),
		)
		expect(stableStringify(new Date('2026-01-01T00:00:00Z'))).toBe('"2026-01-01T00:00:00.000Z"')
		expect(stableStringify(undefined)).toBe('undefined')
		expect(stableStringify(null)).toBe('null')
	})
})

describe('createTagger', () => {
	const t = createTagger()

	// @lat: [[tests#Tags#Tags are readable]]
	it('builds readable tags', () => {
		expect(t.all()).toBe('pc:all')
		expect(t.doc('posts', 12)).toBe('pc:d:posts:12')
		expect(t.doc('posts', '65a1f0', 'fr')).toBe('pc:d:posts:65a1f0@fr')
		expect(t.global('header')).toBe('pc:g:header')
		expect(t.field('posts', 'meta.title', 'en')).toBe('pc:f:posts:meta.title@en')
		expect(t.membership('posts')).toBe('pc:m:posts')
		expect(t.collection('posts')).toBe('pc:c:posts')
		expect(t.scope('posts')).toBe('pc:p:posts')
		expect(t.existence('posts', 3)).toBe('pc:e:posts:3')
		expect(t.existence('posts')).toBe('pc:e:posts')
		expect(t.custom('navigation')).toBe('pc:x:navigation')
		expect(t.signedIn('collection', 'posts')).toBe('pc:a:c:posts')
		expect(t.signedIn('global', 'header')).toBe('pc:a:g:header')
	})

	// @lat: [[tests#Tags#Unsafe values are hashed]]
	it('hashes values and unsafe segments', () => {
		const v = t.value('posts', 'slug', 'hello world, again')
		expect(v.startsWith('pc:v:posts:slug=')).toBe(true)
		expect(v).not.toContain(' ')
		expect(v).not.toContain(',')
		expect(t.value('posts', 'slug', 'a')).not.toBe(t.value('posts', 'slug', 'b'))
		const unsafe = t.doc('pösts', 'a,b')
		expect(unsafe).not.toContain(',')
		expect(/^[\u0020-\u007E]+$/u.test(unsafe)).toBe(true)
	})

	// @lat: [[tests#Tags#Tags never exceed the platform length]]
	it('never exceeds the platform tag length', () => {
		const long = t.field('c'.repeat(60), `${'p'.repeat(60)}.${'q'.repeat(300)}`, 'fr')
		expect(long.length).toBeLessThanOrEqual(MAX_TAG_LENGTH)
	})

	// @lat: [[tests#Tags#Namespaces keep apps apart]]
	it('namespaces and owns', () => {
		const ns = createTagger({ namespace: 'site-a', prefix: 'cms' })
		expect(ns.doc('posts', 1)).toBe('cms:site-a:d:posts:1')
		expect(ns.owns('cms:site-a:d:posts:1')).toBe(true)
		expect(ns.owns('pc:d:posts:1')).toBe(false)
		expect(createTagger({ namespace: 'site-b', prefix: 'cms' }).doc('posts', 1)).not.toBe(
			ns.doc('posts', 1),
		)
	})

	// @lat: [[tests#Tags#Invalid prefixes are rejected]]
	it('rejects invalid prefixes', () => {
		expect(() => createTagger({ prefix: 'has space' })).toThrow(/prefix/u)
		expect(() => createTagger({ prefix: '' })).toThrow(/prefix/u)
	})
})
