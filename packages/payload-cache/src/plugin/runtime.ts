import type { PayloadRequest } from 'payload'

import type {
	AfterOperationHook,
	BeforeOperationHook,
	DeletedDoc,
	EntityRef,
	StoredDoc,
} from './hook-types.js'
import { recordOf } from './hook-types.js'
import { isAutosave, isSkipped, RuntimeCore, snapshotOnce } from './runtime-core.js'
import { readCollectionSnapshot, readGlobalSnapshot } from './snapshot.js'

export type { RequestCacheContext } from './runtime-core.js'

const BULK_OPERATIONS = new Set(['delete', 'update'])
const WRITE_OPERATIONS = new Set([
	'create',
	'delete',
	'deleteByID',
	'duplicate',
	'renameFile',
	'restoreVersion',
	'update',
	'updateByID',
])

/** @description Per-config runtime: options, tagger, dispatcher, per-request state and write hooks. */
export class CacheRuntime extends RuntimeCore {
	// ---------------------------------------------------------------- hooks

	public beforeOperation: BeforeOperationHook = ({ args, collection, operation, req }) => {
		if (!req || isSkipped(req) || !this.collectionOptions(collection.slug)) {
			return args
		}
		const s = this.state(req)
		const a = recordOf(args)
		// BeforeOperation reports 'update'/'delete' for both single and bulk operations; only bulk
		// ones have a `where` and no `id`. afterOperation reports 'updateByID'/'deleteByID' for single.
		const hasWhere = Boolean(a?.where)
		const bulk =
			BULK_OPERATIONS.has(operation) && (a?.id === undefined || a.id === null) && hasWhere
		// @lat: [[write-side#Per-request batching#Failed operations]]
		if (bulk) {
			s.bulkDepth += 1
		} else if (operation === 'create' || BULK_OPERATIONS.has(operation)) {
			// A single write. A bulk operation that threw before its documents never ran
			// afterOperation; without this reset its count would defer this request's writes forever.
			s.bulkDepth = 0
		}
		if (operation === 'update' || operation === 'updateByID') {
			// Set or clear per operation, so a failed autosave cannot hide a later real edit.
			if (isAutosave(a, req)) {
				s.autosave.add(collection.slug)
			} else {
				s.autosave.delete(collection.slug)
			}
		}
		return args
	}

	public collectionBeforeChange = async <D>({
		collection,
		data,
		operation,
		originalDoc,
		req,
	}: {
		collection: EntityRef
		data: D
		operation: string
		originalDoc?: DeletedDoc
		req?: PayloadRequest
	}): Promise<D> => {
		if (!req || isSkipped(req) || !this.collectionOptions(collection.slug)) {
			return data
		}
		const s = this.state(req)
		if (s.autosave.has(collection.slug)) {
			return data
		}
		const id = originalDoc?.id
		if (operation === 'update' && id !== undefined) {
			await snapshotOnce(s, `${collection.slug}:${String(id)}`, async () =>
				readCollectionSnapshot(req.payload, req, collection.slug, id),
			)
		}
		return data
	}

	public collectionBeforeDelete = async ({
		collection,
		id,
		req,
	}: {
		collection: EntityRef
		id: number | string
		req?: PayloadRequest
	}): Promise<void> => {
		if (!req || isSkipped(req) || !this.collectionOptions(collection.slug)) {
			return
		}
		await snapshotOnce(this.state(req), `${collection.slug}:${String(id)}`, async () =>
			readCollectionSnapshot(req.payload, req, collection.slug, id),
		)
	}

	public collectionAfterChange = async ({
		collection,
		doc,
		operation,
		previousDoc,
		req,
	}: {
		collection: EntityRef
		doc: StoredDoc
		operation: 'create' | 'update'
		previousDoc?: unknown
		req?: PayloadRequest
	}): Promise<StoredDoc> => {
		if (!req || isSkipped(req)) {
			return doc
		}
		const opts = this.collectionOptions(collection.slug)
		if (!opts) {
			return doc
		}
		const s = this.state(req)
		if (s.autosave.has(collection.slug)) {
			return doc
		}
		const key = `${collection.slug}:${String(doc.id)}`
		const before =
			operation === 'create' ? null : await (s.before.get(key) ?? Promise.resolve(undefined))
		s.before.delete(key)
		const after = await readCollectionSnapshot(req.payload, req, collection.slug, doc.id)
		this.record(req, {
			after,
			before,
			entity: collection.slug,
			extra: opts.extraTags,
			immediate: opts.immediate === true,
			id: doc.id,
			kind: 'collection',
			operation,
			previousDoc,
			raw: doc,
		})
		if (s.bulkDepth === 0) {
			await this.flush(req)
		}
		return doc
	}

	public collectionAfterDelete = async ({
		collection,
		doc,
		id,
		req,
	}: {
		collection: EntityRef
		doc?: DeletedDoc
		id?: number | string
		req?: PayloadRequest
	}): Promise<DeletedDoc | undefined> => {
		if (!req || isSkipped(req)) {
			return doc
		}
		const opts = this.collectionOptions(collection.slug)
		if (!opts) {
			return doc
		}
		const s = this.state(req)
		const docId = id ?? doc?.id
		const key = `${collection.slug}:${String(docId)}`
		const before = await (s.before.get(key) ?? Promise.resolve(undefined))
		s.before.delete(key)
		this.record(req, {
			after: null,
			before: before === undefined ? doc : before,
			entity: collection.slug,
			extra: opts.extraTags,
			immediate: opts.immediate === true,
			id: docId,
			kind: 'collection',
			operation: 'delete',
			previousDoc: doc,
			raw: doc,
		})
		if (s.bulkDepth === 0) {
			await this.flush(req)
		}
		return doc
	}

	public afterOperation: AfterOperationHook = async ({ collection, operation, req, result }) => {
		if (!req || isSkipped(req) || !this.collectionOptions(collection.slug)) {
			return result
		}
		if (!WRITE_OPERATIONS.has(operation)) {
			return result
		}
		const s = this.state(req)
		if (BULK_OPERATIONS.has(operation) && s.bulkDepth > 0) {
			s.bulkDepth -= 1
		}
		s.autosave.delete(collection.slug)
		if (s.bulkDepth === 0) {
			await this.flush(req)
		}
		return result
	}

	public globalBeforeChange = async <D>({
		data,
		global,
		req,
	}: {
		data: D
		global: EntityRef
		req?: PayloadRequest
	}): Promise<D> => {
		if (!req || isSkipped(req) || !this.globalOptions(global.slug)) {
			return data
		}
		await snapshotOnce(this.state(req), `global:${global.slug}`, async () =>
			readGlobalSnapshot(req.payload, req, global.slug),
		)
		return data
	}

	public globalAfterChange = async <D>({
		doc,
		global,
		previousDoc,
		req,
	}: {
		doc: D
		global: EntityRef
		previousDoc?: unknown
		req?: PayloadRequest
	}): Promise<D> => {
		if (!req || isSkipped(req)) {
			return doc
		}
		const opts = this.globalOptions(global.slug)
		if (!opts) {
			return doc
		}
		const s = this.state(req)
		const key = `global:${global.slug}`
		const before = await (s.before.get(key) ?? Promise.resolve(undefined))
		s.before.delete(key)
		const after = await readGlobalSnapshot(req.payload, req, global.slug)
		this.record(req, {
			after,
			before,
			entity: global.slug,
			extra: opts.extraTags,
			immediate: opts.immediate === true,
			kind: 'global',
			operation: 'update',
			previousDoc,
			raw: doc,
		})
		await this.flush(req)
		return doc
	}
}
