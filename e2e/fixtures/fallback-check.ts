// Runs OUTSIDE any request (like a seed or migration): the next transport cannot revalidate
// here, so payload-cache must fall back to webhookTransport and invalidate the deployed site.
import config from '@payload-config'
import { getPayload } from 'payload'
import { waitForInvalidations } from 'payload-cache'

const payload = await getPayload({ config })
const { docs } = await payload.find({
	collection: 'posts',
	limit: 1,
	overrideAccess: true,
	where: { slug: { equals: 'hello-world' } },
})
const title = `Hello from a script ${Date.now()}`
await payload.update({
	collection: 'posts',
	data: { title },
	id: docs[0]!.id,
	overrideAccess: true,
})
await waitForInvalidations()
console.log(`FALLBACK_TITLE=${title}`)
process.exit(0)
