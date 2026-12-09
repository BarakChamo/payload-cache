import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { readSharedOptions } from '../../src/core/options.js'
import { getTags } from '../../src/index.js'
import { getRuntime, payloadCache } from '../../src/plugin/index.js'
import { preflight } from '../../src/plugin/preflight.js'
import { applyPlugin, asSanitized, must } from './helpers.js'

const existingHook = () => 'existing'

const base = () => ({
	collections: [
		{ fields: [], hooks: { afterChange: [existingHook] }, slug: 'posts' },
		{ fields: [], slug: 'payload-preferences' },
	],
	globals: [{ fields: [], slug: 'header' }],
	localization: { defaultLocale: 'en', locales: ['en'] },
})

describe('payloadCache plugin', () => {
	// @lat: [[tests#Plugin wiring#The plugin runs last and is named]]
	it('is ordered last and named', () => {
		const plugin = payloadCache()
		expect(plugin.order).toBe(1000)
		expect(plugin.slug).toBe('payload-cache')
	})

	// @lat: [[tests#Plugin wiring#Hooks are added around existing ones]]
	it('adds hooks around existing ones', () => {
		const config = applyPlugin(payloadCache(), base())
		const hooks = config.collections?.[0]?.hooks
		expect(hooks?.afterChange).toHaveLength(2)
		// The user hook is still first
		expect(hooks?.afterChange?.[0]).toBe(existingHook)
		expect(hooks?.beforeChange).toHaveLength(1)
		expect(hooks?.beforeDelete).toHaveLength(1)
		expect(hooks?.afterDelete).toHaveLength(1)
		expect(hooks?.beforeOperation).toHaveLength(1)
		expect(hooks?.afterOperation).toHaveLength(1)
		expect(config.globals?.[0]?.hooks?.afterChange).toHaveLength(1)
		expect(config.globals?.[0]?.hooks?.beforeChange).toHaveLength(1)
	})

	// @lat: [[tests#Plugin wiring#Endpoints, panel and shared options are registered]]
	it('registers endpoints, the dashboard panel and shared options', () => {
		const config = applyPlugin(
			payloadCache({ namespace: 'site', prefix: 'cms', read: { tagBudget: 10 } }),
			base(),
		)
		expect(config.endpoints?.map((e) => `${e.method} ${e.path}`)).toStrictEqual([
			'post /payload-cache/purge',
			'get /payload-cache/status',
		])
		expect(config.admin?.components?.beforeDashboard?.[0]).toMatchObject({
			clientProps: { apiRoute: '/api' },
			path: 'payload-cache/client#CachePanel',
		})
		expect(readSharedOptions(config)).toMatchObject({
			enabled: true,
			localeTags: true,
			namespace: 'site',
			prefix: 'cms',
			tagBudget: 10,
		})
		expect(getTags(asSanitized(config)).doc('posts', 1)).toBe('cms:site:d:posts:1')
		expect(getRuntime(config)).toBeDefined()
	})

	// @lat: [[tests#Plugin wiring#The panel is optional and the job fallback adds a task]]
	it('panel can be disabled; job fallback registers a task', () => {
		const config = applyPlugin(payloadCache({ admin: { panel: false }, fallback: 'job' }), base())
		expect(config.admin?.components?.beforeDashboard).toBeUndefined()
		expect(config.jobs?.tasks?.map((t): unknown => t.slug)).toStrictEqual([
			'payload-cache-invalidate',
		])
	})

	// @lat: [[tests#Plugin wiring#A disabled plugin only stores shared options]]
	it('disabled: only stores shared options', () => {
		const config = applyPlugin(payloadCache({ enabled: false }), base())
		expect(config.collections?.[0]?.hooks?.afterChange).toHaveLength(1)
		expect(config.endpoints).toBeUndefined()
		expect(readSharedOptions(config).enabled).toBe(false)
	})

	// @lat: [[tests#Plugin wiring#Collection and global options resolve]]
	it('collection and global options', () => {
		const config = applyPlugin(
			payloadCache({
				collections: { posts: { immediate: true } },
				globals: { header: false },
			}),
			base(),
		)
		const runtime = must(getRuntime(config), 'the runtime')
		expect(runtime.collectionOptions('posts')).toStrictEqual({ immediate: true })
		expect(runtime.collectionOptions('payload-preferences')).toBeNull()
		expect(runtime.collectionOptions('anything-else')).toStrictEqual({})
		expect(runtime.globalOptions('header')).toBeNull()
		const off = applyPlugin(payloadCache({ collections: { posts: false } }), base())
		expect(must(getRuntime(off), 'the runtime').collectionOptions('posts')).toBeNull()
	})

	// @lat: [[tests#Plugin wiring#trackByDefault false tracks only what is listed]]
	it('trackByDefault: false tracks only listed collections and globals', () => {
		const config = applyPlugin(
			payloadCache({ collections: { posts: true }, trackByDefault: false }),
			base(),
		)
		const runtime = must(getRuntime(config), 'the runtime')
		expect(runtime.collectionOptions('posts')).toStrictEqual({})
		expect(runtime.collectionOptions('anything-else')).toBeNull()
		expect(runtime.globalOptions('header')).toBeNull()
		const listed = applyPlugin(
			payloadCache({ globals: { header: {} }, trackByDefault: false }),
			base(),
		)
		expect(must(getRuntime(listed), 'the runtime').globalOptions('header')).toStrictEqual({})
	})

	// @lat: [[tests#Plugin wiring#Collections added after the plugin are reported at startup]]
	it('warns at startup about a tracked collection or global without the write hooks', () => {
		const options = {}
		const config = applyPlugin(payloadCache(options), base())
		const runtime = must(getRuntime(config), 'the runtime')
		const warn = vi.fn<(message: string) => void>()
		const logger = { debug: () => {}, error: () => {}, info: () => {}, warn }
		const start = (extra: object[]) => {
			warn.mockClear()
			preflight(
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the start-up check reads only the config and the logger
				{
					config: {
						...config,
						collections: [...must(config.collections, 'collections'), ...extra],
					},
					logger,
				} as unknown as Payload,
				runtime,
				options,
			)
			return warn.mock.calls.map(([message]) => message)
		}
		expect(start([])).toStrictEqual([])
		const late = start([{ fields: [], slug: 'late' }])
		expect(late).toHaveLength(1)
		expect(late[0]).toContain('late was added to the config after payloadCache() ran')
		// An untracked collection needs no hooks.
		expect(start([{ fields: [], slug: 'payload-jobs' }])).toStrictEqual([])
	})

	// @lat: [[tests#Plugin wiring#Shared options have defaults without the plugin]]
	it('readSharedOptions defaults without the plugin', () => {
		expect(readSharedOptions({})).toMatchObject({
			enabled: true,
			localeTags: false,
			prefix: 'pc',
			tagBudget: 32,
		})
	})
})
