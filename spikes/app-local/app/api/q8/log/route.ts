import { connection } from 'next/server'
import { errlog } from '../../../../errlog'
export async function GET() { await connection(); return Response.json(errlog) }
