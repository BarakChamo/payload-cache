import type { JsonObject, Payload, PayloadRequest } from 'payload'

import { envFlag } from '../core/env.js'
import { isRecord } from '../core/guards.js'
import { createLogger } from '../core/logger.js'
import type { CollectionCacheOptions, PayloadCacheOptions } from '../core/options.js'
import { isTrackedByDefault, usesSignedInReads } from '../core/options.js'
import { getSchemaIndex } from '../core/schema.js'
import type { Tagger } from '../core/tags.js'
import { createTagger } from '../core/tags.js'
import type { InvalidationBatch, Logger } from '../core/types.js'
import type { VersionMapScope } from '../core/version-filter.js'
import type { ChangeEvent, WriteInput } from '../core/write-tags.js'
import { computeWriteTags, unknownWriteTags } from '../core/write-tags.js'
import { nextTransport } from '../transports/next.js'
import { Dispatcher } from './dispatcher.js'
import type { RequestFields } from './hook-types.js'

/** @description A document as `extraTags` receives it, or undefined when there is none. */
function jsonObject(value: unknown): JsonObject | undefined {
	return isRecord(value) ? value : undefined
}

/**
 * @description A stored document as the snapshots read it: null when absent, undefined when
 * unreadable.
 */
export type Snapshot = null | Record<string, unknown> | undefined

export interface RequestState {
	before: Map<string, Promise<Snapshot>>
	soft: Set<string>
	hard: Set<string>
	events: ChangeEvent[]
	immediate: boolean
	/** @description Open bulk operations (`update`/`delete` with `where`) on this request. */
	bulkDepth: number
	/** @description Collections whose current operation is an autosave (never changes public state). */
	autosave: Set<string>
}

export type RequestCacheContext = false | { immediate?: boolean; skip?: boolean }

/** @description What a hook recorded about one write, before its tags are computed. */
export interface RecordInput {
	after: Snapshot
	before: Snapshot
	entity: string
	extra: CollectionCacheOptions['extraTags']
	immediate: boolean
	id?: number | string
	kind: 'collection' | 'global'
	operation: 'create' | 'delete' | 'update'
	previousDoc: unknown
	raw: unknown
}

export type PurgeScope =
	| { all: true }
	| { collection: string; id?: number | string }
	| { global: string }
	| { tags: string[] }

/** @description The request's `context.payloadCache` value, unchecked: callers may pass anything. */
function cacheContextOf(req: RequestFields | undefined): unknown {
	return req?.context?.payloadCache
}

/** @description Whether the request opted out of invalidation (`false` or `{ skip: true }`). */
export function isSkipped(req: RequestFields | undefined): boolean {
	const ctx = cacheContextOf(req)
	return ctx === false || (isRecord(ctx) && ctx.skip === true)
}

/**
 * @description Read the stored state of a document once per request and key, before the write
 * changes it.
 */
export async function snapshotOnce(
	s: RequestState,
	key: string,
	read: () => Promise<Snapshot>,
): Promise<void> {
	if (!s.before.has(key)) {
		const p = read()
		s.before.set(key, p)
		await p
	}
}

/** @description Whether this write is an autosave, from its args or the REST query string. */
export function isAutosave(args: Record<string, unknown> | undefined, req: RequestFields): boolean {
	return args?.autosave === true || req.query?.autosave === 'true' || req.query?.autosave === true
}

/** @description Per-config runtime: options, tagger, dispatcher and per-request state. */
export class RuntimeCore {
	public readonly tagger: Tagger
	public readonly options: PayloadCacheOptions
	private readonly states = new WeakMap<object, RequestState>()
	private readonly dispatcherFor = new WeakMap<object, Dispatcher>()
	private readonly debug: boolean

	private readonly versionMapScope: VersionMapScope | undefined

	public constructor(options: PayloadCacheOptions) {
		this.options = options
		this.tagger = createTagger({ namespace: options.namespace, prefix: options.prefix })
		this.debug = options.debug ?? envFlag('PAYLOAD_CACHE_DEBUG')
		if (options.versionMap) {
			this.versionMapScope = {
				base: this.tagger.base,
				collections: new Set(options.versionMap.collections ?? []),
				globals: new Set(options.versionMap.globals ?? []),
			}
		}
	}

	public log(payload: null | Pick<Payload, 'logger'> | undefined): Logger {
		return createLogger(payload?.logger, this.debug)
	}

	public dispatcher(payload: Payload): Dispatcher {
		let d = this.dispatcherFor.get(payload)
		if (!d) {
			d = new Dispatcher({
				fallback: this.options.fallback ?? 'log',
				log: this.log(payload),
				onInvalidate: this.options.onInvalidate,
				profiles: {
					hard: this.options.profiles?.hard ?? { expire: 0 },
					soft: this.options.profiles?.soft ?? 'max',
				},
				transport: this.options.transport ?? nextTransport(),
				versionMap:
					this.options.versionMap && this.versionMapScope
						? { scope: this.versionMapScope, store: this.options.versionMap.store }
						: undefined,
			})
			this.dispatcherFor.set(payload, d)
		}
		return d
	}

	public collectionOptions(slug: string): CollectionCacheOptions | null {
		const entry = this.options.collections?.[slug]
		if (entry === false) {
			return null
		}
		if (entry === true) {
			return {}
		}
		if (entry && typeof entry === 'object') {
			return entry.enabled === false ? null : entry
		}
		return this.options.trackByDefault !== false && isTrackedByDefault(slug) ? {} : null
	}

	public globalOptions(slug: string): CollectionCacheOptions | null {
		const entry = this.options.globals?.[slug]
		if (entry === false) {
			return null
		}
		if (entry === true || entry === undefined) {
			return entry === undefined && this.options.trackByDefault === false ? null : {}
		}
		return entry.enabled === false ? null : entry
	}

	public state(req: PayloadRequest): RequestState {
		let s = this.states.get(req)
		if (!s) {
			s = {
				autosave: new Set(),
				before: new Map(),
				bulkDepth: 0,
				events: [],
				hard: new Set(),
				immediate: false,
				soft: new Set(),
			}
			this.states.set(req, s)
		}
		const ctx = cacheContextOf(req)
		if (isRecord(ctx) && Boolean(ctx.immediate)) {
			s.immediate = true
		}
		return s
	}

	/** @description Send everything recorded on this request so far. */
	public async flush(req: PayloadRequest): Promise<void> {
		const s = this.states.get(req)
		if (!s || (s.soft.size === 0 && s.hard.size === 0)) {
			return
		}
		for (const t of s.hard) {
			s.soft.delete(t)
		}
		const batch: InvalidationBatch = {
			events: s.events.splice(0),
			hard: [...s.hard],
			immediate: s.immediate || undefined,
			reason: 'write',
			soft: [...s.soft],
		}
		s.soft.clear()
		s.hard.clear()
		await this.dispatcher(req.payload).dispatch(batch, req.payload, req)
	}

	/** @description Purge by scope (admin panel, endpoint, scripts). */
	public async purge(
		payload: Payload,
		req: PayloadRequest | undefined,
		scope: PurgeScope,
		hard = false,
	): Promise<string[]> {
		let tags: string[]
		if ('all' in scope) {
			tags = [this.tagger.all()]
		} else if ('tags' in scope) {
			tags = scope.tags
		} else if ('global' in scope) {
			tags = [this.tagger.global(scope.global)]
		} else if (scope.id === undefined) {
			tags = [this.tagger.scope(scope.collection)]
		} else {
			const index = getSchemaIndex(payload.config)
			tags = [this.tagger.doc(scope.collection, scope.id)]
			for (const l of index.locales?.codes ?? []) {
				tags.push(this.tagger.doc(scope.collection, scope.id, l))
			}
		}
		const batch: InvalidationBatch = {
			events: [],
			hard: hard ? tags : [],
			reason: 'manual',
			soft: hard ? [] : tags,
		}
		await this.dispatcher(payload).dispatch(batch, payload, req)
		return tags
	}

	protected record(req: PayloadRequest, input: RecordInput): void {
		const payload = req.payload
		const index = getSchemaIndex(payload.config)
		const entity =
			input.kind === 'collection'
				? index.collections.get(input.entity)
				: index.globals.get(input.entity)
		if (!entity) {
			return
		}
		const s = this.state(req)
		const localeTags = this.options.localeTags ?? Boolean(index.locales)
		const log = this.log(payload)
		const name = `${input.kind} ${input.entity}${input.id === undefined ? '' : `:${input.id}`}`

		// @lat: [[write-side#Signed-in reads]]
		if (usesSignedInReads(this.options)) {
			s.hard.add(this.tagger.signedIn(input.kind, input.entity))
		}

		if (input.before === undefined || input.after === undefined) {
			// @lat: [[write-side#Public snapshots#Unreadable snapshots]]
			log.warn(`could not read the ${input.kind} ${input.entity} snapshot; invalidating coarsely`)
			// The tagger stringifies the id; a collection write always carries one.
			const id = input.id === undefined ? undefined : String(input.id)
			for (const t of unknownWriteTags(this.tagger, input.kind, input.entity, id, index)) {
				s.hard.add(t)
			}
			return
		}

		const write: WriteInput = {
			after: input.after,
			before: input.before,
			entity,
			id: input.id,
			operation: input.operation,
		}
		const result = computeWriteTags({ index, localeTags, tagger: this.tagger }, write)
		if (!result.event) {
			log.debug(`no public change for ${name}`)
			return
		}
		// Collections marked `immediate` never serve stale: every tag goes to the hard profile.
		const lenient = input.immediate ? s.hard : s.soft
		for (const t of result.soft) {
			lenient.add(t)
		}
		for (const t of result.hard) {
			s.hard.add(t)
		}
		s.events.push(result.event)

		const extra = input.extra
		if (extra) {
			const names =
				typeof extra === 'function'
					? extra({ doc: jsonObject(input.raw), previousDoc: jsonObject(input.previousDoc) })
					: extra
			for (const tagName of names) {
				lenient.add(this.tagger.custom(tagName))
			}
		}
		log.debug(`${result.event.kind} ${name}`, {
			hard: [...result.hard],
			paths: result.event.paths,
			soft: [...result.soft],
		})
	}
}
