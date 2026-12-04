import { revalidateTag } from 'next/cache'
import { errlog } from '../../../../errlog'
export async function GET(req: Request) {
  const u = new URL(req.url)
  const tag = u.searchParams.get('tag') || 'n-inner'
  const delay = Number(u.searchParams.get('delay') || 500)
  const p = u.searchParams.get('profile') || 'max'
  const profile = p === 'expire0' ? { expire: 0 } : p
  setTimeout(() => {
    try { revalidateTag(tag, profile as any); errlog.push({ where: 'setTimeout', delay, ok: true, tag, at: Date.now() }) }
    catch (e: any) { errlog.push({ where: 'setTimeout', ok: false, name: e.name, msg: e.message, stack: String(e.stack).split('\n').slice(0, 4) }) }
  }, delay)
  return Response.json({ scheduled: tag, delay, profile })
}
