/**
 * @description The pieces of read caching that need no state: which reads are the plugin's own, how a
 * hook's arguments become a `ReadOperation`, and whether an anonymous visitor may read an entity.
 */
import type { Payload, PayloadRequest } from 'payload'

import type { ResolvedReadOptions } from '../core/options.js'
import { readSharedOptions, trackedLookup } from '../core/options.js'
import type { ReadOperation, ReadTagContext } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import type { Tagger } from '../core/tags.js'
import type { OperationArgs, RequestFields } from './hook-types.js'

/**
 * @description `req.context` key that marks reads made by `createCache` (and by the Local API
 * wrapper).
 */
export const READ_CONTEXT_KEY = 'payloadCacheRead'

export const READ_OPERATIONS = new Set(['count', 'find', 'findByID', 'findDistinct'])

export type Kind = 'collection' | 'global'

export type ReadOptionsLookup = (kind: Kind, slug: string) => null | ResolvedReadOptions

export interface ReadEvent {
	draft: boolean
	kind: Kind
	op: ReadOperation
	overrideAccess: boolean | undefined
	req: PayloadRequest
	result: unknown
	slug: string
}

/** @description The config fields that locate the admin panel. */
interface RoutesConfig {
	routes?: { admin?: string }
}

/** @description A collection or global config, as far as its read access goes. */
interface AccessConfig {
	slug?: string
	access?: { read?: unknown }
}

/** @description Where a Payload instance keeps its collection and global configs. */
interface AccessSource {
	collections?: Record<string, undefined | { config?: AccessConfig }>
	config?: { globals?: readonly AccessConfig[] }
}

type ReadAccess = (args: { req: unknown }) => unknown

function isReadAccess(value: unknown): value is ReadAccess {
	return typeof value === 'function'
}

/** @description The marker a read carries in `req.context` (or a Local API call in its `context`). */
export function readMarker(req: RequestFields | undefined): unknown {
	return req?.context?.[READ_CONTEXT_KEY]
}

export function isOwnRead(req: RequestFields | undefined): boolean {
	return Boolean(readMarker(req))
}

export function adminRouteOf(config: RoutesConfig | undefined): string {
	return config?.routes?.admin ?? '/admin'
}

export function isAdminRoute(route: string | undefined, adminRoute: string): boolean {
	if (route === undefined || route === '') {
		return false
	}
	// Drop route groups: /(payload)/admin/... -> /admin/...
	const path = route.replaceAll(/\/\([^/]+\)/gu, '')
	return path === adminRoute || path.startsWith(`${adminRoute}/`)
}

export function describe(op: ReadOperation): string {
	if (op.kind === 'findGlobal') {
		return `findGlobal(${op.slug})`
	}
	if (op.kind === 'findByID') {
		return `findByID(${op.collection}, ${String(op.id)})`
	}
	return `${op.kind}(${op.collection})`
}

/**
 * @description A `findByID`'s id. Payload always passes one; a missing id keeps the tag it has
 * always made (`String(undefined)`).
 */
function findByIdOf(id: number | string | undefined): number | string {
	return id ?? String(id)
}

/** @description The `ReadOperation` of a collection read seen by `afterOperation`. */
export function collectionReadOperation(
	operation: string,
	slug: string,
	args: OperationArgs | undefined,
): ReadOperation {
	if (operation === 'findByID') {
		return { collection: slug, id: findByIdOf(args?.id), kind: 'findByID' }
	}
	if (operation === 'count') {
		return { collection: slug, kind: 'count', trash: args?.trash, where: args?.where }
	}
	if (operation === 'findDistinct') {
		// Distinct values of a field: depends on that field in every matching document (a field
		// Tag, like sorting by it) and on documents joining or leaving (membership).
		return {
			collection: slug,
			kind: 'find',
			sort: args?.field,
			trash: args?.trash,
			where: args?.where,
		}
	}
	return {
		collection: slug,
		kind: 'find',
		sort: args?.sort,
		trash: args?.trash,
		where: args?.where,
	}
}

/** @description The `ReadOperation` of a Local API read method call. */
export function localReadOperation(
	method: 'count' | 'find' | 'findByID' | 'findGlobal',
	slug: string,
	args: OperationArgs,
): ReadOperation {
	if (method === 'findGlobal') {
		return { kind: 'findGlobal', slug }
	}
	if (method === 'findByID') {
		return { collection: slug, id: findByIdOf(args.id), kind: 'findByID' }
	}
	if (method === 'count') {
		return { collection: slug, kind: 'count', trash: args.trash, where: args.where }
	}
	return { collection: slug, kind: 'find', sort: args.sort, trash: args.trash, where: args.where }
}

/**
 * @description Why a read inside an API route must not be cached, or undefined when it may be.
 * `createPublicApiRoute` (`allowUsers` false) caches anonymous reads of `read.http` entities for a
 * CDN. `createApiRoute` (`allowUsers` true) caches privately, per caller: signed-in reads of
 * `read.users` entities, and anonymous reads of `read.users` or `read.http` entities.
 */
export function uncachedReason(
	event: ReadEvent,
	opts: null | ResolvedReadOptions,
	allowUsers = false,
): string | undefined {
	const name = `${event.kind} ${event.slug}`
	if (event.draft) {
		return `draft read of ${name}`
	}
	if (event.req.user) {
		if (!allowUsers) {
			return `read of ${name} with a user`
		}
		return opts?.users === true ? undefined : `${name} has no read.users`
	}
	if (opts?.http || (allowUsers && opts?.users === true)) {
		return undefined
	}
	return allowUsers ? `${name} has no read.users or read.http` : `${name} has no read.http`
}

/** @description The `tracked` field of a `ReadTagContext`, when the plugin is installed. */
export function trackedContext(config: unknown): Pick<ReadTagContext, 'tracked'> {
	const tracked = trackedLookup(config)
	return tracked ? { tracked } : {}
}

export function readTagContext(tagger: Tagger, payload: Payload, locale: unknown): ReadTagContext {
	const config = payload.config
	const shared = readSharedOptions(config)
	const index = getSchemaIndex(config)
	return {
		index,
		locale: typeof locale === 'string' ? locale : (index.locales?.defaultLocale ?? null),
		localeTags: shared.localeTags,
		tagBudget: shared.tagBudget,
		tagger,
		...trackedContext(config),
	}
}

/**
 * @description Run the collection's or global's `access.read` as an anonymous visitor. Only `true` counts:
 * a query constraint (e.g. published documents only) is skipped by `overrideAccess: true`.
 * A function that throws is treated as not readable.
 */
export async function anonymousCanRead(
	payload: AccessSource,
	kind: Kind,
	slug: string,
	req?: PayloadRequest,
): Promise<boolean> {
	const config =
		kind === 'collection'
			? payload.collections?.[slug]?.config
			: (payload.config?.globals ?? []).find((g) => g.slug === slug)
	const read = config?.access?.read
	if (!isReadAccess(read)) {
		return false
	}
	try {
		const anonymous = { ...(req ?? { context: {}, payload, payloadAPI: 'local' }), user: null }
		return (await read({ req: anonymous })) === true
	} catch {
		return false
	}
}
