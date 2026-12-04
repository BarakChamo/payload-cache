import { cacheTag, cacheLife } from 'next/cache'
import { stamp } from './stamp'
export async function q2Data(run: string) {
  'use cache'
  cacheLife('days')
  cacheTag(`q2-${run}`)
  return stamp('use-cache')
}
export async function q2Remote(run: string) {
  'use cache: remote'
  cacheLife('days')
  cacheTag(`q2-${run}`)
  return stamp('use-cache-remote')
}
