/**
 * @description Request-scoped collector for CDN caching of REST responses. `createPublicApiRoute` runs Payload's
 * REST handler inside `runHttpScope`; the plugin's read hooks record the tags of every read into
 * the active scope, and mark it uncacheable when a read must not be shared.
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

export async function runHttpScope<T>(fn: (scope: HttpScope) => Promise<T>): Promise<T> {
	const scope: HttpScope = { cacheable: true, http: null, reasons: [], tags: new Set() }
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
	if ((read.reason !== undefined && read.reason !== '') || !read.http) {
		scope.cacheable = false
		scope.reasons.push(read.reason ?? 'read of a collection or global without `read.http`')
		return
	}
	for (const t of read.tags) {
		scope.tags.add(t)
	}
	const prev = scope.http
	scope.http = prev
		? {
				headers: prev.headers,
				maxAge: Math.min(prev.maxAge, read.http.maxAge),
				staleWhileRevalidate: Math.min(prev.staleWhileRevalidate, read.http.staleWhileRevalidate),
			}
		: read.http
}
