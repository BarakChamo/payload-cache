import { appScopeWithPkgTags } from '../../../lib'
export default async function Page() {
  const v = await appScopeWithPkgTags('y')
  return <pre id="data">{JSON.stringify(v)}</pre>
}
