/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Opt-in read caching options: resolution (plugin-wide `read` + per-entity `read`) and the hooks
 * the plugin installs. Nothing beyond write tracking may be installed unless a read option is set.
 */
import { describe, expect, test } from 'vitest'

import { resolveReadOptions } from '../../src/core/options.js'
import { payloadCache } from '../../src/plugin/index.js'

const base = () => ({
  collections: [
    { fields: [], slug: 'posts' },
    { fields: [], slug: 'categories' },
  ],
  globals: [{ fields: [], slug: 'header' }],
})

describe('resolveReadOptions', () => {
  test('Given no options, when resolved, then every kind of read caching is off', () => {
    expect(resolveReadOptions(undefined, undefined)).toEqual({ http: null, localApi: null, tag: false })
  })

  test('Given a plugin-wide option, when an entity overrides it, then the entity wins per key', () => {
    const r = resolveReadOptions({ http: true, tag: true }, { tag: false })
    expect(r.tag).toBe(false)
    expect(r.http).not.toBeNull()
  })

  test('Given http: true, when resolved off Vercel, then generic CDN header names and defaults are used', () => {
    expect(resolveReadOptions({ http: true }, undefined, { onVercel: false }).http).toEqual({
      headers: { cacheControl: 'CDN-Cache-Control', tags: 'Cache-Tag' },
      maxAge: 86400,
      staleWhileRevalidate: 604800,
    })
  })

  test('Given http: true, when resolved on Vercel, then Vercel header names are used', () => {
    expect(resolveReadOptions({ http: true }, undefined, { onVercel: true }).http?.headers).toEqual({
      cacheControl: 'Vercel-CDN-Cache-Control',
      tags: 'Vercel-Cache-Tag',
    })
  })

  test('Given localApi, when resolved, then tagging is implied and revalidate defaults to false', () => {
    expect(resolveReadOptions(undefined, { localApi: true })).toMatchObject({ localApi: { revalidate: false }, tag: true })
  })
})

describe('installed hooks', () => {
  test('Given no read options, when the plugin runs, then only write-tracking hooks are added', () => {
    const config: any = payloadCache()(base() as any)
    expect(config.collections[0].hooks.afterOperation).toHaveLength(1)
    expect(config.collections[0].hooks.beforeOperation).toHaveLength(1)
    expect(config.globals[0].hooks.afterRead).toBeUndefined()
    expect(config.globals[0].hooks.beforeOperation).toBeUndefined()
  })

  test('Given one collection opted in, when the plugin runs, then read hooks are added (and do nothing for others)', () => {
    const config: any = payloadCache({ collections: { posts: { read: { tag: true } } } })(base() as any)
    expect(config.collections[0].hooks.afterOperation).toHaveLength(2)
    expect(config.collections[0].hooks.beforeOperation).toHaveLength(2)
    expect(config.globals[0].hooks.afterRead).toHaveLength(1)
    const readOptions = config.custom.payloadCache.readOptions
    expect(readOptions('collection', 'posts').tag).toBe(true)
    expect(readOptions('collection', 'categories').tag).toBe(false)
    expect(readOptions('global', 'header').tag).toBe(false)
  })

  test('Given an untracked collection, when its read options are asked for, then there are none', () => {
    const config: any = payloadCache({ collections: { categories: false }, read: { tag: true } })(base() as any)
    expect(config.custom.payloadCache.readOptions('collection', 'categories')).toBeNull()
    expect(config.custom.payloadCache.readOptions('collection', 'posts').tag).toBe(true)
  })
})
