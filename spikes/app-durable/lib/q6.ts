import { cacheTag, cacheLife } from 'next/cache'
import { stamp } from './stamp'
export async function q6Remote(key: string) {
  'use cache: remote'
  cacheLife('days')
  cacheTag(`q6-${key}`)
  return stamp('q6-remote')
}
