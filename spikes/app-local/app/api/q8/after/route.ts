import { revalidateTag } from 'next/cache'
import { after } from 'next/server'
import { errlog } from '../../../../errlog'
export async function GET(req: Request) {
  const tag = new URL(req.url).searchParams.get('tag') || 'n-inner'
  after(async () => {
    try { revalidateTag(tag, 'max'); errlog.push({ where: 'after', ok: true, tag }) }
    catch (e: any) { errlog.push({ where: 'after', ok: false, msg: e.message }) }
  })
  return Response.json({ scheduled: tag })
}
