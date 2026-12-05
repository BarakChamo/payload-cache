'use server'

import { cms } from '@/lib/cms'

/**
 * @description A Server Action that writes through the Local API. `immediate: true` makes payload-cache use
 * `updateTag` (read-your-own-writes): the response to this action already renders the new value,
 * instead of the stale-while-revalidate default that serves one stale response first.
 */
export async function likePost(formData: FormData) {
	const id = String(formData.get('id') ?? '')
	if (!id) {
		return
	}
	const payload = await cms.payload()
	const post = await payload.findByID({
		collection: 'posts',
		id,
		depth: 0,
		overrideAccess: true,
		disableErrors: true,
	})
	if (!post || post._status !== 'published') {
		return
	}
	await payload.update({
		collection: 'posts',
		id,
		data: { likes: (post.likes ?? 0) + 1 },
		depth: 0,
		// Local API writes bypass access control in Payload 3 by default (not in Payload 4): be explicit.
		overrideAccess: true,
		context: { payloadCache: { immediate: true } },
	})
}
