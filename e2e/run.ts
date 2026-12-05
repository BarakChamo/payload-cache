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
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Api, log, Results, run, startServer } from './lib.ts'
import type { Server } from './lib.ts'
import { hammer } from './q5.ts'
import type { Q5Report } from './q5.ts'
import { runScenarios } from './scenarios.ts'

const here = import.meta.dirname
const root = path.resolve(here, '..')
const workRoot = path.join(here, '.work')
const resultsDir = path.join(workRoot, 'results')
// The example copies live outside the repository, so the workspace's lockfile and node_modules
// Can't leak into their install or into Next.js's choice of project root.
const appsRoot = process.env.E2E_APPS_DIR ?? path.join(os.tmpdir(), 'payload-cache-e2e')

const PAYLOAD_VERSIONS: Record<string, string> = { '3': '3.94.2', '4': '4.0.0-beta.12' }
const PG_BASE = process.env.E2E_POSTGRES_URL ?? 'postgres://postgres:postgres@localhost:54329'
const PG_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'pc-postgres'
const MONGO_BASE = process.env.E2E_MONGO_URL ?? 'mongodb://localhost:27029'
const MONGO_CONTAINER = process.env.E2E_MONGO_CONTAINER ?? 'pc-mongo'

type Example = 'website' | 'without-cache-components'
interface Combo {
	example: Example
	payload: '3' | '4'
	db: 'mongo' | 'postgres' | 'sqlite'
}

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

function args() {
	const a = process.argv.slice(2)
	const val = (name: string, dflt: string) => {
		const i = a.indexOf(`--${name}`)
		return i !== -1 && a[i + 1] ? a[i + 1]! : dflt
	}
	return {
		combo: {
			db: val('db', 'sqlite'),
			example: val('example', 'website'),
			payload: val('payload', '3'),
		} as Combo,
		matrix: a.includes('--matrix'),
		noPack: a.includes('--no-pack'),
		only: val('only', 'all'),
		q5: Number(val('q5', '25')),
		q5Concurrency: Number(val('q5-concurrency', '6')),
		q5Control: Number(val('q5-control', '10')),
	}
}

function pack(): string {
	log('packing payload-cache')
	run('npm', ['run', 'pack:local'], { cwd: path.join(root, 'packages/payload-cache') })
	return tarball()
}

function tarball(): string {
	const dir = path.join(root, '.packs')
	const file = fs
		.readdirSync(dir)
		.filter((f) => /^payload-cache-.*\.tgz$/.test(f))
		.sort()
		.pop()
	if (!file) {
		throw new Error('no tarball in .packs; run without --no-pack')
	}
	return path.join(dir, file)
}

/**
 * @description Copy the example into a work dir, pin the Payload version and the library tarball,
 * install.
 */
function prepare(combo: Combo, tgz: string): string {
	const dir = path.join(appsRoot, `${combo.example}-p${combo.payload}`)
	const src = path.join(root, 'examples', combo.example)
	fs.mkdirSync(dir, { recursive: true })
	run(
		'rsync',
		[
			'-a',
			'--delete',
			'--exclude',
			'node_modules',
			'--exclude',
			'.next',
			'--exclude',
			'*.db',
			'--exclude',
			'package-lock.json',
			'--exclude',
			'next-env.d.ts',
			'--exclude',
			'.env',
			`${src}/`,
			`${dir}/`,
		],
		{ cwd: root },
	)

	// A fresh build every run: `.next/cache` keeps unstable_cache and ISR entries across builds,
	// And they would describe the previous run's database (MongoDB IDs change on every seed).
	fs.rmSync(path.join(dir, '.next'), { force: true, recursive: true })

	const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
	const version = PAYLOAD_VERSIONS[combo.payload]!
	for (const deps of [pkg.dependencies, pkg.devDependencies]) {
		for (const name of Object.keys(deps ?? {})) {
			if (name === 'payload' || name.startsWith('@payloadcms/')) {
				deps[name] = version
			}
		}
	}
	pkg.dependencies['payload-cache'] = `file:${tgz}`
	fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))

	// E2E-only delay hooks for the Q5 hammer (inactive unless E2E_*_DELAY_MS is set).
	fs.copyFileSync(path.join(here, 'fixtures/delay-plugin.ts'), path.join(dir, 'src/e2e-delay.ts'))
	const cfgPath = path.join(dir, 'src/payload.config.ts')
	let cfg = fs.readFileSync(cfgPath, 'utf8')
	// E2E_RACE_WINDOW_MS (control runs) overrides nextTransport's raceWindowMs.
	cfg =
		`import { e2eDelay } from './e2e-delay'\nimport { nextTransport as e2eNextTransport } from 'payload-cache'\n${cfg}`
			.replace('plugins: [', 'plugins: [\n    e2eDelay(),')
			.replace(
				'payloadCache({',
				'payloadCache({\n      ...(process.env.E2E_RACE_WINDOW_MS ? { transport: e2eNextTransport({ raceWindowMs: Number(process.env.E2E_RACE_WINDOW_MS) }) } : {}),',
			)
	fs.writeFileSync(cfgPath, cfg)

	// Npm reuses a cached tarball whose integrity is pinned in package-lock.json, so drop the
	// Library's lock entry (and installed copy) to make it read the freshly packed file.
	fs.rmSync(path.join(dir, 'node_modules/payload-cache'), { force: true, recursive: true })
	const lockPath = path.join(dir, 'package-lock.json')
	if (fs.existsSync(lockPath)) {
		const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
		delete lock.packages?.['node_modules/payload-cache']
		fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2))
	}
	log(`installing ${combo.example} with payload ${version} (${path.relative(root, dir)})`)
	const t = run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir })
	log(`installed in ${t.ms} ms`)

	// Make sure the installed copy is exactly the tarball we just packed, and not a symlink.
	const installed = path.join(dir, 'node_modules/payload-cache')
	if (fs.lstatSync(installed).isSymbolicLink()) {
		throw new Error('node_modules/payload-cache is a symlink')
	}
	const unpacked = fs.mkdtempSync(path.join(appsRoot, 'tgz-'))
	try {
		run('tar', ['-xzf', tgz, '-C', unpacked], { cwd: root })
		run('diff', ['-r', path.join(unpacked, 'package/dist'), path.join(installed, 'dist')], {
			cwd: root,
		})
	} catch (error) {
		throw new Error(
			`node_modules/payload-cache does not match the packed tarball: ${String(error).slice(0, 500)}`,
			{ cause: error },
		)
	} finally {
		fs.rmSync(unpacked, { force: true, recursive: true })
	}
	return dir
}

function databaseURI(combo: Combo, dir: string): string {
	if (combo.db === 'sqlite') {
		for (const f of fs.readdirSync(dir)) {
			if (f.startsWith('e2e.db')) fs.rmSync(path.join(dir, f))
		}
		return 'file:./e2e.db'
	}
	const name = `pc_e2e_${combo.example.replaceAll('-', '_')}_v${combo.payload}`
	if (combo.db === 'mongo') {
		run(
			'docker',
			['exec', MONGO_CONTAINER, 'mongosh', '--quiet', name, '--eval', 'db.dropDatabase()'],
			{ cwd: root },
		)
		return `${MONGO_BASE}/${name}?replicaSet=rs0&directConnection=true`
	}
	run(
		'docker',
		[
			'exec',
			PG_CONTAINER,
			'psql',
			'-U',
			'postgres',
			'-c',
			`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
		],
		{ cwd: root },
	)
	run('docker', ['exec', PG_CONTAINER, 'psql', '-U', 'postgres', '-c', `CREATE DATABASE ${name}`], {
		cwd: root,
	})
	return `${PG_BASE}/${name}`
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
	const report = (error?: string): RunReport => ({
		checks: R.checks,
		combo,
		error,
		failed: R.failed + (error ? 1 : 0),
		label,
		notes: R.notes,
		ok: !error && R.failed === 0,
		passed: R.passed,
		q5,
		timings: R.timings,
	})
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
			status.transport === 'next',
			JSON.stringify(status),
		)

		if (o.only === 'all' || o.only === 'scenarios') {
			const t = Date.now()
			await runScenarios(server.base, api, R, {
				precise,
				publicApi: true,
				renderReads: combo.example === 'website',
			})
			R.timings['scenarios ms'] = Date.now() - t
		}
		if (o.q5 > 0 && (o.only === 'all' || o.only === 'q5')) {
			const t = Date.now()
			const base = { concurrency: o.q5Concurrency, iterations: o.q5 }
			const restart = async (extra: Record<string, string>) => {
				await server!.stop()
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
			//    Transaction commit. Reads during that window must not re-cache the old data.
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
				//    The pre-commit delay alone (does calling revalidateTag before COMMIT re-cache old
				//    Data?), then the slow-read burst (renders in flight across a write).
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
		log(`ERROR ${label}: ${String((error as Error)?.stack ?? error)}`)
		return report(String((error as Error)?.message ?? error).slice(0, 2000))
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
		const q = r.q5
			.map(
				(x) =>
					`${x.label}/${x.pattern} ${x.iterations}x${x.concurrency}: stuck ${x.stuck.filter((s) => s.afterPause !== 'fresh').length}, fresh p95 ${x.freshMs.p95}ms`,
			)
			.join('; ')
		console.log(
			`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}: ${r.passed} passed, ${r.failed} failed | build ${Math.round((t['build ms'] ?? 0) / 1000)}s, scenarios ${Math.round((t['scenarios ms'] ?? 0) / 1000)}s${q ? ` | q5 ${q}` : ''}${r.error ? ` | error: ${r.error.split('\n')[0]}` : ''}`,
		)
		for (const c of r.checks.filter((x) => !x.ok)) {
			console.log(`      FAIL [${c.scenario}] ${c.name}: ${c.detail ?? ''}`)
		}
	}
	process.exit(reports.every((r) => r.ok) ? 0 : 1)
}

await main()
