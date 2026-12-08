// Every test must name the lat.md spec it covers: an `// @lat: [[tests#…]]` comment on the line
// above each `it(` / `test(` call. `lat check` enforces the other direction (every spec has a test).
// Reads the filesystem, not git, so new untracked test files are checked too.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const DIRS = ['packages/payload-cache/test/unit', 'packages/payload-cache/test/integration']
const TEST_CALL = /^\s*(?:it|test)(?:\.(?:each\(.*?\)|skip|only|concurrent))?\(/u
const SPEC_REF = /^\s*\/\/ @lat: \[\[tests#[^\]]+\]\]\s*$/u

/** @returns { string[] } `file:line: test` for each test without a spec comment above it. */
export function missingSpecs(path, source) {
	const lines = source.split('\n')
	const missing = []
	lines.forEach((line, i) => {
		if (!TEST_CALL.test(line)) {
			return
		}
		const above = lines.slice(0, i).findLast((l) => l.trim() !== '')
		if (above === undefined || !SPEC_REF.test(above)) {
			missing.push(`${path}:${i + 1}: ${line.trim().slice(0, 100)}`)
		}
	})
	return missing
}

const isMain = process.argv[1] === import.meta.filename
if (isMain) {
	// Self-check: the detector must flag an untagged test and accept a tagged one.
	const sample = "// @lat: [[tests#A#B]]\nit('tagged', () => {})\n\nit('untagged', () => {})"
	if (missingSpecs('sample', sample).length !== 1) {
		throw new Error('check-test-specs self-check failed')
	}
	const missing = DIRS.flatMap((dir) =>
		readdirSync(join(ROOT, dir))
			.filter((f) => f.endsWith('.test.ts'))
			.flatMap((f) => {
				const path = join(ROOT, dir, f)
				return missingSpecs(relative(ROOT, path), readFileSync(path, 'utf8'))
			}),
	)
	if (missing.length > 0) {
		console.error(
			`${missing.length} test(s) have no \`// @lat: [[tests#…]]\` comment on the line above.\n` +
				'Add a spec to lat.md/tests.md and reference it from the test:\n\n' +
				missing.join('\n'),
		)
		process.exit(1)
	}
	console.log('every test references a lat.md spec')
}
