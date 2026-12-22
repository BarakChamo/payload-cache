/**
 * @description Filter invalidation batch tags to only the coarse tags (document, collection, global)
 * of opted-in collections and globals, for version map tracking.
 */
export interface VersionMapScope {
	collections: Set<string>
	globals: Set<string>
	base: string
}

/**
 * @description Return the subset of `tags` that are coarse tags (d:, c:, g:) of opted-in
 * collections or globals. Field-level, value-level, membership, existence, scope,
 * signed-in and custom tags are excluded.
 */
export function filterVersionTags(tags: string[], scope: VersionMapScope): string[] {
	const { base, collections, globals } = scope
	const prefix = `${base}:`
	const out: string[] = []
	for (const tag of tags) {
		if (!tag.startsWith(prefix)) {
			continue
		}
		const rest = tag.slice(prefix.length)
		const colon = rest.indexOf(':')
		if (colon === -1) {
			continue
		}
		const kind = rest.slice(0, colon)
		const after = rest.slice(colon + 1)
		if (kind === 'g') {
			// global tag: base:g:slug or base:g:slug@locale
			const slug = after.split('@')[0]!
			if (globals.has(slug)) {
				out.push(tag)
			}
		} else if (kind === 'c' || kind === 'd') {
			// collection or document tag: base:c:collection or base:d:collection:id
			const seg = after.split(':')[0]!.split('@')[0]!
			if (collections.has(seg)) {
				out.push(tag)
			}
		}
	}
	return out
}
