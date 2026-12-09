import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import type { CollectionConfig, Config, Payload } from 'payload'
import { getPayload } from 'payload'

import type { PayloadCacheOptions } from '../../src/core/options.js'
import type { MemoryTransport } from '../../src/transports/memory.js'
import { memoryTransport } from '../../src/transports/memory.js'
import { dbKind, makeConfig } from './config.js'

interface MongoModel {
	init?: () => Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** @description Mongoose models are functions (classes), so `isRecord` does not match them. */
function isModel(value: unknown): value is MongoModel {
	return (typeof value === 'function' || isRecord(value)) && 'init' in value
}

/**
 * @description Every Mongoose model (collections, versions, globals) of a `@payloadcms/db-mongodb`
 * adapter.
 */
function mongoModels(db: unknown): MongoModel[] {
	if (!isRecord(db)) {
		return []
	}
	const { collections, globals, versions } = db
	return [
		...Object.values(isRecord(collections) ? collections : {}),
		...Object.values(isRecord(versions) ? versions : {}),
		globals,
	].filter((model): model is MongoModel => isModel(model))
}

export interface TestPayload {
	payload: Payload
	/** @description The `getPayload` key of this instance (for `handleEndpoints`). */
	key: string
	transport: MemoryTransport
	/** @description Delete all documents (keeps the schema). */
	reset: () => Promise<void>
	destroy: () => Promise<void>
}

interface PackageJson {
	name?: string
	version?: string
}

async function readPackageJson(file: string): Promise<PackageJson | undefined> {
	let raw: string
	try {
		raw = await readFile(file, 'utf8')
	} catch {
		return undefined
	}
	const parsed: unknown = JSON.parse(raw)
	if (typeof parsed !== 'object' || parsed === null) {
		return undefined
	}
	const name: unknown = Reflect.get(parsed, 'name')
	const version: unknown = Reflect.get(parsed, 'version')
	return {
		name: typeof name === 'string' ? name : undefined,
		version: typeof version === 'string' ? version : undefined,
	}
}

/** @description Major version of the Payload under test (3 or 4), to keep their databases apart. */
async function findPayloadMajor(): Promise<string> {
	let dir = path.dirname(createRequire(import.meta.url).resolve('payload'))
	for (;;) {
		const pkg = await readPackageJson(path.join(dir, 'package.json'))
		if (pkg?.name === 'payload') {
			return pkg.version?.split('.')[0] ?? ''
		}
		const parent = path.dirname(dir)
		if (parent === dir) {
			throw new Error('Could not locate the payload package.json')
		}
		dir = parent
	}
}

const RESET_ORDER = ['pages', 'posts', 'categories', 'authors', 'media', 'users']
const BASE = new Set(RESET_ORDER)

export async function startPayload(
	name: string,
	options: PayloadCacheOptions & {
		extra?: Partial<Config>
		extraCollections?: CollectionConfig[]
		localized?: boolean
	} = {},
): Promise<TestPayload> {
	const transport = memoryTransport()
	const config = await makeConfig({
		name: `${name}_v${await findPayloadMajor()}_${dbKind}`,
		transport,
		...options,
	})
	// GetPayload caches by config identity; each call builds a fresh config object.
	const key = `${name}-${Date.now()}-${Math.random()}`
	const payload = await getPayload({ config, key })
	if (dbKind === 'mongo') {
		// Fresh databases build indexes in the background; transactions cannot lock a collection
		// whose index build is in progress. Wait for every model to finish.
		const models = mongoModels(payload.db)
		await Promise.all(
			models.map(async (m) => {
				try {
					await m.init?.()
				} catch {
					// Ignore: the model is usable even if its index build failed.
				}
			}),
		)
	}

	const reset = async () => {
		const extraSlugs = (options.extraCollections ?? [])
			.map((c) => c.slug)
			.filter((s) => !BASE.has(s))
		for (const collection of [...extraSlugs, ...RESET_ORDER]) {
			await payload.delete({
				overrideAccess: true,
				collection,
				context: { payloadCache: false },
				trash: true,
				where: { id: { exists: true } },
			})
		}
		for (const slug of ['header', 'settings']) {
			await payload.updateGlobal({
				overrideAccess: true,
				context: { payloadCache: false },
				data: {},
				slug,
			})
		}
		transport.clear()
	}

	return {
		async destroy() {
			try {
				await payload.db.destroy?.()
			} catch {
				// Ignore
			}
		},
		key,
		payload,
		reset,
		transport,
	}
}
