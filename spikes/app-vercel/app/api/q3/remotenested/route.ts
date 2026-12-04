import { connection } from 'next/server'
import { remoteNested } from '../../../../lib/q3'
export async function GET(req: Request) {
  await connection()
  return Response.json({ served: Date.now(), v: await remoteNested(new URL(req.url).searchParams.get('run')!) })
}
