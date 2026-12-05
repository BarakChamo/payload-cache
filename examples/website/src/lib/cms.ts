import config from '@payload-config'
import { createCache } from 'payload-cache/next'

/**
 * @description The cached Payload reader. Call `cms.*` from inside a `'use cache'` function or component:
 * every read tags the surrounding cache entry with exactly the documents, globals and queries
 * it touched, and the payloadCache() plugin invalidates those tags when they change.
 *
 * Reads run as an anonymous visitor (`access: 'public'`, the default), so nothing a visitor
 * could not see ends up in a shared cache. In draft mode, reads return drafts and are never
 * stored.
 */
export const cms = createCache({ config })
