/*
 * Smoke test of the two streaming apps, over HTTP only, with no dependencies (Node runs this
 * TypeScript file as is). Start both under `next start` after seeding the CMS (see README.md), then
 * run `bun run smoke` here. It signs in and toggles through the frontend's own forms, posted like a
 * browser without JavaScript.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const CMS = process.env.CMS_URL ?? 'http://localhost:3220'
const WEB = process.env.WEB_URL ?? 'http://localhost:3221'
const SHOW = 'lighthouse-keepers'
const OTHER = 'orbit-diner'
/** @description Episode numbers of SHOW each viewer has watched, from the CMS's seed. */
const SEEDED = { alice: [1, 2], bob: [3] }

interface Episode {
	id: number
	number: number
	title: string
}

const ok = (message: string) => {
	console.log(`ok - ${message}`)
}
const sleep = async (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
const unescape = (s: string) =>
	s.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

async function get(path: string, cookie?: string): Promise<string> {
	const res = await fetch(`${WEB}${path}`, { headers: cookie === undefined ? {} : { cookie } })
	assert.equal(res.status, 200, `GET ${path}`)
	return res.text()
}

/** @description The `data-rendered-at` of the cached marker `id`. */
function marker(html: string, id: string): string {
	const at = new RegExp(`data-rendered-at="(?<at>\\d+)" data-marker="${id}"`, 'u').exec(html)
		?.groups?.at
	assert.ok(at !== undefined, `marker ${id} rendered`)
	return at
}

/** @description Ids of the episodes marked watched, ascending. */
const watched = (html: string) =>
	[...html.matchAll(/data-watched="(?<id>\d+)"/gu)]
		.map((m) => Number(m.groups?.id))
		.toSorted((a, b) => a - b)

/** @description Posts the first form whose markup contains `needle`, as a browser without JS would. */
async function submit(
	path: string,
	html: string,
	needle: string,
	fields: Record<string, string>,
	cookie?: string,
): Promise<Response> {
	const form = [...html.matchAll(/<form[^>]*>[\s\S]*?<\/form>/gu)].find((m) =>
		m[0].includes(needle),
	)
	assert.ok(form !== undefined, `form with ${needle} on ${path}`)
	const body = new FormData()
	const hidden = /<input type="hidden" name="(?<name>[^"]+)"(?: value="(?<value>[^"]*)")?/gu
	for (const m of form[0].matchAll(hidden)) {
		body.append(unescape(m.groups?.name ?? ''), unescape(m.groups?.value ?? ''))
	}
	for (const [key, value] of Object.entries(fields)) {
		body.append(key, value)
	}
	const res = await fetch(`${WEB}${path}`, {
		body,
		// Browsers send Origin with a form post; Next.js checks it against Host for Server Actions.
		headers: cookie === undefined ? { origin: WEB } : { cookie, origin: WEB },
		method: 'POST',
		redirect: 'manual',
	})
	assert.ok(res.status < 400, `POST ${path} answered ${res.status}`)
	return res
}

/** @description Signs in through the frontend's form; returns the `viewer-token=…` cookie it set. */
async function signIn(name: string): Promise<string> {
	const res = await submit('/', await get('/'), 'data-form="sign-in"', {
		email: `${name}@example.com`,
		password: 'password',
	})
	const cookie = res.headers
		.getSetCookie()
		.map((c) => c.split(';')[0] ?? '')
		.find((c) => c.startsWith('viewer-token='))
	assert.ok(cookie !== undefined, `${name} got a viewer-token cookie`)
	assert.match(await get('/', cookie), new RegExp(`data-testid="viewer">${name}@example.com`, 'u'))
	return cookie
}

async function cms<T>(
	path: string,
	init: { body?: string; headers?: Record<string, string>; method?: string } = {},
): Promise<T> {
	const res = await fetch(`${CMS}${path}`, {
		...init,
		headers: { 'content-type': 'application/json', ...init.headers },
	})
	assert.ok(res.ok, `${init.method ?? 'GET'} ${CMS}${path} answered ${res.status}`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON from the CMS, typed by the caller
	return (await res.json()) as T
}

// 5. The frontend doesn't depend on Payload.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this app's own package.json
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
	dependencies?: object
	devDependencies?: object
}
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
assert.deepEqual(
	deps.filter((d) => d === 'payload' || d.startsWith('@payloadcms/')),
	[],
)
ok(`streaming-web depends on no Payload package (${deps.join(', ')})`)

const shows = await cms<{ docs: { id: number }[] }>(
	`/cms-api/shows?where[slug][equals]=${SHOW}&depth=0`,
)
const show = shows.docs.at(0)
assert.ok(show !== undefined, `show ${SHOW} seeded`)
const { docs: episodes } = await cms<{ docs: Episode[] }>(
	`/cms-api/episodes?where[show][equals]=${show.id}&sort=number&depth=0`,
)
const episodeNumber = (n: number) => {
	const found = episodes.find((e) => e.number === n)
	assert.ok(found !== undefined, `episode ${n} seeded`)
	return found
}
const idOf = (n: number) => episodeNumber(n).id
const path = `/shows/${SHOW}`

/**
 * @description Waits until `page` serves the same cached marker twice in a row. After a push, the
 * first request is served stale while the page renders again, and the revalidate route repeats the
 * push 2 s later (its race window), so a page settles a few seconds after a write.
 */
async function settled(page: string, id: string): Promise<string> {
	let last = ''
	for (let i = 0; i < 20; i += 1) {
		const at = marker(await get(page), id)
		if (at === last) {
			return at
		}
		last = at
		await sleep(1000)
	}
	throw new Error(`${page} never settled`)
}

await Promise.all([
	settled(path, 'show'),
	settled(`/shows/${OTHER}`, 'show'),
	settled('/', 'shows'),
])

const alice = await signIn('alice')
const bob = await signIn('bob')
ok('alice and bob signed in through the frontend form (httpOnly cookie on the frontend origin)')

// 1. One cached copy of the show page for everyone.
const pages = { alice: await get(path, alice), anon: await get(path), bob: await get(path, bob) }
const at = marker(pages.anon, 'show')
assert.equal(marker(pages.alice, 'show'), at)
assert.equal(marker(pages.bob, 'show'), at)
ok(`show page marker identical for anonymous, alice and bob (${at})`)

// 2. Per-viewer marks, read per request.
assert.deepEqual(watched(pages.alice), SEEDED.alice.map(idOf))
assert.deepEqual(watched(pages.bob), SEEDED.bob.map(idOf))
assert.deepEqual(watched(pages.anon), [])
assert.ok(!pages.anon.includes('name="episode"'), 'no toggles for anonymous visitors')
ok(
	`watched marks: alice ${watched(pages.alice).join(',')}, bob ${watched(pages.bob).join(',')}, anonymous none`,
)

// 3. Toggling watched changes only alice's marks; the catalogue cache is untouched.
const toggle = async (html: string) => {
	await submit(path, html, `name="episode" value="${idOf(4)}"`, {}, alice)
	return get(path, alice)
}
const toggled = await toggle(pages.alice)
assert.deepEqual(
	watched(toggled),
	[...SEEDED.alice, 4].map((n) => idOf(n)),
)
assert.equal(marker(toggled, 'show'), at)
assert.deepEqual(watched(await get(path, bob)), SEEDED.bob.map(idOf))
// Past the revalidate route's race window: a push would have refreshed the page by now.
await sleep(3000)
for (let i = 0; i < 3; i += 1) {
	assert.equal(marker(await get(path), 'show'), at, 'catalogue entry was not expired')
}
assert.deepEqual(watched(await toggle(toggled)), SEEDED.alice.map(idOf))
ok('toggling watched changed alice’s marks on the next request; cached marker unchanged after 3 s')

// 4. An editor's change reaches every visitor through the webhook; other pages keep their entry.
const { token } = await cms<{ token: string }>('/api/users/login', {
	body: JSON.stringify({ email: 'admin@example.com', password: 'password' }),
	method: 'POST',
})
const otherAt = marker(await get(`/shows/${OTHER}`), 'show')
const homeAt = marker(await get('/'), 'shows')
const episode = episodeNumber(2)

/** @description Renames the episode in the CMS; resolves with the first page that shows it. */
async function rename(title: string): Promise<{ html: string; requests: number }> {
	await cms(`/api/episodes/${episode.id}`, {
		body: JSON.stringify({ title }),
		headers: { authorization: `JWT ${token}` },
		method: 'PATCH',
	})
	for (let i = 1; i <= 20; i += 1) {
		const html = await get(path)
		if (html.includes(`<span>${title}</span>`)) {
			return { html, requests: i }
		}
		await sleep(500)
	}
	throw new Error(`"${title}" never reached ${path}`)
}

const title = `${episode.title} (edited ${Date.now()})`
const edited = await rename(title)
assert.notEqual(marker(edited.html, 'show'), at)
await sleep(2500)
const newAt = await settled(path, 'show')
for (const cookie of [alice, bob]) {
	const html = await get(path, cookie)
	assert.ok(html.includes(`<span>${title}</span>`))
	assert.equal(marker(html, 'show'), newAt)
}
assert.equal(marker(await get(`/shows/${OTHER}`), 'show'), otherAt, `${OTHER} kept its entry`)
assert.equal(marker(await get('/'), 'shows'), homeAt, 'home kept its entry')
ok(
	`episode rename shown to everyone after ${edited.requests} request(s); ${OTHER} and home kept theirs`,
)
await rename(episode.title)
ok('restored the episode title')
