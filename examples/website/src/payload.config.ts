import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'
import { payloadCache, webhookTransport } from 'payload-cache'

import { Authors } from './collections/Authors'
import { Categories } from './collections/Categories'
import { Posts } from './collections/Posts'
import { Users } from './collections/Users'
import { Header } from './globals/Header'

const dirname = path.dirname(fileURLToPath(import.meta.url))
// DATABASE_URL is what the Neon and Supabase integrations on Vercel set.
const databaseURI = process.env.DATABASE_URI || process.env.DATABASE_URL || 'file:./payload.db'

// SQLite locally; Postgres for a postgres:// URL (e.g. Neon or Supabase on Vercel); MongoDB for a
// mongodb:// or mongodb+srv:// URL (e.g. MongoDB Atlas).
const db = databaseURI.startsWith('postgres')
  ? postgresAdapter({ pool: { connectionString: databaseURI } })
  : databaseURI.startsWith('mongodb')
    ? // ensureIndexes: create collections and indexes before the first write. Otherwise the
      // first transaction on a fresh database (e.g. the seed) fails with "catalog changes".
      mongooseAdapter({ ensureIndexes: true, url: databaseURI })
    : sqliteAdapter({ client: { url: databaseURI } })

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: { baseDir: dirname },
  },
  collections: [Posts, Authors, Categories, Users],
  globals: [Header],
  db,
  secret: process.env.PAYLOAD_SECRET || 'dev-only-secret-change-me',
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
  plugins: [
    // Tracks every write and invalidates exactly the cache tags whose content changed.
    // The defaults fit an app where Payload runs inside Next.js: invalidations go through
    // `revalidateTag` in the same process; edits are served stale-while-revalidate ('max'),
    // take-downs (unpublish, delete, trash) expire immediately.
    payloadCache({
      // Writes outside a request (seed scripts, migrations, jobs) cannot call revalidateTag.
      // When the deployed site's URL and a shared secret are configured, they send their tags
      // to its /api/payload-cache route instead; otherwise they are only logged.
      fallback:
        process.env.PAYLOAD_CACHE_WEBHOOK_URL && process.env.PAYLOAD_CACHE_SECRET
          ? webhookTransport({ secret: process.env.PAYLOAD_CACHE_SECRET, url: process.env.PAYLOAD_CACHE_WEBHOOK_URL })
          : 'log',
      debug: process.env.PAYLOAD_CACHE_DEBUG === '1',
      // Opt-in caching for reads that do not go through `cms` (all off by default):
      // - tag: plain `payload.find()` inside "use cache" is tagged too (see /plain/[slug]);
      // - http: /public-api serves anonymous REST reads with CDN cache headers;
      // - localApi (experimental): plain reads outside "use cache" are cached while a page
      //   renders, with collection-level tags (see /plain-render). It implies tag.
      collections: {
        authors: { read: { http: true, tag: true } },
        categories: { read: { http: true, tag: true } },
        posts: { read: { http: true, localApi: true, tag: true } },
      },
      globals: { header: { read: { http: true, localApi: true, tag: true } } },
    }),
  ],
})
