import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { combineTransports, payloadCache, webhookTransport } from 'payload-cache'
import { nextTransport } from 'payload-cache/next'
import { vercelRuntimeCacheTransport } from 'payload-cache/vercel/runtime-cache'

import { Authors } from './collections/Authors'
import { Categories } from './collections/Categories'
import { Posts } from './collections/Posts'
import { Users } from './collections/Users'
import { Header } from './globals/Header'

// oxlint-disable-next-line unicorn/prefer-import-meta-properties -- Next.js bundles this config, and import.meta.dirname is undefined there (next build fails)
const dirname = path.dirname(fileURLToPath(import.meta.url))
// DATABASE_URL is what the Neon and Supabase integrations on Vercel set.
const databaseURI = process.env.DATABASE_URI ?? process.env.DATABASE_URL ?? 'file:./payload.db'
// The deployed site's invalidation endpoint, for writes made outside a request (see below).
const webhookURL = process.env.PAYLOAD_CACHE_WEBHOOK_URL ?? ''
const webhookSecret = process.env.PAYLOAD_CACHE_SECRET ?? ''

// SQLite locally; Postgres for a postgres:// URL (e.g. Neon or Supabase on Vercel); MongoDB for a
// mongodb:// or mongodb+srv:// URL (e.g. MongoDB Atlas).
function databaseAdapter(uri: string) {
	if (uri.startsWith('postgres')) {
		return postgresAdapter({ pool: { connectionString: uri } })
	}
	if (uri.startsWith('mongodb')) {
		// Create collections and indexes before the first write (`ensureIndexes`).
		// Otherwise the first transaction on a fresh database (e.g. the seed) fails with
		// "catalog changes".
		return mongooseAdapter({ ensureIndexes: true, url: uri })
	}
	return sqliteAdapter({ client: { url: uri } })
}

const transport = combineTransports(nextTransport(), vercelRuntimeCacheTransport())

export default buildConfig({
	admin: {
		user: Users.slug,
		importMap: { baseDir: dirname },
	},
	collections: [Posts, Authors, Categories, Users],
	globals: [Header],
	db: databaseAdapter(databaseURI),
	secret: process.env.PAYLOAD_SECRET ?? 'dev-only-secret-change-me',
	typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
	plugins: [
		// Tracks every write and invalidates exactly the cache tags whose content changed.
		// The defaults fit an app where Payload runs inside Next.js: invalidations go through
		// `revalidateTag` in the same process; edits are served stale-while-revalidate ('max'),
		// take-downs (unpublish, delete, trash) expire immediately.
		payloadCache({
			// RevalidateTag for pages, plus the ETag entries /cms-api keeps in Runtime Cache.
			transport,
			// Writes outside a request (seed scripts, migrations, jobs) cannot call revalidateTag.
			// When the deployed site's URL and a shared secret are configured, they send their tags
			// to its /api/payload-cache route instead; otherwise they are only logged.
			fallback:
				webhookURL && webhookSecret
					? webhookTransport({ secret: webhookSecret, url: webhookURL })
					: 'log',
			debug: process.env.PAYLOAD_CACHE_DEBUG === '1',
			// Opt-in caching for reads that do not go through `cms` (all off by default):
			// - tag: plain `payload.find()` inside "use cache" is tagged too (see /plain/[slug]);
			// - http: /public-api serves anonymous REST reads with CDN cache headers;
			// - users: /cms-api caches signed-in reads per caller (ETags and 304s), and cms.as()
			//   reads as a signed-in user;
			// - localApi (experimental): plain reads outside "use cache" are cached while a page
			//   renders, with collection-level tags (see /plain-render). It implies tag.
			collections: {
				authors: { read: { http: true, tag: true, users: true } },
				categories: { read: { http: true, tag: true, users: true } },
				posts: { read: { http: true, localApi: true, tag: true, users: true } },
			},
			globals: { header: { read: { http: true, localApi: true, tag: true, users: true } } },
		}),
	],
})
