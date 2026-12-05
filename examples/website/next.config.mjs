import { withPayload } from '@payloadcms/next/withPayload'

/** @type { import('next').NextConfig } */
const nextConfig = {
	// Required for `'use cache'`, `cacheTag` and `cacheLife`. Payload's admin supports it from
	// 3.94 (withPayload wraps the admin root layout in <Suspense> when this flag is on).
	cacheComponents: true,
	// Off on purpose (Next.js 16.5). With Partial Prefetching on, a page whose cache entry was
	// Just expired is answered from its static shell: an unpublished post first answers
	// 200 + a streamed 404, and right after an immediate (updateTag) write the first request
	// Can render the route's old prerendered data. Off, those requests wait for a fresh render.
	partialPrefetching: false,
	// Do NOT add 'payload-cache' to serverExternalPackages: externalized packages cannot see
	// The cacheComponents flag, so cacheTag() would throw and reads would lose their tags.
}

// oxlint-disable-next-line import/no-default-export -- Next.js loads its configuration from the default export
export default withPayload(nextConfig)
