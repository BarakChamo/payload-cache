import { connection } from 'next/server'
import { getCache } from '@vercel/functions'
import { stamp } from '../../../../lib/stamp'
export async function GET(req: Request) {
  await connection()
  const run = new URL(req.url).searchParams.get('run')!
  const cache = getCache()
  const key = `rc-${run}`
  let v = await cache.get(key)
  const hit = v != null
  if (!hit) { v = stamp('getCache'); await cache.set(key, v, { tags: [`q2-${run}`], ttl: 86400 }) }
  return Response.json({ served: Date.now(), hit, v })
}
