/* The HTTP scenarios run against a started example. */
import { get, isNotFound, listedSlugs, log, poll, sleep, text } from './lib.ts'
import type { Api, Page, Results } from './lib.ts'

export interface ScenarioOptions {
	/**
	 * @description Exact (document-level) invalidation: assert that unrelated pages keep their
	 * render.
	 */
	precise: boolean
	/** @description The example serves /public-api (createPublicApiRoute). */
	publicApi: boolean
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
export const PAGES = [
	'/',
	...POSTS.map((s) => `/posts/${s}`),
	...AUTHORS.map((s) => `/authors/${s}`),
	'/plain',
	'/plain/hello-world',
	'/plain/tagging-reads',
]

const markerOf = (path: string) =>
	path.startsWith('/plain')
		? 'plain'
		: path === '/'
			? 'home'
			: path.startsWith('/posts/')
				? 'post'
				: 'author'
const fmt = (m: Record<string, number>) => JSON.stringify(m)

export async function runScenarios(base: string, api: Api, R: Results, opts: ScenarioOptions) {
	const g = async (path: string, cookie?: string) => get(base, path, { cookie })

	/**
	 * @description Request every page until two consecutive responses carry the same markers. First wait out
	 * payload-cache's repeat invalidation (nextTransport raceWindowMs, 2 s) of the last write.
	 */
	const settle = async (paths = PAGES) => {
		// Remote platforms (Vercel) need longer for the repeat invalidation to propagate.
		const wait =
			api.lastWriteAt +
			RACE_WINDOW_MS +
			Number(process.env.E2E_SETTLE_MARGIN_MS ?? 500) -
			Date.now()
		if (wait > 0) {
			await sleep(wait)
		}
		const snap: Record<string, Page> = {}
		for (const path of paths) {
			let prev = await g(path)
			for (let i = 0; i < 60; i++) {
				await sleep(100)
				const next = await g(path)
				// On Vercel a soft-invalidated page is served STALE for every request until its
				// Background regeneration lands (about a second), so identical STALE responses are
				// Not settled yet.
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
	 * @description Unrelated pages must keep their render (asked 3 times, since a stale-while-revalidate
	 * invalidation would still serve the old render once).
	 */
	const assertUntouched = async (snap: Record<string, Page>, paths: string[]) => {
		for (const path of paths) {
			const seen: string[] = []
			for (let i = 0; i < 3; i++) {
				seen.push(fmt((await g(path)).markers))
				await sleep(250)
			}
			const before = fmt(snap[path]!.markers)
			const ok = seen.every((s) => s === before)
			if (opts.precise) {
				R.check(
					`unrelated ${path} keeps its render`,
					ok,
					`before ${before} after ${seen.join(' ')}`,
				)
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
	R.scenario = 'cached'
	const warm = await settle()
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
				fmt(a.markers) === fmt(warm[path]!.markers),
			`status ${a.status}/${b.status} markers ${fmt(a.markers)} vs ${fmt(b.markers)}`,
			{ ms: b.ms },
		)
	}
	R.check(
		'draft post is not visible',
		isNotFound(await g('/posts/draft-post')) && isNotFound(await g('/posts/draft-post')),
	)
	R.check('draft post is not listed on /', !listedSlugs((await g('/')).html).includes('draft-post'))

	// ---------------------------------------------------------------- edit post title
	R.scenario = 'edit-post'
	{
		const snap = await settle()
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
		await assertUntouched(snap, ['/posts/tagging-reads', '/posts/postgres-commits', '/authors/bob'])
	}

	// ---------------------------------------------------------------- plain Local API reads (opt-in)
	// /plain/[slug] reads posts with payload.find() instead of cms. The website example tags those
	// Reads with `read: { tag: true }` inside "use cache"; the other example caches them with the
	// Experimental `read: { localApi: true }` (unstable_cache, collection-level tags).
	R.scenario = 'plain-reads'
	{
		const PLAIN = ['/plain/hello-world', '/plain/tagging-reads']
		const snap = await settle(PLAIN)
		for (const path of PLAIN) {
			const a = await g(path)
			await sleep(200)
			const b = await g(path)
			R.check(
				`${path} is served from cache (same plain marker)`,
				a.status === 200 &&
					a.markers.plain !== undefined &&
					fmt(a.markers) === fmt(b.markers) &&
					fmt(a.markers) === fmt(snap[path]!.markers),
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
		await assertUntouched(snap, ['/plain/tagging-reads'])
	}

	// ---------------------------------------------------------------- public REST mirror (opt-in)
	if (opts.publicApi) {
		R.scenario = 'public-api'
		const path = '/public-api/posts?where[slug][equals]=tagging-reads&depth=0'
		const first = await g(path)
		const body = JSON.parse(first.html)
		// Locally the generic header names are used; on Vercel the CDN strips Vercel-Cache-Tag.
		const tags = first.headers.get('cache-tag') ?? first.headers.get('vercel-cache-tag')
		const cdn =
			first.headers.get('cdn-cache-control') ?? first.headers.get('vercel-cdn-cache-control')
		R.check(
			'public API answers with the post',
			first.status === 200 && body.docs?.[0]?.slug === 'tagging-reads',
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
		R.check(
			'public API ignores credentials',
			!(await g('/public-api/posts?depth=0', api.cookie)).html.includes('draft-post'),
		)
		R.check(
			'public API refuses collections without read.http',
			(await g('/public-api/users')).status === 404,
		)
		R.check(
			'public API refuses unknown query parameters',
			(await g('/public-api/posts?nocache=1')).status === 400,
		)
		R.check(
			'public API refuses a depth over the limit',
			(await g('/public-api/posts?depth=5')).status === 400,
		)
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
		// The same read over GraphQL (GET), cached and purged the same way.
		const gqlPath = `/public-api/graphql?query=${encodeURIComponent('{ Posts(where: { slug: { equals: "tagging-reads" } }) { docs { title author { name } } } }')}`
		// A CDN may still hold a response from before the edit for a moment after the purge.
		const gql = (
			await poll(
				async () => g(gqlPath),
				(p) => p.status === 200 && p.html.includes(title),
			)
		).last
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

	// ---------------------------------------------------------------- edit author name
	R.scenario = 'edit-author'
	{
		const snap = await settle()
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
		await assertUntouched(snap, ['/posts/hello-world', '/posts/tagging-reads', '/authors/alice'])
	}

	// ---------------------------------------------------------------- publish / unpublish / trash / restore / delete
	R.scenario = 'publish'
	const carol = await api.findBySlug('authors', 'carol')
	const slug = `fresh-post-${Date.now()}`
	const freshTitle = 'A freshly published post'
	let freshId: number | string
	{
		const snap = await settle()
		const created = await api.req('POST', '/api/posts', {
			_status: 'published',
			author: carol.id,
			slug,
			title: freshTitle,
		})
		freshId = created.doc.id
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
		await assertUntouched(snap, ['/posts/hello-world', '/authors/alice'])
	}

	R.scenario = 'unpublish'
	{
		await settle(['/', `/posts/${slug}`, '/authors/carol', '/plain', `/plain/${slug}`])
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
		const after = (await poll(async () => g(`/posts/${slug}`), isNotFound)).last
		if (after.vercelCache !== null && after.status !== 404) {
			// On Vercel the route's prerendered (PPR) shell is sent with its 200 status before
			// NotFound() streams in, so only the content can say "not found".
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

	R.scenario = 'republish'
	{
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

	R.scenario = 'trash'
	{
		await settle(['/', `/posts/${slug}`, '/plain'])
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

	R.scenario = 'restore'
	{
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

	R.scenario = 'delete'
	{
		await settle(['/', `/posts/${slug}`, '/authors/carol', '/plain'])
		await api.req('DELETE', `/api/posts/${freshId}?trash=true`)
		const left = await api.req('GET', `/api/posts?where[id][equals]=${freshId}&trash=true`)
		R.check('post is permanently deleted', left.docs.length === 0, JSON.stringify(left.docs))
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
		R.check(
			'deleted post is gone from the public API',
			!(await g('/public-api/posts?depth=0&limit=100')).html.includes(slug),
		)
	}

	// ---------------------------------------------------------------- header global
	R.scenario = 'header'
	{
		await settle()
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
	R.scenario = 'draft-preview'
	{
		const path = '/posts/tagging-reads'
		const snap = await settle([path, '/'])
		const post = await api.findBySlug('posts', 'tagging-reads')
		const published = text(snap[path]!.html, 'post-title')!
		const draftTitle = `Tagging reads (draft ${Date.now()})`
		await api.req('PATCH', `/api/posts/${post.id}?draft=true`, { title: draftTitle })
		await assertUntouched(snap, [path, '/'])
		R.check(
			'a draft save does not change the public page',
			text((await g(path)).html, 'post-title') === published,
		)

		const denied = await g(`/api/preview?path=${encodeURIComponent(path)}`)
		R.check(
			'preview without a Payload session is refused',
			denied.status === 401,
			`status ${denied.status}`,
		)
		const enter = await g(`/api/preview?path=${encodeURIComponent(path)}`, api.cookie)
		const bypass = enter.setCookie
			.map((c) => c.split(';')[0]!)
			.find((c) => c.startsWith('__prerender_bypass='))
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
		R.check(
			'draft mode shows the draft banner',
			preview.html.includes('data-testid="draft-banner"'),
		)
		const previewHome = await g('/', previewCookie)
		R.check('draft mode lists the draft title on /', previewHome.html.includes(draftTitle))
		// Visitors still get the published content, from the same cache entries as before.
		await assertUntouched(snap, [path, '/'])
		const visitor = await g(path)
		R.check(
			'visitors still see the published title after a preview',
			text(visitor.html, 'post-title') === published,
			`title ${text(visitor.html, 'post-title')}`,
		)
		R.check('visitors do not see the draft on /', !(await g('/')).html.includes(draftTitle))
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
	R.scenario = 'server-action'
	{
		const path = '/posts/stale-while-revalidate'
		await settle([path])
		const page = await g(path)
		const actionField = /name="(\$ACTION_ID_[0-9a-f]+)"/.exec(page.html)?.[1]
		const id = /name="id" value="([^"]+)"/.exec(page.html)?.[1]
		const likes = Number(text(page.html, 'likes'))
		R.check(
			'page renders the like form',
			Boolean(actionField && id) && Number.isFinite(likes),
			`action ${actionField} id ${id} likes ${likes}`,
		)
		if (actionField && id) {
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
}
