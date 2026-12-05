/* Shared helpers for the e2e harness: processes, HTTP, markers, polling, result recording. */
import { spawn, execFileSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'

export const sleep = async (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function log(...args: unknown[]) {
	const t = new Date().toISOString().slice(11, 23)
	console.log(`[${t}]`, ...args)
}

// ------------------------------------------------------------------ processes

export function run(
	cmd: string,
	args: string[],
	opts: { cwd: string; env?: Record<string, string>; logFile?: string; quiet?: boolean },
) {
	const started = Date.now()
	try {
		const out = execFileSync(cmd, args, {
			cwd: opts.cwd,
			encoding: 'utf8',
			env: { ...process.env, ...opts.env },
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe'],
		})
		if (opts.logFile) {
			fs.appendFileSync(opts.logFile, `$ ${cmd} ${args.join(' ')}\n${out}\n`)
		}
		return { ms: Date.now() - started, out }
	} catch (error: any) {
		const out = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
		if (opts.logFile) fs.appendFileSync(opts.logFile, `$ ${cmd} ${args.join(' ')}\n${out}\n`)
		throw new Error(
			`${cmd} ${args.join(' ')} failed (exit ${error.status}):\n${out.slice(-4000)}`,
			{ cause: error },
		)
	}
}

export async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer()
		srv.unref()
		srv.on('error', reject)
		srv.listen(0, '127.0.0.1', () => {
			const { port } = srv.address() as net.AddressInfo
			srv.close(() => {
				resolve(port)
			})
		})
	})
}

export interface Server {
	base: string
	proc: ChildProcess
	logFile: string
	stop(): Promise<void>
}

export async function startServer(
	cwd: string,
	env: Record<string, string>,
	logFile: string,
): Promise<Server> {
	const port = await freePort()
	const out = fs.openSync(logFile, 'a')
	const proc = spawn('npx', ['next', 'start', '-p', String(port)], {
		cwd,
		detached: true,
		env: { ...process.env, ...env, PORT: String(port) },
		stdio: ['ignore', out, out],
	})
	const base = `http://localhost:${port}`
	const deadline = Date.now() + 60_000
	for (;;) {
		if (proc.exitCode !== null) {
			throw new Error(`next start exited (${proc.exitCode}); see ${logFile}`)
		}
		try {
			const res = await fetch(`${base}/api/users/me`, { signal: AbortSignal.timeout(5000) })
			if (res.status < 500) {
				break
			}
		} catch {
			// Not up yet
		}
		if (Date.now() > deadline) {
			throw new Error(`next start did not become ready; see ${logFile}`)
		}
		await sleep(250)
	}
	return {
		base,
		logFile,
		proc,
		async stop() {
			if (proc.exitCode !== null) {
				return
			}
			try {
				process.kill(-proc.pid!, 'SIGTERM')
			} catch {
				// Already gone
			}
			for (let i = 0; i < 40 && proc.exitCode === null; i++) {
				await sleep(100)
			}
			if (proc.exitCode === null) {
				try {
					process.kill(-proc.pid!, 'SIGKILL')
				} catch {
					// Gone
				}
			}
		},
	}
}

// ------------------------------------------------------------------ HTTP + page parsing

export interface Page {
	status: number
	html: string
	ms: number
	cache: string | null
	/**
	 * @description Vercel's `x-vercel-cache` (HIT, MISS, STALE, PRERENDER, …), when deployed on
	 * Vercel.
	 */
	vercelCache: string | null
	markers: Record<string, number>
	setCookie: string[]
	location: string | null
	headers: Headers
}

const MARKER = /data-rendered-at="(\d+)" data-marker="([\w-]+)"/g

export function parseMarkers(html: string): Record<string, number> {
	const out: Record<string, number> = {}
	for (const m of html.matchAll(MARKER)) {
		if (!(m[2]! in out)) out[m[2]!] = Number(m[1])
	}
	return out
}

export async function get(
	base: string,
	path: string,
	init: { cookie?: string; headers?: Record<string, string> } = {},
): Promise<Page> {
	// GETs are safe to repeat: retry dropped connections (flaky networks on remote runs).
	for (let attempt = 1; ; attempt++) {
		try {
			return await getOnce(base, path, init)
		} catch (error) {
			const transient = error instanceof TypeError || (error as Error)?.name === 'TimeoutError'
			if (attempt >= 3 || !transient) {
				throw error
			}
			await new Promise((r) => setTimeout(r, 250 * attempt))
		}
	}
}

async function getOnce(
	base: string,
	path: string,
	init: { cookie?: string; headers?: Record<string, string> },
): Promise<Page> {
	const started = Date.now()
	const res = await fetch(base + path, {
		headers: { ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers },
		redirect: 'manual',
		signal: AbortSignal.timeout(60_000),
	})
	const html = await res.text()
	return {
		cache: res.headers.get('x-nextjs-cache'),
		headers: res.headers,
		vercelCache: res.headers.get('x-vercel-cache'),
		html,
		location: res.headers.get('location'),
		markers: parseMarkers(html),
		ms: Date.now() - started,
		setCookie: res.headers.getSetCookie(),
		status: res.status,
	}
}

const unescape = (s: string) =>
	s
		.replaceAll('&amp;', '&')
		.replaceAll('&quot;', '"')
		.replaceAll('&#x27;', "'")
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')

export const text = (html: string, testid: string): null | string => {
	const m = new RegExp(`data-testid="${testid}"[^>]*>([^<]*)<`).exec(html)
	return m ? unescape(m[1]!) : null
}

/** @description Slugs listed in the first post list on the page. */
export const listedSlugs = (html: string): string[] => {
	const start = html.indexOf('data-testid="post-list"')
	if (start === -1) {
		return []
	}
	const end = html.indexOf('</ul>', start)
	return [...html.slice(start, end).matchAll(/data-slug="([^"]+)"/g)].map((m) => m[1]!)
}

/**
 * @description A 404 page: status 404, or (first visit to an unknown URL with Partial Prefetching)
 * a 200 shell that streams notFound().
 */
export const isNotFound = (p: Page) =>
	p.status === 404 || p.html.includes('NEXT_HTTP_ERROR_FALLBACK;404')

// ------------------------------------------------------------------ Payload REST

export class Api {
	token = ''
	readonly base: string
	constructor(base: string) {
		this.base = base
	}

	async login(email: string, password: string) {
		const res = await this.req('POST', '/api/users/login', { email, password })
		this.token = res.token
	}

	get cookie() {
		return `payload-token=${this.token}`
	}

	/** @description Minimum gap between writes (non-GET), e.g. to stay under a purge API's rate limit. */
	writeGapMs = 0

	async req(method: string, path: string, body?: unknown): Promise<any> {
		if (method !== 'GET' && this.writeGapMs > 0) {
			const wait = this.lastWriteAt + this.writeGapMs - Date.now()
			if (wait > 0) {
				await sleep(wait)
			}
		}
		const started = Date.now()
		const send = async () =>
			fetch(this.base + path, {
				body: body === undefined ? undefined : JSON.stringify(body),
				headers: {
					'content-type': 'application/json',
					...(this.token ? { authorization: `JWT ${this.token}` } : {}),
				},
				method,
				signal: AbortSignal.timeout(60_000),
			})
		let res: Response
		try {
			res = await send()
		} catch (error) {
			// Retry once when the connection failed before the request was sent (flaky networks).
			const code = (error as { cause?: { code?: string } })?.cause?.code
			if (
				!(error instanceof TypeError) ||
				!['ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED'].includes(code ?? '')
			) {
				throw error
			}
			await sleep(500)
			res = await send()
		}
		const json: any = await res.json().catch(() => ({}))
		this.lastMs = Date.now() - started
		if (method !== 'GET') {
			this.lastWriteAt = Date.now()
		}
		if (!res.ok) {
			throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json).slice(0, 500)}`)
		}
		return json
	}

	lastMs = 0
	/** @description When the last write (non-GET) finished. */
	lastWriteAt = 0

	async findBySlug(collection: string, slug: string, extra = ''): Promise<any> {
		const res = await this.req(
			'GET',
			`/api/${collection}?where[slug][equals]=${encodeURIComponent(slug)}&depth=0${extra}`,
		)
		return res.docs[0]
	}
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
		attempts++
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
	checks: CheckRecord[] = []
	timings: Record<string, number> = {}
	notes: string[] = []
	scenario = ''

	check(
		name: string,
		ok: boolean,
		detail?: string,
		extra: { ms?: number; attempts?: number } = {},
	) {
		this.checks.push({ detail, name, ok, scenario: this.scenario, ...extra })
		const timing = extra.ms === undefined ? '' : ` (${extra.attempts ?? '?'} req, ${extra.ms} ms)`
		log(
			`${ok ? 'PASS' : 'FAIL'} [${this.scenario}] ${name}${timing}${!ok && detail ? ` -- ${detail}` : ''}`,
		)
		return ok
	}

	/** @description Eventual freshness after a soft (stale-while-revalidate) invalidation. */
	eventually<T>(name: string, r: PollResult<T>, detail?: (last: T) => string) {
		return this.check(name, r.ok, r.ok ? undefined : detail?.(r.last), {
			attempts: r.attempts,
			ms: r.ms,
		})
	}

	/** @description Fresh on the very first request (hard / immediate invalidation). */
	immediately<T>(name: string, r: PollResult<T>, detail?: (last: T) => string) {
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

	get passed() {
		return this.checks.filter((c) => c.ok).length
	}

	get failed() {
		return this.checks.filter((c) => !c.ok).length
	}
}
