/*
 * Run the e2e scenarios and the Q5 race hammer against an already deployed example, e.g. on
 * Vercel. Seed the deployment's database first (see e2e/README.md).
 *
 *   E2E_ADMIN_PASSWORD=… node e2e/remote.ts --url https://my-app.vercel.app [--resolve 76.76.21.21]
 *          [--imprecise] [--transport vercel] [--q5 <iterations>] [--q5-concurrency <n>] [--only scenarios|q5]
 *          [--write-gap <ms>] [--q5-pause <ms>]   (pace writes, e.g. under the Vercel purge API's rate limit)
 *
 * --resolve pins the URL's host to an IP (like curl --resolve), for networks whose DNS is wrong.
 */
import dns from 'node:dns'
import fs from 'node:fs'
import path from 'node:path'

import { Api } from './api.ts'
import { field, log, Results } from './lib.ts'
import { hammer } from './q5.ts'
import type { Q5Report } from './q5.ts'
import { runScenarios } from './scenarios.ts'

const a = process.argv.slice(2)
const val = (name: string, dflt = '') => {
	const i = a.indexOf(`--${name}`)
	const value = a[i + 1]
	return i !== -1 && value !== undefined && value !== '' ? value : dflt
}
const base = val('url').replace(/\/$/u, '')
if (!base) {
	throw new Error('--url is required')
}
const resolveIp = val('resolve')
const only = val('only', 'all')
const q5Iterations = Number(val('q5', '12'))
const q5Concurrency = Number(val('q5-concurrency', '6'))
const email = process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com'
const password = process.env.E2E_ADMIN_PASSWORD
if (password === undefined || password === '') {
	throw new Error('set E2E_ADMIN_PASSWORD (the SEED_ADMIN_PASSWORD used to seed the deployment)')
}

type LookupCallback = (
	error: NodeJS.ErrnoException | null,
	address: dns.LookupAddress[] | string,
	family?: number,
) => void

if (resolveIp) {
	// Fetch (undici) connects through net, which looks hosts up with dns.lookup.
	const host = new URL(base).hostname
	const original = dns.lookup
	const pinnedLookup = (
		hostname: string,
		optionsOrCallback: dns.LookupOptions | LookupCallback | number,
		maybeCallback?: LookupCallback,
	) => {
		const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
		const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
		if (hostname !== host) {
			Reflect.apply(original, dns, [hostname, options, callback])
			return
		}
		if (callback === undefined) {
			throw new TypeError('dns.lookup needs a callback')
		}
		if (typeof options === 'object' && options.all === true) {
			callback(null, [{ address: resolveIp, family: 4 }])
			return
		}
		callback(null, resolveIp, 4)
	}
	// Assigned, not typed: dns.lookup's overloads (and its promisified variant) are not reproduced.
	Object.assign(dns, { lookup: pinnedLookup })
}

// Remote platforms: let the repeat invalidation propagate before settling, and allow Vercel's
// short post-purge window (see docs/vercel.md) on "fresh on the first request" checks.
process.env.E2E_SETTLE_MARGIN_MS ??= '3000'
process.env.E2E_IMMEDIATE_GRACE_MS ??= '1500'

const R = new Results()
const q5: Q5Report[] = []
const started = Date.now()
const api = new Api(base)
api.writeGapMs = Number(val('write-gap', '0'))
await api.login(email, password)

R.scenario = 'admin'
const admin = await fetch(`${base}/admin`, { headers: { cookie: api.cookie } })
const adminHtml = admin.status === 200 ? await admin.text() : ''
R.check(
	'admin panel renders for a logged-in user',
	admin.status === 200 && adminHtml.includes('payload'),
	`status ${admin.status}`,
)
const status = await api.req('GET', '/api/payload-cache/status')
// --transport <name>: the deployment's configured transport (e.g. vercel), default next.
const transport =
	(a.includes('--transport') ? a[a.indexOf('--transport') + 1] : undefined) ?? 'next'
R.check(
	`plugin status endpoint reports the ${transport} transport`,
	String(field(status, 'transport')).split('+').includes(transport),
	JSON.stringify(status),
)

if (only === 'all' || only === 'scenarios') {
	const t = Date.now()
	// --imprecise: collection-level invalidation (the without-cache-components example).
	await runScenarios(base, api, R, {
		precise: !a.includes('--imprecise'),
		publicApi: true,
		signedIn: !a.includes('--imprecise'),
		renderReads: !a.includes('--imprecise'),
	})
	R.timings['scenarios ms'] = Date.now() - t
}
if (q5Iterations > 0 && (only === 'all' || only === 'q5')) {
	const t = Date.now()
	const opts = {
		concurrency: q5Concurrency,
		iterations: q5Iterations,
		pauseMs: Number(val('q5-pause', '0')),
	}
	// --q5-pattern single|burst: run one pattern only (default both).
	const pattern = val('q5-pattern', 'both')
	if (pattern !== 'burst') {
		q5.push(await hammer(base, api, R, { ...opts, label: 'remote', pattern: 'single' }))
	}
	if (pattern !== 'single') {
		q5.push(await hammer(base, api, R, { ...opts, label: 'remote', pattern: 'burst' }))
	}
	R.timings['q5 ms'] = Date.now() - t
}

const report = {
	base,
	checks: R.checks,
	failed: R.failed,
	notes: R.notes,
	passed: R.passed,
	q5,
	timings: { ...R.timings, 'total ms': Date.now() - started },
}
const dir = path.join(import.meta.dirname, '.work', 'results')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(
	path.join(dir, `remote-${new URL(base).hostname}.json`),
	JSON.stringify(report, null, 2),
)

log(`${R.failed === 0 ? 'PASS' : 'FAIL'} ${base}: ${R.passed} passed, ${R.failed} failed`)
for (const c of R.checks.filter((x) => !x.ok)) {
	log(`  FAIL [${c.scenario}] ${c.name}: ${c.detail ?? ''}`)
}
for (const x of q5) {
	log(
		`  q5 ${x.label}/${x.pattern} ${x.iterations}x${x.concurrency}: stuck ${x.stuck.filter((s) => s.afterPause !== 'fresh').length}, fresh p50 ${x.freshMs.p50}ms p95 ${x.freshMs.p95}ms max ${x.freshMs.max}ms, write p50 ${x.writeMs.p50}ms`,
	)
}
process.exit(R.failed === 0 ? 0 : 1)
