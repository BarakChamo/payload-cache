import { withPayload } from '@payloadcms/next/withPayload'

/**
 * @description No `cacheComponents`: pages are classic ISR (generateStaticParams + revalidate) and the
 * `cms` reader detects that `cacheTag` is unavailable and caches each read with
 * `unstable_cache`, tagged per collection. Writes invalidate those tags through payload-cache.
 */
/** @type { import('next').NextConfig } */
const nextConfig = {
	// Do NOT add 'payload-cache' to serverExternalPackages.
}

// oxlint-disable-next-line import/no-default-export -- Next.js loads its configuration from the default export
export default withPayload(nextConfig)
