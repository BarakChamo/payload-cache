/** @description Finds every document a read result contains, at any depth. */
import { childFields, unnamedChildren } from './fields.js'
import { addTo, arrayOf, docsOf, isNonEmptyString, isPlainObject } from './guards.js'
import { joinedCollections, joinTags } from './join-tags.js'
import type { ReadTagContext } from './query-tags.js'
import { dependencyTag } from './query-tags.js'
import type { AnyField, EntityInfo } from './schema.js'
import { blocksOf } from './schema.js'
import { isLocaleMap } from './values.js'

/** @description Walks a read result and records every document it contains, at any depth. */
export class ResultWalker {
	public readonly documents = new Map<string, Set<string>>()
	public readonly references = new Map<string, Set<string>>()
	public readonly extraTags = new Set<string>()
	/** @description Unpopulated ids are `references`; `joins` holds per-owner join value tags. */
	public readonly joins = new Map<string, { jc: string; on: string; values: Set<string> }>()
	public readonly notes: string[] = []
	private readonly seen = new WeakSet<object>()
	private readonly ctx: ReadTagContext

	private readonly tracked: (collection: string) => boolean

	public constructor(ctx: ReadTagContext) {
		this.ctx = ctx
		this.tracked = ctx.tracked ?? (() => true)
	}

	public record(collection: string, doc: unknown): void {
		if (!isPlainObject(doc)) {
			return
		}
		const id = doc.id
		if (typeof id !== 'string' && typeof id !== 'number') {
			return
		}
		// An untracked collection's documents get no tags, but may hold tracked ones.
		if (this.tracked(collection)) {
			addTo(this.documents, collection, String(id))
		}
		const entity = this.ctx.index.collections.get(collection)
		if (this.seen.has(doc) || !entity) {
			return
		}
		this.seen.add(doc)
		this.applyDependsOn(entity, doc)
		this.walkFields(entity.fields, doc, entity, doc.id)
	}

	/**
	 * @description A relationship value that was not populated: the result depends on the target
	 * existing.
	 */
	public reference(collection: string, id: unknown): void {
		const known = this.ctx.index.collections.has(collection) && this.tracked(collection)
		if ((typeof id !== 'string' && typeof id !== 'number') || !known) {
			return
		}
		addTo(this.references, collection, String(id))
	}

	public walkGlobal(entity: EntityInfo, doc: unknown): void {
		if (!isPlainObject(doc)) {
			return
		}
		this.applyDependsOn(entity, doc)
		this.walkFields(entity.fields, doc, entity, undefined)
	}

	public walkFields(
		fields: AnyField[],
		obj: Record<string, unknown>,
		owner: EntityInfo,
		ownerId: unknown,
	): void {
		for (const field of fields) {
			// `ui` fields carry no data.
			if (field.type !== 'ui') {
				this.walkField(field, obj, owner, ownerId)
			}
		}
	}

	private walkField(
		field: AnyField,
		obj: Record<string, unknown>,
		owner: EntityInfo,
		ownerId: unknown,
	): void {
		if (isNonEmptyString(field.name)) {
			this.walkNamed(field, obj[field.name], owner, ownerId)
		} else {
			for (const list of unnamedChildren(field)) {
				this.walkFields(list, obj, owner, ownerId)
			}
		}
	}

	private applyDependsOn(entity: EntityInfo, doc: Record<string, unknown>): void {
		for (const dep of entity.dependsOn) {
			if (typeof dep === 'string') {
				this.extraTags.add(dependencyTag(this.ctx, dep))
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

	/** @description A populated document is recorded; anything else is a bare reference. */
	private recordOrReference(collection: string, value: unknown): void {
		if (isPlainObject(value)) {
			this.record(collection, value)
		} else {
			this.reference(collection, value)
		}
	}

	private walkNamed(field: AnyField, value: unknown, owner: EntityInfo, ownerId: unknown): void {
		if (value === undefined || value === null) {
			return
		}
		const localized = Boolean(field.localized)
		if (localized && isLocaleMap(value, this.ctx.index)) {
			for (const v of Object.values(value)) {
				this.walkValue(field, v, owner, ownerId)
			}
		} else {
			this.walkValue(field, value, owner, ownerId)
		}
	}

	private walkValue(field: AnyField, value: unknown, owner: EntityInfo, ownerId: unknown): void {
		if (value === undefined || value === null) {
			return
		}
		switch (field.type) {
			case 'relationship':
			case 'upload': {
				this.walkRelationship(field, value)
				break
			}
			case 'join': {
				this.walkJoin(field, value, ownerId)
				break
			}
			case 'group':
			case 'tab': {
				if (isPlainObject(value)) {
					this.walkFields(childFields(field), value, owner, ownerId)
				}
				break
			}
			case 'array': {
				for (const row of arrayOf(value)) {
					if (isPlainObject(row)) {
						this.walkFields(childFields(field), row, owner, ownerId)
					}
				}
				break
			}
			case 'blocks': {
				this.walkBlocks(field, value, owner, ownerId)
				break
			}
			case 'richText': {
				this.walkLexical(value, owner, ownerId)
				break
			}
			default: {
				// Scalars hold no documents.
				break
			}
		}
	}

	private walkRelationship(field: AnyField, value: unknown): void {
		const items: unknown[] = Array.isArray(value) ? value : [value]
		const relationTo = field.relationTo
		for (const item of items) {
			if (Array.isArray(relationTo)) {
				if (isPlainObject(item) && typeof item.relationTo === 'string') {
					this.recordOrReference(item.relationTo, item.value)
				}
			} else if (typeof relationTo === 'string') {
				this.recordOrReference(relationTo, item)
			}
		}
	}

	private walkBlocks(field: AnyField, value: unknown, owner: EntityInfo, ownerId: unknown): void {
		for (const row of arrayOf(value)) {
			if (isPlainObject(row)) {
				const blockType = row.blockType
				const block =
					blocksOf(field, this.ctx.index).find((b) => b.slug === blockType) ??
					(typeof blockType === 'string' ? this.ctx.index.blocks.get(blockType) : undefined)
				if (block) {
					this.walkFields(childFields(block), row, owner, ownerId)
				} else {
					this.walkUnknown(row)
				}
			}
		}
	}

	private walkJoin(field: AnyField, value: unknown, ownerId: unknown): void {
		const joined = joinedCollections(field.collection)
		const on = field.on
		if (typeof on === 'string') {
			for (const jc of joined.filter((c) => this.tracked(c))) {
				const key = `${jc}|${on}`
				const group = this.joins.get(key) ?? { jc, on, values: new Set<string>() }
				this.joins.set(key, group)
				joinTags(this.ctx, { field, jc, on, ownerId }, this.extraTags, group.values)
			}
		}
		const single = joined.length === 1 ? joined[0] : undefined
		for (const item of docsOf(value)) {
			if (isPlainObject(item) && typeof item.relationTo === 'string' && 'value' in item) {
				this.recordOrReference(item.relationTo, item.value)
			} else if (single !== undefined) {
				this.recordOrReference(single, item)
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
		const relationTo = node.relationTo
		if (typeof relationTo === 'string' && this.ctx.index.collections.has(relationTo)) {
			this.recordOrReference(relationTo, node.value)
		}
		const fields = node.fields
		if ((node.type === 'block' || node.type === 'inlineBlock') && isPlainObject(fields)) {
			const block = this.ctx.index.blocks.get(String(fields.blockType))
			if (block) {
				this.walkFields(childFields(block), fields, owner, ownerId)
			} else {
				this.notes.push(`unknown lexical block "${String(fields.blockType)}" walked heuristically`)
				this.walkUnknown(fields)
			}
			return
		}
		for (const [key, child] of Object.entries(node)) {
			const isRelationValue = key === 'value' && typeof relationTo === 'string'
			if (!isRelationValue && typeof child === 'object' && child !== null) {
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
			this.recordOrReference(node.relationTo, node.value)
			return
		}
		for (const child of Object.values(node)) {
			if (typeof child === 'object' && child !== null) {
				this.walkUnknown(child, depth + 1)
			}
		}
	}
}
