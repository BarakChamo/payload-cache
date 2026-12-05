/* A small client for Payload's REST API, logged in as the seeded admin. */
import { field, sleep } from './lib.ts'

/** @description A document as the scenarios use it: only its ID is read. */
export interface Doc {
	id: number | string
}

/** @description The `docs` array of a REST list response. */
export function docsOf(json: unknown): unknown[] {
	const docs = field(json, 'docs')
	if (!Array.isArray(docs)) {
		throw new TypeError(`expected a list response, got ${typeof json}`)
	}
	return docs
}

/** @description A REST document, checked for its ID. */
export function asDoc(value: unknown): Doc {
	const id = field(value, 'id')
	if (typeof id !== 'number' && typeof id !== 'string') {
		throw new TypeError(`expected a document with an id, got ${typeof value}`)
	}
	return { id }
}

/** @description Connection failures before the request was sent, which are safe to retry. */
const RETRYABLE = new Set(['ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED'])

export class Api {
	public token = ''
	public readonly base: string
	public constructor(base: string) {
		this.base = base
	}

	public async login(email: string, password: string) {
		const res = await this.req('POST', '/api/users/login', { email, password })
		const token = field(res, 'token')
		if (typeof token !== 'string') {
			throw new TypeError('login returned no token')
		}
		this.token = token
	}

	public get cookie() {
		return `payload-token=${this.token}`
	}

	/** @description Minimum gap between writes (non-GET), e.g. to stay under a purge API's rate limit. */
	public writeGapMs = 0

	public async req(method: string, path: string, body?: unknown): Promise<unknown> {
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
			const code = field(field(error, 'cause'), 'code')
			const retryable =
				error instanceof TypeError && typeof code === 'string' && RETRYABLE.has(code)
			if (!retryable) {
				throw error
			}
			await sleep(500)
			res = await send()
		}
		const json: unknown = await res.json().catch(() => ({}))
		this.lastMs = Date.now() - started
		if (method !== 'GET') {
			this.lastWriteAt = Date.now()
		}
		if (!res.ok) {
			throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json).slice(0, 500)}`)
		}
		return json
	}

	public lastMs = 0
	/** @description When the last write (non-GET) finished. */
	public lastWriteAt = 0

	public async findBySlug(collection: string, slug: string, extra = ''): Promise<Doc> {
		const res = await this.req(
			'GET',
			`/api/${collection}?where[slug][equals]=${encodeURIComponent(slug)}&depth=0${extra}`,
		)
		return asDoc(docsOf(res)[0])
	}
}
