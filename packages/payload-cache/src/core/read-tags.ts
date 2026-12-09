import { coarseTags, collectionSegment, dedupeTags } from './coarse-tags.js'
import { docsOf } from './guards.js'
import type { ReadOperation, ReadTagContext } from './query-tags.js'
import { queryTags, scopedLocale } from './query-tags.js'
import { ResultWalker } from './result-walker.js'
import type { Tagger } from './tags.js'
import { MAX_TAGS_PER_ENTRY, MAX_TAGS_PER_READ } from './tags.js'

export { coarseTags } from './coarse-tags.js'
export type { ReadOperation, ReadTagContext } from './query-tags.js'
export { queryTags } from './query-tags.js'
export { preReadTags } from './pre-read-tags.js'

export interface ReadTagResult {
	tags: string[]
	/** @description Documents found in the result, by collection. */
	documents: Map<string, Set<string>>
	/**
	 * @description Collections whose documents were collapsed into a collection tag because of the
	 * budget.
	 */
	collapsed: string[]
	/** @description Things the walker could not resolve exactly (surfaced in debug mode). */
	notes: string[]
}

/** @description The tags of the operation itself, and every document of the result. */
function walkOperation(
	ctx: ReadTagContext,
	op: ReadOperation,
	result: unknown,
	walker: ResultWalker,
	tags: Set<string>,
): void {
	const { index, tagger } = ctx
	if (op.kind === 'findGlobal') {
		const entity = index.globals.get(op.slug)
		tags.add(tagger.global(op.slug, scopedLocale(ctx, entity, true)))
		if (entity) {
			walker.walkGlobal(entity, result)
		}
		return
	}
	if (op.kind === 'findByID') {
		const entity = index.collections.get(op.collection)
		tags.add(tagger.doc(op.collection, op.id, scopedLocale(ctx, entity, true)))
		walker.record(op.collection, result)
		return
	}
	const sort = op.kind === 'find' ? op.sort : []
	for (const t of queryTags(ctx, op.collection, op.where, sort, { trash: op.trash })) {
		tags.add(t)
	}
	if (op.kind === 'find') {
		for (const doc of docsOf(result)) {
			walker.record(op.collection, doc)
		}
	}
}

/**
 * @description Document tags, within budget: documents of the most numerous collections collapse
 * into collection tags first. Returns the collapsed collections and the document tags kept.
 */
function addDocumentTags(
	ctx: ReadTagContext,
	walker: ResultWalker,
	tags: Set<string>,
	budget: number,
): { collapsed: string[]; count: number } {
	const groups = [...walker.documents.entries()].toSorted((a, b) => b[1].size - a[1].size)
	let count = groups.reduce((n, [, ids]) => n + ids.size, 0)
	const collapsed: string[] = []
	for (const [collection, ids] of groups) {
		if (count <= budget) {
			break
		}
		collapsed.push(collection)
		count -= ids.size
	}
	for (const [collection, ids] of groups) {
		if (collapsed.includes(collection)) {
			tags.add(ctx.tagger.collection(collection))
		} else {
			const locale = scopedLocale(ctx, ctx.index.collections.get(collection), true)
			for (const id of ids) {
				tags.add(ctx.tagger.doc(collection, id, locale))
			}
		}
	}
	return { collapsed, count }
}

/** @description Bare references, within the remaining budget; collapse per collection beyond it. */
function addReferenceTags(
	ctx: ReadTagContext,
	walker: ResultWalker,
	tags: Set<string>,
	remaining: number,
): void {
	const refGroups = [...walker.references.entries()]
		.map(
			([c, ids]) =>
				[c, [...ids].filter((id) => walker.documents.get(c)?.has(id) !== true)] as const,
		)
		.filter(([, ids]) => ids.length > 0)
		.toSorted((a, b) => b[1].length - a[1].length)
	let refCount = refGroups.reduce((n, [, ids]) => n + ids.length, 0)
	for (const [collection, ids] of refGroups) {
		if (refCount > remaining) {
			tags.add(ctx.tagger.existence(collection))
			refCount -= ids.length
		} else {
			for (const id of ids) {
				tags.add(ctx.tagger.existence(collection, id))
			}
		}
	}
}

/**
 * @description Per-owner join value tags, while they fit: above the cap the largest joins fall
 * back to the joined collection's membership and `on` field tags (what a join without a known
 * owner carries), so a page of documents with a join does not push the whole read to collection
 * tags.
 */
function addJoinTags(
	ctx: ReadTagContext,
	walker: ResultWalker,
	tags: Set<string>,
	maxTags: number,
): void {
	const groups = [...walker.joins.values()].toSorted((a, b) => b.values.size - a.values.size)
	let count = groups.reduce((n, g) => n + g.values.size, 0)
	// Each joined collection also brings its scope tag.
	const room = maxTags - tags.size - groups.length
	for (const group of groups) {
		if (count > room && group.values.size > 2) {
			tags.add(ctx.tagger.membership(group.jc))
			tags.add(ctx.tagger.field(group.jc, group.on))
			count -= group.values.size
		} else {
			for (const t of group.values) {
				tags.add(t)
			}
		}
	}
}

/**
 * @description Compute the tags a cached read must carry so that every write able to change its result
 * invalidates it, and (as far as possible) no other write does.
 */
export function computeReadTags(
	ctx: ReadTagContext,
	op: ReadOperation,
	result: unknown,
): ReadTagResult {
	const { tagger } = ctx
	const tags = new Set<string>([tagger.all()])
	const walker = new ResultWalker(ctx)

	walkOperation(ctx, op, result, walker, tags)

	const maxTags = Math.min(ctx.maxTags ?? MAX_TAGS_PER_READ, MAX_TAGS_PER_ENTRY)
	const budget = Math.max(0, Math.min(ctx.tagBudget ?? 32, maxTags - 16))
	const { collapsed, count } = addDocumentTags(ctx, walker, tags, budget)
	addReferenceTags(ctx, walker, tags, Math.max(0, budget - Math.min(count, budget)))
	for (const t of walker.extraTags) {
		tags.add(t)
	}
	if (op.kind !== 'findGlobal') {
		tags.add(tagger.scope(op.collection))
	}
	addJoinTags(ctx, walker, tags, maxTags)
	// Every collection a tag depends on carries its scope tag: manual purges and writes whose
	// snapshot could not be read send only that.
	for (const t of tags) {
		const collection = collectionSegment(tagger.base, t)
		if (collection !== undefined) {
			tags.add(`${tagger.base}:p:${collection}`)
		}
	}

	let list = dedupeTags(tags)
	if (list.length > maxTags) {
		// Still too many (huge where clauses / joins): keep the coarse tags that guarantee correctness.
		const coarse = coarseTags(list)
		walker.notes.push(
			`read produced ${list.length} tags; collapsed to ${coarse.length} collection tags`,
		)
		list = coarse
	}

	return { collapsed, documents: walker.documents, notes: walker.notes, tags: list }
}

/**
 * @description The signed-in tags (`read.users`) of a read by a signed-in user: one for every collection its
 * tags touch (each touched collection carries its scope or collection tag) and for the global it
 * read. Every write expires them, because the user may see state the public snapshots do not diff.
 */
export function signedInTags(
	tagger: Tagger,
	collections: Iterable<string>,
	op: ReadOperation,
	tags: Iterable<string>,
): string[] {
	const present = new Set(tags)
	const out: string[] = []
	for (const c of collections) {
		if (present.has(tagger.scope(c)) || present.has(tagger.collection(c))) {
			out.push(tagger.signedIn('collection', c))
		}
	}
	if (op.kind === 'findGlobal') {
		out.push(tagger.signedIn('global', op.slug))
	}
	return out
}
