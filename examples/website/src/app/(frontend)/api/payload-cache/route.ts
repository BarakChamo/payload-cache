import { createRevalidateRoute } from 'payload-cache/next'

// Receives signed invalidations from `webhookTransport` (see payload.config.ts): writes made
// outside a request (seed scripts, migrations, jobs) cannot call revalidateTag themselves, so
// they send their tags here and this route applies them inside a request.
export const POST = createRevalidateRoute({
  secret: process.env.PAYLOAD_CACHE_SECRET,
  tagPrefix: 'pc:',
})
