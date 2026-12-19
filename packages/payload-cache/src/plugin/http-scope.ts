/**
 * @description Request-scoped collector for caching REST and GraphQL responses. `createPublicApiRoute` and
 * `createApiRoute` run Payload's handler inside `runHttpScope`; the plugin's read hooks record the
 * tags of every read into the active scope, and mark it uncacheable when a read must not be cached.
 *
 * The storage lives on globalThis so the route (in `payload-cache/next`) and the plugin (in the
 * Payload config) share it even when a bundler loads the package twice.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import type { ResolvedReadOptions } from '../core/options.js'

export interface HttpScope {
	tags: Set<string>
	/** @description False once any read in the request must not be cached by a CDN. */
	cacheable: boolean
	/** @description Why the response is not cacheable (debug output). */
	reasons: string[]
	/** @description The most restrictive HTTP options among the reads, null until the first read. */
	http: NonNullable<ResolvedReadOptions['http']> | null
	/** @description `createApiRoute`: signed-in reads are cached per caller (`read.users`). */
	allowUsers: boolean
	/**
	 * @description The signed-in caller (`collection:id`), whose own lookups during auth are
	 * expected.
	 */
	caller?: string
}

const KEY = Symbol.for('payload-cache.http-scope')

function storage(): AsyncLocalStorage<HttpScope> {
	const g = globalThis as Record<symbol, AsyncLocalStorage<HttpScope> | undefined>
	let s = g[KEY]
	if (!s) {
		s = new AsyncLocalStorage<HttpScope>()
		g[KEY] = s
	}
	return s
}

export async function runHttpScope<T>(
	fn: (scope: HttpScope) => Promise<T>,
	options: { allowUsers?: boolean; caller?: string } = {},
): Promise<T> {
	const scope: HttpScope = {
		allowUsers: options.allowUsers === true,
		...(options.caller === undefined ? {} : { caller: options.caller }),
		cacheable: true,
		http: null,
		reasons: [],
		tags: new Set(),
	}
	return storage().run(scope, async () => fn(scope))
}

export function currentHttpScope(): HttpScope | undefined {
	return storage().getStore()
}

/**
 * @description Record a read in the scope: its tags and HTTP options, or the reason it is not
 * cacheable.
 */
export function recordHttpRead(
	scope: HttpScope,
	read: { http: ResolvedReadOptions['http']; reason?: string; tags: string[] },
): void {
	// Only the per-caller route caches reads without CDN options (`read.users`).
	if ((read.reason !== undefined && read.reason !== '') || (!read.http && !scope.allowUsers)) {
		scope.cacheable = false
		scope.reasons.push(read.reason ?? 'read of a collection or global without `read.http`')
		return
	}
	for (const t of read.tags) {
		scope.tags.add(t)
	}
	if (!read.http) {
		return
	}
	const prev = scope.http
	scope.http = prev
		? {
				clientMaxAge: Math.min(prev.clientMaxAge, read.http.clientMaxAge),
				clientStaleWhileRevalidate: Math.min(
					prev.clientStaleWhileRevalidate,
					read.http.clientStaleWhileRevalidate,
				),
				headers: prev.headers,
				maxAge: Math.min(prev.maxAge, read.http.maxAge),
				staleWhileRevalidate: Math.min(prev.staleWhileRevalidate, read.http.staleWhileRevalidate),
			}
		: read.http
}
