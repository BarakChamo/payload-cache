import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { payloadCache, webhookTransport } from 'payload-cache'

import { Episodes, Shows, Users, Viewers, Watched } from './collections'

// oxlint-disable-next-line unicorn/prefer-import-meta-properties -- Next.js bundles this config, and import.meta.dirname is undefined there (next build fails)
const dirname = path.dirname(fileURLToPath(import.meta.url))
export default buildConfig({
	admin: {
		user: Users.slug,
		importMap: { baseDir: dirname },
	},
	collections: [Shows, Episodes, Viewers, Watched, Users],
	db: sqliteAdapter({
		client: { url: process.env.DATABASE_URI ?? 'file:./payload.db' },
	}),
	secret: process.env.PAYLOAD_SECRET ?? 'dev-only-secret-change-me',
	typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
	plugins: [
		payloadCache({
			// The pages live in the frontend app, so every write's tags go there, signed with the shared
			// secret; its /api/payload-cache route expires exactly the pages that showed them. Nothing
			// here caches pages, so there is no nextTransport(). Without the secret (see .env.example) the
			// CMS logs an error when it starts, and edits don't reach the frontend.
			transport: webhookTransport({
				secret: process.env.PAYLOAD_CACHE_SECRET ?? '',
				url: `${process.env.WEB_URL ?? 'http://localhost:3221'}/api/payload-cache`,
			}),
			debug: process.env.PAYLOAD_CACHE_DEBUG === '1',
			collections: {
				// Read.http: /cms-api serves them to anonymous callers, tagged and cacheable.
				shows: { read: { http: true } },
				episodes: { read: { http: true } },
				// Per-viewer data is never cached, so its writes have nothing to expire: a "watched" toggle
				// (or a sign-in, which updates the viewer's sessions) sends nothing to the frontend.
				watched: false,
				viewers: false,
				users: false,
			},
		}),
	],
})
