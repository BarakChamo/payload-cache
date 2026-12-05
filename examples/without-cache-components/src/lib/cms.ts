import config from '@payload-config'
import { createCache } from 'payload-cache/next'

/**
 * @description The cached Payload reader. Without Cache Components (`cacheComponents` off) it wraps every
 * read in `unstable_cache`, tagged with the collections (and globals) the read can depend on.
 * Writes invalidate exactly those tags, and the ISR pages that used them re-render.
 * Coarser than the Cache Components mode (any post edit refreshes every post read), but no
 * code changes are needed when you turn Cache Components on later.
 */
export const cms = createCache({ config })
