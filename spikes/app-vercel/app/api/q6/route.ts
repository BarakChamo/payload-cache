import { connection } from 'next/server'
import { q6Remote } from '../../../lib/q6'
export async function GET(req: Request) {
  await connection()
  const key = new URL(req.url).searchParams.get('key') || 'a'
  return Response.json({ served: Date.now(), deployment: process.env.VERCEL_DEPLOYMENT_ID ?? null, v: await q6Remote(key) })
}
