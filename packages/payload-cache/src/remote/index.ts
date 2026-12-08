/**
 * @description A client for a separate Next.js app that reads Payload through `createApiRoute` (or
 * `createPublicApiRoute`). It keeps the last body of every URL and caller, asks again with
 * `If-None-Match` (a 304 reuses the kept body, and with a store the CMS answers it without running
 * the query), and inside `"use cache"` tags the scope with the CMS's cache tags, so a push from the
 * CMS (`vercelTransport({ projectId })` or a webhook) expires exactly the right pages.
 *
 * It does not depend on Payload: the app that uses it needs only Next.js.
 */
import type { CacheStore } from '../next/reader-types.js'
import { tokenSecondsLeft } from './token.js'

export type { CacheStore } from '../next/reader-types.js'

/** @description Response header listing the response's cache tags (`createApiRoute`). */
const TAGS_HEADER = 'x-payload-cache-tags'
/** @description Response header saying whether, and why not, the CMS's answer may be cached. */
const STATE_HEADER = 'x-payload-cache'
/** @description Next.js keeps at most this many tags per `cacheTag()` call. */
const MAX_TAGS = 128
/** @description Bodies kept by the default in-memory store. */
const MEMORY_ENTRIES = 500

export interface RemoteClientOptions {
	/** @description Where the CMS serves `createApiRoute`, e.g. `https://cms.example.com/cms-api`. */
	url: string
	/**
	 * @description Where bodies are kept between requests. On Vercel pass `vercelRuntimeStore()` (from
	 * `payload-cache/vercel/runtime-cache`), so every function instance shares them. Default: in
	 * memory, per process.
	 */
	store?: CacheStore
	/** @description Headers sent with every request (e.g. a deployment protection bypass). */
	headers?: Record<string, string>
	/** @description Lifetime of kept bodies, in seconds. @default 86400. */
	ttl?: number
	/** @description The `fetch` to use. @default globalThis.fetch. */
	fetch?: typeof fetch
	/**
	 * @description Called with each warning, once per path and reason: an answer without cache tags
	 * (writes in the CMS would not expire it) or with more tags than Next.js keeps. @default
	 * console.warn.
	 */
	onWarn?: (message: string) => void
}

export interface RemoteReadOptions {
	/**
	 * @description The signed-in visitor's Payload token (the `payload-token` cookie), sent as
	 * `Authorization: JWT <token>` so the CMS answers with that visitor's access. Inside a cache
	 * scope pass it as an argument of the cached function: it is then part of the cache key, and
	 * entries are per session. An expired token throws; a kept body never outlives its token.
	 */
	token?: string
}

export interface RemoteClient {
	/**
	 * @description `GET <url><path>` as JSON, e.g. `get('/posts?where[slug][equals]=hello&depth=1')`.
	 * Throws on any status other than 200 or 304.
	 */
	get: <T = unknown>(path: string, options?: RemoteReadOptions) => Promise<T>
}

interface Kept {
	body: unknown
	etag: string
	tags: string[]
}

function isKept(value: unknown): value is Kept {
	return (
		typeof value === 'object' &&
		value !== null &&
		'etag' in value &&
		typeof value.etag === 'string' &&
		'tags' in value &&
		Array.isArray(value.tags) &&
		'body' in value
	)
}

/** @description The default store: the most recent bodies, in this process only. */
function memoryStore(): CacheStore {
	const entries = new Map<string, { expires: number; value: unknown }>()
	return {
		async get(key) {
			const e = entries.get(key)
			if (!e || e.expires < Date.now()) {
				entries.delete(key)
				return null
			}
			return e.value
		},
		name: 'memory',
		async set(key, value, { ttl }) {
			entries.delete(key)
			entries.set(key, { expires: Date.now() + (ttl ?? 86_400) * 1000, value })
			// Shortcut: evicts the oldest written entry, not the least recently read; fine for a cache.
			for (const oldest of entries.keys()) {
				if (entries.size <= MEMORY_ENTRIES) {
					break
				}
				entries.delete(oldest)
			}
		},
	}
}

async function sha256(text: string): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * @description The CMS's error message, for the thrown error: Payload answers `{ errors: [{ message
 * }] }`.
 */
async function errorOf(res: Response): Promise<string> {
	const text = await res.text().catch(() => '')
	try {
		const json: unknown = JSON.parse(text)
		const errors =
			typeof json === 'object' && json !== null && 'errors' in json ? json.errors : undefined
		const first: unknown = Array.isArray(errors) ? errors[0] : undefined
		const message =
			typeof first === 'object' && first !== null && 'message' in first ? first.message : undefined
		return typeof message === 'string' ? `: ${message}` : ''
	} catch {
		return text === '' ? '' : `: ${text.slice(0, 200)}`
	}
}

interface NextCache {
	cacheTag?: (...tags: string[]) => void
}

let nextCache: Promise<NextCache | null> | undefined

/**
 * @description Tag the surrounding `"use cache"` scope; outside one (or without Next.js) do
 * nothing.
 */
async function tagScope(tags: string[], warn: (key: string, msg: string) => void): Promise<void> {
	nextCache ??= import('next/cache.js').then(
		(m): NextCache => m,
		() => null,
	)
	const mod = await nextCache
	if (tags.length === 0 || !mod?.cacheTag) {
		return
	}
	if (tags.length > MAX_TAGS) {
		warn(
			`tags:${tags.length}`,
			`the CMS sent ${tags.length} cache tags; Next.js keeps ${MAX_TAGS}, so writes to the documents behind the other ${tags.length - MAX_TAGS} will not expire this entry. Lower depth or limit.`,
		)
	}
	try {
		mod.cacheTag(...tags.slice(0, MAX_TAGS))
	} catch {
		// Outside a cache scope: nothing to tag.
	}
}

/**
 * @description How long a body read with `token` may be kept: the client's ttl, bounded by the
 * token's remaining lifetime. An expired token throws.
 */
function keepFor(token: string | undefined, ttl: number, pathname: string): number {
	const left = token === undefined ? undefined : tokenSecondsLeft(token)
	if (left !== undefined && left <= 0) {
		throw new Error(
			`[payload-cache] GET ${pathname}: the token expired ${-left}s ago; read without it, or have the visitor sign in again`,
		)
	}
	return Math.min(ttl, left ?? ttl)
}

/** @description A 200's body, ETag and tags; warns when the CMS did not tag it, with its reason. */
async function fresh(res: Response, warn: (key: string, msg: string) => void): Promise<Kept> {
	const entry: Kept = {
		body: await res.json(),
		etag: res.headers.get('etag') ?? '',
		tags: (res.headers.get(TAGS_HEADER) ?? '').split(',').filter((t) => t !== ''),
	}
	if (entry.etag === '' || entry.tags.length === 0) {
		const state = res.headers.get(STATE_HEADER) ?? 'missing; is the url createApiRoute?'
		warn(
			`untagged:${state}`,
			`answered without cache tags (X-Payload-Cache: ${state}), so inside "use cache" only its cacheLife expires it, not writes in the CMS`,
		)
	}
	return entry
}

/**
 * @description Create the client:
 *
 * ```ts
 * // lib/cms.ts
 * import { createRemoteClient } from 'payload-cache/remote'
 * export const cms = createRemoteClient({ url: process.env.CMS_API_URL! })
 *
 * // app/posts/[slug]/page.tsx
 * async function getPost(slug: string) {
 * 	'use cache'
 * 	cacheLife({ revalidate: 60 })
 * 	return cms.get(`/posts?where[slug][equals]=${slug}&depth=1`)
 * }
 * ```
 */
export function createRemoteClient(options: RemoteClientOptions): RemoteClient {
	const base = options.url.replace(/\/+$/u, '')
	const store = options.store ?? memoryStore()
	const doFetch = options.fetch ?? globalThis.fetch
	const ttl = options.ttl ?? 86_400
	const warned = new Set<string>()
	const onWarn =
		options.onWarn ??
		((message: string) => {
			// oxlint-disable-next-line no-console -- The client has no logger; `onWarn` redirects it.
			console.warn(message)
		})

	return {
		async get<T>(path: string, read: RemoteReadOptions = {}): Promise<T> {
			const href = `${base}${path.startsWith('/') ? path : `/${path}`}`
			const pathname = new URL(href).pathname
			const warn = (reason: string, message: string) => {
				if (!warned.has(`${pathname}|${reason}`)) {
					warned.add(`${pathname}|${reason}`)
					onWarn(`[payload-cache] GET ${pathname}: ${message}`)
				}
			}
			const keep = keepFor(read.token, ttl, pathname)
			const caller = read.token === undefined ? 'anonymous' : await sha256(read.token)
			const key = `pc-remote:${await sha256(`${href}|${caller}`)}`
			let kept: unknown
			try {
				kept = await store.get(key)
			} catch {
				kept = undefined
			}
			const headers: Record<string, string> = { ...options.headers, accept: 'application/json' }
			if (read.token !== undefined) {
				headers.authorization = `JWT ${read.token}`
			}
			if (isKept(kept)) {
				headers['if-none-match'] = kept.etag
				// Vercel removes If-None-Match before the CMS's function runs; this one reaches it.
				headers['x-payload-if-none-match'] = kept.etag
			}
			const res = await doFetch(href, { cache: 'no-store', headers })
			let entry: Kept
			if (res.status === 304 && isKept(kept)) {
				entry = kept
			} else if (res.ok) {
				entry = await fresh(res, warn)
				if (entry.etag !== '') {
					try {
						await store.set(key, entry, { tags: entry.tags, ttl: keep })
					} catch {
						// Only the next request's 304 is lost.
					}
				}
			} else {
				throw new Error(`[payload-cache] GET ${href} answered ${res.status}${await errorOf(res)}`)
			}
			// The token, when there is one, is part of the scope's key: tagging is per session.
			await tagScope(entry.tags, warn)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from the CMS, typed by the caller
			return entry.body as T
		},
	}
}
