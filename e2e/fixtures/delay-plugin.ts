import type { CollectionAfterReadHook, CollectionConfig, Plugin, TypeWithID } from 'payload'

/**
 * @description E2E-only (injected into the work copy by e2e/run.ts, never part of the examples):
 * widens the race windows the Q5 hammer looks for.
 *
 * - E2E_WRITE_DELAY_MS: sleep in posts' afterOperation, i.e. after payload-cache's afterChange hook
 *   has called revalidateTag and BEFORE Payload commits the transaction.
 * - E2E_READ_DELAY_MS: sleep in posts' afterRead for anonymous reads (slow cache fills).
 */
const sleep = async (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})

function withDelays(collection: CollectionConfig, write: number, read: number): CollectionConfig {
	const delayAnonymousReads: CollectionAfterReadHook<TypeWithID> = async ({ doc, req }) => {
		if (read && !req.user) {
			await sleep(read)
		}
		return doc
	}
	return {
		...collection,
		hooks: {
			...collection.hooks,
			afterOperation: [
				...(collection.hooks?.afterOperation ?? []),
				// oxlint-disable-next-line typescript/no-deprecated -- `operation` is the discriminant of Payload's afterOperation args; one union member ('read') is deprecated, so any read of it is flagged
				async ({ operation, result }) => {
					// Passed through untouched; its type depends on the operation.
					const unchanged: unknown = result
					if (write && ['create', 'update', 'updateByID'].includes(operation)) {
						await sleep(write)
					}
					return unchanged
				},
			],
			afterRead: [...(collection.hooks?.afterRead ?? []), delayAnonymousReads],
		},
	}
}

export const e2eDelay = (): Plugin => (config) => {
	const write = Number(process.env.E2E_WRITE_DELAY_MS ?? 0)
	const read = Number(process.env.E2E_READ_DELAY_MS ?? 0)
	if (!write && !read) {
		return config
	}
	return {
		...config,
		collections: (config.collections ?? []).map((collection) =>
			collection.slug === 'posts' ? withDelays(collection, write, read) : collection,
		),
	}
}
