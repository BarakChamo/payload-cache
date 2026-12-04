import type {
  InvalidationBatch,
  InvalidationProfile,
  InvalidationReport,
  Logger,
  Transport,
  TransportResult,
} from '../core/types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const JOB_TASK_SLUG = 'payload-cache-invalidate'

export interface DispatcherOptions {
  transport: Transport
  fallback: 'job' | 'log' | Transport
  profiles: { hard: InvalidationProfile; soft: InvalidationProfile }
  log: Logger
  onInvalidate?: (report: InvalidationReport) => Promise<void> | void
}

const inflight = new Set<Promise<unknown>>()

/**
 * Resolve when every background (after-commit) invalidation started so far has finished.
 * Useful at the end of scripts and in tests.
 */
export async function waitForInvalidations(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight])
}

export function track<T>(p: Promise<T>): Promise<T> {
  inflight.add(p)
  void p.finally(() => inflight.delete(p))
  // On Vercel, keep the function alive until background work finishes. This is what
  // `waitUntil` from @vercel/functions does, without requiring the package.
  try {
    const ctx = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.()
    ctx?.waitUntil?.(p)
  } catch {
    // Not on Vercel.
  }
  return p
}

const sleep = (ms: number) => new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))

/** Wait until Payload has committed (or rolled back) the transaction on `req`. */
export async function afterTransaction(req: any, timeoutMs = 30_000): Promise<void> {
  if (!req) return
  const deadline = Date.now() + timeoutMs
  // `commitTransaction` / `killTransaction` delete `req.transactionID` when they finish.
  // `initTransaction` first stores a Promise. When the adapter starts no transaction (SQLite by
  // default) that Promise resolves to nothing and stays on the request, so look at what it holds.
  while (req.transactionID !== undefined && req.transactionID !== null && Date.now() < deadline) {
    const id = req.transactionID
    if (id instanceof Promise) {
      const resolved = await Promise.race([id.catch(() => undefined), sleep(deadline - Date.now())])
      // No transaction was started (or starting one failed): nothing to wait for.
      if (!resolved && req.transactionID === id) return
      if (req.transactionID === id) await sleep(5)
      continue
    }
    await sleep(5)
  }
}

export class Dispatcher {
  constructor(private readonly options: DispatcherOptions) {}

  get transportName(): string {
    return this.options.transport.name
  }

  async dispatch(batch: InvalidationBatch, payload: any, req?: any): Promise<void> {
    if (batch.soft.length === 0 && batch.hard.length === 0) return
    const { transport } = this.options
    const ctx = { log: this.options.log, payload, profiles: this.options.profiles, req }

    const run = async (t: Transport): Promise<TransportResult> => {
      try {
        return await t.send(batch, ctx)
      } catch (error) {
        return { error, ok: false, reason: 'error' }
      }
    }

    if (transport.afterCommit) {
      // Background: the write's response must not wait for, nor fail because of, a remote call.
      void track(
        (async () => {
          await afterTransaction(req)
          const result = await run(transport)
          await this.finish(batch, transport.name, result, payload, req)
        })(),
      )
      return
    }

    const result = await run(transport)
    await this.finish(batch, transport.name, result, payload, req)
  }

  private async finish(
    batch: InvalidationBatch,
    transportName: string,
    result: TransportResult,
    payload: any,
    req: any,
  ): Promise<void> {
    const { fallback, log } = this.options
    if (result.ok) {
      log.debug(`invalidated ${batch.soft.length} soft + ${batch.hard.length} hard tags via ${transportName}`, {
        hard: batch.hard,
        soft: batch.soft,
      })
      await this.report({ batch, result, transport: transportName })
      return
    }

    const why =
      result.reason === 'no-request-scope'
        ? 'the write happened outside a request (script, migration, job runner)'
        : result.reason === 'unavailable'
          ? 'the transport is not available in this runtime'
          : `the transport failed: ${String((result as { error?: unknown }).error)}`

    if (fallback === 'log') {
      log.warn(
        `could not invalidate ${batch.soft.length + batch.hard.length} tags via ${transportName} because ${why}. ` +
          `Configure \`fallback\` (webhookTransport, vercelTransport or 'job') to handle these writes.`,
        { hard: batch.hard, soft: batch.soft },
      )
      await this.report({ batch, fallback: 'log', result, transport: transportName })
      return
    }

    if (fallback === 'job') {
      try {
        await payload.jobs.queue({
          input: { batch: JSON.parse(JSON.stringify(batch)) },
          overrideAccess: true,
          req,
          task: JOB_TASK_SLUG,
        })
        log.debug(`queued job ${JOB_TASK_SLUG} because ${why}`)
        await this.report({ batch, fallback: 'job', result, transport: transportName })
      } catch (error) {
        log.error(`failed to queue invalidation job: ${String(error)}`, { hard: batch.hard, soft: batch.soft })
      }
      return
    }

    const fb = fallback
    const runFallback = async () => {
      if (fb.afterCommit) await afterTransaction(req)
      let fbResult: TransportResult
      try {
        fbResult = await fb.send(batch, { log, payload, profiles: this.options.profiles, req })
      } catch (error) {
        fbResult = { error, ok: false, reason: 'error' }
      }
      if (!fbResult.ok) {
        log.error(`fallback ${fb.name} failed too: ${String((fbResult as { error?: unknown }).error ?? fbResult.reason)}`, {
          hard: batch.hard,
          soft: batch.soft,
        })
      } else {
        log.debug(`invalidated via fallback ${fb.name} because ${why}`)
      }
      await this.report({ batch, fallback: fb.name, result: fbResult, transport: transportName })
    }
    if (fb.afterCommit) void track(runFallback())
    else await runFallback()
  }

  private async report(report: InvalidationReport): Promise<void> {
    if (!this.options.onInvalidate) return
    try {
      await this.options.onInvalidate(report)
    } catch (error) {
      this.options.log.error(`onInvalidate threw: ${String(error)}`)
    }
  }
}
