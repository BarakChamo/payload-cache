/** @description The tags a join field's value depends on. */
import type { AnyField } from './fields.js'
import { isRecord } from './guards.js'
import type { ReadTagContext } from './query-tags.js'
import { addPathTags, queryTags, scopedLocale } from './query-tags.js'
import { normalizeValue } from './values.js'

/** @description The collections a join field reads from. */
export function joinedCollections(collection: unknown): string[] {
	if (Array.isArray(collection)) {
		return collection.filter((c): c is string => typeof c === 'string')
	}
	return typeof collection === 'string' ? [collection] : []
}

export interface JoinRead {
	field: AnyField
	/** @description The joined collection. */
	jc: string
	/** @description The joined collection's path that points back at the owner. */
	on: string
	ownerId: unknown
}

/**
 * @description The tags of one joined collection: the join's membership, `where` and sort. The
 * per-owner value tag goes to `values` when given, so a caller can collapse those.
 */
export function joinTags(
	ctx: ReadTagContext,
	{ field, jc, on, ownerId }: JoinRead,
	out: Set<string>,
	values: Set<string> = out,
): void {
	const { tagger, index } = ctx
	const entity = index.collections.get(jc)
	const info = entity?.paths.get(on)
	if (ownerId !== undefined && ownerId !== null && info?.indexable === true) {
		// Membership of a join == equality query `on = ownerId` on the joined collection.
		const locale = scopedLocale(ctx, entity, info.localized)
		values.add(tagger.value(jc, on, normalizeValue(ownerId), locale))
	} else {
		out.add(tagger.membership(jc))
		out.add(tagger.field(jc, on))
	}
	const where = field.where
	const hasWhere = Boolean(where)
	if (hasWhere) {
		// A `where` that is not an object constrains nothing, exactly like an empty one.
		for (const t of queryTags(ctx, jc, isRecord(where) ? where : {}, undefined)) {
			out.add(t)
		}
	}
	const sort = field.defaultSort
	if (typeof sort === 'string') {
		addPathTags(ctx, jc, sort.replace(/^[-+]/u, ''), out)
	}
}
