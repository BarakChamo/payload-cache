import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { createPublicApiRoute } from 'payload-cache/next'

// A read-only, anonymous mirror of /api for the collections and globals with `read.http`
// (see payload.config.ts). Its responses carry CDN cache headers and cache tags, so a CDN
// (Vercel's included) can cache them and writes purge exactly the responses they changed.
//
//   /public-api/posts?where[slug][equals]=hello-world
//   /public-api/graphql?query={Posts{docs{title}}}   (queries only, over GET)
//
// Requests are limited to depth 2 and 100 documents per page, and unknown query parameters are
// Refused, so made-up URLs can't bypass the CDN. The X-Payload-Cache header says whether a
// Response was cached and, if not, why.
export const GET = createPublicApiRoute({ config, graphql: GRAPHQL_POST })
