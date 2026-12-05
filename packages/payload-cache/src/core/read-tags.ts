import type { AnyField, EntityInfo, SchemaIndex } from './schema.js'
import { blocksOf, resolvePath } from './schema.js'
import type { Tagger } from './tags.js'
import { MAX_TAGS_PER_ENTRY, MAX_TAGS_PER_READ } from './tags.js'
import { isLocaleMap, isPlainObject, normalizeValue } from './values.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Where = Record<string, any>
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
}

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

function scopedLocale(
	ctx: ReadTagContext,
	entity: EntityInfo | undefined,
	localized: boolean,
): null | string {
	if (!ctx.localeTags || !ctx.index.locales || !entity?.localized || !localized) {
		return null
	}
	const locale = ctx.locale
	if (!locale || locale === 'all' || locale === '*') {
		return null
	}
	return ctx.index.locales.codes.includes(locale) ? locale : null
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
	const equality: { path: string; values: unknown[] }[] = []
	const general: string[] = []
	let equalityOnly = true

	const collectPaths = (w: unknown) => {
		if (!isPlainObject(w)) {
			return
		}
		for (const [key, val] of Object.entries(w)) {
			if ((key === 'and' || key === 'or') && Array.isArray(val)) {
				val.forEach(collectPaths)
			} else {
				general.push(key)
			}
		}
	}

	const visit = (w: unknown) => {
		if (!isPlainObject(w)) {
			return
		}
		for (const [key, val] of Object.entries(w)) {
			if (key === 'and' && Array.isArray(val)) {
				val.forEach(visit)
				continue
			}
			if (key === 'or' && Array.isArray(val)) {
				if (val.length === 1) {
					visit(val[0])
				} else {
					equalityOnly = false
					val.forEach(collectPaths)
				}
				continue
			}
			if (!isPlainObject(val)) {
				equalityOnly = false
				general.push(key)
				continue
			}
			for (const [op, operand] of Object.entries(val)) {
				const chain = resolvePath(index, collection, key)
				const head = chain[0]
				const simple = chain.length === 1 && head?.info?.indexable && head.path === key
				if (simple && op === 'equals' && operand !== undefined) {
					equality.push({ path: key, values: [operand] })
				} else if (simple && op === 'in' && Array.isArray(operand)) {
					equality.push({ path: key, values: operand })
				} else {
					equalityOnly = false
				}
				general.push(key)
			}
		}
	}

	visit(where)
	if (equality.length === 0) {
		equalityOnly = false
	}

	const valueCount = equality.reduce((n, c) => n + Math.max(c.values.length, 1), 0)
	if (equalityOnly && valueCount <= (ctx.maxValueTags ?? 32)) {
		for (const { path, values } of equality) {
			const info = entity?.paths.get(path)
			const locale = scopedLocale(ctx, entity, Boolean(info?.localized))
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
		for (const path of general) {
			addPathTags(ctx, collection, path, out)
		}
	}

	if (options.trash) {
		out.add(tagger.membership(collection))
	}

	const sorts =
		sort === undefined
			? entity?.defaultSort
				? [entity.defaultSort]
				: []
			: Array.isArray(sort)
				? sort
				: String(sort).split(',')
	for (const s of sorts) {
		const path = s.trim().replace(/^[-+]/, '')
		if (path) {
			addPathTags(ctx, collection, path, out)
		}
	}

	return [...out]
}

function addPathTags(ctx: ReadTagContext, collection: string, path: string, out: Set<string>) {
	const chain = resolvePath(ctx.index, collection, path)
	chain.forEach((link, i) => {
		const entity = ctx.index.collections.get(link.collection)
		const locale = scopedLocale(ctx, entity, Boolean(link.info?.localized))
		out.add(ctx.tagger.field(link.collection, link.path, locale))
		// Traversing into a related collection: the related documents' visibility matters too.
		if (i > 0) {
			out.add(ctx.tagger.membership(link.collection))
		}
	})
}

/** @description Walks a read result and records every document it contains, at any depth. */
class ResultWalker {
	readonly documents = new Map<string, Set<string>>()
	/** @description Documents referenced only by ID (unpopulated). */
	readonly references = new Map<string, Set<string>>()
	readonly extraTags = new Set<string>()
	readonly notes: string[] = []
	private readonly seen = new WeakSet<object>()

	constructor(private readonly ctx: ReadTagContext) {}

	record(collection: string, doc: unknown): void {
		if (!isPlainObject(doc)) {
			return
		}
		const id = doc.id
		if (typeof id !== 'string' && typeof id !== 'number') {
			return
		}
		let set = this.documents.get(collection)
		if (!set) {
			this.documents.set(collection, (set = new Set()))
		}
		set.add(String(id))
		if (this.seen.has(doc)) {
			return
		}
		this.seen.add(doc)
		const entity = this.ctx.index.collections.get(collection)
		if (!entity) {
			return
		}
		this.applyDependsOn(entity, doc)
		this.walkFields(entity.fields, doc, entity, doc.id)
	}

	/**
	 * @description A relationship value that was not populated: the result depends on the target
	 * existing.
	 */
	reference(collection: string, id: unknown): void {
		if (typeof id !== 'string' && typeof id !== 'number') {
			return
		}
		if (!this.ctx.index.collections.has(collection)) {
			return
		}
		let set = this.references.get(collection)
		if (!set) {
			this.references.set(collection, (set = new Set()))
		}
		set.add(String(id))
	}

	walkGlobal(entity: EntityInfo, doc: unknown): void {
		if (!isPlainObject(doc)) {
			return
		}
		this.applyDependsOn(entity, doc)
		this.walkFields(entity.fields, doc, entity, undefined)
	}

	private applyDependsOn(entity: EntityInfo, doc: Record<string, any>) {
		for (const dep of entity.dependsOn) {
			if (typeof dep === 'string') {
				if (this.ctx.index.collections.has(dep)) {
					this.extraTags.add(this.ctx.tagger.collection(dep))
				} else if (this.ctx.index.globals.has(dep)) {
					this.extraTags.add(this.ctx.tagger.global(dep))
				} else {
					this.extraTags.add(this.ctx.tagger.custom(dep))
				}
			} else {
				try {
					for (const t of dep(doc)) {
						this.extraTags.add(t)
					}
				} catch (error) {
					this.notes.push(`dependsOn function threw for ${entity.slug}: ${String(error)}`)
				}
			}
		}
	}

	walkFields(
		fields: AnyField[],
		obj: Record<string, any>,
		owner: EntityInfo,
		ownerId: unknown,
	): void {
		for (const field of fields) {
			if (field.type === 'ui') {
				continue
			}
			if (!field.name) {
				if (field.type === 'tabs') {
					for (const tab of field.tabs ?? []) {
						if (tab.name) {
							this.walkFields([{ ...tab, type: 'group' }], obj, owner, ownerId)
						} else {
							this.walkFields(tab.fields ?? [], obj, owner, ownerId)
						}
					}
				} else {
					this.walkFields(field.flattenedFields ?? field.fields ?? [], obj, owner, ownerId)
				}
				continue
			}
			const value = obj[field.name]
			if (value === undefined || value === null) {
				continue
			}
			if (field.localized && isLocaleMap(value, this.ctx.index)) {
				for (const v of Object.values(value)) {
					this.walkValue(field, v, owner, ownerId)
				}
			} else {
				this.walkValue(field, value, owner, ownerId)
			}
		}
	}

	private walkValue(field: AnyField, value: unknown, owner: EntityInfo, ownerId: unknown): void {
		if (value === undefined || value === null) {
			return
		}
		const children: AnyField[] = field.flattenedFields ?? field.fields ?? []
		switch (field.type) {
			case 'relationship':
			case 'upload': {
				const items = Array.isArray(value) ? value : [value]
				for (const item of items) {
					if (Array.isArray(field.relationTo)) {
						if (isPlainObject(item) && typeof item.relationTo === 'string') {
							if (isPlainObject(item.value)) {
								this.record(item.relationTo, item.value)
							} else {
								this.reference(item.relationTo, item.value)
							}
						}
					} else if (typeof field.relationTo === 'string') {
						if (isPlainObject(item)) {
							this.record(field.relationTo, item)
						} else {
							this.reference(field.relationTo, item)
						}
					}
				}
				return
			}
			case 'join': {
				this.walkJoin(field, value, ownerId)
				return
			}
			case 'group':
			case 'tab': {
				if (isPlainObject(value)) this.walkFields(children, value, owner, ownerId)
				return
			}
			case 'array': {
				if (Array.isArray(value))
					for (const row of value)
						if (isPlainObject(row)) this.walkFields(children, row, owner, ownerId)
				return
			}
			case 'blocks': {
				if (Array.isArray(value)) {
					for (const row of value) {
						if (!isPlainObject(row)) continue
						const block =
							blocksOf(field, this.ctx.index).find((b) => b.slug === row.blockType) ??
							this.ctx.index.blocks.get(row.blockType)
						if (block)
							this.walkFields(block.flattenedFields ?? block.fields ?? [], row, owner, ownerId)
						else this.walkUnknown(row)
					}
				}
				return
			}
			case 'richText': {
				this.walkLexical(value, owner, ownerId)
				return
			}
			default: {
				return
			}
		}
	}

	private walkJoin(field: AnyField, value: unknown, ownerId: unknown): void {
		const { tagger, index } = this.ctx
		const joined: string[] = Array.isArray(field.collection) ? field.collection : [field.collection]
		const on: string = field.on
		for (const jc of joined) {
			const entity = index.collections.get(jc)
			const info = entity?.paths.get(on)
			if (ownerId !== undefined && ownerId !== null && info?.indexable) {
				// Membership of a join == equality query `on = ownerId` on the joined collection.
				const locale = scopedLocale(this.ctx, entity, Boolean(info.localized))
				this.extraTags.add(tagger.value(jc, on, normalizeValue(ownerId), locale))
			} else {
				this.extraTags.add(tagger.membership(jc))
				this.extraTags.add(tagger.field(jc, on))
			}
			if (field.where) {
				for (const t of queryTags(this.ctx, jc, field.where, undefined)) {
					this.extraTags.add(t)
				}
			}
			const sort = field.defaultSort
			if (typeof sort === 'string') {
				addPathTags(this.ctx, jc, sort.replace(/^[-+]/, ''), this.extraTags)
			}
		}
		const docs =
			isPlainObject(value) && Array.isArray(value.docs)
				? value.docs
				: Array.isArray(value)
					? value
					: []
		for (const item of docs) {
			if (isPlainObject(item) && typeof item.relationTo === 'string' && 'value' in item) {
				if (isPlainObject(item.value)) {
					this.record(item.relationTo, item.value)
				} else {
					this.reference(item.relationTo, item.value)
				}
			} else if (isPlainObject(item) && joined.length === 1) {
				this.record(joined[0]!, item)
			} else if (joined.length === 1) {
				this.reference(joined[0]!, item)
			}
		}
	}

	/**
	 * @description Lexical (and unknown) JSON: relationship, upload and internal-link nodes all store
	 * `{ relationTo, value }`; block nodes store their fields under `fields` with a `blockType`.
	 */
	private walkLexical(node: unknown, owner: EntityInfo, ownerId: unknown, depth = 0): void {
		if (depth > 200) {
			return
		}
		if (Array.isArray(node)) {
			for (const child of node) {
				this.walkLexical(child, owner, ownerId, depth + 1)
			}
			return
		}
		if (!isPlainObject(node)) {
			return
		}
		if (typeof node.relationTo === 'string' && this.ctx.index.collections.has(node.relationTo)) {
			if (isPlainObject(node.value)) {
				this.record(node.relationTo, node.value)
			} else {
				this.reference(node.relationTo, node.value)
			}
		}
		if ((node.type === 'block' || node.type === 'inlineBlock') && isPlainObject(node.fields)) {
			const block = this.ctx.index.blocks.get(String(node.fields.blockType))
			if (block) {
				this.walkFields(block.flattenedFields ?? block.fields ?? [], node.fields, owner, ownerId)
			} else {
				this.notes.push(
					`unknown lexical block "${String(node.fields.blockType)}" walked heuristically`,
				)
				this.walkUnknown(node.fields)
			}
			return
		}
		for (const [key, child] of Object.entries(node)) {
			if (key === 'value' && typeof node.relationTo === 'string') {
				continue
			}
			if (typeof child === 'object' && child !== null) {
				this.walkLexical(child, owner, ownerId, depth + 1)
			}
		}
	}

	/**
	 * @description Data without a known schema: only the unambiguous `{ relationTo, value: { id } }`
	 * shape is used.
	 */
	private walkUnknown(node: unknown, depth = 0): void {
		if (depth > 100) {
			return
		}
		if (Array.isArray(node)) {
			for (const child of node) {
				this.walkUnknown(child, depth + 1)
			}
			return
		}
		if (!isPlainObject(node)) {
			return
		}
		if (typeof node.relationTo === 'string' && this.ctx.index.collections.has(node.relationTo)) {
			if (isPlainObject(node.value)) {
				this.record(node.relationTo, node.value)
			} else {
				this.reference(node.relationTo, node.value)
			}
			return
		}
		for (const child of Object.values(node)) {
			if (typeof child === 'object' && child !== null) {
				this.walkUnknown(child, depth + 1)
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
	const { index, tagger } = ctx
	const tags = new Set<string>([tagger.all()])
	const walker = new ResultWalker(ctx)

	switch (op.kind) {
		case 'find':
		case 'count': {
			for (const t of queryTags(ctx, op.collection, op.where, op.kind === 'find' ? op.sort : [], {
				trash: op.trash,
			})) {
				tags.add(t)
			}
			if (op.kind === 'find') {
				const docs =
					isPlainObject(result) && Array.isArray(result.docs)
						? result.docs
						: Array.isArray(result)
							? result
							: []
				for (const doc of docs) {
					walker.record(op.collection, doc)
				}
			}
			break
		}
		case 'findByID': {
			const entity = index.collections.get(op.collection)
			tags.add(tagger.doc(op.collection, op.id, scopedLocale(ctx, entity, true)))
			if (result) {
				walker.record(op.collection, result)
			}
			break
		}
		case 'findGlobal': {
			const entity = index.globals.get(op.slug)
			tags.add(tagger.global(op.slug, scopedLocale(ctx, entity, true)))
			if (entity && result) {
				walker.walkGlobal(entity, result)
			}
			break
		}
	}

	// Document tags, within budget.
	const maxTags = Math.min(ctx.maxTags ?? MAX_TAGS_PER_READ, MAX_TAGS_PER_ENTRY)
	const budget = Math.max(0, Math.min(ctx.tagBudget ?? 32, maxTags - 16))
	const groups = [...walker.documents.entries()].sort((a, b) => b[1].size - a[1].size)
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
			tags.add(tagger.collection(collection))
			continue
		}
		const locale = scopedLocale(ctx, index.collections.get(collection), true)
		for (const id of ids) {
			tags.add(tagger.doc(collection, id, locale))
		}
	}
	// Bare references, within the remaining budget; collapse per collection beyond it.
	const remaining = Math.max(0, budget - Math.min(count, budget))
	const refGroups = [...walker.references.entries()]
		.map(([c, ids]) => [c, [...ids].filter((id) => !walker.documents.get(c)?.has(id))] as const)
		.filter(([, ids]) => ids.length > 0)
		.sort((a, b) => b[1].length - a[1].length)
	let refCount = refGroups.reduce((n, [, ids]) => n + ids.length, 0)
	for (const [collection, ids] of refGroups) {
		if (refCount > remaining) {
			tags.add(tagger.existence(collection))
			refCount -= ids.length
			continue
		}
		for (const id of ids) {
			tags.add(tagger.existence(collection, id))
		}
	}
	for (const t of walker.extraTags) {
		tags.add(t)
	}
	for (const c of new Set([
		...walker.documents.keys(),
		...(op.kind === 'findGlobal' ? [] : [op.collection]),
	])) {
		tags.add(tagger.scope(c))
	}

	let list = [...tags]
	if (list.length > maxTags) {
		// Still too many (huge where clauses / joins): keep the coarse tags that guarantee correctness.
		const coarse = new Set<string>([tagger.all()])
		for (const c of new Set([
			...walker.documents.keys(),
			...(op.kind === 'findGlobal' ? [] : [op.collection]),
		])) {
			coarse.add(tagger.collection(c))
			coarse.add(tagger.scope(c))
		}
		if (op.kind === 'findGlobal') {
			coarse.add(tagger.global(op.slug))
		}
		walker.notes.push(
			`read produced ${list.length} tags; collapsed to ${coarse.size} collection tags`,
		)
		list = [...coarse]
	}

	return { collapsed, documents: walker.documents, notes: walker.notes, tags: list }
}

/**
 * @description Tags known before a read runs, for backends that need tags up front (`unstable_cache`).
 * Coarser than `computeReadTags`: every collection reachable at the requested depth gets a
 * collection tag, since the documents it will contain are not known yet.
 */
export function preReadTags(ctx: ReadTagContext, op: ReadOperation, depth: number): string[] {
	const { index, tagger } = ctx
	const tags = new Set<string>([tagger.all()])
	let roots: string[] = []
	switch (op.kind) {
		case 'find':
		case 'count': {
			for (const t of queryTags(ctx, op.collection, op.where, op.kind === 'find' ? op.sort : [], {
				trash: op.trash,
			}))
				tags.add(t)
			if (op.kind === 'find') tags.add(tagger.collection(op.collection))
			tags.add(tagger.scope(op.collection))
			roots = [op.collection]
			break
		}
		case 'findByID': {
			tags.add(
				tagger.doc(
					op.collection,
					op.id,
					scopedLocale(ctx, index.collections.get(op.collection), true),
				),
			)
			tags.add(tagger.scope(op.collection))
			roots = [op.collection]
			break
		}
		case 'findGlobal': {
			tags.add(tagger.global(op.slug, scopedLocale(ctx, index.globals.get(op.slug), true)))
			break
		}
	}
	const start: EntityInfo[] =
		op.kind === 'findGlobal'
			? [index.globals.get(op.slug)].filter((e): e is EntityInfo => Boolean(e))
			: roots.map((r) => index.collections.get(r)).filter((e): e is EntityInfo => Boolean(e))

	let frontier = start
	const visited = new Set<string>(roots)
	for (let level = 0; level < depth && frontier.length > 0; level++) {
		const next: EntityInfo[] = []
		for (const entity of frontier) {
			for (const dep of entity.dependsOn) {
				if (typeof dep === 'string') {
					if (index.collections.has(dep)) {
						tags.add(tagger.collection(dep))
					} else if (index.globals.has(dep)) {
						tags.add(tagger.global(dep))
					} else {
						tags.add(tagger.custom(dep))
					}
				}
			}
			for (const info of entity.paths.values()) {
				const targets: string[] = []
				if ((info.kind === 'relationship' || info.kind === 'upload') && info.relationTo) {
					targets.push(...(Array.isArray(info.relationTo) ? info.relationTo : [info.relationTo]))
				} else if (info.kind === 'richText') {
					// Lexical can link/embed any collection; be conservative.
					targets.push(...index.collections.keys())
				} else if (info.kind === 'join') {
					targets.push(...joinTargets(entity, info.path))
				}
				for (const t of targets) {
					if (!index.collections.has(t)) {
						continue
					}
					tags.add(tagger.collection(t))
					tags.add(tagger.scope(t))
					if (!visited.has(t)) {
						visited.add(t)
						next.push(index.collections.get(t)!)
					}
				}
			}
		}
		frontier = next
	}
	// Join fields return the joined documents' IDs even where population stops (depth 0, or the
	// Last level), so the entities on the unexpanded frontier depend on their joins' membership.
	for (const entity of frontier) {
		for (const info of entity.paths.values()) {
			if (info.kind !== 'join') {
				continue
			}
			for (const t of joinTargets(entity, info.path)) {
				if (index.collections.has(t)) {
					tags.add(tagger.collection(t))
				}
			}
		}
	}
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
	// Too many: drop the query refinements (value, field, membership tags) in favour of
	// Collection tags, which every visible change to that collection invalidates.
	const coarse = new Set<string>([tagger.all()])
	if (op.kind !== 'findGlobal') {
		coarse.add(tagger.collection(op.collection))
	}
	for (const t of tags) {
		if (
			t.startsWith(`${tagger.base}:d:`) ||
			t.startsWith(`${tagger.base}:g:`) ||
			t.startsWith(`${tagger.base}:x:`) ||
			t.startsWith(`${tagger.base}:h:`)
		)
			coarse.add(t)
	}
	for (const slug of new Set([...covered, ...(op.kind === 'findGlobal' ? [] : [op.collection])])) {
		coarse.add(tagger.collection(slug))
		coarse.add(tagger.scope(slug))
		coarse.add(tagger.existence(slug))
	}
	return [...coarse]
}

function joinTargets(entity: EntityInfo, path: string): string[] {
	const c = findField(entity.fields, path)?.collection
	return Array.isArray(c) ? c : c ? [c] : []
}

function findField(fields: AnyField[], path: string): AnyField | undefined {
	const [head, ...rest] = path.split('.')
	for (const f of fields) {
		if (!f.name) {
			const inner = findField(f.flattenedFields ?? f.fields ?? [], path)
			if (inner) {
				return inner
			}
			continue
		}
		if (f.name === head) {
			return rest.length ? findField(f.flattenedFields ?? f.fields ?? [], rest.join('.')) : f
		}
	}
	return undefined
}

/**
 * @description Reduce a response's tags to the coarse set that still guarantees correctness, as reads do
 * above their tag cap: `all`, the collection and scope tags of every collection the tags
 * reference, and global and custom tags. Any write to one of those collections then purges the
 * response, instead of only writes to the documents it showed.
 */
export function coarseTags(
	tagger: Tagger,
	collections: Iterable<string>,
	tags: ReadonlySet<string>,
): string[] {
	const out = new Set<string>([tagger.all()])
	for (const c of collections) {
		if (tags.has(tagger.scope(c)) || tags.has(tagger.collection(c))) {
			out.add(tagger.collection(c))
			out.add(tagger.scope(c))
		}
	}
	for (const t of tags) {
		if (t.startsWith(`${tagger.base}:g:`) || t.startsWith(`${tagger.base}:x:`)) {
			out.add(t)
		}
	}
	return [...out]
}
