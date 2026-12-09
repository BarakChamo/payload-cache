/**
 * @description Opt-in caching for reads that do not go through `createCache`:
 *
 * - `read.tag`: Local API reads inside `"use cache"` get the same precise tags `createCache` attaches
 *   (collection `afterOperation`, global `afterRead`).
 * - `read.http`: reads served through `createPublicApiRoute` record their tags so the route can send
 *   CDN cache headers.
 * - `read.users`: signed-in reads served through `createApiRoute` record their tags too, so the route
 *   can answer conditional requests per caller.
 * - `read.localApi` (experimental): `payload.find` & co. called while rendering a page are wrapped in
 *   `unstable_cache` with collection-level tags (see `local-api.ts`).
 *
 * Nothing here runs unless one of those options is set (see `ReadCaching.active`).
 */
import type { Payload, PayloadRequest } from 'payload'

import type { PayloadCacheOptions, ResolvedReadOptions } from '../core/options.js'
import { resolveReadOptions } from '../core/options.js'
import type {
	AfterOperationHook,
	BeforeOperationHook,
	EntityRef,
	OperationArgs,
} from './hook-types.js'
import { currentHttpScope } from './http-scope.js'
import { LocalApiCache } from './local-api.js'
import type { Kind } from './read-support.js'
import { collectionReadOperation, isOwnRead, READ_OPERATIONS, readMarker } from './read-support.js'
import { ReadTagging } from './read-tagging.js'
import type { CacheRuntime } from './runtime.js'

export { READ_CONTEXT_KEY } from './read-support.js'

type ReadSettings = NonNullable<PayloadCacheOptions['read']>

export class ReadCaching {
	private readonly runtime: CacheRuntime
	private readonly options: PayloadCacheOptions
	private readonly resolved = new Map<string, null | ResolvedReadOptions>()
	/**
	 * @description Globals read with `draft: true` in the current request (global afterRead has no
	 * draft flag).
	 */
	private readonly globalDrafts = new WeakMap<object, Set<string>>()
	private readonly tagging: ReadTagging

	public constructor(runtime: CacheRuntime, options: PayloadCacheOptions) {
		this.runtime = runtime
		this.options = options
		this.tagging = new ReadTagging(runtime, (kind, slug) => this.readOptions(kind, slug))
	}

	/** @description Whether any read caching is configured, globally or for one collection or global. */
	public get active(): boolean {
		return this.configured(
			(r) => r.tag === true || Boolean(r.http) || Boolean(r.localApi) || r.users === true,
		)
	}

	/** @description Whether the experimental Local API caching is configured anywhere. */
	public get localApiActive(): boolean {
		return this.configured((r) => Boolean(r.localApi))
	}

	private configured(test: (read: ReadSettings) => boolean): boolean {
		const entries = [
			...Object.values(this.options.collections ?? {}),
			...Object.values(this.options.globals ?? {}),
		]
		const reads = [
			this.options.read,
			...entries.map((e) => (typeof e === 'object' ? e.read : undefined)),
		]
		return reads.some((r) => r !== undefined && test(r))
	}

	/**
	 * @description Resolved read options of a tracked collection or global, or null when it is not
	 * tracked.
	 */
	public readOptions(kind: Kind, slug: string): null | ResolvedReadOptions {
		const key = `${kind}:${slug}`
		if (!this.resolved.has(key)) {
			const entity =
				kind === 'collection'
					? this.runtime.collectionOptions(slug)
					: this.runtime.globalOptions(slug)
			this.resolved.set(key, entity ? resolveReadOptions(this.options.read, entity.read) : null)
		}
		return this.resolved.get(key) ?? null
	}

	// ---------------------------------------------------------------- hooks

	/**
	 * @description `findByID` returns null without running `afterOperation` when the document is missing or not
	 * readable (`disableErrors`). Tag the document before the read, so a cached "not found" is
	 * invalidated when the document appears.
	 */
	public collectionBeforeOperation: BeforeOperationHook = async ({
		args,
		collection,
		operation,
		req,
	}) => {
		if (
			operation !== 'read' ||
			args?.id === undefined ||
			!req ||
			isOwnRead(req) ||
			(args.currentDepth ?? 0) > 0
		) {
			return args
		}
		if (currentHttpScope() || this.readOptions('collection', collection.slug)?.tag !== true) {
			return args
		}
		await this.tagging.tagInScope({
			draft: args.draft === true,
			kind: 'collection',
			op: { collection: collection.slug, id: args.id, kind: 'findByID' },
			overrideAccess: args.overrideAccess,
			req,
			result: null,
			slug: collection.slug,
		})
		return args
	}

	public collectionAfterOperation: AfterOperationHook = async ({
		args,
		collection,
		operation,
		req,
		result,
	}) => {
		if (!READ_OPERATIONS.has(operation) || !req || (args?.currentDepth ?? 0) > 0) {
			return result
		}
		if (isOwnRead(req)) {
			// A read.localApi cache miss: the hook sees the resolved overrideAccess (its default differs
			// between Payload versions), the wrapper only the caller's arguments.
			if (readMarker(req) === 'local-api') {
				await this.tagging.warnSkippedAccess({
					kind: 'collection',
					overrideAccess: args?.overrideAccess,
					req,
					slug: collection.slug,
					what: `${operation}(${collection.slug})`,
				})
			}
			return result
		}
		const slug = collection.slug
		const shaped = operation === 'findDistinct' ? { docs: [] } : result
		await this.tagging.onRead({
			draft: args?.draft === true,
			kind: 'collection',
			op: collectionReadOperation(operation, slug, args),
			overrideAccess: args?.overrideAccess,
			req,
			result: shaped,
			slug,
		})
		return result
	}

	/**
	 * @description Remembers a draft read, and tags the global before it is read: Payload returns an
	 * empty global without running `afterRead` when access is a query no row matches (a global
	 * never published), and that cached answer must expire on the first publish.
	 */
	public globalBeforeOperation = async <A extends OperationArgs>({
		args,
		global,
		operation,
		overrideAccess,
		req,
	}: {
		args?: A
		global: EntityRef
		operation: string
		overrideAccess?: boolean
		req?: PayloadRequest
	}): Promise<A | undefined> => {
		if (operation !== 'read' || !req) {
			return args
		}
		let drafts = this.globalDrafts.get(req)
		if (!drafts) {
			drafts = new Set()
			this.globalDrafts.set(req, drafts)
		}
		if (args?.draft === true) {
			drafts.add(global.slug)
		} else {
			drafts.delete(global.slug)
		}
		if (!isOwnRead(req)) {
			await this.tagging.onRead({
				draft: args?.draft === true,
				kind: 'global',
				op: { kind: 'findGlobal', slug: global.slug },
				overrideAccess: overrideAccess ?? args?.overrideAccess,
				req,
				result: null,
				slug: global.slug,
			})
		}
		return args
	}

	public globalAfterRead = async <D>({
		doc,
		global,
		overrideAccess,
		req,
	}: {
		doc: D
		global: EntityRef
		overrideAccess?: boolean
		req?: PayloadRequest
	}): Promise<D> => {
		if (!req) {
			return doc
		}
		if (isOwnRead(req)) {
			if (readMarker(req) === 'local-api') {
				await this.tagging.warnSkippedAccess({
					kind: 'global',
					overrideAccess,
					req,
					slug: global.slug,
					what: `findGlobal(${global.slug})`,
				})
			}
			return doc
		}
		await this.tagging.onRead({
			draft: this.globalDrafts.get(req)?.has(global.slug) ?? false,
			kind: 'global',
			op: { kind: 'findGlobal', slug: global.slug },
			overrideAccess,
			req,
			result: doc,
			slug: global.slug,
		})
		return doc
	}

	// ---------------------------------------------------------------- Local API (experimental)

	/** @description Wrap the instance's Local API read methods. Idempotent. */
	public patchLocalApi(payload: Payload): void {
		new LocalApiCache(this.runtime, (kind, slug) => this.readOptions(kind, slug)).patch(payload)
	}
}
