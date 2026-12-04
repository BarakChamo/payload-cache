import { connection } from 'next/server'
import { q2Remote } from '../../../../lib/q2'
export async function GET(req: Request) {
  await connection()
  const run = new URL(req.url).searchParams.get('run')!
  return Response.json({ served: Date.now(), v: await q2Remote(run) })
}
