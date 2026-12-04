/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { InvalidationBatch, TransportContext } from '../../src/core/types.js'

import { createRevalidateRoute } from '../../src/next/route.js'
import { combineTransports } from '../../src/transports/combine.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { __setNextCacheModule, __setNextServerModule, isNoRequestScopeError, nextTransport } from '../../src/transports/next.js'
import { SIGNATURE_HEADER, signWebhook, verifyWebhook, webhookTransport } from '../../src/transports/webhook.js'
import { waitForInvalidations } from '../../src/plugin/dispatcher.js'
import { vercelTransport } from '../../src/vercel/index.js'

const revalidated: Array<[string, unknown]> = []
vi.mock('next/cache.js', () => ({
  revalidateTag: (tag: string, profile: unknown) => revalidated.push([tag, profile]),
}))

const ctx: TransportContext = {
  log: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  payload: {},
  profiles: { hard: { expire: 0 }, soft: 'max' },
}
const batch = (over: Partial<InvalidationBatch> = {}): InvalidationBatch => ({
  events: [],
  hard: ['pc:d:posts:1'],
  reason: 'write',
  soft: ['pc:f:posts:title', 'pc:m:posts'],
  ...over,
})

/** Captures `after()` tasks so tests can run them. */
const afterTasks: Array<() => Promise<void> | void> = []
const fakeAfter = { after: (task: () => Promise<void> | void) => void afterTasks.push(task) }

afterEach(() => {
  __setNextCacheModule(undefined)
  __setNextServerModule(null)
  revalidated.length = 0
  afterTasks.length = 0
})

describe('nextTransport', () => {
  test('repeats the invalidation after the race window (inside after())', async () => {
    // A render that started before the write and is stored after revalidateTag would count as
    // fresh (Next.js stamps ISR entries when they are stored); the repeat expires it.
    __setNextServerModule(fakeAfter)
    const calls: Array<[string, unknown]> = []
    __setNextCacheModule({ revalidateTag: (tag, profile) => void calls.push([tag, profile]) })
    expect(await nextTransport({ raceWindowMs: 5 }).send(batch(), ctx)).toEqual({ ok: true })
    expect(calls).toHaveLength(3)
    expect(afterTasks).toHaveLength(1)
    const started = Date.now()
    await afterTasks[0]!()
    expect(Date.now() - started).toBeGreaterThanOrEqual(4)
    expect(calls).toEqual([
      ['pc:d:posts:1', { expire: 0 }],
      ['pc:f:posts:title', 'max'],
      ['pc:m:posts', 'max'],
      ['pc:d:posts:1', { expire: 0 }],
      ['pc:f:posts:title', 'max'],
      ['pc:m:posts', 'max'],
    ])
  })

  test('repeats immediate batches as immediate expiries', async () => {
    __setNextServerModule(fakeAfter)
    const calls: Array<[string, unknown]> = []
    __setNextCacheModule({ revalidateTag: (tag, profile) => void calls.push([tag, profile]), updateTag: () => undefined })
    await nextTransport({ raceWindowMs: 1 }).send(batch({ immediate: true }), ctx)
    expect(calls).toEqual([])
    await afterTasks[0]!()
    expect(calls.map(([, p]) => p)).toEqual([{ expire: 0 }, { expire: 0 }, { expire: 0 }])
  })

  test('no repeat when disabled, when the first invalidation failed, or outside a request', async () => {
    __setNextServerModule(fakeAfter)
    __setNextCacheModule({ revalidateTag: () => undefined })
    await nextTransport({ raceWindowMs: 0 }).send(batch(), ctx)
    expect(afterTasks).toHaveLength(0)

    __setNextCacheModule({
      revalidateTag: () => {
        throw new Error('Invariant: static generation store missing in revalidateTag("x")')
      },
    })
    expect(await nextTransport().send(batch(), ctx)).toMatchObject({ ok: false })
    expect(afterTasks).toHaveLength(0)

    __setNextCacheModule({ revalidateTag: () => undefined })
    __setNextServerModule({
      after: () => {
        throw new Error('`after` was called outside a request scope')
      },
    })
    expect(await nextTransport().send(batch(), ctx)).toEqual({ ok: true })
  })

  test('soft tags use the soft profile, hard tags expire immediately', async () => {
    const calls: Array<[string, unknown]> = []
    __setNextCacheModule({ revalidateTag: (tag, profile) => void calls.push([tag, profile]) })
    expect(await nextTransport().send(batch(), ctx)).toEqual({ ok: true })
    expect(calls).toEqual([
      ['pc:d:posts:1', { expire: 0 }],
      ['pc:f:posts:title', 'max'],
      ['pc:m:posts', 'max'],
    ])
  })

  test('immediate batches use updateTag, falling back to an immediate expiry', async () => {
    const updated: string[] = []
    const expired: string[] = []
    __setNextCacheModule({
      revalidateTag: (tag) => void expired.push(tag),
      updateTag: (tag) => {
        if (tag === 'pc:m:posts') throw new Error('not in a server action')
        updated.push(tag)
      },
    })
    await nextTransport().send(batch({ immediate: true }), ctx)
    expect(updated).toEqual(['pc:d:posts:1', 'pc:f:posts:title'])
    expect(expired).toEqual(['pc:m:posts'])
  })

  test('classifies "no request scope" errors so the fallback runs', async () => {
    __setNextCacheModule({
      revalidateTag: (tag) => {
        throw new Error(`Invariant: static generation store missing in revalidateTag("${tag}")`)
      },
    })
    expect(await nextTransport().send(batch(), ctx)).toMatchObject({ ok: false, reason: 'no-request-scope' })
    expect(isNoRequestScopeError(new Error('Route "/x": `revalidateTag("a")` can\'t be called during render. Call it from a Server Action or Route Handler instead.'))).toBe(true)
    expect(isNoRequestScopeError(new Error('ECONNRESET'))).toBe(false)
  })

  test('reports unavailable when next/cache cannot load', async () => {
    __setNextCacheModule(null)
    expect(await nextTransport().send(batch(), ctx)).toMatchObject({ ok: false, reason: 'unavailable' })
  })
})

describe('webhook', () => {
  const secret = 's'.repeat(40)

  test('sign and verify, rejecting tampering and stale signatures', async () => {
    const sig = await signWebhook(secret, '{"a":1}')
    expect(await verifyWebhook(secret, '{"a":1}', sig)).toBe(true)
    expect(await verifyWebhook(secret, '{"a":2}', sig)).toBe(false)
    expect(await verifyWebhook('x'.repeat(40), '{"a":1}', sig)).toBe(false)
    expect(await verifyWebhook(secret, '{"a":1}', null)).toBe(false)
    const old = await signWebhook(secret, '{"a":1}', Math.floor(Date.now() / 1000) - 3600)
    expect(await verifyWebhook(secret, '{"a":1}', old)).toBe(false)
  })

  test('validates options', () => {
    expect(() => webhookTransport({ secret, url: '' })).toThrow(/url/)
    expect(() => webhookTransport({ secret: 'short', url: 'https://x' })).toThrow(/32/)
  })

  test('end to end through createRevalidateRoute', async () => {
    const route = createRevalidateRoute({ secret })
    const fetchMock = vi.fn(async (_url: string, init: any) => route(new Request('https://app/api/payload-cache', init)))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const result = await webhookTransport({ secret, url: 'https://app/api/payload-cache' }).send(batch(), ctx)
      expect(result).toEqual({ ok: true })
      expect(revalidated).toEqual([
        ['pc:d:posts:1', { expire: 0 }],
        ['pc:f:posts:title', 'max'],
        ['pc:m:posts', 'max'],
      ])
      expect(fetchMock.mock.calls[0]![1].headers[SIGNATURE_HEADER]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('route repeats the invalidation after the race window', async () => {
    __setNextServerModule(fakeAfter)
    const route = createRevalidateRoute({ raceWindowMs: 1, secret })
    const body = JSON.stringify({ events: [], hard: ['pc:d:posts:1'], soft: ['pc:m:posts'], v: 1 })
    await route(new Request('https://x', { body, headers: { [SIGNATURE_HEADER]: await signWebhook(secret, body) }, method: 'POST' }))
    expect(revalidated).toHaveLength(2)
    await afterTasks[0]!()
    expect(revalidated).toEqual([
      ['pc:d:posts:1', { expire: 0 }],
      ['pc:m:posts', 'max'],
      ['pc:d:posts:1', { expire: 0 }],
      ['pc:m:posts', 'max'],
    ])
  })

  test('route rejects bad signatures, missing secrets and foreign tags', async () => {
    const route = createRevalidateRoute({ secret, tagPrefix: 'pc:' })
    const body = JSON.stringify({ events: [], hard: [], soft: ['other:tag', 'pc:m:posts'], v: 1 })
    expect((await route(new Request('https://x', { body, method: 'POST' }))).status).toBe(401)
    const ok = await route(new Request('https://x', { body, headers: { [SIGNATURE_HEADER]: await signWebhook(secret, body) }, method: 'POST' }))
    expect(await ok.json()).toMatchObject({ ok: true, soft: 1 })
    expect((await createRevalidateRoute({ secret: undefined })(new Request('https://x', { body, method: 'POST' }))).status).toBe(500)
  })

  test('retries 5xx then gives up with an error result', async () => {
    const fetchMock = vi.fn(async () => new Response('boom', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const result = await webhookTransport({ retries: 1, secret, url: 'https://x' }).send(batch(), ctx)
      expect(result).toMatchObject({ ok: false, reason: 'error' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('vercelTransport', () => {
  test('chunks tags by 16, deletes hard tags, invalidates soft ones', async () => {
    const calls: Array<{ body: any; url: string }> = []
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ body: JSON.parse(init.body), url })
      return new Response('{}', { status: 200 })
    })
    const soft = Array.from({ length: 20 }, (_, i) => `pc:s${i}`)
    const t = vercelTransport({ fetch: fetchMock as any, projectId: 'prj_1', raceWindowMs: 0, target: 'production', teamId: 'team_1', token: 'tok' })
    expect(t.afterCommit).toBe(true)
    expect(await t.send(batch({ soft }), ctx)).toEqual({ ok: true })
    expect(calls.map((c) => c.url.split('?')[0])).toEqual([
      'https://api.vercel.com/v1/edge-cache/dangerously-delete-by-tags',
      'https://api.vercel.com/v1/edge-cache/invalidate-by-tags',
      'https://api.vercel.com/v1/edge-cache/invalidate-by-tags',
    ])
    expect(calls[1]!.body.tags).toHaveLength(16)
    expect(calls[2]!.body.tags).toHaveLength(4)
    expect(calls[0]!.body).toMatchObject({ revalidationDeadlineSeconds: 0, target: 'production' })
    expect(calls[0]!.url).toContain('projectIdOrName=prj_1')
    expect(calls[0]!.url).toContain('teamId=team_1')
    expect((fetchMock.mock.calls[0] as any)[1].headers.authorization).toBe('Bearer tok')
  })

  test('backs off on 429 and fails fast on 4xx', async () => {
    let n = 0
    const fetch429 = vi.fn(async () => (n++ === 0 ? new Response('', { headers: { 'retry-after': '0' }, status: 429 }) : new Response('{}')))
    expect(await vercelTransport({ fetch: fetch429 as any, projectId: 'p', raceWindowMs: 0, token: 't' }).send(batch({ hard: [] }), ctx)).toEqual({ ok: true })
    expect(fetch429).toHaveBeenCalledTimes(2)
    const fetch403 = vi.fn(async () => new Response('forbidden', { status: 403 }))
    expect(await vercelTransport({ fetch: fetch403 as any, projectId: 'p', raceWindowMs: 0, token: 't' }).send(batch(), ctx)).toMatchObject({ ok: false })
    expect(fetch403).toHaveBeenCalledTimes(1)
  })

  test('fails fast when rate limited for longer than maxRetryWaitMs', async () => {
    const limited = vi.fn(
      async () => new Response('{"error":{"code":"rate_limited"}}', { headers: { 'retry-after': '60', 'x-ratelimit-limit': '5' }, status: 429 }),
    )
    const started = Date.now()
    const result = await vercelTransport({ fetch: limited as any, projectId: 'p', raceWindowMs: 0, token: 't' }).send(batch(), ctx)
    expect(result).toMatchObject({ ok: false, reason: 'error' })
    expect(String((result as any).error)).toContain('rate limited (5 calls per window)')
    expect(limited).toHaveBeenCalledTimes(1)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('repeats the purge after raceWindowMs, in the background', async () => {
    const urls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      urls.push(url.split('?')[0]!.split('/').pop()!)
      return new Response('{}')
    })
    const t = vercelTransport({ fetch: fetchMock as any, projectId: 'p', raceWindowMs: 50, token: 't' })
    const started = Date.now()
    expect(await t.send(batch({ hard: ['pc:h'], soft: ['pc:s'] }), ctx)).toEqual({ ok: true })
    expect(urls).toEqual(['dangerously-delete-by-tags', 'invalidate-by-tags'])
    await waitForInvalidations()
    expect(Date.now() - started).toBeGreaterThanOrEqual(45)
    expect(urls).toEqual(['dangerously-delete-by-tags', 'invalidate-by-tags', 'dangerously-delete-by-tags', 'invalidate-by-tags'])
  })

  test('is unavailable without credentials', async () => {
    const t = vercelTransport({ projectId: undefined, token: undefined })
    const prev = { p: process.env.VERCEL_PROJECT_ID, t: process.env.VERCEL_TOKEN }
    delete process.env.VERCEL_PROJECT_ID
    delete process.env.VERCEL_TOKEN
    try {
      expect(await vercelTransport().send(batch(), ctx)).toMatchObject({ ok: false, reason: 'unavailable' })
      expect(await t.send(batch(), ctx)).toMatchObject({ ok: false })
    } finally {
      if (prev.p) process.env.VERCEL_PROJECT_ID = prev.p
      if (prev.t) process.env.VERCEL_TOKEN = prev.t
    }
  })
})

describe('combineTransports', () => {
  test('sends to all inline transports and reports the first failure', async () => {
    const a = memoryTransport()
    const b = memoryTransport({ result: { ok: false, reason: 'no-request-scope' } })
    const combined = combineTransports(a, b)
    expect(combined.name).toBe('memory+memory')
    expect(await combined.send(batch(), ctx)).toMatchObject({ ok: false, reason: 'no-request-scope' })
    expect(a.batches).toHaveLength(1)
    expect(b.batches).toHaveLength(1)
  })

  test('runs after-commit members in the background', async () => {
    const inline = memoryTransport()
    const remote = { ...memoryTransport(), afterCommit: true }
    const req: any = { transactionID: 1 }
    const combined = combineTransports(inline, remote)
    expect(combined.afterCommit).toBe(false)
    await combined.send(batch(), { ...ctx, req })
    expect(inline.batches).toHaveLength(1)
    expect(remote.batches).toHaveLength(0)
    delete req.transactionID
    const { waitForInvalidations } = await import('../../src/plugin/dispatcher.js')
    await waitForInvalidations()
    expect(remote.batches).toHaveLength(1)
  })

  test('requires at least one transport', () => {
    expect(() => combineTransports()).toThrow()
  })
})
