import { revalidateTag } from 'next/cache'
export async function GET(req: Request) {
  const u = new URL(req.url)
  const tags = u.searchParams.getAll('tag')
  const prefix = u.searchParams.get('prefix')
  if (prefix) {
    const from = Number(u.searchParams.get('from') || 0), to = Number(u.searchParams.get('to') || 0)
    for (let i = from; i <= to; i++) tags.push(`${prefix}${i}`)
  }
  const p = u.searchParams.get('profile') || 'max'
  const profile = p === 'expire0' ? { expire: 0 } : p
  const t0 = Date.now()
  for (const t of tags) revalidateTag(t, profile as any)
  console.log(`[revalidate] count=${tags.length} first=${tags[0]} last=${tags[tags.length - 1]} profile=${JSON.stringify(profile)}`)
  return Response.json({ count: tags.length, first: tags[0], last: tags[tags.length - 1], profile, at: t0 })
}
