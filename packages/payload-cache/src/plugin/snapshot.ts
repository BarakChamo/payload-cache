import { field, hasMethod, isRecord } from '../core/guards.js'

/** @description A stored document as the snapshot reads it. */
type Snapshot = null | Record<string, unknown> | undefined

/**
 * @description A copy of `req` for nested Local API calls. Payload's `createLocalReq` mutates the request it
 * is given (locale, fallbackLocale, query.depth, context), so nested reads must not reuse the
 * hook's request object. The copy shares `transactionID`, so it reads the write's uncommitted
 * state on transactional databases.
 */
function childRequest(req: unknown): Record<string, unknown> | undefined {
	if (!isRecord(req)) {
		return undefined
	}
	const context = field(req, 'context')
	const query = field(req, 'query')
	return {
		...req,
		context: { ...(isRecord(context) ? context : undefined) },
		payloadDataLoader: undefined,
		query: { ...(isRecord(query) ? query : undefined) },
	}
}

/** @description `'all'` when the Payload config has localization, so every locale is read. */
function allLocales(payload: unknown): 'all' | undefined {
	const localized = Boolean(field(field(payload, 'config'), 'localization'))
	return localized ? 'all' : undefined
}

/** @description What a Local API read returned: the document, null when missing. */
function toSnapshot(doc: unknown): Snapshot {
	if (doc === undefined || doc === null) {
		return null
	}
	return isRecord(doc) ? doc : undefined
}

/**
 * @description The stored, non-draft state of a document: depth 0, every locale, hidden fields included.
 * `null` means "does not exist"; `undefined` means "could not be read".
 */
export async function readCollectionSnapshot(
	payload: unknown,
	req: unknown,
	collection: string,
	id: number | string,
): Promise<Snapshot> {
	try {
		if (!hasMethod(payload, 'findByID')) {
			return undefined
		}
		const doc = await payload.findByID({
			collection,
			depth: 0,
			disableErrors: true,
			draft: false,
			id,
			locale: allLocales(payload),
			overrideAccess: true,
			req: childRequest(req),
			showHiddenFields: true,
			trash: true,
		})
		return toSnapshot(doc)
	} catch {
		return undefined
	}
}

export async function readGlobalSnapshot(
	payload: unknown,
	req: unknown,
	slug: string,
): Promise<Snapshot> {
	try {
		if (!hasMethod(payload, 'findGlobal')) {
			return undefined
		}
		const doc = await payload.findGlobal({
			depth: 0,
			draft: false,
			locale: allLocales(payload),
			overrideAccess: true,
			req: childRequest(req),
			showHiddenFields: true,
			slug,
		})
		return toSnapshot(doc)
	} catch {
		return undefined
	}
}
