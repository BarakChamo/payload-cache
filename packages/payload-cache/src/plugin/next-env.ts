/**
 * @description Adapter for the parts of Next.js the plugin's read hooks use: `cacheTag`, `unstable_cache` and
 * the current work unit (is this a page render, a server action, a `"use cache"` scope?).
 *
 * Everything is loaded lazily and optional: outside Next.js (scripts, tests, other frameworks)
 * the loaders resolve to null and the read hooks do nothing. Tests replace the loaders with
 * `setNextEnvForTests`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface NextCacheApi {
	cacheTag?: (...tags: string[]) => void
	unstable_cache?: <T extends (...args: any[]) => Promise<any>>(
		fn: T,
		keyParts?: string[],
		options?: { revalidate?: false | number; tags?: string[] },
	) => T
}

/** @description What kind of Next.js work the current code runs in. */
export type WorkContext =
	/**
	 * @description Inside `"use cache"` / `"use cache: remote"` / `"use cache: private"`: `cacheTag`
	 * works.
	 */
	| 'cache-scope'
	/** @description Rendering a page or layout outside a cache scope (request or prerender). */
	| 'render'
	/** @description A route handler or server action: writes happen here, so reads must stay fresh. */
	| 'action'
	/** @description Inside `unstable_cache`, or another context where caching must not be layered. */
	| 'other'
	/** @description Not inside Next.js at all (scripts, jobs, tests). */
	| 'none'

export interface WorkInfo {
	kind: WorkContext
	/**
	 * @description The route being rendered, e.g. `/(frontend)/posts/[slug]/page`, when Next.js knows
	 * it.
	 */
	route?: string
}

export interface NextEnv {
	loadCache: () => Promise<NextCacheApi | null>
	/** @description The current work context, read from Next.js's work stores. */
	work: () => Promise<WorkInfo>
}

let cacheModule: Promise<NextCacheApi | null> | undefined
interface Storage {
	getStore(): any
}
let storages: Promise<{ work: null | Storage; workUnit: null | Storage }> | undefined

async function loadCache(): Promise<NextCacheApi | null> {
	cacheModule ??= import('next/cache.js').then(
		(m) => m as NextCacheApi,
		() => null,
	)
	return cacheModule
}

async function loadStorages(): Promise<{ work: null | Storage; workUnit: null | Storage }> {
	// Internal Next.js modules, but process-wide singletons (stored on globalThis), so they see the
	// Same stores as the app. If a Next.js release moves them, the import fails and every read is
	// Treated as being outside Next.js: nothing is cached, the safe direction.
	storages ??= Promise.all([
		import('next/dist/server/app-render/work-unit-async-storage.external.js').then(
			(m: any) =>
				(m.workUnitAsyncStorage ?? m.default?.workUnitAsyncStorage ?? null) as null | Storage,
			() => null,
		),
		import('next/dist/server/app-render/work-async-storage.external.js').then(
			(m: any) => (m.workAsyncStorage ?? m.default?.workAsyncStorage ?? null) as null | Storage,
			() => null,
		),
	]).then(([workUnit, work]) => ({ work, workUnit }))
	return storages
}

function kindOf(store: any): WorkContext {
	switch (store.type) {
		case 'cache':
		case 'private-cache': {
			return 'cache-scope'
		}
		case 'request': {
			return store.phase === 'render' ? 'render' : 'action'
		}
		case 'prerender':
		case 'prerender-client':
		case 'prerender-legacy':
		case 'prerender-ppr':
		case 'prerender-runtime': {
			return 'render'
		}
		default: {
			// 'unstable-cache' and anything newer: do not layer caches.
			return 'other'
		}
	}
}

async function work(): Promise<WorkInfo> {
	const { work, workUnit } = await loadStorages()
	const store = workUnit?.getStore()
	if (!store) {
		return { kind: 'none' }
	}
	const route = work?.getStore()?.route
	return typeof route === 'string' ? { kind: kindOf(store), route } : { kind: kindOf(store) }
}

const defaultEnv: NextEnv = { loadCache, work }
let current: NextEnv = defaultEnv

export function nextEnv(): NextEnv {
	return current
}

/** @description Replace the Next.js adapter (tests only). Pass nothing to restore the real one. */
export function setNextEnvForTests(env?: Partial<NextEnv>): void {
	current = env ? { ...defaultEnv, ...env } : defaultEnv
}
