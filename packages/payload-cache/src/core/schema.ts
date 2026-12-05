/**
 * @description Builds a compact, version-neutral index of a sanitized Payload config: for every collection
 * and global, the queryable field paths, which of them are localized and indexable, where
 * documents of other collections can appear in read results, and the locale fallback graph.
 *
 * Only structural properties that are identical in Payload 3 and 4 are read, so the same code
 * serves both. Field objects are typed structurally on purpose.
 */
import type { AnyField, BlockIndex, DependsOn, SluggedConfig } from './fields.js'
import { addDependsOn, childFields, collectBlocks, isSluggedConfig } from './fields.js'
import { arrayOf, isRecord, prop } from './guards.js'
import type { LocaleInfo } from './locales.js'
import { buildLocales } from './locales.js'
import type { PathInfo } from './paths.js'
import { indexPaths } from './paths.js'

export type { AnyField } from './fields.js'
export { blocksOf } from './fields.js'
export type { PathInfo } from './paths.js'

export interface EntityInfo {
	kind: 'collection' | 'global'
	slug: string
	fields: AnyField[]
	paths: Map<string, PathInfo>
	/** @description True when any field is localized. Drives locale-scoped doc tags. */
	localized: boolean
	drafts: boolean
	trash: boolean
	defaultSort?: string
	/**
	 * @description Extra dependency declarations from `custom.cache.dependsOn` on fields or on the
	 * entity.
	 */
	dependsOn: DependsOn[]
}

export interface SchemaIndex {
	collections: Map<string, EntityInfo>
	globals: Map<string, EntityInfo>
	/**
	 * @description Block configs by slug, from `config.blocks` and every inline block definition
	 * found.
	 */
	blocks: BlockIndex
	locales: LocaleInfo | null
}

function buildEntity(
	kind: 'collection' | 'global',
	entity: SluggedConfig,
	index: Pick<SchemaIndex, 'blocks'>,
): EntityInfo {
	const fields = childFields(entity)
	const paths = new Map<string, PathInfo>()
	const dependsOn: DependsOn[] = []
	addDependsOn(dependsOn, entity)

	if (kind === 'collection') {
		paths.set('id', {
			hasMany: false,
			indexable: true,
			kind: 'scalar',
			localized: false,
			path: 'id',
			polymorphic: false,
			type: 'text',
			virtual: false,
		})
	}
	indexPaths(fields, index, paths, dependsOn)

	const localized = [...paths.values()].some((info) => info.localized)
	const versions = entity.versions
	const drafts = isRecord(versions) && Boolean(versions.drafts)
	const defaultSort = typeof entity.defaultSort === 'string' ? entity.defaultSort : undefined

	return {
		defaultSort,
		dependsOn,
		drafts,
		fields,
		kind,
		localized,
		paths,
		slug: entity.slug,
		trash: Boolean(entity.trash),
	}
}

const cache = new WeakMap<object, SchemaIndex>()

/**
 * @description Build (once per config object) the schema index for a sanitized Payload config.
 * Collections created by Payload itself (preferences, migrations, locked documents, jobs,
 * key-value store) are included; plugin options decide whether hooks are attached to them.
 */
export function getSchemaIndex(config: object): SchemaIndex {
	const hit = cache.get(config)
	if (hit) {
		return hit
	}

	const index: SchemaIndex = {
		blocks: new Map(),
		collections: new Map(),
		globals: new Map(),
		locales: buildLocales(prop(config, 'localization')),
	}

	for (const block of arrayOf(prop(config, 'blocks'))) {
		if (isSluggedConfig(block)) {
			index.blocks.set(block.slug, block)
		}
	}
	const collections = arrayOf(prop(config, 'collections')).filter((c) => isSluggedConfig(c))
	const globals = arrayOf(prop(config, 'globals')).filter((g) => isSluggedConfig(g))
	const seen = new Set<object>()
	for (const entity of [...collections, ...globals]) {
		collectBlocks(childFields(entity), index.blocks, seen)
	}

	for (const collection of collections) {
		index.collections.set(collection.slug, buildEntity('collection', collection, index))
	}
	for (const global of globals) {
		index.globals.set(global.slug, buildEntity('global', global, index))
	}

	cache.set(config, index)
	return index
}

function dedupe<T extends { collection: string; path: string }>(list: T[]): T[] {
	const seen = new Set<string>()
	return list.filter((x) => {
		const k = `${x.collection}\u0000${x.path}`
		if (seen.has(k)) {
			return false
		}
		seen.add(k)
		return true
	})
}

/**
 * @description Resolve a `where`/`sort` path against a collection, following relationships.
 * Returns the chain of (collection, path) segments the path touches, e.g. `author.name` on
 * posts -> [{ posts, 'author' }, { authors, 'name' }].
 */
export function resolvePath(
	index: SchemaIndex,
	collection: string,
	rawPath: string,
): { collection: string; info?: PathInfo; path: string }[] {
	const segments = rawPath.split('.').filter((s) => s !== '' && !/^\d+$/u.test(s))
	const out: { collection: string; info?: PathInfo; path: string }[] = []

	let entity = index.collections.get(collection)
	let current = collection
	let prefix = ''
	for (const [i, seg] of segments.entries()) {
		const candidate = prefix === '' ? seg : `${prefix}.${seg}`
		const info = entity?.paths.get(candidate)
		if (!entity || !info) {
			// Unknown segment (json sub-path, polymorphic `.value`/`.relationTo`, locale keys…):
			// attribute the whole remainder to the longest known prefix.
			out.push({
				collection: current,
				info: prefix === '' ? undefined : entity?.paths.get(prefix),
				path: prefix === '' ? candidate : prefix,
			})
			return dedupe(out)
		}
		const isLast = i === segments.length - 1
		const relational = info.kind === 'relationship' || info.kind === 'upload'
		if (!isLast && relational && typeof info.relationTo === 'string') {
			// Traverse into the related collection.
			out.push({ collection: current, info, path: candidate })
			current = info.relationTo
			entity = index.collections.get(current)
			prefix = ''
		} else if (!isLast && relational && info.polymorphic) {
			// `field.value` / `field.relationTo` on polymorphic relationships.
			out.push({ collection: current, info, path: candidate })
			return dedupe(out)
		} else {
			prefix = candidate
			if (isLast) {
				out.push({ collection: current, info, path: candidate })
			}
		}
	}
	if (out.length === 0) {
		out.push({ collection: current, path: rawPath })
	}
	return dedupe(out)
}
