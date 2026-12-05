import type { Payload } from 'payload'

import { stableStringify } from '../core/hash.js'
import type { ReadOperation } from '../core/read-tags.js'
import { READ_CONTEXT_KEY } from '../plugin/reads.js'
import type { NextCacheModule, NextHeadersModule, ReaderPayload } from './reader-types.js'

/** @description Marks reads made by the reader so the plugin's opt-in read hooks leave them alone. */
export const READER_CONTEXT = { [READ_CONTEXT_KEY]: 'reader' }

/** @description Read arguments every Local API read takes. */
export const COMMON = ['depth', 'locale', 'fallbackLocale', 'select', 'populate'] as const

export type ScopeState = 'disabled' | 'outside' | 'scope' | 'unavailable'

/** @description A read result kept in a `CacheStore`, with the tags it was stored under. */
interface StoreEntry {
	t: string[]
	v: unknown
}

export async function defaultLoadNextCache(): Promise<NextCacheModule | null> {
	try {
		return await import('next/cache.js')
	} catch {
		return null
	}
}

export async function defaultLoadNextHeaders(): Promise<NextHeadersModule | null> {
	try {
		return await import('next/headers.js')
	} catch {
		return null
	}
}

/** @description Whether `tag` can be attached here: inside a cache scope, outside one, or never. */
export function probe(mod: NextCacheModule | null, tag: string): ScopeState {
	if (!mod?.cacheTag) {
		return mod ? 'disabled' : 'unavailable'
	}
	try {
		mod.cacheTag(tag)
		return 'scope'
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		return /cacheComponents|dynamicIO|experimental/iu.test(message) ? 'disabled' : 'outside'
	}
}

/** @description The arguments in `keys` that are set. */
export function pick<T extends object, K extends keyof T>(
	args: T,
	keys: readonly K[],
): Partial<Pick<T, K>> {
	const out: Partial<Pick<T, K>> = {}
	for (const k of keys) {
		if (args[k] !== undefined) {
			out[k] = args[k]
		}
	}
	return out
}

/**
 * @description Collision-resistant key (a collision here would serve the wrong data, unlike tag
 * hashes).
 */
export async function hashKey(
	name: string,
	args: unknown,
	overrideAccess: boolean,
): Promise<string> {
	const data = new TextEncoder().encode(stableStringify([name, args, overrideAccess]))
	const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function describe(op: ReadOperation): string {
	if (op.kind === 'findGlobal') {
		return `findGlobal(${op.slug})`
	}
	if (op.kind === 'findByID') {
		return `findByID(${op.collection}, ${String(op.id)})`
	}
	return `${op.kind}(${op.collection})`
}

const isStringList = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === 'string')

/** @description Whether a value read from a `CacheStore` is an entry the reader stored. */
export function isStoreEntry(value: unknown): value is StoreEntry {
	return (
		typeof value === 'object' &&
		value !== null &&
		'v' in value &&
		't' in value &&
		isStringList(value.t)
	)
}

/**
 * @description The Payload instance the reader was given (or `getPayload` returned). It is typed
 * structurally on the way in so that test doubles fit.
 */
export function asPayload(instance: ReaderPayload): Payload {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The instance is the caller's own Payload (or a test double they chose to pass); `cms.payload()` hands it back under Payload's type, as before.
	return instance as Payload
}

/**
 * @description A Local API read result under the type Payload generates for it. The reader returns
 * what the Local API returned, untouched.
 */
/* oxlint-disable typescript/no-unnecessary-type-parameters, typescript/no-unsafe-type-assertion --
   The Local API returns the collection's or global's generated type, which the reader's structural
   view of Payload cannot carry; `T` is the type the caller's `Cache` method promises. */
export function localApiResult<T>(value: unknown): T {
	return value as T
}
/* oxlint-enable typescript/no-unnecessary-type-parameters, typescript/no-unsafe-type-assertion */
