import { createRevalidateRoute } from 'payload-cache/next'

// The CMS's webhookTransport posts each write's cache tags here, signed with the shared secret.
// revalidateTag() then expires exactly the cached reads (and pages) that carry them.
export const POST = createRevalidateRoute({
	secret: process.env.PAYLOAD_CACHE_SECRET,
	tagPrefix: 'pc:',
})
