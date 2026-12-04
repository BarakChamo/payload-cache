// Copies the repository README and LICENSE into the package before packing, rewriting
// relative links to absolute GitHub URLs so they work on npmjs.com.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = path.resolve(pkgDir, '../..')
const base = 'https://github.com/BarakChamo/payload-cache/blob/main/'

const readme = fs
  .readFileSync(path.join(root, 'README.md'), 'utf8')
  .replace(/\]\((?!https?:|#|mailto:)([^)]+)\)/g, (_, link) => `](${base}${link.replace(/^\.\//, '')})`)
  // HTML attributes too (the centered header uses <a href> and <img src>).
  .replace(/(href|src)="(?!https?:|#|mailto:)([^"]+)"/g, (_, attr, link) => `${attr}="${base}${link.replace(/^\.\//, '')}"`)
fs.writeFileSync(path.join(pkgDir, 'README.md'), readme)
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'))
