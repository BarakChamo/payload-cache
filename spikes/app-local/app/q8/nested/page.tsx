import { middle } from '../../../lib'
export default async function Page() {
  const v = await middle()
  return <pre id="data">{JSON.stringify(v)}</pre>
}
