/** @description Tags known before a read runs, from the schema alone. */
import { childFields } from './fields.js'
import { isNonEmptyString } from './guards.js'
import type { ReadOperation, ReadTagContext } from './query-tags.js'
import { dependencyTag, queryTags, scopedLocale } from './query-tags.js'
import type { AnyField, EntityInfo, PathInfo, SchemaIndex } from './schema.js'
import { MAX_TAGS_PER_READ } from './tags.js'

function findField(fields: AnyField[], path: string): AnyField | undefined {
	const [head, ...rest] = path.split('.')
	for (const f of fields) {
		if (!isNonEmptyString(f.name)) {
			const inner = findField(childFields(f), path)
			if (inner) {
				return inner
			}
		} else if (f.name === head) {
			return rest.length > 0 ? findField(childFields(f), rest.join('.')) : f
		}
	}
	return undefined
}

function joinTargets(entity: EntityInfo, path: string): string[] {
	const c = findField(entity.fields, path)?.collection
	if (Array.isArray(c)) {
		return c.filter((s): s is string => typeof s === 'string')
	}
	return isNonEmptyString(c) ? [c] : []
}

/** @description Collections whose documents a path's value can contain. */
function pathTargets(index: SchemaIndex, entity: EntityInfo, info: PathInfo): string[] {
	const relational = info.kind === 'relationship' || info.kind === 'upload'
	if (relational && info.relationTo !== undefined && info.relationTo !== '') {
		return Array.isArray(info.relationTo) ? info.relationTo : [info.relationTo]
	}
	if (info.kind === 'richText') {
		// Lexical can link/embed any collection; be conservative.
		return [...index.collections.keys()]
	}
	if (info.kind === 'join') {
		return joinTargets(entity, info.path)
	}
	return []
}

/** @description The tags of the operation itself; returns the collections it reads. */
function operationTags(ctx: ReadTagContext, op: ReadOperation, tags: Set<string>): string[] {
	const { index, tagger } = ctx
	if (op.kind === 'findGlobal') {
		const locale = scopedLocale(ctx, index.globals.get(op.slug), true)
		tags.add(tagger.global(op.slug, locale))
		return []
	}
	if (op.kind === 'findByID') {
		const locale = scopedLocale(ctx, index.collections.get(op.collection), true)
		tags.add(tagger.doc(op.collection, op.id, locale))
		tags.add(tagger.scope(op.collection))
		return [op.collection]
	}
	const sort = op.kind === 'find' ? op.sort : []
	for (const t of queryTags(ctx, op.collection, op.where, sort, { trash: op.trash })) {
		tags.add(t)
	}
	if (op.kind === 'find') {
		tags.add(tagger.collection(op.collection))
	}
	tags.add(tagger.scope(op.collection))
	return [op.collection]
}

/** @description One level deeper: tag every collection the frontier can embed, and return them. */
function expand(
	ctx: ReadTagContext,
	frontier: EntityInfo[],
	visited: Set<string>,
	tags: Set<string>,
): EntityInfo[] {
	const { index, tagger } = ctx
	const next: EntityInfo[] = []
	for (const entity of frontier) {
		for (const dep of entity.dependsOn) {
			if (typeof dep === 'string') {
				tags.add(dependencyTag(ctx, dep))
			}
		}
		const targets = [...entity.paths.values()].flatMap((info) => pathTargets(index, entity, info))
		for (const t of targets) {
			const target = index.collections.get(t)
			if (target) {
				tags.add(tagger.collection(t))
				tags.add(tagger.scope(t))
				if (!visited.has(t)) {
					visited.add(t)
					next.push(target)
				}
			}
		}
	}
	return next
}

/**
 * @description Join fields return the joined documents' IDs even where population stops (depth 0,
 * or the last level), so the entities on the unexpanded frontier depend on their joins' membership.
 */
function frontierJoinTags(ctx: ReadTagContext, frontier: EntityInfo[], tags: Set<string>): void {
	for (const entity of frontier) {
		const joins = [...entity.paths.values()].filter((info) => info.kind === 'join')
		for (const t of joins.flatMap((info) => joinTargets(entity, info.path))) {
			if (ctx.index.collections.has(t)) {
				tags.add(ctx.tagger.collection(t))
			}
		}
	}
}

/** @description Tags kept when a pre-read collapses: identity, custom and hashed tags. */
const KEPT_KINDS = ['d', 'g', 'x', 'h']

/**
 * @description Too many tags: drop the query refinements (value, field, membership tags) in favour
 * of collection tags, which every visible change to that collection invalidates.
 */
function coarsePreReadTags(
	ctx: ReadTagContext,
	op: ReadOperation,
	tags: Set<string>,
	covered: string[],
): string[] {
	const { tagger } = ctx
	const own = op.kind === 'findGlobal' ? [] : [op.collection]
	const coarse = new Set<string>([tagger.all()])
	for (const slug of own) {
		coarse.add(tagger.collection(slug))
	}
	for (const t of tags) {
		if (KEPT_KINDS.some((k) => t.startsWith(`${tagger.base}:${k}:`))) {
			coarse.add(t)
		}
	}
	for (const slug of new Set([...covered, ...own])) {
		coarse.add(tagger.collection(slug))
		coarse.add(tagger.scope(slug))
		coarse.add(tagger.existence(slug))
	}
	return [...coarse]
}

/**
 * @description Tags known before a read runs, for backends that need tags up front (`unstable_cache`).
 * Coarser than `computeReadTags`: every collection reachable at the requested depth gets a
 * collection tag, since the documents it will contain are not known yet.
 */
export function preReadTags(ctx: ReadTagContext, op: ReadOperation, depth: number): string[] {
	const { index, tagger } = ctx
	const tags = new Set<string>([tagger.all()])
	const roots = operationTags(ctx, op, tags)
	const start =
		op.kind === 'findGlobal'
			? [index.globals.get(op.slug)]
			: roots.map((r) => index.collections.get(r))

	let frontier = start.filter((e): e is EntityInfo => e !== undefined)
	const visited = new Set<string>(roots)
	for (let level = 0; level < depth && frontier.length > 0; level += 1) {
		frontier = expand(ctx, frontier, visited, tags)
	}
	frontierJoinTags(ctx, frontier, tags)
	// Relationships can still point at a document that is gone from public view (trashed); its
	// Permanent deletion only sends existence tags, so every collection the read covers needs one.
	const covered = [...index.collections.keys()].filter(
		(c) => tags.has(tagger.collection(c)) || tags.has(tagger.scope(c)),
	)
	for (const slug of covered) {
		tags.add(tagger.existence(slug))
	}
	if (tags.size <= MAX_TAGS_PER_READ) {
		return [...tags]
	}
	return coarsePreReadTags(ctx, op, tags, covered)
}
