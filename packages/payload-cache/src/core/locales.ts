/** @description The locale fallback graph of a Payload `localization` config. */
import { arrayOf, isRecord } from './guards.js'

export interface LocaleInfo {
	codes: string[]
	defaultLocale: string
	/**
	 * @description Locale -> every locale whose effective value can be affected by a change in it
	 * (incl. itself).
	 */
	dependents: Map<string, Set<string>>
}

interface LocaleEntry {
	code: string
	fallbackLocale?: unknown
}

/** @description A locale is configured as a bare code or as `{ code, fallbackLocale, … }`. */
function toLocaleEntry(locale: unknown): LocaleEntry[] {
	if (typeof locale === 'string') {
		return [{ code: locale }]
	}
	if (isRecord(locale) && typeof locale.code === 'string') {
		return [{ code: locale.code, fallbackLocale: locale.fallbackLocale }]
	}
	return []
}

/** @description The locales one locale reads from when its own value is empty (direct edges). */
function fallbackTargets(entry: LocaleEntry, defaultLocale: string, enabled: boolean): unknown[] {
	const explicit = entry.fallbackLocale
	const hasExplicit = Boolean(explicit)
	if (hasExplicit) {
		return Array.isArray(explicit) ? explicit : [explicit]
	}
	return enabled && entry.code !== defaultLocale ? [defaultLocale] : []
}

/** @description Add `start` to the dependents of every locale its fallback chain reaches. */
function addDependents(
	start: string,
	fallsBackTo: Map<string, string[]>,
	dependents: Map<string, Set<string>>,
): void {
	const visited = new Set<string>()
	const stack = [...(fallsBackTo.get(start) ?? [])]
	for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
		if (!visited.has(next)) {
			visited.add(next)
			dependents.get(next)?.add(start)
			stack.push(...(fallsBackTo.get(next) ?? []))
		}
	}
}

export function buildLocales(localization: unknown): LocaleInfo | null {
	const configured = isRecord(localization) ? arrayOf(localization.locales) : []
	if (!isRecord(localization) || configured.length === 0) {
		return null
	}
	const locales = configured.flatMap((l) => toLocaleEntry(l))
	const codes = locales.map((l) => l.code)
	const defaultLocale =
		typeof localization.defaultLocale === 'string' ? localization.defaultLocale : (codes[0] ?? '')
	const fallbackEnabled = localization.fallback !== false

	// FallsBackTo[x] = locales x reads from when its own value is empty (direct edges).
	const fallsBackTo = new Map<string, string[]>()
	for (const l of locales) {
		fallsBackTo.set(
			l.code,
			fallbackTargets(l, defaultLocale, fallbackEnabled).filter(
				(t): t is string => typeof t === 'string' && t !== l.code && codes.includes(t),
			),
		)
	}

	// Dependents[y] = every x whose fallback chain (transitively) reaches y, plus y itself.
	const dependents = new Map<string, Set<string>>()
	for (const code of codes) {
		dependents.set(code, new Set([code]))
	}
	for (const start of codes) {
		addDependents(start, fallsBackTo, dependents)
	}

	return { codes, defaultLocale, dependents }
}
