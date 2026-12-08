'use server'

import { refresh } from 'next/cache'
import { cookies, headers } from 'next/headers'

import { asViewer, CMS_URL, getViewer, TOKEN_COOKIE } from '@/lib/cms'

/**
 * @description Signs in against the CMS's `viewers` collection and keeps the token in an httpOnly
 * cookie on this app's origin (the browser never sees it). Setting a cookie re-renders the page.
 */
export async function signIn(form: FormData) {
	const res = await fetch(`${CMS_URL}/api/viewers/login`, {
		body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
		cache: 'no-store',
		headers: { 'content-type': 'application/json' },
		method: 'POST',
	})
	if (!res.ok) {
		// Shortcut: a wrong password just leaves the form in place; show an error with useActionState.
		return
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from Payload's login endpoint
	const { exp, token } = (await res.json()) as { exp: number; token: string }
	const request = await headers()
	const jar = await cookies()
	jar.set(TOKEN_COOKIE, token, {
		expires: new Date(exp * 1000),
		httpOnly: true,
		path: '/',
		sameSite: 'lax',
		secure: request.get('x-forwarded-proto') === 'https',
	})
}

/** @description Ends the session in the CMS too, then forgets the token. */
export async function signOut() {
	const viewer = await getViewer()
	if (viewer) {
		await asViewer(viewer.token, '/viewers/logout', { method: 'POST' }).catch(() => null)
	}
	const jar = await cookies()
	jar.delete(TOKEN_COOKIE)
}

/**
 * @description Marks an episode watched, or unwatched if it was. The CMS stores the row as the
 * signed-in viewer's and only lets them touch their own. Nothing cached changes: the catalogue is
 * untouched, and `refresh()` only re-renders this page, whose watched marks are read per request.
 */
export async function toggleWatched(form: FormData) {
	const episode = Number(form.get('episode'))
	const viewer = await getViewer()
	if (!viewer || !Number.isInteger(episode)) {
		return
	}
	const where = `where[episode][equals]=${episode}`
	const found = await asViewer(viewer.token, `/watched?${where}&depth=0&limit=1`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from Payload's REST API
	const { totalDocs } = (await found.json()) as { totalDocs: number }
	await (totalDocs > 0
		? asViewer(viewer.token, `/watched?${where}`, { method: 'DELETE' })
		: asViewer(viewer.token, '/watched', { body: JSON.stringify({ episode }), method: 'POST' }))
	refresh()
}
