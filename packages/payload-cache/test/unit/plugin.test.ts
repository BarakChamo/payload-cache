/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test } from 'vitest'

import { getTags } from '../../src/index.js'
import { readSharedOptions } from '../../src/core/options.js'
import { getRuntime, payloadCache } from '../../src/plugin/index.js'

const base = () => ({
  collections: [
    { fields: [], hooks: { afterChange: [() => 'existing'] }, slug: 'posts' },
    { fields: [], slug: 'payload-preferences' },
  ],
  globals: [{ fields: [], slug: 'header' }],
  localization: { defaultLocale: 'en', locales: ['en'] },
})

describe('payloadCache plugin', () => {
  test('is ordered last and named', () => {
    const plugin = payloadCache() as any
    expect(plugin.order).toBe(1000)
    expect(plugin.slug).toBe('payload-cache')
  })

  test('adds hooks around existing ones', () => {
    const config: any = payloadCache()(base() as any)
    const hooks = config.collections[0].hooks
    expect(hooks.afterChange).toHaveLength(2)
    expect(hooks.afterChange[0]()).toBe('existing') // user hook still first
    expect(hooks.beforeChange).toHaveLength(1)
    expect(hooks.beforeDelete).toHaveLength(1)
    expect(hooks.afterDelete).toHaveLength(1)
    expect(hooks.beforeOperation).toHaveLength(1)
    expect(hooks.afterOperation).toHaveLength(1)
    expect(config.globals[0].hooks.afterChange).toHaveLength(1)
    expect(config.globals[0].hooks.beforeChange).toHaveLength(1)
  })

  test('registers endpoints, the dashboard panel and shared options', () => {
    const config: any = payloadCache({ namespace: 'site', prefix: 'cms', read: { tagBudget: 10 } })(base() as any)
    expect(config.endpoints.map((e: any) => `${e.method} ${e.path}`)).toEqual(['post /payload-cache/purge', 'get /payload-cache/status'])
    expect(config.admin.components.beforeDashboard[0]).toMatchObject({ clientProps: { apiRoute: '/api' }, path: 'payload-cache/client#CachePanel' })
    expect(readSharedOptions(config)).toMatchObject({ enabled: true, localeTags: true, namespace: 'site', prefix: 'cms', tagBudget: 10 })
    expect(getTags(config).doc('posts', 1)).toBe('cms:site:d:posts:1')
    expect(getRuntime(config)).toBeDefined()
  })

  test('panel can be disabled; job fallback registers a task', () => {
    const config: any = payloadCache({ admin: { panel: false }, fallback: 'job' })(base() as any)
    expect(config.admin?.components?.beforeDashboard).toBeUndefined()
    expect(config.jobs.tasks.map((t: any) => t.slug)).toEqual(['payload-cache-invalidate'])
  })

  test('disabled: only stores shared options', () => {
    const config: any = payloadCache({ enabled: false })(base() as any)
    expect(config.collections[0].hooks.afterChange).toHaveLength(1)
    expect(config.endpoints).toBeUndefined()
    expect(readSharedOptions(config).enabled).toBe(false)
  })

  test('collection and global options', () => {
    const config: any = payloadCache({ collections: { posts: { immediate: true } }, globals: { header: false } })(base() as any)
    const runtime = getRuntime(config)!
    expect(runtime.collectionOptions('posts')).toEqual({ immediate: true })
    expect(runtime.collectionOptions('payload-preferences')).toBeNull()
    expect(runtime.collectionOptions('anything-else')).toEqual({})
    expect(runtime.globalOptions('header')).toBeNull()
    const off: any = payloadCache({ collections: { posts: false } })(base() as any)
    expect(getRuntime(off)!.collectionOptions('posts')).toBeNull()
  })

  test('readSharedOptions defaults without the plugin', () => {
    expect(readSharedOptions({})).toMatchObject({ enabled: true, localeTags: false, prefix: 'pc', tagBudget: 32 })
  })
})
