import { prop } from './guards.js'
import type { SchemaIndex } from './schema.js'
import type { Tagger } from './tags.js'
import { isVisible, lostLocales, visibilityEqual, visibilityOf } from './visibility.js'
import type { Diff, Touched, WriteInput, WriteTagContext } from './write-diff.js'
import { addExistenceTags, changedLeaves, emitChangedLeaves } from './write-diff.js'

export { visibilityOf } from './visibility.js'
export type { WriteInput, WriteTagContext } from './write-diff.js'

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

/** @description Doc (or global) tags, and the collection tag. */
function emitIdentityTags(d: Diff, touched: Touched, lost: string[]): void {
	const { tagger } = d.ctx
	const { entity } = d.input
	const codes = d.ctx.index.locales?.codes ?? []
	const identity = (locale: null | string) =>
		entity.kind === 'collection'
			? tagger.doc(entity.slug, String(d.input.id), locale)
			: tagger.global(entity.slug, locale)

	const takenDown = !isVisible(d.after) || (d.visibilityChanged && lost.length > 0)
	const identityTarget = takenDown ? d.hard : d.soft

	identityTarget.add(identity(null))
	if (d.scoped) {
		const locales = touched.allLocales ? codes : [...touched.docLocales]
		for (const l of locales) {
			const tag = identity(l)
			if (takenDown && (lost.includes(l) || !isVisible(d.after))) {
				d.hard.add(tag)
			} else {
				d.soft.add(tag)
			}
		}
	}

	if (entity.kind === 'collection') {
		identityTarget.add(tagger.collection(entity.slug))
		if (d.visibilityChanged) {
			d.soft.add(tagger.membership(entity.slug))
			addExistenceTags(d)
		}
	}
}

function changeKind(d: Diff, lost: string[]): ChangeKind {
	const { after, before, entity, operation } = d.input
	if (!after) {
		return 'delete'
	}
	if (!before) {
		if (operation !== 'create' && isVisible(d.before)) {
			return 'update'
		}
		return entity.drafts ? 'publish' : 'create'
	}
	if (entity.trash) {
		const wasTrashed = Boolean(prop(before, 'deletedAt'))
		const isTrashed = Boolean(prop(after, 'deletedAt'))
		if (!wasTrashed && isTrashed) {
			return 'trash'
		}
		if (wasTrashed && !isTrashed) {
			return 'restore'
		}
	}
	if (!isVisible(d.before) && isVisible(d.after)) {
		return 'publish'
	}
	if (isVisible(d.before) && !isVisible(d.after)) {
		return 'unpublish'
	}
	if (d.visibilityChanged) {
		return lost.length > 0 ? 'unpublish' : 'publish'
	}
	return 'update'
}

/** @description A write that leaves the document invisible both before and after. */
function invisibleWrite(d: Diff): WriteTagsResult {
	const { input } = d
	if (input.before && !input.after) {
		addExistenceTags(d)
		return {
			event: {
				id: input.id,
				kind: 'delete',
				locales: [],
				paths: [],
				slug: input.entity.slug,
				type: input.entity.kind,
			},
			hard: d.hard,
			soft: d.soft,
		}
	}
	return { event: null, hard: d.hard, soft: d.soft }
}

/**
 * @description Compute the tags a write must invalidate, by diffing public snapshots.
 * Nothing is emitted when neither snapshot is publicly visible (draft saves, autosave).
 */
export function computeWriteTags(ctx: WriteTagContext, input: WriteInput): WriteTagsResult {
	const { index } = ctx
	const { entity } = input
	const codes = index.locales?.codes ?? []
	const before = visibilityOf(entity, input.before, index)
	const after = visibilityOf(entity, input.after, index)
	const d: Diff = {
		after,
		before,
		ctx,
		hard: new Set(),
		input,
		scoped: ctx.localeTags && codes.length > 0 && entity.localized,
		soft: new Set(),
		visibilityChanged: !visibilityEqual(before, after),
	}

	if (!isVisible(before) && !isVisible(after)) {
		return invisibleWrite(d)
	}

	const changed = changedLeaves(d)
	if (!d.visibilityChanged && changed.length === 0) {
		return { event: null, hard: d.hard, soft: d.soft }
	}

	const touched = emitChangedLeaves(d, changed)
	const lost = lostLocales(before, after, codes.length > 0 ? codes : ['*'])
	emitIdentityTags(d, touched, lost)

	// A tag that must expire immediately does not also need a soft invalidation.
	for (const t of d.hard) {
		d.soft.delete(t)
	}

	return {
		event: {
			id: input.id,
			kind: changeKind(d, lost),
			locales: touched.allLocales ? [] : [...touched.docLocales],
			paths: [...touched.paths],
			slug: entity.slug,
			type: entity.kind,
		},
		hard: d.hard,
		soft: d.soft,
	}
}

/**
 * @description What to expire when a write's snapshot cannot be read, so its change is unknown:
 * every read it could affect. The scope tag is on every read of the collection (equality reads
 * carry no collection or membership tag); existence tags cover reads holding the document as a
 * bare ID; per-locale tags cover locale-scoped reads. Callers send them all hard, since the change
 * may be a takedown.
 */
export function unknownWriteTags(
	tagger: Tagger,
	kind: 'collection' | 'global',
	slug: string,
	id: string | undefined,
	index: SchemaIndex,
): string[] {
	const locales = index.locales?.codes ?? []
	if (kind === 'global' || id === undefined) {
		return [tagger.global(slug), ...locales.map((l) => tagger.global(slug, l))]
	}
	return [
		tagger.scope(slug),
		tagger.collection(slug),
		tagger.membership(slug),
		tagger.existence(slug),
		tagger.existence(slug, id),
		tagger.doc(slug, id),
		...locales.map((l) => tagger.doc(slug, id, l)),
	]
}
