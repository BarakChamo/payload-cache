/* Page requests and page parsing: render markers, test ids, listed slugs. */
import { field, sleep } from './lib.ts'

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

const MARKER = /data-rendered-at="(?<at>\d+)" data-marker="(?<marker>[\w-]+)"/gu

function parseMarkers(html: string): Record<string, number> {
	const out: Record<string, number> = {}
	for (const m of html.matchAll(MARKER)) {
		const at = m.groups?.at
		const marker = m.groups?.marker
		if (at !== undefined && marker !== undefined && !(marker in out)) {
			out[marker] = Number(at)
		}
	}
	return out
}

interface GetInit {
	cookie?: string
	headers?: Record<string, string>
}

async function getOnce(base: string, path: string, init: GetInit): Promise<Page> {
	const started = Date.now()
	const cookie = init.cookie ?? ''
	const res = await fetch(base + path, {
		headers: { ...(cookie ? { cookie } : {}), ...init.headers },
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

export async function get(base: string, path: string, init: GetInit = {}): Promise<Page> {
	// GETs are safe to repeat: retry dropped connections (flaky networks on remote runs).
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await getOnce(base, path, init)
		} catch (error) {
			const transient = error instanceof TypeError || field(error, 'name') === 'TimeoutError'
			if (attempt >= 3 || !transient) {
				throw error
			}
			await sleep(250 * attempt)
		}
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
	const value = new RegExp(`data-testid="${testid}"[^>]*>(?<text>[^<]*)<`, 'u').exec(html)?.groups
		?.text
	return value === undefined ? null : unescape(value)
}

/** @description Slugs listed in the first post list on the page. */
export const listedSlugs = (html: string): string[] => {
	const start = html.indexOf('data-testid="post-list"')
	if (start === -1) {
		return []
	}
	const end = html.indexOf('</ul>', start)
	const slugs: string[] = []
	for (const m of html.slice(start, end).matchAll(/data-slug="(?<slug>[^"]+)"/gu)) {
		if (m.groups?.slug !== undefined) {
			slugs.push(m.groups.slug)
		}
	}
	return slugs
}

/**
 * @description A 404 page: status 404, or (first visit to an unknown URL with Partial Prefetching)
 * a 200 shell that streams notFound().
 */
export const isNotFound = (p: Page) =>
	p.status === 404 || p.html.includes('NEXT_HTTP_ERROR_FALLBACK;404')
