/* Shared helpers for the e2e harness: logging, JSON access, polling, result recording. */

export const sleep = async (ms: number) =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, ms)
	})

export function log(...args: unknown[]) {
	const t = new Date().toISOString().slice(11, 23)
	console.log(`[${t}]`, ...args)
}

// ------------------------------------------------------------------ untyped values (JSON, errors)

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** @description `value[key]` when `value` is an object (or array), otherwise undefined. */
export function field(value: unknown, key: string): unknown {
	return isRecord(value) ? value[key] : undefined
}

/** @description The value, or an error naming what was missing. */
export function defined<T>(value: T | undefined, what: string): T {
	if (value === undefined) {
		throw new Error(`missing ${what}`)
	}
	return value
}

// ------------------------------------------------------------------ polling + results

export interface PollResult<T> {
	ok: boolean
	attempts: number
	ms: number
	firstOk: boolean
	last: T
}

/**
 * @description Request until `check` passes (bounded): stale-while-revalidate may serve old content
 * first.
 */
export async function poll<T>(
	fetcher: () => Promise<T>,
	check: (value: T) => boolean,
	opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<PollResult<T>> {
	const started = Date.now()
	const timeout = opts.timeoutMs ?? 15_000
	let attempts = 0
	for (;;) {
		attempts += 1
		const value = await fetcher()
		if (check(value)) {
			return { attempts, firstOk: attempts === 1, last: value, ms: Date.now() - started, ok: true }
		}
		if (Date.now() - started > timeout) {
			return { attempts, firstOk: false, last: value, ms: Date.now() - started, ok: false }
		}
		await sleep(opts.intervalMs ?? 150)
	}
}

export interface CheckRecord {
	scenario: string
	name: string
	ok: boolean
	detail?: string
	ms?: number
	attempts?: number
}

export class Results {
	public checks: CheckRecord[] = []
	public timings: Record<string, number> = {}
	public notes: string[] = []
	public scenario = ''

	public check(
		name: string,
		ok: boolean,
		detail?: string,
		extra: { ms?: number; attempts?: number } = {},
	) {
		this.checks.push({ detail, name, ok, scenario: this.scenario, ...extra })
		const timing = extra.ms === undefined ? '' : ` (${extra.attempts ?? '?'} req, ${extra.ms} ms)`
		const why = detail ?? ''
		log(
			`${ok ? 'PASS' : 'FAIL'} [${this.scenario}] ${name}${timing}${!ok && why ? ` -- ${why}` : ''}`,
		)
		return ok
	}

	/** @description Eventual freshness after a soft (stale-while-revalidate) invalidation. */
	public eventually<T>(name: string, r: PollResult<T>, detail?: (last: T) => string) {
		return this.check(name, r.ok, r.ok ? undefined : detail?.(r.last), {
			attempts: r.attempts,
			ms: r.ms,
		})
	}

	/** @description Fresh on the very first request (hard / immediate invalidation). */
	public immediately<T>(name: string, r: PollResult<T>, detail?: (last: T) => string) {
		// E2E_IMMEDIATE_GRACE_MS (remote runs): Vercel can serve the previous version to a request
		// Or two right after a purge, even with { expire: 0 } or dangerously-delete. Within the grace
		// Window this passes, and is recorded as a note.
		const grace = Number(process.env.E2E_IMMEDIATE_GRACE_MS ?? 0)
		if (!r.firstOk && r.ok && r.ms <= grace) {
			this.notes.push(
				`[${this.scenario}] ${name}: fresh after ${r.attempts} requests (${r.ms} ms), within the ${grace} ms platform grace window`,
			)
			return this.check(name, true, undefined, { attempts: r.attempts, ms: r.ms })
		}
		return this.check(
			name,
			r.firstOk,
			r.firstOk
				? undefined
				: `fresh only after ${r.attempts} requests${r.ok ? '' : ' (never)'}: ${detail?.(r.last) ?? ''}`,
			{
				attempts: r.attempts,
				ms: r.ms,
			},
		)
	}

	public get passed() {
		return this.checks.filter((c) => c.ok).length
	}

	public get failed() {
		return this.checks.filter((c) => !c.ok).length
	}
}
