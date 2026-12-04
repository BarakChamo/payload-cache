import { connection } from 'next/server'
import { appScopeWithPkgTags } from '../../../../lib'
import { tryTagOutsideScope } from 'pkg-tagger'
export async function GET() {
  await connection()
  const v = await appScopeWithPkgTags('y')
  return Response.json({ served: Date.now(), v, outside: tryTagOutsideScope() })
}
