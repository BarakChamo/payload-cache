import { cacheLife } from 'next/cache'
import { bigN } from '../../../../../lib/q3'
export async function generateStaticParams() { return [{ run: 'build', n: '10' }] }
async function Body({ run, n }: { run: string; n: number }) {
  'use cache'
  cacheLife('days')
  const d = await bigN(run, n)
  return <pre id="data">{JSON.stringify({ renderedAt: Date.now(), d })}</pre>
}
export default async function Page({ params }: { params: Promise<{ run: string; n: string }> }) {
  const { run, n } = await params
  return <Body run={run} n={Number(n)} />
}
