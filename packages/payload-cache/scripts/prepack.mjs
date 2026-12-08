// Copies the repository README, CHANGELOG, LICENSE and the agent guide (docs/agents.md) into the
// package before packing, rewriting relative links to absolute GitHub URLs so they work on npmjs.com
// and from node_modules.
import fs from 'node:fs'
import path from 'node:path'

const pkgDir = path.resolve(import.meta.dirname, '..')
const root = path.resolve(pkgDir, '../..')
const base = 'https://github.com/BarakChamo/payload-cache/blob/main/'

/**
 * @param { string } markdown A Markdown document.
 * @param { string } file Its path from the repository root, which its relative links start from.
 * @returns { string } The document with relative links made absolute.
 */
const absolute = (markdown, file) => {
	/**
	 * @param { string } link A link relative to `file`.
	 * @returns { string } The link as an absolute GitHub URL.
	 */
	const absoluteLink = (link) => new URL(link, `${base}${file}`).href
	/**
	 * @param { string } _match The whole Markdown link target, `](link)`.
	 * @param { string } link The link.
	 * @returns { string } The link target with an absolute URL.
	 */
	const markdownLink = (_match, link) => `](${absoluteLink(link)})`
	/**
	 * @param { string } _match The whole attribute, `name="link"`.
	 * @param { string } attr The attribute name.
	 * @param { string } link The link.
	 * @returns { string } The attribute with an absolute URL.
	 */
	const htmlLink = (_match, attr, link) => `${attr}="${absoluteLink(link)}"`
	return (
		markdown
			.replaceAll(/\]\((?!https?:|#|mailto:)(?<link>[^)]+)\)/gu, markdownLink)
			// HTML attributes too (the centered header uses <a href> and <img src>).
			.replaceAll(/(?<attr>href|src)="(?!https?:|#|mailto:)(?<link>[^"]+)"/gu, htmlLink)
	)
}

for (const file of ['README.md', 'CHANGELOG.md', 'docs/agents.md']) {
	const source = fs.readFileSync(path.join(root, file), 'utf8')
	fs.mkdirSync(path.dirname(path.join(pkgDir, file)), { recursive: true })
	fs.writeFileSync(path.join(pkgDir, file), absolute(source, file))
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'))
