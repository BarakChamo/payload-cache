/* A fresh, empty database for each run: a SQLite file, or a database in the Docker containers. */
import fs from 'node:fs'
import path from 'node:path'

import type { Combo } from './prepare.ts'
import { root } from './prepare.ts'
import { run } from './process.ts'

const PG_BASE = process.env.E2E_POSTGRES_URL ?? 'postgres://postgres:postgres@localhost:54329'
const PG_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'pc-postgres'
const MONGO_BASE = process.env.E2E_MONGO_URL ?? 'mongodb://localhost:27029'
const MONGO_CONTAINER = process.env.E2E_MONGO_CONTAINER ?? 'pc-mongo'

export function databaseURI(combo: Combo, dir: string): string {
	if (combo.db === 'sqlite') {
		for (const f of fs.readdirSync(dir)) {
			if (f.startsWith('e2e.db')) {
				fs.rmSync(path.join(dir, f))
			}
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
