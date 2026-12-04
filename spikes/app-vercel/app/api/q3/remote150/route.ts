import { connection } from 'next/server'
import { remote150 } from '../../../../lib/q3'
export async function GET(req: Request) {
  await connection()
  const run = new URL(req.url).searchParams.get('run')!
  return Response.json({ served: Date.now(), v: await remote150(run) })
}
