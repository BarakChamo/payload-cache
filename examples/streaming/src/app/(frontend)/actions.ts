'use server'

import config from '@payload-config'
import { login, logout } from '@payloadcms/next/auth'
import { refresh } from 'next/cache'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'

import { getViewer } from '@/lib/viewer'

export async function signIn(formData: FormData) {
	const email = formData.get('email')
	const password = formData.get('password')
	if (typeof email !== 'string' || typeof password !== 'string') {
		redirect('/login?failed=1')
	}
	try {
		// Verifies the password and sets Payload's session cookie.
		await login({ collection: 'viewers', config, email, password })
	} catch {
		redirect('/login?failed=1')
	}
	redirect('/')
}

export async function signOut() {
	await logout({ config })
	refresh()
}

/**
 * @description Marks an episode watched, or unwatched if it already was. Writes as the viewer, so
 * the watched collection's access rules apply. The plugin does not track that collection: this
 * write expires nothing in the catalogue cache. refresh() re-renders the page for this viewer.
 */
export async function toggleWatched(formData: FormData) {
	const viewer = await getViewer()
	const episode = Number(formData.get('episode'))
	if (!viewer || !Number.isInteger(episode)) {
		redirect('/login')
	}
	const payload = await getPayload({ config })
	const asViewer = { user: viewer, overrideAccess: false } as const
	const { docs } = await payload.find({
		collection: 'watched',
		depth: 0,
		limit: 1,
		where: { episode: { equals: episode } },
		...asViewer,
	})
	const row = docs.at(0)
	await (row === undefined
		? payload.create({ collection: 'watched', data: { episode, viewer: viewer.id }, ...asViewer })
		: payload.delete({ collection: 'watched', id: row.id, ...asViewer }))
	refresh()
}
