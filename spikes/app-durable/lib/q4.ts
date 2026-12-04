import { cacheTag, cacheLife } from 'next/cache'
import { stamp } from './stamp'
export async function q4Data(run: string, i: string) {
  'use cache'
  cacheLife('days')
  cacheTag(`q4-${run}-${i}`)
  return stamp('q4')
}
