import type { InvalidationBatch, Logger } from './types.js'
import type { VersionMapOptions, VersionStore } from './version-store.js'

/** @description The opted-in collections and globals, and the tag base they are tagged under. */
export interface VersionMapScope {
	collections: Set<string>
	globals: Set<string>
	base: string
}

/** @description The version store and which tags it tracks. */
export interface VersionMap {
	scope: VersionMapScope
	store: VersionStore
}

/** @description The plugin's `versionMap` option, resolved for the tag base; undefined when off. */
export function resolveVersionMap(
	options: undefined | VersionMapOptions,
	base: string,
): undefined | VersionMap {
	return (
		options && {
			scope: {
				base,
				collections: new Set(options.collections),
				globals: new Set(options.globals),
			},
			store: options.store,
		}
	)
}

/**
 * @description Return the subset of `tags` that are coarse tags (d:, c:, g:) of opted-in
 * collections or globals. Field-level, value-level, membership, existence, scope,
 * signed-in and custom tags are excluded.
 */
export function filterVersionTags(tags: string[], scope: VersionMapScope): string[] {
	const prefix = `${scope.base}:`
	return tags.filter((tag) => {
		if (!tag.startsWith(prefix)) {
			return false
		}
		// `g:<slug>[@locale]`, `c:<collection>[@locale]` or `d:<collection>:<id>[@locale]`
		const [kind, entity = ''] = tag.slice(prefix.length).split(':')
		const [slug = ''] = entity.split('@')
		if (kind === 'g') {
			return scope.globals.has(slug)
		}
		return (kind === 'c' || kind === 'd') && scope.collections.has(slug)
	})
}

/** @description Raise the versions of a delivered batch's tracked tags. Never throws. */
export async function incrementVersions(
	versionMap: undefined | VersionMap,
	batch: InvalidationBatch,
	log: Pick<Logger, 'warn'>,
): Promise<void> {
	if (!versionMap) {
		return
	}
	const tracked = filterVersionTags([...batch.soft, ...batch.hard], versionMap.scope)
	if (tracked.length === 0) {
		return
	}
	try {
		await versionMap.store.increment(tracked)
	} catch (error) {
		log.warn(`version map increment failed: ${String(error)}`)
	}
}
