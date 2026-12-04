import config from '@payload-config'
import { createPublicApiRoute } from 'payload-cache/next'

// A read-only, anonymous mirror of /api for the collections and globals with `read.http`
// (see payload.config.ts). Its responses carry CDN cache headers and cache tags, so a CDN
// (Vercel's included) can cache them and writes purge exactly the responses they changed.
// e.g. /public-api/posts?where[slug][equals]=hello-world
export const GET = createPublicApiRoute({ config })
