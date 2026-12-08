import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createApiRoute } from 'payload-cache/next'
import { vercelRuntimeStore } from 'payload-cache/vercel/runtime-cache'

// A read-only mirror of /api that answers anonymous and signed-in visitors alike, each with their
// own access: a signed-in editor sees drafts, a visitor only published posts. Answers are private
// (never stored by the CDN) but carry an ETag, and the store remembers it with the answer's cache
// tags, so a repeat request whose If-None-Match still matches gets a 304 without querying the
// database. Writes expire the store's entries through vercelRuntimeCacheTransport()
// (payload.config.ts). Off Vercel, the store is in memory.
//
//   /cms-api/posts?where[slug][equals]=hello-world
//   /cms-api/graphql?query={Posts{docs{title}}}   (queries only, over GET)
//
// X-Payload-Cache-Tags lists an answer's tags, for a separate app reading through
// payload-cache/remote.
export const GET = createApiRoute({ config, graphql: GRAPHQL_POST, store: vercelRuntimeStore() })
