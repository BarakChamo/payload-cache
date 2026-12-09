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
import type { RemoteTagOptions } from './support.js'
import { compactQuery, errorOf, graphqlError, memoryStore, sha256, tagScope } from './support.js'
import { tokenSecondsLeft } from './token.js'

export { coarseTags } from '../core/coarse-tags.js'
export type { CacheStore } from '../next/reader-types.js'
export { compactQuery } from './support.js'
export type { RemoteTagOptions } from './support.js'

/** @description Response header listing the response's cache tags (`createApiRoute`). */
const TAGS_HEADER = 'x-payload-cache-tags'
/** @description Response header saying whether, and why not, the CMS's answer may be cached. */
const STATE_HEADER = 'x-payload-cache'
/** @description Above this length a GET URL may be refused by a proxy or a CDN. */
const LONG_URL = 6000

export interface RemoteClientOptions extends RemoteTagOptions {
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

export interface RemoteReadOptions extends RemoteTagOptions {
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
	/**
	 * @description A GraphQL query over GET (`createPublicApiRoute({ graphql })` or `createApiRoute`), cached
	 * and tagged like `get`. Returns `data`; throws when the answer has `errors`. Whitespace
	 * outside strings is collapsed to keep the URL short; pass values as `variables`.
	 */
	graphql: <T = unknown>(
		query: string,
		variables?: Record<string, unknown>,
		options?: RemoteReadOptions,
	) => Promise<T>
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

	const client: RemoteClient = {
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
			await tagScope(
				entry.tags,
				{
					maxTags: read.maxTags ?? options.maxTags,
					tags: read.tags ?? options.tags,
				},
				warn,
			)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from the CMS, typed by the caller
			return entry.body as T
		},
		async graphql<T>(
			query: string,
			variables?: Record<string, unknown>,
			read: RemoteReadOptions = {},
		): Promise<T> {
			const params = new URLSearchParams({ query: compactQuery(query) })
			if (variables !== undefined) {
				params.set('variables', JSON.stringify(variables))
			}
			const path = `/graphql?${params.toString()}`
			if (base.length + path.length > LONG_URL) {
				const message = `[payload-cache] GET ${base}/graphql: the query makes a URL of ${base.length + path.length} characters; proxies and CDNs may refuse URLs this long. Shorten the query.`
				if (!warned.has(message)) {
					warned.add(message)
					onWarn(message)
				}
			}
			const body = await client.get<{ data?: T }>(path, read)
			const error = graphqlError(body)
			if (error !== undefined) {
				throw new Error(`[payload-cache] GET ${base}/graphql answered with errors: ${error}`)
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an answer without errors has `data`, typed by the caller
			return body.data as T
		},
	}
	return client
}
