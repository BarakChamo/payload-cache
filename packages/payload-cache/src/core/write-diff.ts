/** @description The leaf-level diff of a write: which stored values changed, and their tags. */
import { isNonEmptyString } from './guards.js'
import type { EntityInfo, SchemaIndex } from './schema.js'
import type { Tagger } from './tags.js'
import type { Leaf, Leaves } from './values.js'
import { flattenDocument, leafDigest } from './values.js'
import type { Visibility } from './visibility.js'
import { isVisible } from './visibility.js'

export interface WriteTagContext {
	index: SchemaIndex
	tagger: Tagger
	localeTags: boolean
}

export interface WriteInput {
	entity: EntityInfo
	id?: number | string
	/**
	 * @description Depth-0, `locale: 'all'` snapshot of the stored (non-draft) document before the
	 * write, or null.
	 */
	before: null | object | undefined
	/** @description Same, after the write, or null when the document no longer exists. */
	after: null | object | undefined
	/** @description Hint for the change kind when it cannot be derived (e.g. `delete`). */
	operation?: 'create' | 'delete' | 'update'
}

/** @description One write being diffed, and the tags collected for it so far. */
export interface Diff {
	ctx: WriteTagContext
	input: WriteInput
	before: Visibility
	after: Visibility
	visibilityChanged: boolean
	/** @description Whether doc, field and value tags are locale-scoped for this entity. */
	scoped: boolean
	soft: Set<string>
	hard: Set<string>
}

interface ChangedLeaf {
	leaf: Leaf
	after?: Leaf
	before?: Leaf
}

/** @description What the changed leaves touch, for the identity tags and the change event. */
export interface Touched {
	paths: Set<string>
	docLocales: Set<string>
	allLocales: boolean
}

function symmetricDifference(a: Set<string>, b: Set<string>): Set<string> {
	const out = new Set<string>()
	for (const x of a) {
		if (!b.has(x)) {
			out.add(x)
		}
	}
	for (const x of b) {
		if (!a.has(x)) {
			out.add(x)
		}
	}
	return out
}

/**
 * @description Reads that hold only this document's ID change when it is deleted or its visibility
 * changes (an unreadable reference becomes populated, or a deleted one disappears).
 */
export function addExistenceTags(d: Diff): void {
	const { entity, id } = d.input
	if (entity.kind !== 'collection' || id === undefined) {
		return
	}
	d.soft.add(d.ctx.tagger.existence(entity.slug, id))
	d.soft.add(d.ctx.tagger.existence(entity.slug))
}

/** @description Changed leaves. On a visibility change every leaf of either side counts as changed. */
export function changedLeaves(d: Diff): ChangedLeaf[] {
	const { entity } = d.input
	const { index } = d.ctx
	const lb: Leaves =
		isVisible(d.before) && d.input.before
			? flattenDocument(entity, d.input.before, index)
			: new Map()
	const la: Leaves =
		isVisible(d.after) && d.input.after ? flattenDocument(entity, d.input.after, index) : new Map()
	const changed: ChangedLeaf[] = []
	for (const key of new Set([...lb.keys(), ...la.keys()])) {
		const b = lb.get(key)
		const a = la.get(key)
		const leaf = a ?? b
		if (leaf && (d.visibilityChanged || leafDigest(b) !== leafDigest(a))) {
			changed.push({ after: a, before: b, leaf })
		}
	}
	return changed
}

/**
 * @description Readers tag localized paths with their locale and non-localized paths without one, so
 * a localized leaf invalidates the plain tag (locale 'all' readers) plus every locale that can
 * display its value through fallbacks; a non-localized leaf only needs the plain tag.
 */
function emitForLocales(
	d: Diff,
	make: (locale: null | string) => string,
	leafLocale: null | string,
): void {
	d.soft.add(make(null))
	if (d.scoped && isNonEmptyString(leafLocale)) {
		for (const l of d.ctx.index.locales?.dependents.get(leafLocale) ?? [leafLocale]) {
			d.soft.add(make(l))
		}
	}
}

/** @description Field and value tags of the changed leaves of a collection document. */
function emitLeafTags(d: Diff, { after, before, leaf }: ChangedLeaf): void {
	const { tagger } = d.ctx
	const slug = d.input.entity.slug
	// On a visibility change every non-equality query is covered by the membership tag, so
	// Field tags are only needed for edits of visible documents.
	if (!d.visibilityChanged) {
		emitForLocales(d, (l) => tagger.field(slug, leaf.path, l), leaf.locale)
	}
	if (leaf.indexable) {
		const bv = before?.values ?? new Set<string>()
		const av = after?.values ?? new Set<string>()
		const diff = d.visibilityChanged ? new Set([...bv, ...av]) : symmetricDifference(bv, av)
		for (const value of diff) {
			emitForLocales(d, (l) => tagger.value(slug, leaf.path, value, l), leaf.locale)
		}
	}
}

export function emitChangedLeaves(d: Diff, changed: ChangedLeaf[]): Touched {
	const touched: Touched = {
		allLocales: d.visibilityChanged,
		docLocales: new Set(),
		paths: new Set(),
	}
	for (const change of changed) {
		const { leaf } = change
		touched.paths.add(leaf.path)
		if (isNonEmptyString(leaf.locale)) {
			for (const l of d.ctx.index.locales?.dependents.get(leaf.locale) ?? [leaf.locale]) {
				touched.docLocales.add(l)
			}
		} else {
			touched.allLocales = true
		}
		if (d.input.entity.kind === 'collection') {
			emitLeafTags(d, change)
		}
	}
	return touched
}
