/**
 * @description Adapter for the parts of Next.js the plugin's read hooks use: `cacheTag`, `unstable_cache` and
 * the current work unit (is this a page render, a server action, a `"use cache"` scope?).
 *
 * Everything is loaded lazily and optional: outside Next.js (scripts, tests, other frameworks)
 * the loaders resolve to null and the read hooks do nothing. Tests replace the loaders with
 * `setNextEnvForTests`.
 */
import { field, hasMethod } from '../core/guards.js'

interface NextCacheApi {
	cacheTag?: (...tags: string[]) => void
	unstable_cache?: <T extends (...args: unknown[]) => Promise<unknown>>(
		fn: T,
		keyParts?: string[],
		options?: { revalidate?: false | number; tags?: string[] },
	) => T
}

/** @description What kind of Next.js work the current code runs in. */
type WorkContext =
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

/** @description One of Next.js's internal AsyncLocalStorage instances. */
interface Storage {
	getStore: () => unknown
}

interface Storages {
	work: null | Storage
	workUnit: null | Storage
}

let cacheModule: Promise<NextCacheApi | null> | undefined
let storages: Promise<Storages> | undefined
let current: NextEnv | undefined

async function loadCache(): Promise<NextCacheApi | null> {
	cacheModule ??= import('next/cache.js').then(
		(m): NextCacheApi => m,
		() => null,
	)
	return cacheModule
}

/**
 * @description The storage a Next.js internal module exports as `name`, directly or on its default
 * export.
 */
function storageIn(module: unknown, name: string): null | Storage {
	const found = field(module, name) ?? field(field(module, 'default'), name) ?? null
	return hasMethod(found, 'getStore') ? found : null
}

async function loadStorages(): Promise<Storages> {
	// Internal Next.js modules, but process-wide singletons (stored on globalThis), so they see the
	// same stores as the app. If a Next.js release moves them, the import fails and every read is
	// treated as being outside Next.js: nothing is cached, the safe direction.
	storages ??= Promise.all([
		import('next/dist/server/app-render/work-unit-async-storage.external.js').then(
			(m: unknown) => storageIn(m, 'workUnitAsyncStorage'),
			() => null,
		),
		import('next/dist/server/app-render/work-async-storage.external.js').then(
			(m: unknown) => storageIn(m, 'workAsyncStorage'),
			() => null,
		),
	]).then(([workUnit, work]) => ({ work, workUnit }))
	return storages
}

function kindOf(store: unknown): WorkContext {
	switch (field(store, 'type')) {
		case 'cache':
		case 'private-cache': {
			return 'cache-scope'
		}
		case 'request': {
			return field(store, 'phase') === 'render' ? 'render' : 'action'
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

async function currentWork(): Promise<WorkInfo> {
	const { work, workUnit } = await loadStorages()
	const store = workUnit?.getStore()
	const inside = Boolean(store)
	if (!inside) {
		return { kind: 'none' }
	}
	const route = field(work?.getStore(), 'route')
	return typeof route === 'string' ? { kind: kindOf(store), route } : { kind: kindOf(store) }
}

const defaultEnv: NextEnv = { loadCache, work: currentWork }

export function nextEnv(): NextEnv {
	return current ?? defaultEnv
}

/** @description Replace the Next.js adapter (tests only). Pass nothing to restore the real one. */
export function setNextEnvForTests(env?: Partial<NextEnv>): void {
	current = env ? { ...defaultEnv, ...env } : undefined
}
