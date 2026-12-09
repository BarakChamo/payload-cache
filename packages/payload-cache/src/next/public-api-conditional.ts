/**
 * @description Conditional requests for the API routes: every cacheable 200 carries an ETag of its body. With
 * a `CacheStore`, the request key (path, sorted query and caller) maps to that ETag, tagged with
 * the response's cache tags, so writes expire it like any cached read; a matching `If-None-Match`
 * whose entry still exists answers 304 without running the query.
 */
import { PUBLIC_API_CACHE_HEADER } from './public-api-response.js'
import { hashKey } from './reader-support.js'
import type { CacheStore } from './reader-types.js'

/**
 * @description Request header that carries the same value as `If-None-Match`. Vercel removes
 * `If-None-Match` before a function runs (it compares ETags itself, after the function answered),
 * so only this header lets the route answer 304 from the store without running the query.
 */
export const IF_NONE_MATCH_HEADER = 'X-Payload-If-None-Match'

/** @description The validator a request sent: `If-None-Match`, or the header proxies pass on. */
export function validatorOf(request: Request): null | string {
	return request.headers.get('if-none-match') ?? request.headers.get(IF_NONE_MATCH_HEADER)
}

/** @description Headers a 304 repeats from its 200 (RFC 9110 §15.4.5), so caches keep their copy. */
const REPEATED = ['cache-control', 'vary', 'x-payload-cache-tags']

interface Entry {
	etag: string
	headers: Record<string, string>
}

function isEntry(value: unknown): value is Entry {
	return (
		typeof value === 'object' &&
		value !== null &&
		'etag' in value &&
		typeof value.etag === 'string' &&
		'headers' in value &&
		typeof value.headers === 'object' &&
		value.headers !== null
	)
}

/** @description The key of a request's ETag entry: path, sorted query and who asks. */
export async function requestKey(base: string, url: URL, caller: string): Promise<string> {
	const query = [...url.searchParams.entries()].toSorted(([a, x], [b, y]) =>
		a === b ? x.localeCompare(y) : a.localeCompare(b),
	)
	return `${base}:etag:${await hashKey(url.pathname, { caller, query }, false)}`
}

/** @description Weak comparison (RFC 9110 §13.1.2): CDNs weaken strong ETags when they compress. */
const opaque = (tag: string) => tag.trim().replace(/^W\//u, '')

export function etagMatches(header: null | string, etag: string): boolean {
	return (
		header !== null && header.split(',').some((t) => t.trim() === '*' || opaque(t) === opaque(etag))
	)
}

async function etagOf(body: string): Promise<string> {
	const hash = await hashKey('etag', body, false)
	return `"${hash.slice(0, 32)}"`
}

/**
 * @description A 304. `store`: the ETag matched a live store entry and the query did not run;
 * `revalidated`: the query ran and its body hashed to the caller's ETag.
 */
function notModified(
	etag: string,
	headers: Record<string, string>,
	how: 'revalidated' | 'store',
): Response {
	return new Response(null, {
		headers: { ...headers, ETag: etag, [PUBLIC_API_CACHE_HEADER]: `not-modified; ${how}` },
		status: 304,
	})
}

/** @description A 304 from the store, when `If-None-Match` names the ETag of a live entry. */
export async function fromStore(
	store: CacheStore | undefined,
	key: string,
	ifNoneMatch: null | string,
): Promise<Response | undefined> {
	if (!store || ifNoneMatch === null) {
		return undefined
	}
	let entry: unknown
	try {
		entry = await store.get(key)
	} catch {
		// A failing store only costs the shortcut: the request runs.
		return undefined
	}
	return isEntry(entry) && etagMatches(ifNoneMatch, entry.etag)
		? notModified(entry.etag, entry.headers, 'store')
		: undefined
}

export interface ConditionalInput {
	body: string
	ifNoneMatch: null | string
	key: string
	maxAge: null | number
	response: Response
	store: CacheStore | undefined
	tags: string[]
}

/**
 * @description Give a cacheable response its ETag, remember it in the store, and answer 304 when the
 * caller already has this body.
 */
export async function conditional({
	body,
	ifNoneMatch,
	key,
	maxAge,
	response,
	store,
	tags,
}: ConditionalInput): Promise<Response> {
	const etag = await etagOf(body)
	const headers = new Headers(response.headers)
	headers.set('ETag', etag)
	const repeated = Object.fromEntries(
		REPEATED.flatMap((name) => {
			const value = headers.get(name)
			return value === null ? [] : [[name, value]]
		}),
	)
	if (store) {
		try {
			const entry: Entry = { etag, headers: repeated }
			await store.set(key, entry, maxAge === null ? { tags } : { tags, ttl: maxAge })
		} catch {
			// The response is still right; only the next 304 needs a recompute.
		}
	}
	if (etagMatches(ifNoneMatch, etag)) {
		return notModified(etag, repeated, 'revalidated')
	}
	return new Response(body, { headers, status: response.status, statusText: response.statusText })
}
