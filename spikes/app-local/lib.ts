import { cacheTag, cacheLife } from 'next/cache'
import { readAndTag } from 'pkg-tagger'

// App-owned 'use cache' scope; tags come from package code (no directive in package).
export async function appScopeWithPkgTags(tag: string) {
  'use cache'
  cacheLife('hours')
  return readAndTag([tag])
}

// Q8 nested scopes: inner tags 'n-inner', middle tags 'n-mid', page has none of its own.
export async function inner() {
  'use cache'
  cacheTag('n-inner')
  return { inner: Date.now(), nonce: Math.random().toString(36).slice(2, 8) }
}
export async function middle() {
  'use cache'
  cacheTag('n-mid')
  const i = await inner()
  return { middle: Date.now(), nonce: Math.random().toString(36).slice(2, 8), i }
}
