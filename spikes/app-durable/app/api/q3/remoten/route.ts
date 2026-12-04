import { connection } from 'next/server'
import { remoteN } from '../../../../lib/q3'
export async function GET(req: Request) {
  await connection()
  const u = new URL(req.url)
  return Response.json({ served: Date.now(), v: await remoteN(u.searchParams.get('run')!, Number(u.searchParams.get('n'))) })
}
