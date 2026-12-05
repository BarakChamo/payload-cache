// Copies the repository README, CHANGELOG and LICENSE into the package before packing, rewriting
// Relative links to absolute GitHub URLs so they work on npmjs.com.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgDir = path.resolve(import.meta.dirname, '..')
const root = path.resolve(pkgDir, '../..')
const base = 'https://github.com/BarakChamo/payload-cache/blob/main/'

const absolute = (markdown) =>
	markdown
		.replaceAll(
			/\]\((?!https?:|#|mailto:)([^)]+)\)/g,
			(_, link) => `](${base}${link.replace(/^\.\//, '')})`,
		)
		// HTML attributes too (the centered header uses <a href> and <img src>).
		.replaceAll(
			/(href|src)="(?!https?:|#|mailto:)([^"]+)"/g,
			(_, attr, link) => `${attr}="${base}${link.replace(/^\.\//, '')}"`,
		)
for (const file of ['README.md', 'CHANGELOG.md']) {
	fs.writeFileSync(
		path.join(pkgDir, file),
		absolute(fs.readFileSync(path.join(root, file), 'utf8')),
	)
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'))
