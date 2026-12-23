# Invalidation

Every write made through Payload is handled automatically: the admin UI, REST, GraphQL, the Local
API, bulk operations, jobs, seeds and migrations. This page covers the controls for the cases
automation can't know about.

## Request flags

Pass flags through Payload's request `context` on any write:

```ts
await payload.update({
	collection: 'posts',
	id,
	data,
	context: { payloadCache: { immediate: true } },
})
```

| `context.payloadCache`      | Effect                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `{ immediate: true }`       | Every tag this write affects expires immediately instead of stale-while-revalidate. Inside a Server Action it uses `updateTag`, so the action's response already shows the new data. |
| `false` or `{ skip: true }` | Nothing is invalidated for this write. Use it for bulk imports followed by one [purge](#purging), or for counters nobody reads from the cache.                                       |

The flags apply to everything the write's request does, including writes made by its hooks, because
hooks share `req.context`.

### Immediate: read-your-own-writes

The default soft profile serves the old version once while refreshing. That's right for editors
saving in the admin, but wrong for a form that submits and shows the result. Mark those writes as
immediate:

```ts
'use server'
export async function rename(id: string, title: string) {
	const payload = await getPayload({ config })
	await payload.update({
		collection: 'posts',
		id,
		data: { title },
		context: { payloadCache: { immediate: true } },
	})
	// The page rendered for this action's response already has the new title.
}
```

## Custom tags

Some data isn't read through `cms` but depends on a collection, like a hand-built navigation or a
sitemap. Tag it and name the tag on the collection:

```ts
// payload.config.ts
payloadCache({
	collections: {
		pages: { extraTags: ['navigation'] },
		// or, depending on the change:
		posts: {
			extraTags: ({ doc, previousDoc }) =>
				doc?.featured || previousDoc?.featured ? ['homepage'] : [],
		},
	},
})
```

```ts
// read side
async function getNavigation() {
	'use cache'
	const tags = await cms.tags()
	await cms.tag(tags.custom('navigation'))
	// ...
}
```

`extraTags` returns names, not full tags; they're namespaced as `pc:x:<name>`. They're only sent
when the write changes something public.

## `dependsOn`

Sometimes a document's _rendered_ output depends on something the read result doesn't contain.
Examples: a field computed in an `afterRead` hook from another collection, or a virtual field.
Declare it so every read of that collection carries the extra tags:

```ts
const Posts: CollectionConfig = {
	slug: 'posts',
	custom: { cache: { dependsOn: ['settings'] } }, // a global slug, a collection slug, or a custom tag name
	fields: [
		{
			name: 'readingTime',
			type: 'number',
			virtual: true,
			// on a field, or a function of the document returning full tags:
			custom: { cache: { dependsOn: (doc) => [`pc:x:author-stats-${doc.author}`] } },
		},
	],
}
```

- A collection slug adds that collection's `c:` tag, so any visible change to it invalidates.
- A global slug adds its `g:` tag.
- Any other string is a custom tag (`pc:x:<name>`).
- Functions receive the document and return full tags. The example writes one by hand for the
  default `pc` prefix; with your own prefix or namespace, build them with `getTags(payload)`.

## Purging

Invalidate by hand from code:

```ts
import { purgeCache } from 'payload-cache'

await purgeCache(payload, { all: true }) // everything this plugin tagged
await purgeCache(payload, { collection: 'posts' }) // every read of posts
await purgeCache(payload, { collection: 'posts', id: 42 }) // one document (all locales)
await purgeCache(payload, { global: 'header' })
await purgeCache(payload, { tags: ['pc:x:navigation'] })
await purgeCache(payload, { collection: 'posts' }, { hard: true }) // expire now, never serve stale
```

`purgeCache` uses the configured transport and fallback, like writes do. Call it from a request (a
Server Action or Route Handler) for in-process invalidation.

### Admin panel and endpoint

The plugin adds a panel to the admin dashboard to purge everything, a collection, a global or one
document, with an "expire immediately" option. It calls the endpoint:

```http
POST /api/payload-cache/purge
Content-Type: application/json

{ "collection": "posts", "id": 42, "hard": false }
```

Bodies: `{ "all": true }`, `{ "collection": "…", "id"?: … }`, `{ "global": "…" }`, or
`{ "tags": ["pc:…"] }`. Tags that don't belong to this plugin's prefix are ignored.

- Access: any logged-in user of the admin user collection, by default. Change it with
  `admin.access`:

  ```ts
  payloadCache({ admin: { access: ({ req }) => req.user?.roles?.includes('admin') } })
  ```

- Cross-origin browser requests are rejected (CSRF protection).
- `GET /api/payload-cache/status` returns the tracked collections and globals, prefix, namespace,
  transport, and the read modes (`tag`, `http`, `localApi`, `users`) that apply to each collection
  and global.
- Hide the panel with `admin: { panel: false }`; the endpoints stay.

## Profiles

```ts
payloadCache({
	profiles: {
		soft: 'max', // edits: serve stale once while refreshing (default)
		hard: { expire: 0 }, // takedowns: expire now (default)
	},
	collections: {
		prices: { immediate: true }, // this collection's changes always use the hard profile
	},
})
```

Profiles are passed to `revalidateTag(tag, profile)`. Any `cacheLife` profile name or `{ expire }`
object works.

## Writes outside a request

Seeds, migrations, `payload.jobs` with `autoRun`, scripts and `instrumentation.ts` run outside any
Next.js request, so `revalidateTag` can't work there. The plugin detects this and uses the
[fallback](transports.md#fallbacks). The default `'log'` only logs the tags, so configure one in
production if these writes change public content.

Writes made _during render_ (a Local API write in a Server Component) can't invalidate either.
Next.js forbids it, and they fall back the same way. Move such writes to a Server Action or Route
Handler.

Always `await` Local API writes in hooks and handlers. An invalidation started by un-awaited work
after the response is silently dropped by Next.js; the library can't detect this.
