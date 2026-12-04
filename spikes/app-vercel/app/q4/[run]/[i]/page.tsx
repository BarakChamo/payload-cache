import { cacheLife } from 'next/cache'
import { q4Data } from '../../../../lib/q4'
export async function generateStaticParams() { return [{ run: 'build', i: '0' }] }
async function Body({ run, i }: { run: string; i: string }) {
  'use cache'
  cacheLife('days')
  const d = await q4Data(run, i)
  return <pre id="data">{JSON.stringify({ renderedAt: Date.now(), d })}</pre>
}
export default async function Page({ params }: { params: Promise<{ run: string; i: string }> }) {
  const { run, i } = await params
  return <Body run={run} i={i} />
}
