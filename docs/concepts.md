# How it works

payload-cache has two halves that agree on one vocabulary of **tags**:

- The **reader** (`createCache` in `payload-cache/next`) runs a Payload read and then tags the
  surrounding cache entry with what that read depended on. The entry may be a `"use cache"`
  function, a prerendered page or a key-value store entry.
- The **plugin** (`payloadCache()` in `payload-cache`) watches every write, compares what the public
  could see before and after it, and invalidates the tags of everything that could have changed.

Neither side needs configuration per collection. Both derive everything from your Payload config.

## Tags

Tags are short strings with the prefix `pc` (configurable) and an optional namespace:
`pc:d:posts:42`, or `pc:site-a:d:posts:42` with a namespace. These are the kinds:

| Tag         | Example                            | Put on a read when…                                                                                                               | Invalidated when…                                                                                |
| ----------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Document    | `pc:d:posts:42` (`@fr` per locale) | the read returned post 42 (at any depth: populated relationships, uploads, joins, blocks, Lexical relationship/upload/link nodes) | post 42 is edited, published, unpublished, trashed, restored or deleted                          |
| Global      | `pc:g:header`                      | the read returned the header global                                                                                               | the header changes                                                                               |
| Value       | `pc:v:posts:slug=hello`            | the query was `where: { slug: { equals: 'hello' } }` (also `in`, combined with `and`)                                             | a visible post gains or loses `slug = 'hello'`                                                   |
| Field       | `pc:f:posts:publishedAt`           | the query filtered or sorted on `publishedAt` in a way that isn't a plain equality, or traversed it (`author.name`)               | any visible post's `publishedAt` changes                                                         |
| Membership  | `pc:m:posts`                       | the result is a list whose members can change (non-equality queries, `count`, trash queries)                                      | a post becomes visible or invisible (create+publish, publish, unpublish, trash, restore, delete) |
| Existence   | `pc:e:posts:42`                    | the read held post 42 as a bare ID it couldn't populate (depth limit or access)                                                   | post 42 is deleted or changes visibility, even while unpublished                                 |
| Collection  | `pc:c:posts`                       | a read had too many documents to tag individually (see [tag budget](#tag-budget))                                                 | any visible post changes                                                                         |
| Purge scope | `pc:p:posts`                       | every read of posts                                                                                                               | only by an explicit collection [purge](invalidation.md#purging)                                  |
| All         | `pc:all`                           | every read                                                                                                                        | only by "purge everything"                                                                       |
| Custom      | `pc:x:navigation`                  | you call `cms.tag(tags.custom('navigation'))`                                                                                     | you add `extraTags: ['navigation']` to a collection, or purge it                                 |

Overlong tags (over 256 characters) are hashed (`pc:h:…`). Unusual characters in ids and values are
hashed too, so any value is safe.

### Why value and field tags matter

Think of a page listing `where: { category: { equals: 'news' } }`. It gets
`pc:v:posts:category=<news id>`. Editing a post's title emits `pc:f:posts:title` and
`pc:d:posts:<id>`, but not the news value tag. The list is refreshed only if it actually contained
that post, through the document tag. Moving a post _into_ news emits the value tag, so the list
picks it up. Without value tags, every edit to any post would have to refresh every post list.

## What a write invalidates

On every write the plugin reads a **public snapshot** of the document before and after the change:
depth 0, published version only, all locales. It then diffs the two:

- **Draft saves and autosave** change nothing public, so they invalidate nothing.
- **Editing a published document** emits its document tag, a field tag for each changed field, and
  value tags for each value gained or lost on indexable fields (text, number, select, checkbox,
  date, email, radio, single relationships and uploads). For localized fields it does this per
  locale, including every locale that falls back to the changed one.
- **Publish, unpublish, trash, restore, create and delete** change visibility. They emit the
  document tag, the membership tag, the existence tag and every value tag of the old and new
  versions.
- **Globals** emit their global tag (per locale, with fallbacks).

Changes are collected per request and sent once when the operation finishes, so a bulk update of 500
documents sends one batch.

## Soft and hard invalidation

Every tag is sent with one of two **profiles**:

- **Soft** (default `'max'`, i.e. stale-while-revalidate): the next visitor still gets the cached
  version once while a fresh one renders in the background. Used for edits.
- **Hard** (default `{ expire: 0 }`): the entry expires immediately and the next visitor waits for a
  fresh render. Used when content is **taken down**: unpublished, trashed or deleted documents, and
  locales that stopped being public, so removed content is never served again.

Mark a single write as urgent with `context: { payloadCache: { immediate: true } }`; see
[Invalidation](invalidation.md#immediate-read-your-own-writes). Change the defaults with
[`profiles`](configuration.md).

## Renders in flight

Next.js stamps a prerendered page (and an `unstable_cache` entry) with the time it's _stored_, not
the time its render started. A render that read the old content and finishes just after an
invalidation would otherwise count as fresh and be served until the next write. This happens when an
editor saves twice in quick succession while visitors re-render the page; our end-to-end tests
reproduced it.

The in-process transport, `createRevalidateRoute`, `vercelTransport`, `vercelEdgeCacheTransport`
and `vercelRuntimeCacheTransport` therefore send every invalidation a second time, `raceWindowMs`
(default 2000) after the request: from Next.js's `after()`, or in the background for the Vercel
transports. The cost:

- a soft edit can serve stale content once more;
- the function stays alive about two seconds longer (through `waitUntil` on Vercel).

Set `raceWindowMs` above your slowest page render, or to `0` to disable it. Invalidating _before_
the database commit is safe: Next.js applies queued invalidations only after the route handler or
Server Action returns, after Payload has committed.

## Tag budget

Next.js accepts at most 128 tags per `cacheTag()` call. A `"use cache: remote"` entry with more than
128 tags in total is rejected by Vercel and silently never cached; see the
[spike report](spikes.md#q3-more-than-128-tags-vercel). So the reader caps each read:

- at most `tagBudget` (default 32) document and existence tags;
- if a read returns more documents than that, those tags collapse into one collection tag per
  collection (`pc:c:posts`);
- at most 64 tags per read in total.

Collapsed reads are still correct, but any change to those collections refreshes them. Raise
`tagBudget` for plain `"use cache"` and ISR pages, which have no total limit. Keep it low when
several reads share a `"use cache: remote"` scope.

## Access and visibility

Cached entries are shared by every visitor, so the reader only caches what an anonymous visitor may
see:

- Reads run with `overrideAccess: false` and no user by default (`access: 'public'`). Use
  `access: 'override'` if your frontend shows data your access rules hide from anonymous users. In
  that case, make sure such data really is public.
- Reads use `draft: false`, unless Next.js draft mode is on. Then they read drafts and attach no
  tags, and the entries are never shared (Next.js bypasses caches in draft mode).
- The write side looks only at published content and `deletedAt`. Hidden fields are included in
  snapshots, so a change to a field that hooks expose publicly is never missed.

## Correctness checks

The integration suite contains a randomized **oracle**. It runs about 75 cached queries of every
shape the reader supports, in every locale and with `locale: 'all'`, then makes random writes of 33
kinds and re-runs every query. Every query whose result changed must have had at least one of its
tags invalidated. It also reports precision, the share of reads whose result did _not_ change that
stayed cached: about 97–99% in our runs. It passes on Payload 3 and 4 with SQLite, Postgres and
MongoDB.
