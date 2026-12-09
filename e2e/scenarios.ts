/* The HTTP scenarios run against a started example. */
import { asDoc, docsOf } from './api.ts'
import type { Api, Doc } from './api.ts'
import { get, isNotFound, listedSlugs, text } from './http.ts'
import type { Page } from './http.ts'
import { defined, field, log, poll, sleep } from './lib.ts'
import type { Results } from './lib.ts'

export interface ScenarioOptions {
	/**
	 * @description Exact (document-level) invalidation: assert that unrelated pages keep their
	 * render.
	 */
	precise: boolean
	/** @description The example serves /public-api (createPublicApiRoute). */
	publicApi: boolean
	/**
	 * @description The example serves /cms-api (createApiRoute) and /account (signed-in data cached per
	 * user with cms.as), with read.users on.
	 */
	signedIn: boolean
	/**
	 * @description The example serves /plain-render: plain reads with no directive, cached by read.localApi
	 * under Cache Components.
	 */
	renderReads: boolean
}

/**
 * @description NextTransport's default raceWindowMs: every write is invalidated again this much
 * later.
 */
const RACE_WINDOW_MS = 2000

const POSTS = ['hello-world', 'tagging-reads', 'postgres-commits', 'stale-while-revalidate']
const AUTHORS = ['alice', 'bob', 'carol']
/**
 * @description Pages that read through `cms`, and the same pages written with plain Local API calls
 * (/plain).
 */
const PAGES = [
	'/',
	...POSTS.map((s) => `/posts/${s}`),
	...AUTHORS.map((s) => `/authors/${s}`),
	'/plain',
	'/plain/hello-world',
	'/plain/tagging-reads',
]

const markerOf = (path: string) => {
	if (path.startsWith('/plain')) {
		return 'plain'
	}
	if (path === '/') {
		return 'home'
	}
	return path.startsWith('/posts/') ? 'post' : 'author'
}
const fmt = (m: Record<string, number>) => JSON.stringify(m)

type Snapshot = Record<string, Page>
const snapshotOf = (snap: Snapshot, path: string) => defined(snap[path], `snapshot of ${path}`)

/** @description What every scenario works with: the app, the admin API and the results. */
interface Ctx {
	base: string
	api: Api
	R: Results
	opts: ScenarioOptions
	g: (path: string, cookie?: string) => Promise<Page>
}

/** @description The post created by the publish scenario and taken through its lifecycle. */
interface FreshPost {
	id: Doc['id']
	slug: string
	title: string
}

/**
 * @description Request every page until two consecutive responses carry the same markers. First wait out
 * payload-cache's repeat invalidation (nextTransport raceWindowMs, 2 s) of the last write.
 */
async function settle({ api, g }: Ctx, paths = PAGES): Promise<Snapshot> {
	// Remote platforms (Vercel) need longer for the repeat invalidation to propagate.
	const wait =
		api.lastWriteAt + RACE_WINDOW_MS + Number(process.env.E2E_SETTLE_MARGIN_MS ?? 500) - Date.now()
	if (wait > 0) {
		await sleep(wait)
	}
	const snap: Snapshot = {}
	for (const path of paths) {
		let prev = await g(path)
		for (let i = 0; i < 60; i += 1) {
			await sleep(100)
			const next = await g(path)
			// On Vercel a soft-invalidated page is served STALE for every request until its
			// background regeneration lands (about a second), so identical STALE responses are
			// not settled yet.
			// Locally, x-nextjs-cache: STALE likewise means a background re-render is still on its way.
			if (
				fmt(next.markers) === fmt(prev.markers) &&
				next.vercelCache !== 'STALE' &&
				next.cache !== 'STALE'
			) {
				break
			}
			prev = next
		}
		snap[path] = prev
	}
	return snap
}

/**
 * @description Each page's markers, asked 3 times: a stale-while-revalidate invalidation serves the
 * old render once.
 */
async function renders(g: Ctx['g'], path: string): Promise<string[]> {
	const seen: string[] = []
	for (let i = 0; i < 3; i += 1) {
		const page = await g(path)
		seen.push(fmt(page.markers))
		await sleep(250)
	}
	return seen
}

/**
 * @description A write of the same kind as the scenario's, repeated to confirm a re-render. It waits
 * until the write shows.
 */
type Repeat = () => Promise<void>

/**
 * @description Unrelated pages must keep their render. A re-render can also come from outside the
 * write (a background regeneration still landing, a cold instance on Vercel), so a page that
 * re-rendered is checked again across a repeat of the same kind of write: a tag the write wrongly
 * reaches re-renders the page every time, while a one-off re-render doesn't repeat.
 */
async function assertUntouched(c: Ctx, snap: Snapshot, paths: string[], repeat?: Repeat) {
	const { R, g, opts } = c
	const changed = new Map<string, string>()
	for (const path of paths) {
		const before = fmt(snapshotOf(snap, path).markers)
		const seen = await renders(g, path)
		if (!seen.every((s) => s === before)) {
			changed.set(path, `before ${before} after ${seen.join(' ')}`)
		}
	}
	const failed = [...changed.keys()]
	if (opts.precise && failed.length > 0 && repeat) {
		log(`info [${R.scenario}] ${failed.join(', ')} re-rendered; repeating the write to confirm`)
		const again = await settle(c, failed)
		await repeat()
		for (const path of failed) {
			const before = fmt(snapshotOf(again, path).markers)
			const seen = await renders(g, path)
			const first = changed.get(path) ?? ''
			if (seen.every((s) => s === before)) {
				R.notes.push(`[${R.scenario}] ${path} re-rendered once but not on a repeat: ${first}`)
				changed.delete(path)
			} else {
				changed.set(path, `${first}; on a repeat: before ${before} after ${seen.join(' ')}`)
			}
		}
	}
	for (const path of paths) {
		const detail = changed.get(path)
		const ok = detail === undefined
		if (opts.precise) {
			R.check(`unrelated ${path} keeps its render`, ok, detail ?? 'same markers')
		} else {
			R.notes.push(
				`[${R.scenario}] ${path} ${ok ? 'kept its render' : 're-rendered (collection-level tags)'}`,
			)
			log(
				`info [${R.scenario}] unrelated ${path}: ${ok ? 'kept its render' : 're-rendered (expected with collection-level tags)'}`,
			)
		}
	}
}

// ---------------------------------------------------------------- cached
async function cached(c: Ctx) {
	const { R, g } = c
	R.scenario = 'cached'
	const warm = await settle(c)
	for (const path of PAGES) {
		const a = await g(path)
		await sleep(200)
		const b = await g(path)
		const key = markerOf(path)
		R.check(
			`${path} is served from cache (same ${key} marker)`,
			a.status === 200 &&
				b.status === 200 &&
				a.markers[key] !== undefined &&
				fmt(a.markers) === fmt(b.markers) &&
				fmt(a.markers) === fmt(snapshotOf(warm, path).markers),
			`status ${a.status}/${b.status} markers ${fmt(a.markers)} vs ${fmt(b.markers)}`,
			{ ms: b.ms },
		)
	}
	R.check(
		'draft post is not visible',
		isNotFound(await g('/posts/draft-post')) && isNotFound(await g('/posts/draft-post')),
	)
	const home = await g('/')
	R.check('draft post is not listed on /', !listedSlugs(home.html).includes('draft-post'))
}

// ---------------------------------------------------------------- edit post title
async function editPost(c: Ctx) {
	const { R, api, g, opts } = c
	R.scenario = 'edit-post'
	const snap = await settle(c)
	const post = await api.findBySlug('posts', 'hello-world')
	const title = `Hello world (edited ${Date.now()})`
	await api.req('PATCH', `/api/posts/${post.id}`, { title })
	R.timings['edit-post: PATCH ms'] = api.lastMs
	R.eventually(
		'post page shows the new title',
		await poll(
			async () => g('/posts/hello-world'),
			(p) => text(p.html, 'post-title') === title,
		),
		(p) => `title ${text(p.html, 'post-title')}`,
	)
	R.eventually(
		'/ shows the new title',
		await poll(
			async () => g('/'),
			(p) => p.html.includes(title),
		),
	)
	R.eventually(
		"the author's page shows the new title",
		await poll(
			async () => g('/authors/alice'),
			(p) => p.html.includes(title),
		),
	)
	if (opts.renderReads) {
		R.eventually(
			'/plain-render shows the new title',
			await poll(
				async () => g('/plain-render'),
				(p) => p.html.includes(title),
			),
		)
	}
	await assertUntouched(
		c,
		snap,
		['/posts/tagging-reads', '/posts/postgres-commits', '/authors/bob'],
		async () => {
			const again = `Hello world (edited again ${Date.now()})`
			await api.req('PATCH', `/api/posts/${post.id}`, { title: again })
			await poll(
				async () => g('/posts/hello-world'),
				(p) => text(p.html, 'post-title') === again,
			)
		},
	)
}

// ---------------------------------------------------------------- plain Local API reads (opt-in)
// /plain/[slug] reads posts with payload.find() instead of cms. The website example tags those
// reads with `read: { tag: true }` inside "use cache"; the other example caches them with the
// experimental `read: { localApi: true }` (unstable_cache, collection-level tags).
async function plainReads(c: Ctx) {
	const { R, api, g } = c
	R.scenario = 'plain-reads'
	const PLAIN = ['/plain/hello-world', '/plain/tagging-reads']
	const snap = await settle(c, PLAIN)
	for (const path of PLAIN) {
		const a = await g(path)
		await sleep(200)
		const b = await g(path)
		R.check(
			`${path} is served from cache (same plain marker)`,
			a.status === 200 &&
				a.markers.plain !== undefined &&
				fmt(a.markers) === fmt(b.markers) &&
				fmt(a.markers) === fmt(snapshotOf(snap, path).markers),
			`status ${a.status} markers ${fmt(a.markers)} vs ${fmt(b.markers)}`,
		)
	}
	const post = await api.findBySlug('posts', 'hello-world')
	const title = `Hello plain (edited ${Date.now()})`
	await api.req('PATCH', `/api/posts/${post.id}`, { title })
	R.eventually(
		'/plain/hello-world shows the new title',
		await poll(
			async () => g('/plain/hello-world'),
			(p) => text(p.html, 'post-title') === title,
		),
		(p) => `title ${text(p.html, 'post-title')}`,
	)
	await assertUntouched(c, snap, ['/plain/tagging-reads'], async () => {
		const again = `Hello plain (edited again ${Date.now()})`
		await api.req('PATCH', `/api/posts/${post.id}`, { title: again })
		await poll(
			async () => g('/plain/hello-world'),
			(p) => text(p.html, 'post-title') === again,
		)
	})
}

// ---------------------------------------------------------------- public REST mirror (opt-in)
async function publicRest({ R, api, g }: Ctx, path: string) {
	const first = await g(path)
	const body: unknown = JSON.parse(first.html)
	const firstDoc = field(field(body, 'docs'), '0')
	// Locally the generic header names are used; on Vercel the CDN strips Vercel-Cache-Tag.
	const tags = first.headers.get('cache-tag') ?? first.headers.get('vercel-cache-tag')
	const cdn =
		first.headers.get('cdn-cache-control') ?? first.headers.get('vercel-cdn-cache-control')
	R.check(
		'public API answers with the post',
		first.status === 200 && field(firstDoc, 'slug') === 'tagging-reads',
		`status ${first.status}`,
	)
	if (first.vercelCache === null) {
		R.check(
			'public API response carries CDN cache headers',
			Boolean(cdn) && Boolean(tags?.includes(':v:posts:slug=')),
			`cdn ${cdn} tags ${tags}`,
		)
	} else {
		// On Vercel the CDN consumes those headers: the response itself must come from the cache.
		R.eventually(
			'public API response is served from the CDN cache',
			await poll(
				async () => g(path),
				(p) => p.vercelCache === 'HIT',
			),
			(p) => `x-vercel-cache ${p.vercelCache}`,
		)
	}
	const withCredentials = await g('/public-api/posts?depth=0', api.cookie)
	R.check('public API ignores credentials', !withCredentials.html.includes('draft-post'))
	const users = await g('/public-api/users')
	R.check('public API refuses collections without read.http', users.status === 404)
	const unknownParam = await g('/public-api/posts?nocache=1')
	R.check('public API refuses unknown query parameters', unknownParam.status === 400)
	const tooDeep = await g('/public-api/posts?depth=5')
	R.check('public API refuses a depth over the limit', tooDeep.status === 400)
	return first
}

async function publicGraphql({ R, api, g }: Ctx, post: Doc, title: string) {
	// The same read over GraphQL (GET), cached and purged the same way.
	const gqlPath = `/public-api/graphql?query=${encodeURIComponent('{ Posts(where: { slug: { equals: "tagging-reads" } }) { docs { title author { name } } } }')}`
	// A CDN may still hold a response from before the edit for a moment after the purge.
	const fresh = await poll(
		async () => g(gqlPath),
		(p) => p.status === 200 && p.html.includes(title),
	)
	const gql = fresh.last
	R.check(
		'public API answers GraphQL queries over GET',
		gql.status === 200 && gql.html.includes(title),
		`status ${gql.status} ${gql.html.slice(0, 120)}`,
	)
	if (gql.vercelCache === null) {
		R.check(
			'GraphQL response carries cache tags',
			Boolean(gql.headers.get('cache-tag')?.includes(':v:posts:slug=')),
			`x-payload-cache ${gql.headers.get('x-payload-cache')}`,
		)
	} else {
		R.eventually(
			'GraphQL response is served from the CDN cache',
			await poll(
				async () => g(gqlPath),
				(p) => p.vercelCache === 'HIT',
			),
			(p) => `x-vercel-cache ${p.vercelCache}`,
		)
	}
	const mutation = await g(
		`/public-api/graphql?query=${encodeURIComponent('mutation { createAuthor(data: { name: "x", slug: "x" }) { id } }')}`,
	)
	R.check(
		'GraphQL mutations over GET are refused',
		mutation.status !== 200,
		`status ${mutation.status}`,
	)
	const gqlTitle = `Tagging reads (GraphQL ${Date.now()})`
	await api.req('PATCH', `/api/posts/${post.id}`, { title: gqlTitle })
	R.eventually(
		'GraphQL response shows the new title',
		await poll(
			async () => g(gqlPath),
			(p) => p.html.includes(gqlTitle),
		),
		(p) => `vercel ${p.vercelCache} ${p.html.slice(0, 120)}`,
	)
}

async function publicApi(c: Ctx) {
	const { R, api, g } = c
	R.scenario = 'public-api'
	const path = '/public-api/posts?where[slug][equals]=tagging-reads&depth=0'
	const first = await publicRest(c, path)
	const post = await api.findBySlug('posts', 'tagging-reads')
	const title = `Tagging reads (edited ${Date.now()})`
	await api.req('PATCH', `/api/posts/${post.id}`, { title })
	R.eventually(
		'public API shows the new title',
		await poll(
			async () => g(path),
			(p) => p.html.includes(title),
		),
		(p) => `vercel ${p.vercelCache} ${p.html.slice(0, 120)}`,
	)
	if (first.vercelCache !== null) {
		R.eventually(
			'public API is cached again after the purge',
			await poll(
				async () => g(path),
				(p) => p.vercelCache === 'HIT' && p.html.includes(title),
			),
			(p) => `x-vercel-cache ${p.vercelCache}`,
		)
	}
	await publicGraphql(c, post, title)
}

// ---------------------------------------------------------------- signed-in reads (read.users)
async function conditionalGet(c: Ctx, path: string, etag: null | string, cookie?: string) {
	return get(c.base, path, {
		// Only the header Vercel passes on: a 304 can then only come from the route itself (Vercel
		// answers a standard If-None-Match on its own, after the function ran the query).
		headers: etag === null ? {} : { 'x-payload-if-none-match': etag },
		...(cookie === undefined ? {} : { cookie }),
	})
}

async function apiRoute(c: Ctx) {
	const { R, api, g } = c
	const path = '/cms-api/posts?depth=0&limit=20&sort=slug'
	const anon = await g(path)
	const anonTag = anon.headers.get('etag')
	R.check(
		'API route answers visitors without drafts, with an ETag',
		anon.status === 200 && !anon.html.includes('draft-post') && anonTag !== null,
		`status ${anon.status} etag ${anonTag}`,
	)
	R.check(
		'API route answers privately (no CDN headers)',
		(anon.headers.get('cache-control') ?? '').startsWith('private') &&
			anon.headers.get('cdn-cache-control') === null &&
			anon.headers.get('vercel-cdn-cache-control') === null,
		`cache-control ${anon.headers.get('cache-control')}`,
	)
	const repeat = await conditionalGet(c, path, anonTag)
	R.check(
		'a repeat request answers 304 from the store',
		// Vercel drops X-Payload-Cache from a 304.
		repeat.status === 304 &&
			(repeat.headers.get('x-payload-cache') ?? 'not-modified; store') === 'not-modified; store',
		`status ${repeat.status} ${repeat.headers.get('x-payload-cache')}`,
	)
	const mine = await g(path, api.cookie)
	const mineTag = mine.headers.get('etag')
	R.check(
		'API route shows a signed-in editor the drafts',
		mine.status === 200 && mine.html.includes('draft-post') && mineTag !== null,
		`status ${mine.status} ${mine.headers.get('x-payload-cache')}`,
	)
	const crossed = await conditionalGet(c, path, anonTag, api.cookie)
	R.check("a visitor's ETag does not answer a signed-in request", crossed.status === 200)
	const mineAgain = await conditionalGet(c, path, mineTag, api.cookie)
	R.check(
		'a signed-in repeat request answers 304',
		mineAgain.status === 304,
		`status ${mineAgain.status}`,
	)
	const users = await g('/cms-api/users', api.cookie)
	R.check('API route refuses collections without read.users or read.http', users.status === 404)
	return { anonTag, mineTag, path }
}

/**
 * @description The text of a streamed Suspense boundary's content: the last element with the test
 * id (the fallback comes first in the HTML).
 */
function streamed(html: string, testid: string): string {
	const all = [...html.matchAll(new RegExp(`data-testid="${testid}"[^>]*>([^<]*)<`, 'gu'))]
	return all.at(-1)?.[1] ?? ''
}

async function signedIn(c: Ctx) {
	const { R, api, g } = c
	R.scenario = 'signed-in'
	const draft = await api.findBySlug('posts', 'draft-post')
	const { anonTag, mineTag, path } = await apiRoute(c)

	// Earlier scenarios' edits may still be refreshing the shared part.
	const visitor = snapshotOf(await settle(c, ['/account']), '/account')
	R.check(
		'account page: visitors are signed out',
		streamed(visitor.html, 'account-mine') === 'signed out',
		`mine ${streamed(visitor.html, 'account-mine')}`,
	)
	const first = await g('/account', api.cookie)
	const second = await g('/account', api.cookie)
	// The seeded draft (examples/website/src/seed.ts).
	const draftTitle = 'Unpublished draft'
	R.check(
		"account page lists the editor's drafts",
		streamed(first.html, 'account-mine').includes(draftTitle),
		`mine ${streamed(first.html, 'account-mine')}`,
	)
	R.check(
		"the editor's drafts are cached per user",
		first.markers['account-mine'] !== undefined &&
			first.markers['account-mine'] === second.markers['account-mine'],
		`${fmt(first.markers)} vs ${fmt(second.markers)}`,
	)
	R.check(
		'the shared part is the same for visitors and the editor',
		visitor.markers['account-shared'] !== undefined &&
			visitor.markers['account-shared'] === first.markers['account-shared'],
		`${fmt(visitor.markers)} vs ${fmt(first.markers)}`,
	)

	// A draft edit changes nothing public: signed-in answers refresh, visitors' stay cached.
	const title = `Unpublished draft (edited ${Date.now()})`
	// Saved without ?draft=true, so the post's own document changes; it stays a draft.
	await api.req('PATCH', `/api/posts/${draft.id}`, { _status: 'draft', title })
	R.eventually(
		'a draft edit refreshes the signed-in API answer',
		await poll(
			async () => conditionalGet(c, path, mineTag, api.cookie),
			(p) => p.status === 200 && p.html.includes(title),
		),
		(p) => `status ${p.status}`,
	)
	const anonAfter = await conditionalGet(c, path, anonTag)
	R.check(
		"a draft edit keeps visitors' answers (304)",
		anonAfter.status === 304,
		`status ${anonAfter.status}`,
	)
	R.eventually(
		"a draft edit refreshes the editor's drafts on the account page",
		await poll(
			async () => g('/account', api.cookie),
			(p) => streamed(p.html, 'account-mine').includes(title),
		),
		(p) => `mine ${streamed(p.html, 'account-mine')}`,
	)
	const after = await g('/account')
	R.check(
		'a draft edit keeps the shared part cached',
		after.markers['account-shared'] === visitor.markers['account-shared'],
		`${fmt(after.markers)} vs ${fmt(visitor.markers)}`,
	)
}

// ---------------------------------------------------------------- edit author name
async function editAuthor(c: Ctx) {
	const { R, api, g } = c
	R.scenario = 'edit-author'
	const snap = await settle(c)
	const bob = await api.findBySlug('authors', 'bob')
	const name = `Bob Brown (edited ${Date.now()})`
	await api.req('PATCH', `/api/authors/${bob.id}`, { name })
	R.timings['edit-author: PATCH ms'] = api.lastMs
	for (const path of ['/posts/postgres-commits', '/posts/stale-while-revalidate']) {
		R.eventually(
			`${path} shows the new author name`,
			await poll(
				async () => g(path),
				(p) => text(p.html, 'post-author') === name,
			),
			(p) => `author ${text(p.html, 'post-author')}`,
		)
	}
	R.eventually(
		'/authors/bob shows the new name',
		await poll(
			async () => g('/authors/bob'),
			(p) => text(p.html, 'author-name') === name,
		),
	)
	R.eventually(
		'/ shows the new name',
		await poll(
			async () => g('/'),
			(p) => p.html.includes(name),
		),
	)
	await assertUntouched(
		c,
		snap,
		['/posts/hello-world', '/posts/tagging-reads', '/authors/alice'],
		async () => {
			const again = `Bob Brown (edited again ${Date.now()})`
			await api.req('PATCH', `/api/authors/${bob.id}`, { name: again })
			await poll(
				async () => g('/authors/bob'),
				(p) => text(p.html, 'author-name') === again,
			)
		},
	)
}

// ---------------------------------------------------------------- publish / unpublish / trash / restore / delete
async function publish(c: Ctx): Promise<FreshPost> {
	const { R, api, g, opts } = c
	R.scenario = 'publish'
	const carol = await api.findBySlug('authors', 'carol')
	const slug = `fresh-post-${Date.now()}`
	const freshTitle = 'A freshly published post'
	const snap = await settle(c)
	const created = await api.req('POST', '/api/posts', {
		_status: 'published',
		author: carol.id,
		slug,
		title: freshTitle,
	})
	const freshId = asDoc(field(created, 'doc')).id
	R.timings['publish: POST ms'] = api.lastMs
	R.eventually(
		'new post appears on /',
		await poll(
			async () => g('/'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	R.eventually(
		'new post page renders',
		await poll(
			async () => g(`/posts/${slug}`),
			(p) => p.status === 200 && text(p.html, 'post-title') === freshTitle,
		),
		(p) =>
			`status ${p.status} cache ${p.cache} title ${text(p.html, 'post-title')} notFound ${isNotFound(p)}`,
	)
	R.eventually(
		"new post appears on its author's page",
		await poll(
			async () => g('/authors/carol'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	R.eventually(
		'new post appears on /plain',
		await poll(
			async () => g('/plain'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.eventually(
			'new post appears on /plain-render',
			await poll(
				async () => g('/plain-render'),
				(p) => listedSlugs(p.html).includes(slug),
			),
		)
	}
	R.eventually(
		'new post page renders on /plain',
		await poll(
			async () => g(`/plain/${slug}`),
			(p) => p.status === 200 && text(p.html, 'post-title') === freshTitle,
		),
		(p) => `status ${p.status} title ${text(p.html, 'post-title')}`,
	)
	const againIds: Doc['id'][] = []
	await assertUntouched(c, snap, ['/posts/hello-world', '/authors/alice'], async () => {
		const againSlug = `fresh-post-again-${Date.now()}`
		const again = await api.req('POST', '/api/posts', {
			_status: 'published',
			author: carol.id,
			slug: againSlug,
			title: freshTitle,
		})
		againIds.push(asDoc(field(again, 'doc')).id)
		await poll(
			async () => g('/'),
			(p) => listedSlugs(p.html).includes(againSlug),
		)
	})
	// The repeat's post must not leak into the scenarios that follow.
	for (const id of againIds) {
		await api.req('DELETE', `/api/posts/${id}`)
	}
	return { id: freshId, slug, title: freshTitle }
}

async function unpublish(c: Ctx, { id: freshId, slug }: FreshPost) {
	const { R, api, g, opts } = c
	R.scenario = 'unpublish'
	await settle(c, ['/', `/posts/${slug}`, '/authors/carol', '/plain', `/plain/${slug}`])
	await api.req('PATCH', `/api/posts/${freshId}`, { _status: 'draft' })
	R.timings['unpublish: PATCH ms'] = api.lastMs
	R.immediately(
		'unpublished post disappears from / on the first request',
		await poll(
			async () => g('/'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	const notFound = await poll(async () => g(`/posts/${slug}`), isNotFound)
	R.immediately(
		'unpublished post page is a 404 on the first request',
		notFound,
		(p) => `status ${p.status}`,
	)
	const again = await poll(async () => g(`/posts/${slug}`), isNotFound)
	const after = again.last
	if (after.vercelCache !== null && after.status !== 404) {
		// On Vercel the route's prerendered (PPR) shell is sent with its 200 status before
		// notFound() streams in, so only the content can say "not found".
		R.check(
			'unpublished post page renders not-found (status 200 on Vercel: PPR shell)',
			isNotFound(after),
			`status ${after.status}`,
		)
		R.notes.push(
			`[unpublish] Vercel answered ${after.status} with the not-found UI streamed into the PPR shell`,
		)
	} else {
		R.check('unpublished post page status is 404', after.status === 404)
	}
	R.immediately(
		"unpublished post disappears from its author's page on the first request",
		await poll(
			async () => g('/authors/carol'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	R.immediately(
		'unpublished post disappears from /plain on the first request',
		await poll(
			async () => g('/plain'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.immediately(
			'unpublished post disappears from /plain-render on the first request',
			await poll(
				async () => g('/plain-render'),
				(p) => !listedSlugs(p.html).includes(slug),
			),
		)
	}
	R.immediately(
		'unpublished post is gone from /plain/[slug] on the first request',
		await poll(async () => g(`/plain/${slug}`), isNotFound),
		(p) => `status ${p.status}`,
	)
}

async function republish({ R, api, g, opts }: Ctx, fresh: FreshPost) {
	const { id: freshId, slug, title: freshTitle } = fresh
	R.scenario = 'republish'
	await api.req('PATCH', `/api/posts/${freshId}`, { _status: 'published' })
	R.eventually(
		'republished post is back on /',
		await poll(
			async () => g('/'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.eventually(
			'republished post is back on /plain-render',
			await poll(
				async () => g('/plain-render'),
				(p) => listedSlugs(p.html).includes(slug),
			),
		)
	}
	R.eventually(
		'republished post page renders',
		await poll(
			async () => g(`/posts/${slug}`),
			(p) => p.status === 200 && text(p.html, 'post-title') === freshTitle,
		),
		(p) =>
			`status ${p.status} cache ${p.cache} title ${text(p.html, 'post-title')} notFound ${isNotFound(p)}`,
	)
}

async function trash(c: Ctx, { id: freshId, slug }: FreshPost) {
	const { R, api, g, opts } = c
	R.scenario = 'trash'
	await settle(c, ['/', `/posts/${slug}`, '/plain'])
	await api.req('PATCH', `/api/posts/${freshId}`, { deletedAt: new Date().toISOString() })
	R.immediately(
		'trashed post disappears from / on the first request',
		await poll(
			async () => g('/'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	R.immediately(
		'trashed post page is a 404 on the first request',
		await poll(async () => g(`/posts/${slug}`), isNotFound),
		(p) => `status ${p.status}`,
	)
	R.immediately(
		'trashed post disappears from /plain on the first request',
		await poll(
			async () => g('/plain'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.immediately(
			'trashed post disappears from /plain-render on the first request',
			await poll(
				async () => g('/plain-render'),
				(p) => !listedSlugs(p.html).includes(slug),
			),
		)
	}
}

async function restore({ R, api, g, opts }: Ctx, fresh: FreshPost) {
	const { id: freshId, slug, title: freshTitle } = fresh
	R.scenario = 'restore'
	await api.req('PATCH', `/api/posts/${freshId}?trash=true`, { deletedAt: null })
	R.eventually(
		'restored post is back on /',
		await poll(
			async () => g('/'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	R.eventually(
		'restored post is back on /plain',
		await poll(
			async () => g('/plain'),
			(p) => listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.eventually(
			'restored post is back on /plain-render',
			await poll(
				async () => g('/plain-render'),
				(p) => listedSlugs(p.html).includes(slug),
			),
		)
	}
	R.eventually(
		'restored post page renders',
		await poll(
			async () => g(`/posts/${slug}`),
			(p) => p.status === 200 && text(p.html, 'post-title') === freshTitle,
		),
		(p) =>
			`status ${p.status} cache ${p.cache} title ${text(p.html, 'post-title')} notFound ${isNotFound(p)}`,
	)
}

async function remove(c: Ctx, { id: freshId, slug }: FreshPost) {
	const { R, api, g, opts } = c
	R.scenario = 'delete'
	await settle(c, ['/', `/posts/${slug}`, '/authors/carol', '/plain'])
	await api.req('DELETE', `/api/posts/${freshId}?trash=true`)
	const left = docsOf(await api.req('GET', `/api/posts?where[id][equals]=${freshId}&trash=true`))
	R.check('post is permanently deleted', left.length === 0, JSON.stringify(left))
	R.immediately(
		'deleted post disappears from / on the first request',
		await poll(
			async () => g('/'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	R.immediately(
		'deleted post page is a 404 on the first request',
		await poll(async () => g(`/posts/${slug}`), isNotFound),
		(p) => `status ${p.status}`,
	)
	R.immediately(
		"deleted post disappears from its author's page on the first request",
		await poll(
			async () => g('/authors/carol'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	R.immediately(
		'deleted post disappears from /plain on the first request',
		await poll(
			async () => g('/plain'),
			(p) => !listedSlugs(p.html).includes(slug),
		),
	)
	if (opts.renderReads) {
		R.immediately(
			'deleted post disappears from /plain-render on the first request',
			await poll(
				async () => g('/plain-render'),
				(p) => !listedSlugs(p.html).includes(slug),
			),
		)
	}
	const list = await g('/public-api/posts?depth=0&limit=100')
	R.check('deleted post is gone from the public API', !list.html.includes(slug))
}

// ---------------------------------------------------------------- header global
async function header(c: Ctx) {
	const { R, api, g, opts } = c
	R.scenario = 'header'
	await settle(c)
	const siteName = `Site (edited ${Date.now()})`
	await api.req('POST', '/api/globals/header', { siteName })
	R.timings['header: POST ms'] = api.lastMs
	for (const path of PAGES) {
		R.eventually(
			`${path} shows the new site name`,
			await poll(
				async () => g(path),
				(p) => text(p.html, 'site-name') === siteName,
			),
			(p) => `site-name ${text(p.html, 'site-name')}`,
		)
	}
	// /plain reads the header itself with payload.findGlobal (read.tag or read.localApi).
	R.eventually(
		'/plain (findGlobal) shows the new site name',
		await poll(
			async () => g('/plain'),
			(p) => text(p.html, 'plain-site-name') === siteName,
		),
		(p) => `plain-site-name ${text(p.html, 'plain-site-name')}`,
	)
	if (opts.renderReads) {
		R.eventually(
			'/plain-render (findGlobal, no directive) shows the new site name',
			await poll(
				async () => g('/plain-render'),
				(p) => text(p.html, 'plain-site-name') === siteName,
			),
			(p) => `plain-site-name ${text(p.html, 'plain-site-name')}`,
		)
	}
	if (opts.publicApi) {
		R.eventually(
			'public API global shows the new site name',
			await poll(
				async () => g('/public-api/globals/header'),
				(p) => p.html.includes(siteName),
			),
		)
	}
}

// ---------------------------------------------------------------- draft mode preview
async function previewDraft({ R, api, g }: Ctx, path: string, draftTitle: string) {
	const denied = await g(`/api/preview?path=${encodeURIComponent(path)}`)
	R.check(
		'preview without a Payload session is refused',
		denied.status === 401,
		`status ${denied.status}`,
	)
	const enter = await g(`/api/preview?path=${encodeURIComponent(path)}`, api.cookie)
	const bypass = enter.setCookie
		.map((cookie) => cookie.split(';')[0] ?? '')
		.find((cookie) => cookie.startsWith('__prerender_bypass='))
	R.check(
		'preview route enables draft mode',
		[302, 303, 307, 308].includes(enter.status) && Boolean(bypass),
		`status ${enter.status} cookies ${enter.setCookie.join(' | ')}`,
	)
	const previewCookie = `${bypass}; ${api.cookie}`
	const preview = await g(path, previewCookie)
	R.check(
		'draft mode shows the draft title',
		text(preview.html, 'post-title') === draftTitle,
		`title ${text(preview.html, 'post-title')}`,
	)
	R.check('draft mode shows the draft banner', preview.html.includes('data-testid="draft-banner"'))
	const previewHome = await g('/', previewCookie)
	R.check('draft mode lists the draft title on /', previewHome.html.includes(draftTitle))
}

async function draftPreview(c: Ctx) {
	const { R, api, g } = c
	R.scenario = 'draft-preview'
	const path = '/posts/tagging-reads'
	const snap = await settle(c, [path, '/'])
	const post = await api.findBySlug('posts', 'tagging-reads')
	const published = text(snapshotOf(snap, path).html, 'post-title')
	const draftTitle = `Tagging reads (draft ${Date.now()})`
	await api.req('PATCH', `/api/posts/${post.id}?draft=true`, { title: draftTitle })
	// A draft save shows nowhere, so the repeat waits out the race window instead of polling.
	const saveDraftAgain: Repeat = async () => {
		await api.req('PATCH', `/api/posts/${post.id}?draft=true`, { title: draftTitle })
		await sleep(RACE_WINDOW_MS)
	}
	await assertUntouched(c, snap, [path, '/'], saveDraftAgain)
	const afterSave = await g(path)
	R.check(
		'a draft save does not change the public page',
		text(afterSave.html, 'post-title') === published,
	)

	await previewDraft(c, path, draftTitle)
	// Visitors still get the published content, from the same cache entries as before.
	await assertUntouched(c, snap, [path, '/'], saveDraftAgain)
	const visitor = await g(path)
	R.check(
		'visitors still see the published title after a preview',
		text(visitor.html, 'post-title') === published,
		`title ${text(visitor.html, 'post-title')}`,
	)
	const visitorHome = await g('/')
	R.check('visitors do not see the draft on /', !visitorHome.html.includes(draftTitle))
	// Publishing the draft makes it public.
	await api.req('PATCH', `/api/posts/${post.id}`, { _status: 'published', title: draftTitle })
	R.eventually(
		'publishing the draft updates the public page',
		await poll(
			async () => g(path),
			(p) => text(p.html, 'post-title') === draftTitle,
		),
	)
}

// ---------------------------------------------------------------- server action (immediate)
async function serverAction(c: Ctx) {
	const { R, base, g } = c
	R.scenario = 'server-action'
	const path = '/posts/stale-while-revalidate'
	await settle(c, [path])
	const page = await g(path)
	// Both patterns match at least one character, so a match is never an empty string.
	const actionField = /name="(?<field>\$ACTION_ID_[0-9a-f]+)"/u.exec(page.html)?.groups?.field
	const id = /name="id" value="(?<id>[^"]+)"/u.exec(page.html)?.groups?.id
	const likes = Number(text(page.html, 'likes'))
	R.check(
		'page renders the like form',
		actionField !== undefined && id !== undefined && Number.isFinite(likes),
		`action ${actionField} id ${id} likes ${likes}`,
	)
	if (actionField !== undefined && id !== undefined) {
		const form = new FormData()
		form.set(actionField, '')
		form.set('id', id)
		form.set('slug', 'stale-while-revalidate')
		const started = Date.now()
		const res = await fetch(base + path, {
			body: form,
			headers: { origin: base },
			method: 'POST',
			redirect: 'manual',
		})
		const html = await res.text()
		R.timings['server-action: POST ms'] = Date.now() - started
		R.check(
			'the action response already shows the new value',
			text(html, 'likes') === String(likes + 1),
			`status ${res.status} likes ${text(html, 'likes')}`,
		)
		R.immediately(
			'the next GET shows the new value on the first request',
			await poll(
				async () => g(path),
				(p) => text(p.html, 'likes') === String(likes + 1),
			),
			(p) => `likes ${text(p.html, 'likes')}`,
		)
	}
}

export async function runScenarios(base: string, api: Api, R: Results, opts: ScenarioOptions) {
	const c: Ctx = {
		R,
		api,
		base,
		g: async (path, cookie) => get(base, path, { cookie }),
		opts,
	}
	await cached(c)
	await editPost(c)
	await plainReads(c)
	if (opts.publicApi) {
		await publicApi(c)
	}
	if (opts.signedIn) {
		await signedIn(c)
	}
	await editAuthor(c)
	const fresh = await publish(c)
	await unpublish(c, fresh)
	await republish(c, fresh)
	await trash(c, fresh)
	await restore(c, fresh)
	await remove(c, fresh)
	await header(c)
	await draftPreview(c)
	await serverAction(c)
}
