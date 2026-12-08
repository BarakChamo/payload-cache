/** @type { import('next').NextConfig } */
const nextConfig = {
	// Required for `'use cache'`, `cacheTag` and `cacheLife`.
	cacheComponents: true,
	// Off, as in examples/website: with Partial Prefetching on, a page whose cache entry was just
	// expired can first be answered from its static shell with the old data.
	partialPrefetching: false,
}

// oxlint-disable-next-line import/no-default-export -- Next.js loads its configuration from the default export
export default nextConfig
