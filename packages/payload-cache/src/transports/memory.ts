import type { InvalidationBatch, Transport, TransportResult } from '../core/types.js'

export interface MemoryTransport extends Transport {
  /** Every batch received, in order. */
  batches: InvalidationBatch[]
  /** All soft tags received so far. */
  readonly soft: Set<string>
  /** All hard tags received so far. */
  readonly hard: Set<string>
  /** All tags (soft and hard). */
  readonly all: Set<string>
  clear(): void
}

/** Records batches instead of sending them. For tests and for debugging tag decisions. */
export function memoryTransport(options: { result?: TransportResult } = {}): MemoryTransport {
  const batches: InvalidationBatch[] = []
  const collect = (key: 'hard' | 'soft') => new Set(batches.flatMap((b) => b[key]))
  return {
    get all() {
      return new Set([...collect('soft'), ...collect('hard')])
    },
    batches,
    clear() {
      batches.length = 0
    },
    get hard() {
      return collect('hard')
    },
    name: 'memory',
    async send(batch) {
      batches.push(batch)
      return options.result ?? { ok: true }
    },
    get soft() {
      return collect('soft')
    },
  }
}
