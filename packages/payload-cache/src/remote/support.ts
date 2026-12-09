/**
 * @description The remote client's pieces that hold no client state: the default store, scope
 * tagging and the GraphQL helpers.
 */
import { coarseTags } from '../core/coarse-tags.js'
import type { CacheStore } from '../next/reader-types.js'

/**
 * @description Next.js keeps at most this many tags per `cacheTag()` call, and Vercel does not store a
 * `"use cache: remote"` entry with more, counting every read in the scope.
 */
const MAX_TAGS = 128
/** @description Bodies kept by the default in-memory store. */
const MEMORY_ENTRIES = 500

/** @description How a read tags the surrounding cache scope. */
export interface RemoteTagOptions {
	/**
	 * @description `'exact'`: the CMS's tags, so only writes that change the answer expire the entry.
	 * `'coarse'`: one pair of tags per collection, so any write to a collection the answer touched
	 * expires it. Use it for lists and landing pages: the number of tags no longer grows with the
	 * content. @default 'exact'
	 */
	tags?: 'coarse' | 'exact'
	/**
	 * @description The most tags one read may add to the scope; a read with more is tagged coarsely instead.
	 * A scope holds 128 tags in all, and Next.js cannot tell the client how many it already has:
	 * with several reads in one cache scope, give each its share (3 reads: 40).
	 *
	 * @default 128
	 */
	maxTags?: number
}

/** @description A GraphQL document with whitespace outside string literals collapsed. */
export function compactQuery(query: string): string {
	// Block strings first, then strings: both are kept as written. Comments and commas go.
	return query
		.split(/(?<text>"""[\s\S]*?"""|"(?:\\.|[^"\\])*")/u)
		.map((part, i) =>
			i % 2 === 1 ? part : part.replaceAll(/#[^\n]*/gu, '').replaceAll(/[\s,]+/gu, ' '),
		)
		.join('')
		.trim()
}

/** @description The first message of a GraphQL answer's `errors`, or undefined without errors. */
export function graphqlError(body: unknown): string | undefined {
	const errors = typeof body === 'object' && body !== null && 'errors' in body ? body.errors : null
	if (!Array.isArray(errors) || errors.length === 0) {
		return undefined
	}
	const first: unknown = errors[0]
	const message =
		typeof first === 'object' && first !== null && 'message' in first ? first.message : undefined
	return typeof message === 'string' ? message : 'unknown error'
}

/** @description The default store: the most recent bodies, in this process only. */
export function memoryStore(): CacheStore {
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

export async function sha256(text: string): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * @description The CMS's error message, for the thrown error: Payload answers `{ errors: [{ message
 * }] }`.
 */
export async function errorOf(res: Response): Promise<string> {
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
export async function tagScope(
	sent: string[],
	{ maxTags = MAX_TAGS, tags: mode = 'exact' }: RemoteTagOptions,
	warn: (key: string, msg: string) => void,
): Promise<void> {
	nextCache ??= import('next/cache.js').then(
		(m): NextCache => m,
		() => null,
	)
	const mod = await nextCache
	if (sent.length === 0 || !mod?.cacheTag) {
		return
	}
	const limit = Math.min(maxTags, MAX_TAGS)
	// Too many tags are never cut off (the entry would miss writes): they become collection tags.
	const tags = mode === 'coarse' || sent.length > limit ? coarseTags(sent) : sent
	if (tags.length > MAX_TAGS) {
		warn(
			`tags:${tags.length}`,
			`the answer has ${tags.length} cache tags even per collection; Next.js keeps ${MAX_TAGS}, so writes behind the other ${tags.length - MAX_TAGS} will not expire this entry. Read fewer collections in one request.`,
		)
	}
	try {
		mod.cacheTag(...tags.slice(0, MAX_TAGS))
	} catch {
		// Outside a cache scope: nothing to tag.
	}
}
