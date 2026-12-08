import { isNonEmptyString } from './guards.js'
import { hash } from './hash.js'

/** @description Next.js and Vercel both reject tags longer than 256 characters (bytes on Vercel). */
export const MAX_TAG_LENGTH = 256
/**
 * @description Next.js keeps at most 128 tags per `cacheTag()` call, and Vercel rejects (does not cache) a
 * `"use cache: remote"` entry whose tags, including those inherited from nested scopes, exceed 128.
 */
export const MAX_TAGS_PER_ENTRY = 128
/**
 * @description Upper bound for the tags one read attaches, so that a remote cache scope can hold two reads and
 * still stay within Vercel's 128-tag limit. Reads above it collapse to collection-level tags.
 */
export const MAX_TAGS_PER_READ = 64

export interface TagOptions {
	/**
	 * @description Prefix shared by every tag this library creates.
	 *
	 * @default 'pc'
	 */
	prefix?: string
	/**
	 * @description Optional namespace, appended to the prefix. Use it when several apps share one cache
	 * (for example several projects on a Vercel Hobby team, which share a single Runtime Cache)
	 * or one Payload instance feeds several frontends that must be invalidated independently.
	 */
	namespace?: string
}

/**
 * @description The tag vocabulary shared by readers and writers. Readers attach these tags to cache entries
 * based on what they read; writers emit them based on what changed. Both sides build tags only
 * through this object, so the two can never drift apart.
 *
 * | builder      | read side attaches it when…                          | write side emits it when…                    |
 * | ------------ | ---------------------------------------------------- | -------------------------------------------- |
 * | `doc`        | the document appears anywhere in a result            | the document's public state changed          |
 * | `global`     | the global is read                                   | the global changed                           |
 * | `value`      | a query constrains a field with `equals` / `in`      | the field changed (old and new values)       |
 * | `field`      | a query constrains or sorts by a field any other way | the field changed                            |
 * | `membership` | a query is not equality-only                         | a document became visible or invisible       |
 * | `existence`  | a result holds a document's bare ID (not populated)  | a document was deleted or changed visibility |
 * | `collection` | over-budget results and the `unstable_cache` backend | always                                       |
 * | `scope`      | every read touching the collection                   | never (manual purge only)                    |
 * | `signedIn`   | a signed-in read touches the collection or global    | every write, when `read.users` is on         |
 * | `all`        | always                                               | only when everything is purged               |
 */
export interface Tagger {
	readonly base: string
	all: () => string
	doc: (collection: string, id: number | string, locale?: null | string) => string
	global: (slug: string, locale?: null | string) => string
	value: (
		collection: string,
		path: string,
		normalizedValue: string,
		locale?: null | string,
	) => string
	field: (collection: string, path: string, locale?: null | string) => string
	membership: (collection: string) => string
	/**
	 * @description A document's existence/visibility, for reads that contain only its ID (unpopulated
	 * relationships: depth exhausted or not readable). Without `id`: any such change in the
	 * collection.
	 */
	existence: (collection: string, id?: number | string) => string
	collection: (collection: string) => string
	/**
	 * @description Attached to every read that touches a collection. Used to purge everything derived
	 * from one collection (admin panel, `purge({ collection })`), and by a write only when its
	 * snapshot could not be read, so what changed is unknown.
	 */
	scope: (collection: string) => string
	/**
	 * @description Attached to signed-in reads (`read.users`), which may see drafts and documents an
	 * anonymous visitor cannot. The public snapshots do not diff that state, so every write to the
	 * collection or global expires it.
	 */
	signedIn: (kind: 'collection' | 'global', slug: string) => string
	/**
	 * @description A tag in this library's namespace for your own use, e.g.
	 * `tags.custom('navigation')`.
	 */
	custom: (name: string) => string
	/** @description True when `tag` was produced by this tagger. */
	owns: (tag: string) => boolean
}

const SAFE_SEGMENT = /^[\w.\-/]{1,64}$/u

/** @description Keep a tag segment readable when it is safe, hash it otherwise. */
function segment(value: number | string): string {
	const s = String(value)
	return SAFE_SEGMENT.test(s) ? s : `~${hash(s)}`
}

function withLocale(tag: string, locale?: null | string): string {
	return isNonEmptyString(locale) ? `${tag}@${segment(locale)}` : tag
}

export function createTagger(options: TagOptions = {}): Tagger {
	const prefix = options.prefix ?? 'pc'
	if (!/^[\w-]{1,16}$/u.test(prefix)) {
		throw new Error(`[payload-cache] tag prefix must match /^[\\w-]{1,16}$/, received "${prefix}"`)
	}
	const ns = isNonEmptyString(options.namespace) ? segment(options.namespace) : undefined
	const base = isNonEmptyString(ns) ? `${prefix}:${ns}` : prefix

	const finalize = (tag: string): string =>
		tag.length <= MAX_TAG_LENGTH ? tag : `${base}:h:${hash(tag)}`

	return {
		base,
		all: () => `${base}:all`,
		doc: (collection, id, locale) =>
			finalize(withLocale(`${base}:d:${segment(collection)}:${segment(id)}`, locale)),
		global: (slug, locale) => finalize(withLocale(`${base}:g:${segment(slug)}`, locale)),
		value: (collection, path, normalizedValue, locale) =>
			finalize(
				withLocale(
					`${base}:v:${segment(collection)}:${segment(path)}=${hash(normalizedValue)}`,
					locale,
				),
			),
		field: (collection, path, locale) =>
			finalize(withLocale(`${base}:f:${segment(collection)}:${segment(path)}`, locale)),
		membership: (collection) => finalize(`${base}:m:${segment(collection)}`),
		existence: (collection, id) =>
			finalize(
				id === undefined
					? `${base}:e:${segment(collection)}`
					: `${base}:e:${segment(collection)}:${segment(id)}`,
			),
		collection: (collection) => finalize(`${base}:c:${segment(collection)}`),
		scope: (collection) => finalize(`${base}:p:${segment(collection)}`),
		signedIn: (kind, slug) =>
			finalize(`${base}:a:${kind === 'global' ? 'g' : 'c'}:${segment(slug)}`),
		custom: (name) => finalize(`${base}:x:${segment(name)}`),
		owns: (tag) => tag.startsWith(`${base}:`),
	}
}
