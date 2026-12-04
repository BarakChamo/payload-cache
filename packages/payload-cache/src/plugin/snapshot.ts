/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * A copy of `req` for nested Local API calls. Payload's `createLocalReq` mutates the request it
 * is given (locale, fallbackLocale, query.depth, context), so nested reads must not reuse the
 * hook's request object. The copy shares `transactionID`, so it reads the write's uncommitted
 * state on transactional databases.
 */
export function childRequest(req: any): any {
  if (!req) return undefined
  return {
    ...req,
    context: { ...(req.context ?? {}) },
    payloadDataLoader: undefined,
    query: { ...(req.query ?? {}) },
  }
}

/**
 * The stored, non-draft state of a document: depth 0, every locale, hidden fields included.
 * `null` means "does not exist"; `undefined` means "could not be read".
 */
export async function readCollectionSnapshot(
  payload: any,
  req: any,
  collection: string,
  id: number | string,
): Promise<null | Record<string, any> | undefined> {
  try {
    const doc = await payload.findByID({
      collection,
      depth: 0,
      disableErrors: true,
      draft: false,
      id,
      locale: payload.config.localization ? 'all' : undefined,
      overrideAccess: true,
      req: childRequest(req),
      showHiddenFields: true,
      trash: true,
    })
    return doc ?? null
  } catch {
    return undefined
  }
}

export async function readGlobalSnapshot(payload: any, req: any, slug: string): Promise<null | Record<string, any> | undefined> {
  try {
    const doc = await payload.findGlobal({
      depth: 0,
      draft: false,
      locale: payload.config.localization ? 'all' : undefined,
      overrideAccess: true,
      req: childRequest(req),
      showHiddenFields: true,
      slug,
    })
    return doc ?? null
  } catch {
    return undefined
  }
}
