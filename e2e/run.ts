/*
 * End-to-end verification of the examples in a real `next build && next start`.
 *
 *   node e2e/run.ts                                   # website, Payload 3, SQLite
 *   node e2e/run.ts --example website --payload 4 --db postgres
 *   node e2e/run.ts --matrix                          # every combination (see MATRIX below)
 *
 * Options: --example <website|without-cache-components>  --payload <3|4>  --db <sqlite|postgres|mongo>
 *          --q5 <iterations>  (default 25; 0 skips the Q5 hammer)  --q5-concurrency <n> (default 6)
 *          --q5-control <iterations> (default 10; burst with the repeat invalidation off, 0 skips)
 *          --no-pack (reuse .packs/payload-cache-*.tgz)  --only <scenarios|q5>
 *
 * Each run copies the example to $TMPDIR/payload-cache-e2e/<example>-p<version>/ (override with
 * E2E_APPS_DIR), installs the packed library tarball (exactly what users install), seeds a fresh
 * database, builds, starts on a free port and checks the pages over HTTP. Postgres runs use the `pc-postgres` container
 * (postgres://postgres:postgres@localhost:54329); MongoDB runs use the `pc-mongo` container, a
 * single-node replica set (mongodb://localhost:27029, replica set rs0). Results:
 * e2e/.work/results/*.json
 */
import fs from 'node:fs'
import path from 'node:path'

import { Api } from './api.ts'
import { databaseURI } from './database.ts'
import { field, isRecord, log, Results } from './lib.ts'
import {
	DATABASES,
	EXAMPLES,
	pack,
	PAYLOAD_VERSIONS,
	PAYLOADS,
	prepare,
	tarball,
} from './prepare.ts'
import type { Combo } from './prepare.ts'
import { run, startServer } from './process.ts'
import type { Server } from './process.ts'
import { hammer } from './q5.ts'
import type { Q5Report } from './q5.ts'
import { runScenarios } from './scenarios.ts'

const workRoot = path.join(import.meta.dirname, '.work')
const resultsDir = path.join(workRoot, 'results')

const MATRIX: Combo[] = [
	{ db: 'sqlite', example: 'website', payload: '3' },
	{ db: 'postgres', example: 'website', payload: '3' },
	{ db: 'mongo', example: 'website', payload: '3' },
	{ db: 'sqlite', example: 'website', payload: '4' },
	{ db: 'postgres', example: 'website', payload: '4' },
	{ db: 'mongo', example: 'website', payload: '4' },
	{ db: 'sqlite', example: 'without-cache-components', payload: '3' },
	{ db: 'postgres', example: 'without-cache-components', payload: '3' },
	{ db: 'mongo', example: 'without-cache-components', payload: '3' },
]

/** @description `value` if it is one of `allowed`; otherwise the option is rejected. */
function oneOf<T extends string>(option: string, value: string, allowed: readonly T[]): T {
	const match = allowed.find((candidate) => candidate === value)
	if (match === undefined) {
		throw new Error(`--${option} must be one of ${allowed.join(', ')} (got ${value})`)
	}
	return match
}

function args() {
	const a = process.argv.slice(2)
	const val = (name: string, dflt: string) => {
		const i = a.indexOf(`--${name}`)
		const value = a[i + 1]
		return i !== -1 && value !== undefined && value !== '' ? value : dflt
	}
	return {
		combo: {
			db: oneOf('db', val('db', 'sqlite'), DATABASES),
			example: oneOf('example', val('example', 'website'), EXAMPLES),
			payload: oneOf('payload', val('payload', '3'), PAYLOADS),
		},
		matrix: a.includes('--matrix'),
		noPack: a.includes('--no-pack'),
		only: val('only', 'all'),
		q5: Number(val('q5', '25')),
		q5Concurrency: Number(val('q5-concurrency', '6')),
		q5Control: Number(val('q5-control', '10')),
	}
}

/**
 * @description `read.maxAge` (one day, the default) must bound every prerendered page of the website
 * example: reads cap their own scope, and the example's wrapper components use `cacheLife('days')`.
 */
function checkMaxAge(dir: string, R: Results) {
	const manifest: unknown = JSON.parse(
		fs.readFileSync(path.join(dir, '.next', 'prerender-manifest.json'), 'utf8'),
	)
	const table = field(manifest, 'routes')
	const routes: [string, unknown][] = isRecord(table) ? Object.entries(table) : []
	const over = routes
		.map(([route, entry]) => [route, field(entry, 'initialRevalidateSeconds')] as const)
		.filter(([, seconds]) => typeof seconds === 'number' && seconds > 86_400)
	R.scenario = 'build'
	R.check(
		`no prerendered page revalidates later than read.maxAge (${routes.length} routes)`,
		over.length === 0,
		over.map(([route, seconds]) => `${route}: ${String(seconds)}s`).join(', '),
	)
}

interface RunReport {
	label: string
	combo: Combo
	ok: boolean
	error?: string
	passed: number
	failed: number
	timings: Record<string, number>
	checks: Results['checks']
	notes: string[]
	q5: Q5Report[]
}

async function runCombo(combo: Combo, tgz: string, o: ReturnType<typeof args>): Promise<RunReport> {
	const label = `${combo.example} / payload ${PAYLOAD_VERSIONS[combo.payload]} / ${combo.db}`
	const R = new Results()
	const q5: Q5Report[] = []
	const report = (error?: string): RunReport => {
		const errored = Boolean(error)
		return {
			checks: R.checks,
			combo,
			error,
			failed: R.failed + (errored ? 1 : 0),
			label,
			notes: R.notes,
			ok: !errored && R.failed === 0,
			passed: R.passed,
			q5,
			timings: R.timings,
		}
	}
	let server: Server | undefined
	try {
		log(`==== ${label}`)
		const t0 = Date.now()
		const dir = prepare(combo, tgz)
		R.timings['install ms'] = Date.now() - t0
		const logFile = path.join(workRoot, `${combo.example}-p${combo.payload}-${combo.db}.log`)
		fs.writeFileSync(logFile, '')
		const env = {
			DATABASE_URI: databaseURI(combo, dir),
			NEXT_TELEMETRY_DISABLED: '1',
			PAYLOAD_SECRET: 'e2e-only-secret-not-for-production-0123456789',
		}
		run('npx', ['payload', 'generate:importmap'], { cwd: dir, env, logFile })
		R.timings['seed ms'] = run('npx', ['payload', 'run', 'src/seed.ts'], {
			cwd: dir,
			env,
			logFile,
		}).ms
		log(`seeded in ${R.timings['seed ms']} ms; building`)
		R.timings['build ms'] = run('npx', ['next', 'build'], { cwd: dir, env, logFile }).ms
		log(`built in ${R.timings['build ms']} ms`)
		if (combo.example === 'website') {
			checkMaxAge(dir, R)
		}

		const precise = combo.example === 'website'
		server = await startServer(dir, env, logFile)
		const api = new Api(server.base)
		await api.login('admin@example.com', 'password')
		R.scenario = 'admin'
		const admin = await fetch(`${server.base}/admin`, { headers: { cookie: api.cookie } })
		const adminHtml = await admin.text()
		R.check(
			'admin panel renders for a logged-in user',
			admin.status === 200 && adminHtml.includes('payload'),
			`status ${admin.status}`,
		)
		const status = await api.req('GET', '/api/payload-cache/status')
		R.check(
			'plugin status endpoint reports the next transport',
			// The website example combines it with the Runtime Cache transport ("next+vercel-runtime-cache").
			String(field(status, 'transport')).split('+').includes('next'),
			JSON.stringify(status),
		)

		if (o.only === 'all' || o.only === 'scenarios') {
			const t = Date.now()
			await runScenarios(server.base, api, R, {
				precise,
				publicApi: true,
				signedIn: combo.example === 'website',
				renderReads: combo.example === 'website',
			})
			R.timings['scenarios ms'] = Date.now() - t
		}
		if (o.q5 > 0 && (o.only === 'all' || o.only === 'q5')) {
			const t = Date.now()
			const base = { concurrency: o.q5Concurrency, iterations: o.q5 }
			const restart = async (extra: Record<string, string>) => {
				await server?.stop()
				server = await startServer(dir, { ...env, ...extra }, logFile)
				const a = new Api(server.base)
				await a.login('admin@example.com', 'password')
				return a
			}
			// 1. No artificial delays.
			q5.push(
				await hammer(server.base, api, R, { ...base, label: 'plain', pattern: 'single' }),
				await hammer(server.base, api, R, { ...base, label: 'plain', pattern: 'burst' }),
			)
			// 2. Q5 as posed: 300 ms between payload-cache's revalidateTag call (afterChange) and the
			//    transaction commit. Reads during that window must not re-cache the old data.
			let a = await restart({ E2E_WRITE_DELAY_MS: '300' })
			q5.push(
				await hammer(server.base, a, R, { ...base, label: 'precommit', pattern: 'single' }),
				await hammer(server.base, a, R, { ...base, label: 'precommit', pattern: 'burst' }),
			)
			// 3. Slow re-renders (40 ms per anonymous post read) that overlap the next write.
			a = await restart({ E2E_READ_DELAY_MS: '40' })
			q5.push(
				await hammer(server.base, a, R, { ...base, label: 'slowread', pattern: 'single' }),
				await hammer(server.base, a, R, { ...base, label: 'slowread', pattern: 'burst' }),
			)
			if (o.q5Control > 0) {
				const control = { ...base, expectStuck: true, iterations: o.q5Control }
				// 4. Controls with payload-cache's repeat invalidation turned off (raceWindowMs: 0):
				//    the pre-commit delay alone (does calling revalidateTag before COMMIT re-cache old
				//    data?), then the slow-read burst (renders in flight across a write).
				a = await restart({ E2E_RACE_WINDOW_MS: '0', E2E_WRITE_DELAY_MS: '300' })
				q5.push(
					await hammer(server.base, a, R, {
						...control,
						label: 'control-precommit',
						pattern: 'single',
					}),
				)
				a = await restart({ E2E_RACE_WINDOW_MS: '0', E2E_READ_DELAY_MS: '40' })
				q5.push(
					await hammer(server.base, a, R, {
						...control,
						label: 'control-slowread',
						pattern: 'burst',
					}),
				)
			}
			R.timings['q5 ms'] = Date.now() - t
		}
		return report()
	} catch (error) {
		log(`ERROR ${label}: ${String(field(error, 'stack') ?? error)}`)
		return report(String(field(error, 'message') ?? error).slice(0, 2000))
	} finally {
		await server?.stop()
	}
}

async function main() {
	const o = args()
	const tgz = o.noPack ? tarball() : pack()
	fs.mkdirSync(resultsDir, { recursive: true })
	const combos = o.matrix ? MATRIX : [o.combo]
	const reports: RunReport[] = []
	for (const combo of combos) {
		const r = await runCombo(combo, tgz, o)
		reports.push(r)
		const file = path.join(resultsDir, `${combo.example}-p${combo.payload}-${combo.db}.json`)
		fs.writeFileSync(file, JSON.stringify(r, null, 2))
	}
	console.log('\n==== summary')
	for (const r of reports) {
		const t = r.timings
		const error = r.error ?? ''
		const q = r.q5
			.map(
				(x) =>
					`${x.label}/${x.pattern} ${x.iterations}x${x.concurrency}: stuck ${x.stuck.filter((s) => s.afterPause !== 'fresh').length}, fresh p95 ${x.freshMs.p95}ms`,
			)
			.join('; ')
		console.log(
			`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}: ${r.passed} passed, ${r.failed} failed | build ${Math.round((t['build ms'] ?? 0) / 1000)}s, scenarios ${Math.round((t['scenarios ms'] ?? 0) / 1000)}s${q ? ` | q5 ${q}` : ''}${error ? ` | error: ${error.split('\n')[0]}` : ''}`,
		)
		for (const c of r.checks.filter((x) => !x.ok)) {
			console.log(`      FAIL [${c.scenario}] ${c.name}: ${c.detail ?? ''}`)
		}
	}
	process.exit(reports.every((r) => r.ok) ? 0 : 1)
}

await main()
