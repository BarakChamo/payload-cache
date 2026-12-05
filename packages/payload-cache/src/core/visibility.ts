/** @description Which locales of a stored document the public can read. */
import { prop } from './guards.js'
import type { EntityInfo, SchemaIndex } from './schema.js'

/** @description Which locales of a document are publicly visible. */
export type Visibility = { all: true } | { all: false; locales: Set<string> }

const NONE: Visibility = { all: false, locales: new Set() }

export function visibilityOf(
	entity: EntityInfo,
	doc: null | object | undefined,
	index: SchemaIndex,
): Visibility {
	if (doc === null || doc === undefined) {
		return NONE
	}
	if (entity.trash && Boolean(prop(doc, 'deletedAt'))) {
		return NONE
	}
	if (!entity.drafts) {
		return { all: true }
	}
	const status = prop(doc, '_status')
	if (status === undefined || status === null) {
		// Collections created before drafts were enabled have no status: Payload treats them as published.
		return { all: true }
	}
	if (typeof status === 'string') {
		return status === 'draft' ? NONE : { all: true }
	}
	if (typeof status === 'object') {
		const locales = new Set<string>()
		const entries: [string, unknown][] = Object.entries(status)
		for (const [locale, s] of entries) {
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

export const isVisible = (v: Visibility): boolean => v.all || v.locales.size > 0

export function visibilityEqual(a: Visibility, b: Visibility): boolean {
	if (a.all || b.all) {
		return a.all === b.all
	}
	if (a.locales.size !== b.locales.size) {
		return false
	}
	return [...a.locales].every((l) => b.locales.has(l))
}

/** @description Locales that were visible before and are not visible after. */
export function lostLocales(before: Visibility, after: Visibility, codes: string[]): string[] {
	const has = (v: Visibility, l: string) => v.all || v.locales.has(l)
	return codes.filter((l) => has(before, l) && !has(after, l))
}
