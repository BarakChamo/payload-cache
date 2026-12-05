/** @description The queryable field paths of a collection or global, as `where` clauses spell them. */
import type { AnyField, BlockIndex, DependsOn } from './fields.js'
import { addDependsOn, blocksOf, childFields, unnamedChildren } from './fields.js'
import { isNonEmptyString } from './guards.js'

type FieldKind =
	| 'array'
	| 'blocks'
	| 'group'
	| 'join'
	| 'relationship'
	| 'richText'
	| 'scalar'
	| 'unstructured'
	| 'upload'

export interface PathInfo {
	/**
	 * @description Dot path as used in `where` clauses: `meta.slug`, `layout.title` (array/block
	 * indices removed).
	 */
	path: string
	type: string
	kind: FieldKind
	/**
	 * @description True when the stored value is keyed by locale (the field or an ancestor is
	 * localized).
	 */
	localized: boolean
	/** @description True when equality on this path yields a value tag (cheap, precise membership). */
	indexable: boolean
	hasMany: boolean
	relationTo?: string | string[]
	polymorphic: boolean
	virtual: boolean
}

const SCALAR_INDEXABLE = new Set(['checkbox', 'date', 'email', 'number', 'radio', 'select', 'text'])

const UNSTRUCTURED = new Set(['code', 'json', 'point', 'textarea'])

/** @description Fields that never carry stored data. */
const PRESENTATIONAL = new Set(['ui'])

const KINDS = new Map<string, FieldKind>([
	['array', 'array'],
	['blocks', 'blocks'],
	['group', 'group'],
	['join', 'join'],
	['relationship', 'relationship'],
	['richText', 'richText'],
	['tab', 'group'],
	['upload', 'upload'],
])

function kindOf(type: string): FieldKind {
	return KINDS.get(type) ?? (UNSTRUCTURED.has(type) ? 'unstructured' : 'scalar')
}

function relationToOf(value: unknown): string | string[] | undefined {
	if (typeof value === 'string') {
		return value
	}
	if (Array.isArray(value)) {
		return value.filter((s): s is string => typeof s === 'string')
	}
	return undefined
}

interface IndexContext {
	index: { blocks: BlockIndex }
	into: Map<string, PathInfo>
	dependsOn: DependsOn[]
}

/** @description Fields nested under a path, with the path and localization they inherit. */
interface Nested {
	fields: AnyField[]
	prefix: string
	localized: boolean
}

/** @description Record a named field's path and return the field lists nested under it. */
function indexNamed(
	ctx: IndexContext,
	field: AnyField,
	path: string,
	parentLocalized: boolean,
): Nested[] {
	const localized = parentLocalized || Boolean(field.localized)
	const relationTo = relationToOf(field.relationTo)
	const polymorphic = Array.isArray(relationTo)
	const virtual = Boolean(field.virtual)
	const kind = kindOf(field.type)

	const indexable =
		!virtual &&
		((kind === 'scalar' && SCALAR_INDEXABLE.has(field.type)) ||
			((kind === 'relationship' || kind === 'upload') && !polymorphic))

	ctx.into.set(path, {
		hasMany: Boolean(field.hasMany),
		indexable,
		kind,
		localized,
		path,
		polymorphic,
		relationTo,
		type: field.type,
		virtual,
	})

	if (kind === 'group' || kind === 'array') {
		return [{ fields: childFields(field), localized, prefix: path }]
	}
	if (kind !== 'blocks') {
		return []
	}
	// `blockType` is queryable on blocks rows.
	ctx.into.set(`${path}.blockType`, {
		hasMany: false,
		indexable: true,
		kind: 'scalar',
		localized,
		path: `${path}.blockType`,
		polymorphic: false,
		type: 'text',
		virtual: false,
	})
	return blocksOf(field, ctx.index).map((block) => ({
		fields: childFields(block),
		localized,
		prefix: path,
	}))
}

function indexFields(
	ctx: IndexContext,
	fields: AnyField[],
	prefix: string,
	parentLocalized: boolean,
): void {
	for (const field of fields.filter((f) => !PRESENTATIONAL.has(f.type))) {
		addDependsOn(ctx.dependsOn, field)
		if (isNonEmptyString(field.name)) {
			const path = prefix === '' ? field.name : `${prefix}.${field.name}`
			for (const nested of indexNamed(ctx, field, path, parentLocalized)) {
				indexFields(ctx, nested.fields, nested.prefix, nested.localized)
			}
		} else {
			// Unnamed containers add no path segment.
			for (const list of unnamedChildren(field)) {
				indexFields(ctx, list, prefix, parentLocalized)
			}
		}
	}
}

/** @description Record the queryable path of every field, collecting `dependsOn` declarations. */
export function indexPaths(
	fields: AnyField[],
	index: { blocks: BlockIndex },
	into: Map<string, PathInfo>,
	dependsOn: DependsOn[],
): void {
	indexFields({ dependsOn, index, into }, fields, '', false)
}
