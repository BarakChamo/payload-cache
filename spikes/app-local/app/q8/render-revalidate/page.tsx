import { revalidateTag } from 'next/cache'
import { connection } from 'next/server'
import { Suspense } from 'react'
async function Inner() {
  await connection()
  let r = 'no-throw'
  try { revalidateTag('n-inner', 'max') } catch (e: any) { r = 'threw: ' + e.message }
  return <pre id="data">{r}</pre>
}
export default function Page() {
  return <Suspense fallback={<p>loading</p>}><Inner /></Suspense>
}
