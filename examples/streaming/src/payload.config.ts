import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { payloadCache } from 'payload-cache'

import { Episodes } from './collections/Episodes'
import { Shows } from './collections/Shows'
import { Users } from './collections/Users'
import { Viewers } from './collections/Viewers'
import { Watched } from './collections/Watched'

// oxlint-disable-next-line unicorn/prefer-import-meta-properties -- Next.js bundles this config, and import.meta.dirname is undefined there (next build fails)
const dirname = path.dirname(fileURLToPath(import.meta.url))

export default buildConfig({
	admin: {
		user: Users.slug,
		importMap: { baseDir: dirname },
	},
	collections: [Shows, Episodes, Viewers, Watched, Users],
	db: sqliteAdapter({ client: { url: process.env.DATABASE_URI ?? 'file:./payload.db' } }),
	secret: process.env.PAYLOAD_SECRET ?? 'dev-only-secret-change-me',
	typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
	plugins: [
		// Shows and episodes are tracked (the default): an edit expires exactly the cached pages
		// that read them, through revalidateTag in this process.
		payloadCache({
			debug: process.env.PAYLOAD_CACHE_DEBUG === '1',
			// Watch history is per viewer and read per request, never cached: nothing to invalidate.
			// Untracked, a "watched" toggle sends no tags at all, so the catalogue stays cached.
			collections: { watched: false },
		}),
	],
})
