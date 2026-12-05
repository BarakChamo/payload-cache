/**
 * @description `read.localApi` (experimental): `payload.find` & co. called while rendering a page are
 * wrapped in `unstable_cache` with collection-level tags.
 */
import type { Payload } from 'payload'

import { isRecord } from '../core/guards.js'
import { stableStringify } from '../core/hash.js'
import { preReadTags } from '../core/read-tags.js'
import type { OperationArgs } from './hook-types.js'
import { nextEnv } from './next-env.js'
import type { Kind, ReadOptionsLookup } from './read-support.js'
import {
	adminRouteOf,
	describe,
	isAdminRoute,
	isOwnRead,
	localReadOperation,
	READ_CONTEXT_KEY,
	readTagContext,
} from './read-support.js'
import type { CacheRuntime } from './runtime.js'

const PATCHED = Symbol.for('payload-cache.local-api-patched')

const METHODS = ['find', 'findByID', 'count', 'findGlobal'] as const

type Method = (typeof METHODS)[number]

/** @description A Local API read method, as far as the wrapper calls it. */
type ReadMethod = (args: unknown) => Promise<unknown>

/** @description The arguments of a Local API read, as far as the wrapper reads them. */
interface LocalReadArgs extends OperationArgs {
	collection?: unknown
	context?: Record<string, unknown>
	depth?: number
	locale?: unknown
	showHiddenFields?: unknown
	slug?: unknown
	user?: unknown
}

function isReadMethod(value: unknown): value is ReadMethod {
	return typeof value === 'function'
}

/** @description Any object passes: Payload validates the arguments, the wrapper only reads them. */
function isLocalReadArgs(value: unknown): value is LocalReadArgs {
	return isRecord(value)
}

/**
 * @description Reads that depend on who asks, or that run inside another operation, are never
 * cached.
 */
function localApiEligible(args: LocalReadArgs): boolean {
	const personal = Boolean(args.req) || Boolean(args.user)
	if (personal || args.draft === true || args.showHiddenFields === true) {
		return false
	}
	return !isOwnRead(args)
}

function defaultDepthOf(config: { defaultDepth?: number }): number {
	return config.defaultDepth ?? 2
}

/** @description Wraps a Payload instance's Local API read methods in `unstable_cache`. */
export class LocalApiCache {
	private readonly runtime: CacheRuntime
	private readonly readOptions: ReadOptionsLookup

	public constructor(runtime: CacheRuntime, readOptions: ReadOptionsLookup) {
		this.runtime = runtime
		this.readOptions = readOptions
	}

	/** @description Wrap the instance's Local API read methods. Idempotent. */
	public patch(payload: Payload): void {
		const patched: unknown = Reflect.get(payload, PATCHED)
		if (patched === true) {
			return
		}
		Reflect.set(payload, PATCHED, true)
		const adminRoute = adminRouteOf(payload.config)
		for (const method of METHODS) {
			const original: unknown = Reflect.get(payload, method)
			if (isReadMethod(original)) {
				const bound = original.bind(payload)
				const wrapped: ReadMethod = async (args) =>
					this.cachedRead({ adminRoute, args, method, original: bound, payload })
				Reflect.set(payload, method, wrapped)
			}
		}
	}

	private async cachedRead({
		adminRoute,
		args,
		method,
		original,
		payload,
	}: {
		adminRoute: string
		args: unknown
		method: Method
		original: ReadMethod
		payload: Payload
	}): Promise<unknown> {
		if (!isLocalReadArgs(args) || !localApiEligible(args)) {
			return original(args)
		}
		const kind: Kind = method === 'findGlobal' ? 'global' : 'collection'
		const slug = kind === 'global' ? args.slug : args.collection
		if (typeof slug !== 'string') {
			return original(args)
		}
		const opts = this.readOptions(kind, slug)
		if (!opts?.localApi) {
			return original(args)
		}
		const work = await nextEnv().work()
		if (work.kind !== 'render' || isAdminRoute(work.route, adminRoute)) {
			return original(args)
		}
		const next = await nextEnv().loadCache()
		if (!next?.unstable_cache) {
			return original(args)
		}

		const op = localReadOperation(method, slug, args)
		const ctx = readTagContext(this.runtime.tagger, payload, args.locale)
		const tags = preReadTags(ctx, op, args.depth ?? defaultDepthOf(payload.config))
		const key = [this.runtime.tagger.base, 'local-api', method, stableStringify(args)]
		const run = async () =>
			original({ ...args, context: { ...args.context, [READ_CONTEXT_KEY]: 'local-api' } })
		this.runtime
			.log(payload)
			.debug(`cached ${describe(op)} [local-api] ${tags.length} tags`, { tags })
		return next.unstable_cache(run, key, { revalidate: opts.localApi.revalidate, tags })()
	}
}
