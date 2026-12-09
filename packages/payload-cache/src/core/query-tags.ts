/** @description Read-side types, and the tags a query's `where` and `sort` depend on. */
import { isNonEmptyString, isPlainObject } from './guards.js'
import type { EntityInfo, SchemaIndex } from './schema.js'
import { resolvePath } from './schema.js'
import type { Tagger } from './tags.js'
import { normalizeValue } from './values.js'

export type Where = Record<string, unknown>
export type Sort = string | string[] | undefined

export type ReadOperation =
	| { collection: string; kind: 'count'; where?: Where; trash?: boolean }
	| {
			collection: string
			kind: 'find'
			sort?: Sort
			trash?: boolean
			where?: Where
	  }
	| { collection: string; id: number | string; kind: 'findByID' }
	| { kind: 'findGlobal'; slug: string }

export interface ReadTagContext {
	index: SchemaIndex
	tagger: Tagger
	/** @description Locale of the read. `undefined`/`'all'` produce locale-neutral tags. */
	locale?: null | string
	/** @description Whether doc/field/value tags may be locale-scoped. */
	localeTags: boolean
	/**
	 * @description Maximum number of document (and reference) tags one read may attach before documents of the
	 * most numerous collections are collapsed into collection tags.
	 *
	 * @default 32
	 */
	tagBudget?: number
	/**
	 * @description Maximum number of value tags an equality query may produce before it is treated as
	 * a list query.
	 */
	maxValueTags?: number
	/**
	 * @description Hard cap on all tags of one read; above it the read collapses to collection tags. @default
	 * 64.
	 */
	maxTags?: number
	/**
	 * @description Whether the plugin tracks writes to a collection. Documents of untracked
	 * collections get no tags: no write would ever send them. @default every collection.
	 */
	tracked?: (collection: string) => boolean
}

export function scopedLocale(
	ctx: ReadTagContext,
	entity: EntityInfo | undefined,
	localized: boolean,
): null | string {
	if (!ctx.localeTags || !ctx.index.locales || entity?.localized !== true || !localized) {
		return null
	}
	const locale = ctx.locale
	if (!isNonEmptyString(locale) || locale === 'all' || locale === '*') {
		return null
	}
	return ctx.index.locales.codes.includes(locale) ? locale : null
}

/**
 * @description The tag of a string `dependsOn` declaration: a collection, a global or a custom
 * name.
 */
export function dependencyTag(ctx: ReadTagContext, dep: string): string {
	if (ctx.index.collections.has(dep)) {
		return ctx.tagger.collection(dep)
	}
	if (ctx.index.globals.has(dep)) {
		return ctx.tagger.global(dep)
	}
	return ctx.tagger.custom(dep)
}

export function addPathTags(
	ctx: ReadTagContext,
	collection: string,
	path: string,
	out: Set<string>,
): void {
	const chain = resolvePath(ctx.index, collection, path)
	for (const [i, link] of chain.entries()) {
		const entity = ctx.index.collections.get(link.collection)
		const locale = scopedLocale(ctx, entity, link.info?.localized === true)
		out.add(ctx.tagger.field(link.collection, link.path, locale))
		// Traversing into a related collection: the related documents' visibility matters too.
		if (i > 0) {
			out.add(ctx.tagger.membership(link.collection))
		}
	}
}

/** @description What a `where` clause constrains, collected while visiting it. */
interface QueryScan {
	index: SchemaIndex
	collection: string
	equality: { path: string; values: unknown[] }[]
	general: string[]
	equalityOnly: boolean
}

/** @description Every path a clause mentions, without classifying it (inside a multi-branch `or`). */
function collectPaths(w: unknown, scan: QueryScan): void {
	if (!isPlainObject(w)) {
		return
	}
	for (const [key, val] of Object.entries(w)) {
		if ((key === 'and' || key === 'or') && Array.isArray(val)) {
			for (const branch of val) {
				collectPaths(branch, scan)
			}
		} else {
			scan.general.push(key)
		}
	}
}

/** @description The operators applied to one path. */
function visitConstraint(key: string, ops: Record<string, unknown>, scan: QueryScan): void {
	for (const [op, operand] of Object.entries(ops)) {
		const chain = resolvePath(scan.index, scan.collection, key)
		const head = chain[0]
		const simple = chain.length === 1 && head?.info?.indexable === true && head.path === key
		if (simple && op === 'equals' && operand !== undefined) {
			scan.equality.push({ path: key, values: [operand] })
		} else if (simple && op === 'in' && Array.isArray(operand)) {
			scan.equality.push({ path: key, values: operand })
		} else {
			scan.equalityOnly = false
		}
		scan.general.push(key)
	}
}

function visitWhere(w: unknown, scan: QueryScan): void {
	if (!isPlainObject(w)) {
		return
	}
	for (const [key, val] of Object.entries(w)) {
		if (key === 'and' && Array.isArray(val)) {
			for (const branch of val) {
				visitWhere(branch, scan)
			}
		} else if (key === 'or' && Array.isArray(val)) {
			if (val.length === 1) {
				visitWhere(val[0], scan)
			} else {
				scan.equalityOnly = false
				for (const branch of val) {
					collectPaths(branch, scan)
				}
			}
		} else if (isPlainObject(val)) {
			visitConstraint(key, val, scan)
		} else {
			scan.equalityOnly = false
			scan.general.push(key)
		}
	}
}

function sortList(sort: Sort, entity: EntityInfo | undefined): string[] {
	if (sort === undefined) {
		const defaultSort = entity?.defaultSort
		return isNonEmptyString(defaultSort) ? [defaultSort] : []
	}
	return Array.isArray(sort) ? sort : sort.split(',')
}

/**
 * @description Tags derived from a query's `where` and `sort` (the result-set membership
 * dependency).
 */
export function queryTags(
	ctx: ReadTagContext,
	collection: string,
	where: undefined | Where,
	sort: Sort,
	options: { trash?: boolean } = {},
): string[] {
	const { index, tagger } = ctx
	const out = new Set<string>()
	const entity = index.collections.get(collection)
	const scan: QueryScan = { collection, equality: [], equalityOnly: true, general: [], index }

	visitWhere(where, scan)
	if (scan.equality.length === 0) {
		scan.equalityOnly = false
	}

	const valueCount = scan.equality.reduce((n, c) => n + Math.max(c.values.length, 1), 0)
	if (scan.equalityOnly && valueCount <= (ctx.maxValueTags ?? 32)) {
		for (const { path, values } of scan.equality) {
			const info = entity?.paths.get(path)
			const locale = scopedLocale(ctx, entity, info?.localized === true)
			if (values.length === 0) {
				// `in: []` matches nothing until a document with… nothing appears; membership covers it.
				out.add(tagger.membership(collection))
			}
			for (const v of values) {
				out.add(tagger.value(collection, path, normalizeValue(v), locale))
			}
		}
	} else {
		out.add(tagger.membership(collection))
		for (const path of scan.general) {
			addPathTags(ctx, collection, path, out)
		}
	}

	if (options.trash === true) {
		out.add(tagger.membership(collection))
	}

	for (const s of sortList(sort, entity)) {
		const path = s.trim().replace(/^[-+]/u, '')
		if (path !== '') {
			addPathTags(ctx, collection, path, out)
		}
	}

	return [...out]
}
