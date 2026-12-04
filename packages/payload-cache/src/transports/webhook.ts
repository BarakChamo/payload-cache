import type { InvalidationBatch, Transport, TransportResult } from '../core/types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const SIGNATURE_HEADER = 'x-payload-cache-signature'

export interface WebhookPayload {
  v: 1
  soft: string[]
  hard: string[]
  immediate?: boolean
  events: InvalidationBatch['events']
}

async function hmac(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { hash: 'SHA-256', name: 'HMAC' },
    false,
    ['sign'],
  )
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(message))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Sign a webhook body: `t=<unix seconds>,v1=<hex hmac of "t.body">`. */
export async function signWebhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${timestamp},v1=${await hmac(secret, `${timestamp}.${body}`)}`
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Verify a signature produced by `signWebhook`. Rejects signatures older than `toleranceSeconds`. */
export async function verifyWebhook(
  secret: string,
  body: string,
  header: null | string | undefined,
  toleranceSeconds = 300,
): Promise<boolean> {
  if (!header) return false
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const i = p.indexOf('=')
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()]
    }),
  )
  const t = Number(parts.t)
  if (!Number.isFinite(t) || !parts.v1) return false
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > toleranceSeconds) return false
  return timingSafeEqual(await hmac(secret, `${t}.${body}`), parts.v1)
}

export interface WebhookTransportOptions {
  /** Absolute URL of the route created with `createRevalidateRoute` in the Next.js app. */
  url: string
  /** Shared secret, at least 32 characters. */
  secret: string
  /** Extra headers, e.g. Vercel deployment protection bypass. */
  headers?: Record<string, string>
  /** Request timeout. @default 10000 */
  timeoutMs?: number
  /** Retries on network errors and 5xx/429. @default 3 */
  retries?: number
}

/**
 * Send invalidations to a Next.js app over HTTP, signed with HMAC-SHA256. Use it when Payload
 * runs separately from the frontend, or as the `fallback` for writes outside a request.
 * Runs after the database transaction commits.
 */
export function webhookTransport(options: WebhookTransportOptions): Transport {
  if (!options.url) throw new Error('[payload-cache] webhookTransport: `url` is required')
  if (!options.secret || options.secret.length < 32) {
    throw new Error('[payload-cache] webhookTransport: `secret` must be at least 32 characters')
  }
  const retries = options.retries ?? 3
  return {
    afterCommit: true,
    name: 'webhook',
    async send(batch): Promise<TransportResult> {
      const payload: WebhookPayload = {
        events: batch.events,
        hard: batch.hard,
        immediate: batch.immediate,
        soft: batch.soft,
        v: 1,
      }
      const body = JSON.stringify(payload)
      let lastError: unknown
      for (let attempt = 0; attempt <= retries; attempt++) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000)
        try {
          const res = await fetch(options.url, {
            body,
            headers: {
              'content-type': 'application/json',
              [SIGNATURE_HEADER]: await signWebhook(options.secret, body),
              ...options.headers,
            },
            method: 'POST',
            signal: controller.signal,
          })
          if (res.ok) return { ok: true }
          lastError = new Error(`webhook responded ${res.status}: ${(await res.text()).slice(0, 200)}`)
          if (res.status < 500 && res.status !== 429) break
        } catch (error) {
          lastError = error
        } finally {
          clearTimeout(timer)
        }
        await new Promise((r) => setTimeout(r, 2 ** attempt * 250))
      }
      return { error: lastError, ok: false, reason: 'error' }
    },
  }
}
