import { cacheLife } from 'next/cache'
import { single150 } from '../../../../lib/q3'
export async function generateStaticParams() { return [{ run: 'build' }] }
async function Body({ run }: { run: string }) {
  'use cache'
  cacheLife('days')
  const d = await single150(run)
  return <pre id="data">{JSON.stringify({ renderedAt: Date.now(), d })}</pre>
}
export default async function Page({ params }: { params: Promise<{ run: string }> }) {
  const { run } = await params
  return <Body run={run} />
}
