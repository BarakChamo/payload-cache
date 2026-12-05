import { childFields, unnamedChildren } from './fields.js'
import { arrayOf, isNonEmptyString, isPlainObject, isRecord } from './guards.js'
import { stableStringify } from './hash.js'
import type { AnyField, EntityInfo, SchemaIndex } from './schema.js'
import { blocksOf } from './schema.js'

/**
 * @description Normalize a stored or queried value to the string that value tags are built from.
 * Equal values in different representations (number vs numeric string id, populated vs
 * unpopulated relationship, Date vs ISO string) normalize to the same string.
 */
export function normalizeValue(value: unknown): string {
	if (value === null) {
		return 'null'
	}
	if (value instanceof Date) {
		return value.toISOString()
	}
	switch (typeof value) {
		case 'undefined': {
			return 'null'
		}
		case 'string': {
			return value
		}
		case 'number':
		case 'bigint':
		case 'boolean': {
			return String(value)
		}
		case 'object': {
			if ('relationTo' in value && 'value' in value && typeof value.relationTo === 'string') {
				return `${value.relationTo}:${normalizeValue(value.value)}`
			}
			if ('id' in value && (typeof value.id === 'string' || typeof value.id === 'number')) {
				return String(value.id)
			}
			return stableStringify(value)
		}
		case 'symbol':
		case 'function': {
			return value.toString()
		}
		default: {
			// Unreachable: every `typeof` result is handled above.
			return 'null'
		}
	}
}

/** @description True when `value` looks like `{ [locale]: … }` for the configured locales. */
export function isLocaleMap(value: unknown, index: SchemaIndex): value is Record<string, unknown> {
	const locales = index.locales
	if (!locales || !isPlainObject(value)) {
		return false
	}
	const keys = Object.keys(value)
	if (keys.length === 0) {
		return true
	}
	return keys.every((k) => locales.codes.includes(k))
}

export interface Leaf {
	path: string
	/** @description Locale the leaf belongs to, or null when the stored value is not localized. */
	locale: null | string
	/** @description Normalized values for equality matching (only for indexable paths). */
	values: Set<string>
	/** @description Digest of the raw value(s), used to detect any change. */
	digest: string[]
	indexable: boolean
	localized: boolean
}

export type Leaves = Map<string, Leaf>

const leafKey = (path: string, locale: null | string) => `${path}\u0000${locale ?? ''}`

/**
 * @description Where a value sits: its path (or the prefix of the fields under it) and the locale
 * it belongs to.
 */
interface Scope {
	path: string
	locale: null | string
	inLocalized: boolean
}

/** @description Join fields and virtual fields store nothing; `ui` fields never carry data. */
function isStored(field: AnyField): boolean {
	const virtual = Boolean(field.virtual)
	return field.type !== 'ui' && field.type !== 'join' && !virtual
}

/** @description Walks a document's stored values into leaves. */
class Flattener {
	public readonly leaves: Leaves = new Map()
	private readonly entity: EntityInfo
	private readonly index: SchemaIndex

	public constructor(entity: EntityInfo, index: SchemaIndex) {
		this.entity = entity
		this.index = index
	}

	public walk(fields: AnyField[], obj: Record<string, unknown> | undefined, at: Scope): void {
		for (const field of fields) {
			if (isStored(field)) {
				this.walkField(field, obj, at)
			}
		}
	}

	private walkField(field: AnyField, obj: Record<string, unknown> | undefined, at: Scope): void {
		if (isNonEmptyString(field.name)) {
			this.walkNamed(field, field.name, obj, at)
		} else {
			for (const list of unnamedChildren(field)) {
				this.walk(list, obj, at)
			}
		}
	}

	private add(path: string, locale: null | string, raw: unknown): void {
		const info = this.entity.paths.get(path)
		const indexable = info?.indexable ?? false
		const localized = locale !== null
		const key = leafKey(path, locale)
		let leaf = this.leaves.get(key)
		if (!leaf) {
			leaf = { digest: [], indexable, locale, localized, path, values: new Set() }
			this.leaves.set(key, leaf)
		}
		leaf.digest.push(stableStringify(raw))
		if (!indexable) {
			return
		}
		if (Array.isArray(raw)) {
			if (raw.length === 0) {
				leaf.values.add('null')
			}
			for (const item of raw) {
				leaf.values.add(normalizeValue(item))
			}
		} else {
			leaf.values.add(normalizeValue(raw))
		}
	}

	private walkNamed(
		field: AnyField,
		name: string,
		obj: Record<string, unknown> | undefined,
		at: Scope,
	): void {
		const path = at.path === '' ? name : `${at.path}.${name}`
		const raw = obj?.[name]
		const fieldLocalized = Boolean(field.localized)
		const locales = this.index.locales
		if (fieldLocalized && !at.inLocalized && locales && isLocaleMap(raw, this.index)) {
			for (const code of locales.codes) {
				this.walkValue(field, raw[code], { inLocalized: true, locale: code, path })
			}
		} else {
			this.walkValue(field, raw, {
				inLocalized: at.inLocalized || fieldLocalized,
				locale: at.locale,
				path,
			})
		}
	}

	private walkValue(field: AnyField, raw: unknown, at: Scope): void {
		const children = childFields(field)
		switch (field.type) {
			case 'group':
			case 'tab': {
				this.walk(children, isPlainObject(raw) ? raw : undefined, at)
				return
			}
			case 'array': {
				const rows = arrayOf(raw)
				// Record the row count so adding/removing rows is detected even without child changes.
				this.add(at.path, at.locale, rows.length)
				for (const row of rows) {
					this.walk(children, isPlainObject(row) ? row : undefined, at)
				}
				if (rows.length === 0) {
					this.walk(children, undefined, at)
				}
				return
			}
			case 'blocks': {
				this.walkBlocks(field, raw, at)
				return
			}
			default: {
				this.add(at.path, at.locale, raw ?? null)
			}
		}
	}

	private walkBlocks(field: AnyField, raw: unknown, at: Scope): void {
		const rows = arrayOf(raw)
		this.add(at.path, at.locale, rows.length)
		const types: string[] = []
		for (const row of rows.filter((r) => isPlainObject(r))) {
			const blockType = row.blockType
			types.push(String(blockType))
			const block =
				blocksOf(field, this.index).find((b) => b.slug === blockType) ??
				(typeof blockType === 'string' ? this.index.blocks.get(blockType) : undefined)
			if (block) {
				this.walk(childFields(block), row, at)
			} else {
				this.add(`${at.path}.~unknown`, at.locale, row)
			}
		}
		this.add(`${at.path}.blockType`, at.locale, types)
	}
}

/**
 * @description Flatten a depth-0, `locale: 'all'` document into one leaf per (queryable path, locale),
 * mirroring the paths `where` clauses use (array and block indices removed).
 */
export function flattenDocument(entity: EntityInfo, doc: object, index: SchemaIndex): Leaves {
	const flattener = new Flattener(entity, index)
	flattener.walk(entity.fields, isRecord(doc) ? doc : undefined, {
		inLocalized: false,
		locale: null,
		path: '',
	})
	return flattener.leaves
}

export function leafDigest(leaf: Leaf | undefined): string {
	return leaf ? leaf.digest.join('\u0001') : ''
}
