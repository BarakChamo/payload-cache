import type { EntityInfo, SchemaIndex } from './schema.js'
import type { Tagger } from './tags.js'
import type { Leaf, Leaves } from './values.js'
import { flattenDocument, leafDigest } from './values.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** @description Which locales of a document are publicly visible. */
export type Visibility = { all: true } | { all: false; locales: Set<string> }

const NONE: Visibility = { all: false, locales: new Set() }

export function visibilityOf(
	entity: EntityInfo,
	doc: null | Record<string, any> | undefined,
	index: SchemaIndex,
): Visibility {
	if (!doc) {
		return NONE
	}
	if (entity.trash && doc.deletedAt) {
		return NONE
	}
	if (!entity.drafts) {
		return { all: true }
	}
	const status = doc._status
	if (status === undefined || status === null) {
		// Collections created before drafts were enabled have no status: Payload treats them as published.
		return { all: true }
	}
	if (typeof status === 'string') {
		return status === 'draft' ? NONE : { all: true }
	}
	if (typeof status === 'object') {
		const locales = new Set<string>()
		for (const [locale, s] of Object.entries(status as Record<string, unknown>)) {
			if (s === 'published') {
				locales.add(locale)
			}
		}
		if (index.locales && index.locales.codes.every((c) => locales.has(c))) {
			return { all: true }
		}
		return { all: false, locales }
	}
	return { all: true }
}

const isVisible = (v: Visibility) => v.all || v.locales.size > 0

function visibilityEqual(a: Visibility, b: Visibility): boolean {
	if (a.all !== b.all) {
		return false
	}
	if (a.all) {
		return true
	}
	const al = (a as { locales: Set<string> }).locales
	const bl = (b as { locales: Set<string> }).locales
	if (al.size !== bl.size) {
		return false
	}
	for (const l of al) {
		if (!bl.has(l)) return false
	}
	return true
}

/** @description Locales that were visible before and are not visible after. */
function lostLocales(before: Visibility, after: Visibility, codes: string[]): string[] {
	const has = (v: Visibility, l: string) => v.all || v.locales.has(l)
	return codes.filter((l) => has(before, l) && !has(after, l))
}

export type ChangeKind =
	| 'create'
	| 'delete'
	| 'publish'
	| 'restore'
	| 'trash'
	| 'unpublish'
	| 'update'

export interface ChangeEvent {
	type: 'collection' | 'global'
	slug: string
	id?: number | string
	kind: ChangeKind
	/** @description Changed paths (all paths for visibility changes). */
	paths: string[]
	/**
	 * @description Locales whose public content changed; empty when the change is not
	 * locale-specific.
	 */
	locales: string[]
}

export interface WriteTagsResult {
	/** @description Tags that may be served stale while they refresh (edits). */
	soft: Set<string>
	/** @description Tags that must expire immediately (content taken down). */
	hard: Set<string>
	event: ChangeEvent | null
}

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
	before: null | Record<string, any> | undefined
	/** @description Same, after the write, or null when the document no longer exists. */
	after: null | Record<string, any> | undefined
	/** @description Hint for the change kind when it cannot be derived (e.g. `delete`). */
	operation?: 'create' | 'delete' | 'update'
}

/**
 * @description Compute the tags a write must invalidate, by diffing public snapshots.
 * Nothing is emitted when neither snapshot is publicly visible (draft saves, autosave).
 */
export function computeWriteTags(ctx: WriteTagContext, input: WriteInput): WriteTagsResult {
	const { index, tagger } = ctx
	const { entity } = input
	const soft = new Set<string>()
	const hard = new Set<string>()

	const vb = visibilityOf(entity, input.before, index)
	const va = visibilityOf(entity, input.after, index)

	// Reads that hold only this document's ID change when it is deleted or its visibility changes
	// (an unreadable reference becomes populated, or a deleted one disappears).
	const existenceTags = () => {
		if (entity.kind !== 'collection' || input.id === undefined) {
			return
		}
		soft.add(tagger.existence(entity.slug, input.id))
		soft.add(tagger.existence(entity.slug))
	}

	if (!isVisible(vb) && !isVisible(va)) {
		if (input.before && !input.after) {
			existenceTags()
			return {
				event: {
					id: input.id,
					kind: 'delete',
					locales: [],
					paths: [],
					slug: entity.slug,
					type: entity.kind,
				},
				hard,
				soft,
			}
		}
		return { event: null, hard, soft }
	}

	const codes = index.locales?.codes ?? []
	const scoped = ctx.localeTags && codes.length > 0 && entity.localized
	const visibilityChanged = !visibilityEqual(vb, va)

	const lb: Leaves =
		isVisible(vb) && input.before ? flattenDocument(entity, input.before, index) : new Map()
	const la: Leaves =
		isVisible(va) && input.after ? flattenDocument(entity, input.after, index) : new Map()

	// Changed leaves. On a visibility change every leaf of either side counts as changed.
	const changed: { after?: Leaf; before?: Leaf }[] = []
	for (const key of new Set([...lb.keys(), ...la.keys()])) {
		const b = lb.get(key)
		const a = la.get(key)
		if (visibilityChanged || leafDigest(b) !== leafDigest(a)) {
			changed.push({ after: a, before: b })
		}
	}

	if (!visibilityChanged && changed.length === 0) {
		return { event: null, hard, soft }
	}

	const affectedDocLocales = new Set<string>()
	let allLocales = visibilityChanged

	// Readers tag localized paths with their locale and non-localized paths without one, so a
	// Localized leaf invalidates the plain tag (locale 'all' readers) plus every locale that can
	// Display its value through fallbacks; a non-localized leaf only needs the plain tag.
	const emitForLocales = (make: (locale: null | string) => string, leafLocale: null | string) => {
		soft.add(make(null))
		if (scoped && leafLocale) {
			for (const l of index.locales!.dependents.get(leafLocale) ?? [leafLocale]) {
				soft.add(make(l))
			}
		}
	}

	const changedPaths = new Set<string>()
	for (const { after, before } of changed) {
		const leaf = (after ?? before)!
		changedPaths.add(leaf.path)
		const slug = entity.slug
		if (leaf.locale) {
			for (const l of index.locales?.dependents.get(leaf.locale) ?? [leaf.locale]) {
				affectedDocLocales.add(l)
			}
		} else {
			allLocales = true
		}
		if (entity.kind === 'collection') {
			// On a visibility change every non-equality query is covered by the membership tag, so
			// Field tags are only needed for edits of visible documents.
			if (!visibilityChanged) {
				emitForLocales((l) => tagger.field(slug, leaf.path, l), leaf.locale)
			}
			if (leaf.indexable) {
				const bv = before?.values ?? new Set<string>()
				const av = after?.values ?? new Set<string>()
				const diff = visibilityChanged ? new Set([...bv, ...av]) : symmetricDifference(bv, av)
				for (const value of diff) {
					emitForLocales((l) => tagger.value(slug, leaf.path, value, l), leaf.locale)
				}
			}
		}
	}

	// Identity tags.
	const identity = (locale: null | string) =>
		entity.kind === 'collection'
			? tagger.doc(entity.slug, input.id!, locale)
			: tagger.global(entity.slug, locale)

	const lost = lostLocales(vb, va, codes.length > 0 ? codes : ['*'])
	const takenDown = !isVisible(va) || (visibilityChanged && lost.length > 0)
	const identityTarget = takenDown ? hard : soft

	identityTarget.add(identity(null))
	if (scoped) {
		const locales = allLocales ? codes : [...affectedDocLocales]
		for (const l of locales) {
			const tag = identity(l)
			if (takenDown && (lost.includes(l) || !isVisible(va))) {
				hard.add(tag)
			} else {
				soft.add(tag)
			}
		}
	}

	if (entity.kind === 'collection') {
		;(takenDown ? hard : soft).add(tagger.collection(entity.slug))
		if (visibilityChanged) {
			soft.add(tagger.membership(entity.slug))
			existenceTags()
		}
	}

	// A tag that must expire immediately does not also need a soft invalidation.
	for (const t of hard) {
		soft.delete(t)
	}

	const kind: ChangeKind = (() => {
		if (!input.after) {
			return 'delete'
		}
		if (!input.before) {
			return input.operation === 'create' || !isVisible(vb)
				? entity.drafts
					? 'publish'
					: 'create'
				: 'update'
		}
		if (entity.trash) {
			if (!input.before.deletedAt && input.after.deletedAt) {
				return 'trash'
			}
			if (input.before.deletedAt && !input.after.deletedAt) {
				return 'restore'
			}
		}
		if (!isVisible(vb) && isVisible(va)) {
			return 'publish'
		}
		if (isVisible(vb) && !isVisible(va)) {
			return 'unpublish'
		}
		if (visibilityChanged) {
			return lost.length ? 'unpublish' : 'publish'
		}
		return 'update'
	})()

	return {
		event: {
			id: input.id,
			kind,
			locales: allLocales ? [] : [...affectedDocLocales],
			paths: [...changedPaths],
			slug: entity.slug,
			type: entity.kind,
		},
		hard,
		soft,
	}
}

function symmetricDifference(a: Set<string>, b: Set<string>): Set<string> {
	const out = new Set<string>()
	for (const x of a) {
		if (!b.has(x)) out.add(x)
	}
	for (const x of b) {
		if (!a.has(x)) out.add(x)
	}
	return out
}
