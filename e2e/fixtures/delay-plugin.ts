import type { Plugin } from 'payload'

/**
 * E2E-only (injected into the work copy by e2e/run.ts, never part of the examples):
 * widens the race windows the Q5 hammer looks for.
 * - E2E_WRITE_DELAY_MS: sleep in posts' afterOperation, i.e. after payload-cache's afterChange
 *   hook has called revalidateTag and BEFORE Payload commits the transaction.
 * - E2E_READ_DELAY_MS: sleep in posts' afterRead for anonymous reads (slow cache fills).
 */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const e2eDelay = (): Plugin => (config) => {
  const write = Number(process.env.E2E_WRITE_DELAY_MS || 0)
  const read = Number(process.env.E2E_READ_DELAY_MS || 0)
  if (!write && !read) return config
  return {
    ...config,
    collections: (config.collections ?? []).map((collection) =>
      collection.slug !== 'posts'
        ? collection
        : {
            ...collection,
            hooks: {
              ...collection.hooks,
              afterOperation: [
                ...(collection.hooks?.afterOperation ?? []),
                async ({ operation, result }) => {
                  if (write && ['create', 'update', 'updateByID'].includes(operation)) await sleep(write)
                  return result
                },
              ],
              afterRead: [
                ...(collection.hooks?.afterRead ?? []),
                async ({ doc, req }) => {
                  if (read && !req.user) await sleep(read)
                  return doc
                },
              ],
            },
          },
    ),
  }
}
