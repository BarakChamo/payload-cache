/**
 * @description The plugin's REST endpoints: `POST /payload-cache/purge` and
 * `GET /payload-cache/status`, both restricted to admin users by default.
 */
import type { Endpoint, Payload } from 'payload'

import type { PayloadCacheOptions, ResolvedSharedOptions } from '../core/options.js'
import { getSchemaIndex } from '../core/schema.js'
import { field } from './guards.js'
import type { ReadCaching } from './reads.js'
import type { CacheRuntime } from './runtime.js'

type PurgeScope = Parameters<CacheRuntime['purge']>[2]

/** @description What the access check reads from a request. */
interface AccessRequest {
	payload?: { config?: { admin?: { user?: string } } }
	user?: null | { collection?: unknown }
}

/** @description What the endpoints read from Payload's request. */
interface EndpointRequest extends AccessRequest {
	data?: unknown
	headers?: { get?: (name: string) => null | string }
	json?: () => Promise<unknown>
	payload: Payload
}

function nonEmpty(value: null | string | undefined): value is string {
	return value !== undefined && value !== null && value !== ''
}

async function readJSON(req: EndpointRequest): Promise<unknown> {
	if (typeof req.data === 'object' && req.data !== null) {
		return req.data
	}
	if (typeof req.json === 'function') {
		try {
			return await req.json()
		} catch {
			return {}
		}
	}
	return {}
}

async function canPurge(options: PayloadCacheOptions, req: AccessRequest): Promise<boolean> {
	if (options.admin?.access) {
		return options.admin.access({ req })
	}
	const userSlug = req.payload?.config?.admin?.user
	if (req.user === null || req.user === undefined) {
		return false
	}
	return !nonEmpty(userSlug) || req.user.collection === userSlug
}

/** @description The purge scope a request body asks for, or undefined when it names none. */
function purgeScope(body: unknown, runtime: CacheRuntime): PurgeScope | undefined {
	if (field(body, 'all') === true) {
		return { all: true }
	}
	const global = field(body, 'global')
	if (typeof global === 'string') {
		return { global }
	}
	const collection = field(body, 'collection')
	if (typeof collection === 'string') {
		const id = field(body, 'id')
		if (id === undefined || typeof id === 'number') {
			return { collection, id }
		}
		// Tags hold the id as a string, so any other id purges the same tags as its string form.
		return { collection, id: String(field(body, 'id')) }
	}
	const tags = field(body, 'tags')
	if (Array.isArray(tags)) {
		const list: unknown[] = tags
		return {
			tags: list.filter((t): t is string => typeof t === 'string' && runtime.tagger.owns(t)),
		}
	}
	return undefined
}

export function purgeEndpoint(runtime: CacheRuntime, options: PayloadCacheOptions): Endpoint {
	return {
		handler: async (req: EndpointRequest) => {
			if (!(await canPurge(options, req))) {
				return Response.json({ error: 'Forbidden' }, { status: 403 })
			}
			// Same-origin check against CSRF: browsers always send Origin on cross-site POSTs.
			const origin = req.headers?.get?.('origin')
			const host = req.headers?.get?.('host')
			if (nonEmpty(origin) && nonEmpty(host) && new URL(origin).host !== host) {
				return Response.json({ error: 'Cross-origin purge rejected' }, { status: 403 })
			}
			const body = await readJSON(req)
			const hard = field(body, 'hard') === true
			const scope = purgeScope(body, runtime)
			if (!scope) {
				return Response.json(
					{
						error:
							'Body must contain one of: { all: true }, { collection, id? }, { global }, { tags }',
					},
					{ status: 400 },
				)
			}
			const tags = await runtime.purge(req.payload, req, scope, hard)
			return Response.json({ hard, ok: true, tags })
		},
		method: 'post',
		path: '/payload-cache/purge',
	}
}

/**
 * @description Which opt-in read modes apply where, as resolved (plugin-wide `read` plus
 * overrides).
 */
function readModes(reads: ReadCaching, kind: 'collection' | 'global', slugs: string[]) {
	return Object.fromEntries(
		slugs.flatMap((slug) => {
			const r = reads.readOptions(kind, slug)
			if (!r || !(r.tag || r.http || r.localApi)) {
				return []
			}
			return [
				[
					slug,
					{
						http: r.http
							? {
									maxAge: r.http.maxAge,
									staleWhileRevalidate: r.http.staleWhileRevalidate,
								}
							: false,
						localApi: r.localApi ?? false,
						tag: r.tag,
					},
				],
			]
		}),
	)
}

export function statusEndpoint(
	runtime: CacheRuntime,
	reads: ReadCaching,
	shared: ResolvedSharedOptions,
	options: PayloadCacheOptions,
): Endpoint {
	return {
		handler: async (req: EndpointRequest) => {
			if (!(await canPurge(options, req))) {
				return Response.json({ error: 'Forbidden' }, { status: 403 })
			}
			const index = getSchemaIndex(req.payload.config)
			const collections = [...index.collections.keys()].filter((s) => runtime.collectionOptions(s))
			const globals = [...index.globals.keys()].filter((s) => runtime.globalOptions(s))
			return Response.json({
				collections,
				globals,
				localeTags: shared.localeTags,
				namespace: shared.namespace ?? null,
				prefix: shared.prefix,
				read: {
					collections: readModes(reads, 'collection', collections),
					globals: readModes(reads, 'global', globals),
				},
				transport: runtime.dispatcher(req.payload).transportName,
			})
		},
		method: 'get',
		path: '/payload-cache/status',
	}
}
