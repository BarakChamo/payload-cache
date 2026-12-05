import config from '@payload-config'
import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'

/**
 * @description Turn on Next.js draft mode for a logged-in Payload user, then redirect to the page.
 * In draft mode the `cms` reader returns drafts and Next.js neither reads nor writes cached
 * entries, so previews never leak into what visitors see.
 */
export async function GET(request: Request) {
	const url = new URL(request.url)
	const path = url.searchParams.get('path') ?? '/'
	if (!path.startsWith('/') || path.startsWith('//')) {
		return new Response('Invalid path', { status: 400 })
	}
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: request.headers })
	if (!user) {
		return new Response('Log in to the admin to preview drafts', { status: 401 })
	}
	const draft = await draftMode()
	draft.enable()
	return redirect(path)
}
