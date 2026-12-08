/* Builds a runnable copy of an example: the packed library, pinned Payload, e2e fixtures. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isRecord, log } from './lib.ts'
import { run } from './process.ts'

const here = import.meta.dirname
export const root = path.resolve(here, '..')
// The example copies live outside the repository, so the workspace's lockfile and node_modules
// can't leak into their install or into Next.js's choice of project root.
const appsRoot = process.env.E2E_APPS_DIR ?? path.join(os.tmpdir(), 'payload-cache-e2e')

export const EXAMPLES = ['website', 'without-cache-components'] as const
export const PAYLOADS = ['3', '4'] as const
export const DATABASES = ['mongo', 'postgres', 'sqlite'] as const

export interface Combo {
	example: (typeof EXAMPLES)[number]
	payload: (typeof PAYLOADS)[number]
	db: (typeof DATABASES)[number]
}

export const PAYLOAD_VERSIONS: Record<Combo['payload'], string> = {
	'3': '3.94.2',
	'4': '4.0.0-beta.12',
}

export function tarball(): string {
	const dir = path.join(root, '.packs')
	const file = fs
		.readdirSync(dir)
		.filter((f) => /^payload-cache-.*\.tgz$/u.test(f))
		.toSorted()
		.at(-1)
	if (file === undefined) {
		throw new Error('no tarball in .packs; run without --no-pack')
	}
	return path.join(dir, file)
}

export function pack(): string {
	log('packing payload-cache')
	run('npm', ['run', 'pack:local'], { cwd: path.join(root, 'packages/payload-cache') })
	return tarball()
}

/** @description Pin Payload to the combo's version and the library to the packed tarball. */
function pinDependencies(dir: string, version: string, tgz: string) {
	const pkgPath = path.join(dir, 'package.json')
	const pkg: unknown = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
	if (!isRecord(pkg) || !isRecord(pkg.dependencies)) {
		throw new TypeError(`${pkgPath} has no dependencies`)
	}
	for (const deps of [pkg.dependencies, pkg.devDependencies]) {
		if (isRecord(deps)) {
			for (const name of Object.keys(deps)) {
				if (name === 'payload' || name.startsWith('@payloadcms/')) {
					deps[name] = version
				}
			}
		}
	}
	pkg.dependencies['payload-cache'] = `file:${tgz}`
	fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2))
}

/** @description Add the e2e-only delay plugin and the race window override to the config. */
function injectFixtures(dir: string) {
	// E2E-only delay hooks for the Q5 hammer (inactive unless E2E_*_DELAY_MS is set).
	fs.copyFileSync(path.join(here, 'fixtures/delay-plugin.ts'), path.join(dir, 'src/e2e-delay.ts'))
	const cfgPath = path.join(dir, 'src/payload.config.ts')
	let cfg = fs.readFileSync(cfgPath, 'utf8')
	// E2E_RACE_WINDOW_MS (control runs) overrides nextTransport's raceWindowMs.
	cfg =
		`import { e2eDelay } from './e2e-delay'\nimport { nextTransport as e2eNextTransport } from 'payload-cache'\n${cfg}`
			.replace('plugins: [', 'plugins: [\n    e2eDelay(),')
			// The website example names its transport: override the window inside it.
			.replace(
				'combineTransports(nextTransport(),',
				'combineTransports(e2eNextTransport(process.env.E2E_RACE_WINDOW_MS ? { raceWindowMs: Number(process.env.E2E_RACE_WINDOW_MS) } : {}),',
			)
			.replace(
				'payloadCache({',
				'payloadCache({\n      ...(process.env.E2E_RACE_WINDOW_MS ? { transport: e2eNextTransport({ raceWindowMs: Number(process.env.E2E_RACE_WINDOW_MS) }) } : {}),',
			)
	fs.writeFileSync(cfgPath, cfg)
}

/**
 * @description Make sure the installed copy is exactly the tarball we just packed, and not a
 * symlink.
 */
function verifyInstall(dir: string, tgz: string) {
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
}

/**
 * @description Copy the example into a work dir, pin the Payload version and the library tarball,
 * install.
 */
export function prepare(combo: Combo, tgz: string): string {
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
	// and they would describe the previous run's database (MongoDB IDs change on every seed).
	fs.rmSync(path.join(dir, '.next'), { force: true, recursive: true })

	const version = PAYLOAD_VERSIONS[combo.payload]
	pinDependencies(dir, version, tgz)
	injectFixtures(dir)

	// Npm reuses a cached tarball whose integrity is pinned in package-lock.json, so drop the
	// library's lock entry (and installed copy) to make it read the freshly packed file.
	fs.rmSync(path.join(dir, 'node_modules/payload-cache'), { force: true, recursive: true })
	const lockPath = path.join(dir, 'package-lock.json')
	if (fs.existsSync(lockPath)) {
		const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
		if (isRecord(lock) && isRecord(lock.packages)) {
			delete lock.packages['node_modules/payload-cache']
		}
		fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2))
	}
	log(`installing ${combo.example} with payload ${version} (${path.relative(root, dir)})`)
	const t = run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir })
	log(`installed in ${t.ms} ms`)

	verifyInstall(dir, tgz)
	return dir
}
