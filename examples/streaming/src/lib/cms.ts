import config from '@payload-config'
import { createCache } from 'payload-cache/next'

/**
 * @description The cached Payload reader for the catalogue. Call `cms.*` inside a `'use cache'`
 * function: each read tags the cache entry with exactly the shows and episodes it returned (and
 * the query), and the payloadCache() plugin expires those tags when an editor changes them.
 *
 * Reads run as an anonymous visitor, so the cached catalogue is the same for every viewer.
 */
export const cms = createCache({ config })
