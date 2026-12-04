import { revalidateTag } from 'next/cache'
export async function GET(req: Request) {
  const u = new URL(req.url)
  const tags = u.searchParams.getAll('tag')
  const p = u.searchParams.get('profile') || 'max'
  const profile = p === 'expire0' ? { expire: 0 } : p
  for (const t of tags) revalidateTag(t, profile as any)
  return Response.json({ revalidated: tags, profile, at: Date.now() })
}
