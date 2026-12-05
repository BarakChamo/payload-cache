/*
 * Open question Q5: can a cache fill that reads the OLD data (before Payload commits) end up
 * stored as fresh, so a page stays stale permanently?
 *
 * Each iteration edits one post's title through the REST API while several clients request the
 * post page and / back to back (before, during and after the write). After the write, both pages
 * must show the new title within a bound; a page that never does is "stuck". Stuck pages are
 * re-checked after a pause to tell a slow refresh from a permanently stale entry.
 */
import { get, log, poll, sleep, text } from './lib.ts'
import type { Api, Results } from './lib.ts'

export interface Q5Options {
	/**
	 * @description - 'single': one edit per iteration, readers running before, during and after it.
	 * - 'burst': two edits 0-120 ms apart (an editor saving twice), readers running throughout; a
	 *   background re-render started after the first edit is still running at the second.
	 */
	pattern: 'burst' | 'single'
	iterations: number
	concurrency: number
	label: string
	/** @description Control run (mitigation off): record stuck pages instead of failing. */
	expectStuck?: boolean
	/** @description Bound for a page to become fresh after a write. */
	freshTimeoutMs?: number
	/** @description Pause between iterations, e.g. to stay under a purge API's rate limit. */
	pauseMs?: number
}

export interface Q5Report {
	label: string
	pattern: Q5Options['pattern']
	iterations: number
	concurrency: number
	requests: number
	stuck: {
		iteration: number
		path: string
		shown: null | string
		expected: string
		afterPause: null | string
	}[]
	freshMs: { p50: number; p95: number; max: number }
	writeMs: { p50: number; max: number }
}

const pct = (xs: number[], p: number) => {
	if (xs.length === 0) {
		return 0
	}
	const s = [...xs].sort((a, b) => a - b)
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!
}

export async function hammer(
	base: string,
	api: Api,
	R: Results,
	opts: Q5Options,
): Promise<Q5Report> {
	R.scenario = `q5:${opts.label}:${opts.pattern}`
	const slug = 'postgres-commits'
	const post = await api.findBySlug('posts', slug)
	const paths = [`/posts/${slug}`, '/']
	const shows = (html: string, title: string, path: string) =>
		path === '/' ? html.includes(`>${title}<`) : text(html, 'post-title') === title

	const report: Q5Report = {
		concurrency: opts.concurrency,
		freshMs: { max: 0, p50: 0, p95: 0 },
		iterations: opts.iterations,
		label: opts.label,
		pattern: opts.pattern,
		requests: 0,
		stuck: [],
		writeMs: { max: 0, p50: 0 },
	}
	const fresh: number[] = []
	const writes: number[] = []

	// Writes inside an iteration must stay back to back (the burst pattern); pace iterations instead.
	const writeGapMs = api.writeGapMs
	api.writeGapMs = 0
	for (let i = 1; i <= opts.iterations; i++) {
		if (i > 1 && opts.pauseMs) {
			await sleep(opts.pauseMs)
		}
		const title = `Q5 ${opts.label} #${i} ${Date.now()}`
		let stop = false
		const readers = Array.from({ length: opts.concurrency }, async (_, n) => {
			const path = paths[n % paths.length]!
			while (!stop) {
				try {
					await get(base, path)
					report.requests++
				} catch {
					// Ignore transient errors under load
				}
			}
		})
		await sleep(20 + Math.random() * 60)
		if (opts.pattern === 'burst') {
			await api.req('PATCH', `/api/posts/${post.id}`, { title: `${title} (first save)` })
			await sleep(Math.random() * 120)
		}
		const started = Date.now()
		await api.req('PATCH', `/api/posts/${post.id}`, { title })
		writes.push(Date.now() - started)
		await sleep(Math.random() * 150)
		stop = true
		await Promise.all(readers)

		for (const path of paths) {
			const r = await poll(
				async () => get(base, path),
				(p) => shows(p.html, title, path),
				{ intervalMs: 100, timeoutMs: opts.freshTimeoutMs ?? 8000 },
			)
			report.requests += r.attempts
			if (r.ok) {
				fresh.push(r.ms)
				continue
			}
			// Give it a long pause and more requests: a slow refresh recovers, a poisoned entry does not.
			await sleep(5000)
			const again = await poll(
				async () => get(base, path),
				(p) => shows(p.html, title, path),
				{ intervalMs: 250, timeoutMs: 5000 },
			)
			const shown = path === '/' ? null : text(r.last.html, 'post-title')
			const afterPause = again.ok
				? 'fresh'
				: path === '/'
					? 'stale'
					: text(again.last.html, 'post-title')
			report.stuck.push({ afterPause, expected: title, iteration: i, path, shown })
			log(
				`q5 ${opts.label} #${i}: ${path} not fresh after ${r.ms} ms (shown ${shown}); after pause: ${afterPause}`,
			)
		}
	}

	api.writeGapMs = writeGapMs
	report.freshMs = { max: Math.max(0, ...fresh), p50: pct(fresh, 50), p95: pct(fresh, 95) }
	report.writeMs = { max: Math.max(0, ...writes), p50: pct(writes, 50) }
	const permanent = report.stuck.filter((s) => s.afterPause !== 'fresh')
	if (opts.expectStuck) {
		// Control run with the mitigation disabled: record whether the race reproduces.
		R.notes.push(
			`[${R.scenario}] control (raceWindowMs: 0): ${permanent.length} permanently stale pages in ${opts.iterations} iterations`,
		)
		log(
			`q5 ${opts.label} control: ${permanent.length} permanently stale pages in ${opts.iterations} iterations`,
		)
		return report
	}
	R.check(
		`${opts.iterations} edit->fetch cycles x ${opts.concurrency} concurrent readers: no page stays stale`,
		permanent.length === 0,
		JSON.stringify(permanent.slice(0, 5)),
		{ ms: report.freshMs.max },
	)
	if (report.stuck.length > permanent.length) {
		R.notes.push(
			`[${R.scenario}] ${report.stuck.length - permanent.length} slow refreshes recovered after a pause`,
		)
	}
	log(
		`q5 ${opts.label}/${opts.pattern}: ${report.requests} requests, fresh p50 ${report.freshMs.p50} ms p95 ${report.freshMs.p95} ms max ${report.freshMs.max} ms, write p50 ${report.writeMs.p50} ms, stuck ${report.stuck.length} (permanent ${permanent.length})`,
	)
	return report
}
