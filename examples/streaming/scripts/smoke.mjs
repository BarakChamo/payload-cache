/**
 * @description Smoke test against a running `next start` of this example, freshly seeded:
 * `node scripts/smoke.mjs [http://localhost:3210]`. Plain Node, no dependencies. Restores what it
 * changes, so it can run again without reseeding.
 */
// oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call, typescript/no-unsafe-return -- JSON answers are untyped here; the asserts below check what is used
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const base = process.argv.at(2) ?? process.env.SMOKE_URL ?? 'http://localhost:3210'
const showPath = '/shows/night-shift'
const otherPath = '/shows/small-claims'

/**
 * @param { string } path Under /api.
 * @param { { token?: string; method?: string; body?: object } } [init] Who asks, and what.
 * @returns { Promise<any> } The JSON answer.
 */
async function api(path, { token = '', method = 'GET', body } = {}) {
	const res = await fetch(`${base}/api${path}`, {
		method,
		headers: {
			'Content-Type': 'application/json',
			...(token === '' ? {} : { Authorization: `JWT ${token}` }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	assert.ok(res.ok, `${method} /api${path}: ${String(res.status)} ${await res.clone().text()}`)
	return res.json()
}

/**
 * @param { string } collection The auth collection.
 * @param { string } email The seeded account.
 * @returns { Promise<string> } A token, sent as Payload's cookie or `Authorization` header.
 */
async function signIn(collection, email) {
	const { token } = await api(`/${collection}/login`, {
		method: 'POST',
		body: { email, password: 'password' },
	})
	assert.equal(typeof token, 'string', `${email} signs in`)
	return token
}

/**
 * @description Fetches a page as a visitor, or as a viewer with their token as Payload's cookie.
 *
 * @param { string } path The page.
 * @param { string } [token] A viewer's token.
 */
async function page(path, token = '') {
	const res = await fetch(`${base}${path}`, {
		headers: token === '' ? {} : { Cookie: `payload-token=${token}` },
	})
	assert.equal(res.status, 200, `GET ${path}`)
	const html = await res.text()
	const marker = /data-rendered-at="(?<at>\d+)" data-marker="show"/u.exec(html)?.groups?.at ?? ''
	assert.notEqual(marker, '', `${path} has a cached marker`)
	const watched = [...html.matchAll(/data-episode="(?<code>[^"]+)" data-watched="true"/gu)]
	const titles = [...html.matchAll(/data-testid="episode-title">(?<title>[^<]*)</gu)]
	return {
		marker,
		watched: watched.map((m) => m.groups?.code ?? ''),
		titles: titles.map((m) => m.groups?.title ?? ''),
	}
}

/**
 * @description Polls a page until it shows `title`. Edits are stale-while-revalidate: the first
 * request after one may still get the old page while the new one renders in the background.
 *
 * @param { string } path The page.
 * @param { string } title An episode title it should show.
 */
async function waitForTitle(path, title) {
	let p = await page(path)
	for (let attempt = 0; attempt < 10 && !p.titles.includes(title); attempt += 1) {
		await sleep(300)
		p = await page(path)
	}
	assert.ok(p.titles.includes(title), `${path} shows "${title}"`)
	return p
}

/** @param { string } message What passed. */
function step(message) {
	console.log(`ok - ${message}`)
}

const alice = await signIn('viewers', 'alice@example.com')
const bob = await signIn('viewers', 'bob@example.com')
const admin = await signIn('users', 'admin@example.com')

// Warm the entries: the first request after a build or an edit may render them in the background.
for (const path of [showPath, otherPath]) {
	let previous = ''
	for (let attempt = 0; attempt < 10; attempt += 1) {
		const { marker } = await page(path)
		if (marker === previous) {
			break
		}
		previous = marker
		await sleep(300)
	}
}

// 1 and 2: one cached list for everyone, each viewer's own marks.
const anon = await page(showPath)
const a = await page(showPath, alice)
const b = await page(showPath, bob)
assert.equal(a.marker, anon.marker, 'alice gets the cached list')
assert.equal(b.marker, anon.marker, 'bob gets the cached list')
step(`cached marker identical for anonymous, alice and bob (${anon.marker})`)
assert.deepEqual(anon.watched, [])
assert.deepEqual(a.watched, ['S1E1', 'S1E2'])
assert.deepEqual(b.watched, ['S1E3'])
step(`watched marks: anonymous none, alice ${a.watched.join(',')}, bob ${b.watched.join(',')}`)

// 3: alice watches S1E4 through the REST API with her own token, then unwatches it.
const list = await api('/episodes?depth=0&limit=100&where[show.slug][equals]=night-shift')

/**
 * @param { number } n The episode number in season 1.
 * @returns { { id: number; title: string } } The episode.
 */
function episode(n) {
	const found = list.docs.find((e) => e.number === n)
	assert.notEqual(found, undefined, `episode ${String(n)}`)
	return found
}
const created = await api('/watched', {
	token: alice,
	method: 'POST',
	body: { episode: episode(4).id },
})
const a2 = await page(showPath, alice)
assert.deepEqual(a2.watched, ['S1E1', 'S1E2', 'S1E4'], 'alice sees her new mark at once')
assert.equal(a2.marker, anon.marker, 'toggling watched does not re-render the cached list')
const b2 = await page(showPath, bob)
assert.deepEqual(b2.watched, ['S1E3'], 'bob is unaffected')
await api(`/watched/${String(created.doc.id)}`, { token: alice, method: 'DELETE' })
const a3 = await page(showPath, alice)
assert.deepEqual(a3.watched, ['S1E1', 'S1E2'])
assert.equal(a3.marker, anon.marker)
step('toggling watched changes only alice’s marks; cached marker unchanged')

// 4: an editor renames an episode; the page refreshes for everyone, the other show does not.
const otherBefore = await page(otherPath)
const first = episode(1)
const renamed = `${first.title} (edited ${String(Date.now())})`
await api(`/episodes/${String(first.id)}`, {
	token: admin,
	method: 'PATCH',
	body: { title: renamed },
})
const fresh = await waitForTitle(showPath, renamed)
assert.notEqual(fresh.marker, anon.marker, 'the cached list re-rendered')
for (const token of [alice, bob]) {
	const p = await page(showPath, token)
	assert.equal(p.marker, fresh.marker, 'viewers share the refreshed list')
	assert.ok(p.titles.includes(renamed))
}
const otherAfter = await page(otherPath)
assert.equal(otherAfter.marker, otherBefore.marker, 'another show keeps its cached entry')
step(`edit refreshed ${showPath} for everyone (${fresh.marker}); ${otherPath} kept its marker`)
await api(`/episodes/${String(first.id)}`, {
	token: admin,
	method: 'PATCH',
	body: { title: first.title },
})
await waitForTitle(showPath, first.title)

console.log('smoke passed')
