/**
 * @description The tagging half of read caching: what a read hook does once it has decided a read
 * counts. Records tags for public API routes, attaches them inside `"use cache"`, and warns about
 * reads that are cached unsafely.
 */
import type { PayloadRequest } from 'payload'

import { isProduction } from '../core/env.js'
import { infoOnce, warnOnce } from '../core/logger.js'
import { readSharedOptions } from '../core/options.js'
import type { ReadTagResult } from '../core/read-tags.js'
import { computeReadTags, signedInTags } from '../core/read-tags.js'
import { getSchemaIndex } from '../core/schema.js'
import type { Logger } from '../core/types.js'
import { currentHttpScope, recordHttpRead } from './http-scope.js'
import type { WorkInfo } from './next-env.js'
import { capScopeLifetime, nextEnv } from './next-env.js'
import type { Kind, ReadEvent, ReadOptionsLookup } from './read-support.js'
import {
	adminRouteOf,
	anonymousCanRead,
	describe,
	isAdminRoute,
	readTagContext,
	uncachedReason,
} from './read-support.js'
import type { CacheRuntime } from './runtime.js'

/** @description What a skipped-access warning is about. */
export interface AccessCheck {
	kind: Kind
	overrideAccess: boolean | undefined
	req: PayloadRequest
	slug: string
	what: string
}

function warnUnsafe(log: Logger, event: ReadEvent): void {
	if (event.draft) {
		warnOnce(
			log,
			`auto-draft:${event.slug}`,
			`a "use cache" scope read ${event.slug} with draft: true. Drafts are then cached for every visitor ` +
				`and draft saves do not refresh them. Read drafts outside "use cache" (Next.js draft mode skips the cache).`,
		)
	}
	if (event.req.user && event.overrideAccess === false) {
		warnOnce(
			log,
			`auto-user:${event.slug}`,
			`a "use cache" scope read ${event.slug} as a logged-in user. The result depends on that user but is ` +
				`cached for every visitor. Read without a user (or use createCache, which reads as the public).`,
		)
	}
}

export class ReadTagging {
	private readonly runtime: CacheRuntime
	private readonly readOptions: ReadOptionsLookup
	/** @description Whether an anonymous visitor may read a collection or global, by `kind:slug`. */
	private readonly anonymousReadable = new Map<string, Promise<boolean>>()

	public constructor(runtime: CacheRuntime, readOptions: ReadOptionsLookup) {
		this.runtime = runtime
		this.readOptions = readOptions
	}

	/**
	 * @description Record a read: its tags into the public API route's scope, or onto the surrounding
	 * `"use cache"` scope.
	 */
	public async onRead(event: ReadEvent): Promise<void> {
		const opts = this.readOptions(event.kind, event.slug)
		const scope = currentHttpScope()
		if (scope) {
			// Payload's auth looks the caller up; the route tags that document itself.
			if (
				scope.caller !== undefined &&
				event.op.kind === 'findByID' &&
				`${event.slug}:${String(event.op.id)}` === scope.caller
			) {
				return
			}
			const reason = uncachedReason(event, opts, scope.allowUsers)
			const http = opts?.http ?? null
			if (reason === undefined) {
				const { tags } = this.tagsFor(event)
				const own = event.req.user
					? signedInTags(
							this.runtime.tagger,
							getSchemaIndex(event.req.payload.config).collections.keys(),
							event.op,
							tags,
						)
					: []
				recordHttpRead(scope, { http, tags: [...tags, ...own] })
			} else {
				recordHttpRead(scope, { http, reason, tags: [] })
			}
			return
		}
		if (opts?.tag !== true) {
			return
		}
		const work = await nextEnv().work()
		// LocalApi caches render reads itself; only plain `tag` leaves them uncached.
		if (work.kind === 'render' && !opts.localApi) {
			this.noticeUncached(event, work.route)
		}
		await this.tagInScope(event, work)
	}

	/**
	 * @description A read of an opted-in collection while rendering a page, outside `"use cache"`: Next.js does
	 * not cache it, so the page renders on every request. Easy to miss after turning on `read.tag`,
	 * so say it once per route and collection in development (always in debug mode).
	 */
	private noticeUncached(event: ReadEvent, route: string | undefined): void {
		const payload = event.req.payload
		if (route === undefined || route === '' || isAdminRoute(route, adminRouteOf(payload.config))) {
			return
		}
		const log = this.runtime.log(payload)
		const message =
			`${describe(event.op)} on ${route} ran outside "use cache", so it is not cached and the page renders on every request. ` +
			`Move it into a "use cache" function or component to cache the page (see docs/caching-pages.md).`
		if (isProduction()) {
			log.debug(message)
		} else {
			infoOnce(log, `uncached:${route}:${event.slug}`, message)
		}
	}

	/**
	 * @description Attach the read's tags when it runs inside a `"use cache"` scope; otherwise do
	 * nothing.
	 */
	public async tagInScope(event: ReadEvent, known?: WorkInfo): Promise<void> {
		const work = known ?? (await nextEnv().work())
		if (work.kind !== 'cache-scope') {
			return
		}
		const next = await nextEnv().loadCache()
		if (!next?.cacheTag) {
			return
		}
		const log = this.runtime.log(event.req.payload)
		if (event.result !== null) {
			warnUnsafe(log, event)
		}
		await this.warnSkippedAccess({
			kind: event.kind,
			overrideAccess: event.overrideAccess,
			req: event.req,
			slug: event.slug,
			what: describe(event.op),
		})
		const { tags } = this.tagsFor(event)
		// Inside a cache scope cacheTag does not throw; a failure here is a Next.js change.
		next.cacheTag(...tags)
		await capScopeLifetime(readSharedOptions(event.req.payload.config).maxAge, next.cacheLife, log)
		log.debug(`tagged ${describe(event.op)} [auto] ${tags.length} tags`, { tags })
	}

	private tagsFor(event: ReadEvent): ReadTagResult {
		return computeReadTags(
			readTagContext(this.runtime.tagger, event.req.payload, event.req.locale),
			event.op,
			event.result,
		)
	}

	/**
	 * @description With `overrideAccess: true` (the Local API default in Payload 3) a read skips
	 * access control, and a cached result is shared with every visitor. Warn once per collection or
	 * global when that skipped access control would not have let an anonymous visitor read it.
	 * Collections readable by anyone (`access.read` returns true without a user) stay quiet.
	 */
	public async warnSkippedAccess({
		kind,
		overrideAccess,
		req,
		slug,
		what,
	}: AccessCheck): Promise<void> {
		if (overrideAccess === false) {
			return
		}
		const key = `${kind}:${slug}`
		let readable = this.anonymousReadable.get(key)
		if (!readable) {
			readable = anonymousCanRead(req.payload, kind, slug, req)
			this.anonymousReadable.set(key, readable)
		}
		if (await readable) {
			return
		}
		warnOnce(
			this.runtime.log(req.payload),
			`auto-access:${key}`,
			`${what} was cached with overrideAccess: true (the Local API default in Payload 3), which skips ${slug}'s read access, ` +
				`and the cached result is shared with every visitor. Pass overrideAccess: false to read as an anonymous ` +
				`visitor (createCache does this for you).`,
		)
	}
}
