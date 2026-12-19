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
			users: false,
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
			clientMaxAge: 0,
			clientStaleWhileRevalidate: 0,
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
	it('Given localApi, when resolved, then tagging is implied and revalidate defaults to read.maxAge', () => {
		expect(resolveReadOptions(undefined, { localApi: true })).toMatchObject({
			localApi: { revalidate: 86_400 },
			tag: true,
		})
	})

	// @lat: [[tests#Read options#Lifetimes are capped by read.maxAge]]
	it('Given read.maxAge, when resolved, then CDN and unstable_cache lifetimes never exceed it, and false lifts the cap', () => {
		const capped = resolveReadOptions(
			{ maxAge: 600 },
			{ http: { maxAge: 3600 }, localApi: { revalidate: 1200 } },
		)
		expect(capped.http?.maxAge).toBe(600)
		// Client caches are never purged: never longer than the CDN max-age or the cap.
		expect(
			resolveReadOptions({ maxAge: 600 }, { http: { clientMaxAge: 900, maxAge: 3600 } }).http
				?.clientMaxAge,
		).toBe(600)
		expect(
			resolveReadOptions(undefined, { http: { clientMaxAge: 90, maxAge: 60 } }).http?.clientMaxAge,
		).toBe(60)
		expect(capped.localApi?.revalidate).toBe(600)
		const shorter = resolveReadOptions({ maxAge: 600 }, { http: { maxAge: 60 }, localApi: true })
		expect(shorter.http?.maxAge).toBe(60)
		expect(shorter.localApi?.revalidate).toBe(600)
		expect(resolveReadOptions({ maxAge: false }, { localApi: true }).localApi?.revalidate).toBe(
			false,
		)
	})

	// @lat: [[tests#Read options#Signed-in caching is opt-in per entity]]
	it('Given read.users plugin-wide, when an entity turns it off, then only that entity is off', () => {
		expect(resolveReadOptions({ users: true }, undefined).users).toBe(true)
		expect(resolveReadOptions({ users: true }, { users: false }).users).toBe(false)
		expect(resolveReadOptions(undefined, { tag: true }).users).toBe(false)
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

	// @lat: [[tests#Plugin wiring#read.users alone adds the read hooks]]
	it('Given only read.users, when the plugin runs, then read hooks are added so signed-in reads are recorded', () => {
		const config = applyPlugin(
			payloadCache({ collections: { posts: { read: { users: true } } } }),
			base(),
		)
		expect(config.collections?.[0]?.hooks?.afterOperation).toHaveLength(2)
		expect(readOptionsOf(config)('collection', 'posts')?.users).toBe(true)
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
