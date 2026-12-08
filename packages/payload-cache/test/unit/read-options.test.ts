/**
 * @description Opt-in read caching options: resolution (plugin-wide `read` + per-entity `read`) and the hooks
 * the plugin installs. Nothing beyond write tracking may be installed unless a read option is set.
 */
import { describe, expect, it } from 'vitest'

import { resolveReadOptions } from '../../src/core/options.js'
import { payloadCache } from '../../src/plugin/index.js'
import { applyPlugin, readOptionsOf } from './helpers.js'

const base = () => ({
	collections: [
		{ fields: [], slug: 'posts' },
		{ fields: [], slug: 'categories' },
	],
	globals: [{ fields: [], slug: 'header' }],
})

describe('resolveReadOptions', () => {
	// @lat: [[tests#Read options#Read caching is off without options]]
	it('Given no options, when resolved, then every kind of read caching is off', () => {
		expect(resolveReadOptions(undefined, undefined)).toStrictEqual({
			http: null,
			localApi: null,
			tag: false,
		})
	})

	// @lat: [[tests#Read options#Entity options override plugin-wide ones per key]]
	it('Given a plugin-wide option, when an entity overrides it, then the entity wins per key', () => {
		const r = resolveReadOptions({ http: true, tag: true }, { tag: false })
		expect(r.tag).toBe(false)
		expect(r.http).not.toBeNull()
	})

	// @lat: [[tests#Read options#HTTP caching uses generic CDN headers off Vercel]]
	it('Given http: true, when resolved off Vercel, then generic CDN header names and defaults are used', () => {
		expect(resolveReadOptions({ http: true }, undefined, { onVercel: false }).http).toStrictEqual({
			headers: { cacheControl: 'CDN-Cache-Control', tags: 'Cache-Tag' },
			maxAge: 86_400,
			staleWhileRevalidate: 604_800,
		})
	})

	// @lat: [[tests#Read options#HTTP caching uses Vercel headers on Vercel]]
	it('Given http: true, when resolved on Vercel, then Vercel header names are used', () => {
		expect(
			resolveReadOptions({ http: true }, undefined, { onVercel: true }).http?.headers,
		).toStrictEqual({
			cacheControl: 'Vercel-CDN-Cache-Control',
			tags: 'Vercel-Cache-Tag',
		})
	})

	// @lat: [[tests#Read options#Local API caching implies tagging]]
	it('Given localApi, when resolved, then tagging is implied and revalidate defaults to false', () => {
		expect(resolveReadOptions(undefined, { localApi: true })).toMatchObject({
			localApi: { revalidate: false },
			tag: true,
		})
	})
})

describe('installed hooks', () => {
	// @lat: [[tests#Plugin wiring#Without read options only write hooks are added]]
	it('Given no read options, when the plugin runs, then only write-tracking hooks are added', () => {
		const config = applyPlugin(payloadCache(), base())
		expect(config.collections?.[0]?.hooks?.afterOperation).toHaveLength(1)
		expect(config.collections?.[0]?.hooks?.beforeOperation).toHaveLength(1)
		expect(config.globals?.[0]?.hooks?.afterRead).toBeUndefined()
		expect(config.globals?.[0]?.hooks?.beforeOperation).toBeUndefined()
	})

	// @lat: [[tests#Plugin wiring#Read hooks act only on opted-in collections]]
	it('Given one collection opted in, when the plugin runs, then read hooks are added (and do nothing for others)', () => {
		const config = applyPlugin(
			payloadCache({ collections: { posts: { read: { tag: true } } } }),
			base(),
		)
		expect(config.collections?.[0]?.hooks?.afterOperation).toHaveLength(2)
		expect(config.collections?.[0]?.hooks?.beforeOperation).toHaveLength(2)
		expect(config.globals?.[0]?.hooks?.afterRead).toHaveLength(1)
		const readOptions = readOptionsOf(config)
		expect(readOptions('collection', 'posts')?.tag).toBe(true)
		expect(readOptions('collection', 'categories')?.tag).toBe(false)
		expect(readOptions('global', 'header')?.tag).toBe(false)
	})

	// @lat: [[tests#Plugin wiring#Untracked collections have no read options]]
	it('Given an untracked collection, when its read options are asked for, then there are none', () => {
		const config = applyPlugin(
			payloadCache({ collections: { categories: false }, read: { tag: true } }),
			base(),
		)
		const readOptions = readOptionsOf(config)
		expect(readOptions('collection', 'categories')).toBeNull()
		expect(readOptions('collection', 'posts')?.tag).toBe(true)
	})
})
