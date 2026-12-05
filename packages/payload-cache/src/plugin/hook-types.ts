import type { PayloadRequest } from 'payload'

import type { Sort, Where } from '../core/query-tags.js'

/**
 * @description Structural views of what Payload hands the plugin's hooks. Payload 3 and 4 type their
 * hook arguments differently, and several values (operation args, documents) are typed `any`
 * there, so the hooks describe only the fields they read, as loosely as Payload may send them.
 */

/**
 * @description The request fields the hooks read. Both stay optional: a hook must not throw on a
 * request built without them.
 */
export interface RequestFields {
	context?: Record<string, unknown>
	query?: Record<string, unknown>
}

/** @description A collection or global config, as far as the hooks use it. */
export interface EntityRef {
	slug: string
}

/** @description A document after a write: Payload always returns its id. */
export type StoredDoc = Record<string, unknown> & { id: number | string }

/** @description A deleted document; a bulk delete may report it without one. */
export type DeletedDoc = Record<string, unknown> & { id?: number | string }

/** @description The operation arguments the hooks read, typed as Payload types them. */
export interface OperationArgs {
	currentDepth?: number
	draft?: boolean
	/** @description The field a `findDistinct` collects. */
	field?: string
	id?: number | string
	overrideAccess?: boolean
	/** @description Every operation carries its request, which keeps this type from being weak. */
	req?: unknown
	sort?: Sort
	trash?: boolean
	where?: Where
}

/** @description A collection's `beforeOperation` hook argument. */
interface BeforeOperationInput<A extends OperationArgs | undefined> {
	args: A
	collection: EntityRef
	operation: string
	req?: PayloadRequest
}

/** @description A collection's `afterOperation` hook argument. */
interface AfterOperationInput {
	args?: OperationArgs
	collection: EntityRef
	operation: string
	req?: PayloadRequest
	result: unknown
}

/**
 * @description The shape shared by the plugin's `beforeOperation` hooks, so the write and read hooks
 * fit in one hook list. Each returns the args it was given.
 */
export type BeforeOperationHook = <A extends OperationArgs | undefined>(
	input: BeforeOperationInput<A>,
) => A | Promise<A>

/**
 * @description The shape shared by the plugin's `afterOperation` hooks. Each returns the result it
 * was given, typed per operation.
 */
export type AfterOperationHook = <I extends AfterOperationInput>(input: I) => Promise<I['result']>

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/**
 * @description Operation arguments as a record of unknown values, or undefined when Payload passed
 * none.
 */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
	return isRecord(value) ? value : undefined
}
