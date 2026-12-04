import { cacheTag, cacheLife } from 'next/cache'
import { stamp } from './stamp'
const tags = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}-${i}`)
export async function f3(run: string) {
  'use cache'
  cacheLife('days')
  cacheTag(...tags(`q3-${run}-c`, 60))
  return stamp('f3')
}
export async function f2(run: string) {
  'use cache'
  cacheLife('days')
  cacheTag(...tags(`q3-${run}-b`, 60))
  return { ...stamp('f2'), child: await f3(run) }
}
export async function f1(run: string) {
  'use cache'
  cacheLife('days')
  cacheTag(...tags(`q3-${run}-a`, 60))
  return { ...stamp('f1'), child: await f2(run) }
}
export async function single150(run: string) {
  'use cache'
  cacheLife('days')
  cacheTag(...tags(`q3s-${run}`, 150))
  return stamp('single150')
}
export async function remote150(run: string) {
  'use cache: remote'
  cacheLife('days')
  cacheTag(...tags(`q3r-${run}`, 150))
  return stamp('remote150')
}

// Tag `n` tags from ONE scope using several cacheTag() calls of <=100 each (Next caps per call, not per scope).
function tagChunked(prefix: string, n: number) {
  const all = tags(prefix, n)
  for (let i = 0; i < all.length; i += 100) cacheTag(...all.slice(i, i + 100))
}
export async function remoteN(run: string, n: number) {
  'use cache: remote'
  cacheLife('days')
  tagChunked(`q3rn-${run}`, n)
  return stamp(`remoteN-${n}`)
}
export async function remoteNested(run: string) {
  'use cache: remote'
  cacheLife('days')
  return { ...stamp('remoteNested'), child: await f1(run) }
}
export async function bigN(run: string, n: number) {
  'use cache'
  cacheLife('days')
  tagChunked(`q3b-${run}`, n)
  return stamp(`bigN-${n}`)
}
