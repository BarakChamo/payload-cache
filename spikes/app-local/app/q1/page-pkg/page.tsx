import { getCachedValue } from 'pkg-use-cache'
export default async function Page() {
  const v = await getCachedValue('page')
  return <pre id="data">{JSON.stringify(v)}</pre>
}
