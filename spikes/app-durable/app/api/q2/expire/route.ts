import { connection } from 'next/server'
import { getCache } from '@vercel/functions'
export async function GET(req: Request) {
  await connection()
  const tags = new URL(req.url).searchParams.getAll('tag')
  const t0 = Date.now()
  let r: any
  try { r = await getCache().expireTag(tags.length === 1 ? tags[0] : tags); } catch (e: any) { r = 'threw: ' + e.message }
  console.log('[expireTag]', tags, r)
  return Response.json({ expired: tags, result: r ?? null, at: t0, ms: Date.now() - t0 })
}
