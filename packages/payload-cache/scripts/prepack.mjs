// Copies the repository README, CHANGELOG and LICENSE into the package before packing, rewriting
// Relative links to absolute GitHub URLs so they work on npmjs.com.
import fs from 'node:fs'
import path from 'node:path'

const pkgDir = path.resolve(import.meta.dirname, '..')
const root = path.resolve(pkgDir, '../..')
const base = 'https://github.com/BarakChamo/payload-cache/blob/main/'

/**
 * @param { string } link A relative link from the repository root.
 * @returns { string } The link as an absolute GitHub URL.
 */
const absoluteLink = (link) => `${base}${link.replace(/^\.\//u, '')}`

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

/**
 * @param { string } markdown A Markdown document.
 * @returns { string } The document with relative links made absolute.
 */
const absolute = (markdown) =>
	markdown
		.replaceAll(/\]\((?!https?:|#|mailto:)(?<link>[^)]+)\)/gu, markdownLink)
		// HTML attributes too (the centered header uses <a href> and <img src>).
		.replaceAll(/(?<attr>href|src)="(?!https?:|#|mailto:)(?<link>[^"]+)"/gu, htmlLink)

for (const file of ['README.md', 'CHANGELOG.md']) {
	const source = fs.readFileSync(path.join(root, file), 'utf8')
	fs.writeFileSync(path.join(pkgDir, file), absolute(source))
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'))
