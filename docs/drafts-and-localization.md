# Drafts, preview and localization

## Drafts

Draft saves and autosave don't change what visitors see, so they invalidate nothing public. Only the
published version matters. The plugin compares the published version before and after each write, so
these cases are handled automatically:

| Action                         | What's invalidated                                                           |
| ------------------------------ | ---------------------------------------------------------------------------- |
| Save draft / autosave          | nothing public                                                               |
| Publish a new document         | lists and queries it now matches (membership and value tags)                 |
| Publish changes                | the document and the changed fields and values                               |
| Unpublish                      | the document, lists and queries, **expired immediately** (hard)              |
| Schedule publish               | invalidated when the job publishes; see [fallbacks](transports.md#fallbacks) |
| Restore a version as published | like publishing changes                                                      |

With [`read.users`](signed-in-users.md) on anywhere, a draft save still expires signed-in entries,
since a signed-in reader may see drafts. Autosaves expire nothing.

On Payload 4 with per-locale publishing, publishing or unpublishing one locale affects only that
locale and the locales that fall back to it.

## Preview with draft mode

The reader follows Next.js draft mode. When it's on, reads use `draft: true` and bypass access
control, so editors see unpublished content. Nothing read in draft mode is tagged or stored, and
Next.js doesn't serve or fill caches for draft-mode requests. Published visitors are unaffected.

A typical preview route:

```ts
// app/(frontend)/api/preview/route.ts
import config from '@payload-config'
import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'

export async function GET(request: Request) {
	const url = new URL(request.url)
	const path = url.searchParams.get('path') ?? '/'
	const payload = await getPayload({ config })
	// Only logged-in admin users may enable draft mode.
	const { user } = await payload.auth({ headers: request.headers })
	if (!user) return new Response('Unauthorized', { status: 401 })
	;(await draftMode()).enable()
	redirect(path.startsWith('/') ? path : '/')
}
```

Point the collection's `admin.preview` or `livePreview.url` at it. Live preview works the same way,
since the iframe's requests carry the draft-mode cookie.

If you don't want draft reads, set `createCache({ config, draftMode: false })`.

## Localization

When Payload localization is on, tags are scoped by locale (`localeTags`, on by default):

- A read with `locale: 'fr'` gets `pc:d:posts:42@fr`, and `pc:f:posts:title@fr` for localized
  fields. Non-localized fields keep plain tags.
- Editing the French title invalidates French readers, plus every locale that falls back to French.
  With `de → fr → en`, editing `en` affects `en`, `fr` and `de`; editing `de` affects only `de`.
- Reads with `locale: 'all'` use plain tags, which every localized change also invalidates.
- Non-localized field changes invalidate every locale.

Set `localeTags: false` to use one tag per document regardless of locale. That means fewer, coarser
tags, and editing one locale refreshes all of them.

Pass the locale to the reader inside your cached function, so it's part of the cache key:

```ts
async function getPost(slug: string, locale: 'en' | 'fr' | 'de') {
	'use cache'
	return cms.findOne({ collection: 'posts', locale, where: { slug: { equals: slug } } })
}
```
