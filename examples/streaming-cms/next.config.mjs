import { withPayload } from '@payloadcms/next/withPayload'

/** @type { import('next').NextConfig } */
const nextConfig = {
	// Same settings as examples/website. This app serves no cached pages of its own (only the admin,
	// /api and /cms-api), so the flags matter little here; the frontend app is where caching happens.
	cacheComponents: true,
	partialPrefetching: false,
}

// oxlint-disable-next-line import/no-default-export -- Next.js loads its configuration from the default export
export default withPayload(nextConfig)
