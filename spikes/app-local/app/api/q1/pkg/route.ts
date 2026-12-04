import { connection } from 'next/server'
import { getCachedValue } from 'pkg-use-cache'
export async function GET() {
  await connection()
  const v = await getCachedValue('a')
  return Response.json({ served: Date.now(), v })
}
