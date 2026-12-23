---
lat:
  require-code-mention: true
---
# Tests

Specs for the tests that pin down domain rules: tagging, invalidation, delivery and safety. Each
leaf is referenced by exactly one `@lat:` comment at its test.

Not every test has a spec; this file keeps the ones whose failure would mean stale or leaked
content. Test layers and how to run them are in [[testing]].

## Tags

The tagger must produce strings every cache platform accepts, whatever ids and values the content
holds. See [[tags]].

### Tags never exceed the platform length

No tag is longer than [[packages/payload-cache/src/core/tags.ts#MAX_TAG_LENGTH]], however long its
segments; overlong tags are hashed instead of truncated, so two tags never collide by cutting.

### Unsafe values are hashed

Values and id segments with characters outside the safe set are hashed, so arbitrary content can
never break the tag syntax or inject a separator.

### Hashes are deterministic and short

The same input always hashes to the same short base-36 string, however long, so hashed tags stay stable across processes and deployments.

### Stable stringify ignores key order

Cache keys built from read arguments ignore object key order and serialize dates consistently, so equal reads share one entry.

### Tags are readable

Each tag kind has its documented readable form (`pc:d:posts:12`, `pc:v:…`, `@locale` suffix), which users rely on when tagging by hand and debugging.

### Namespaces keep apps apart

A prefix and namespace are part of every tag, and a tagger only claims its own tags, so apps sharing a cache never purge each other.

### Invalid prefixes are rejected

Empty prefixes or prefixes with unsafe characters throw at construction instead of producing tags a platform would reject.

## Schema index

The schema index must describe fields the way queries and stored documents address them, or read and write tags would not match. See [[schema]].

### Collections and globals are indexed

Every collection and global in the config appears in the index, which both halves use instead of per-collection configuration.

### Nested paths match where clauses

Groups, tabs, arrays and blocks map to the dot paths `where` clauses use, so query tags and write diffs name the same fields.

### Paths carry localized, indexable and relational flags

Each path records whether it is localized, indexable for value tags, and which collections it relates to; these flags drive tag precision.

### Block definitions include Lexical blocks

Blocks defined inline, by reference and inside Lexical rich text are collected, so documents nested in blocks are tagged.

### Fallback dependents follow chains

The locale graph lists every locale affected by a change in another, following multi-step fallback chains, so localized edits reach all of them.

### The index is cached per config

The index is built once per config object, since read and write paths ask for it on every operation.

### Local paths stay in the collection

A path on a plain field resolves to the queried collection only.

### Paths follow relationships

A path through a relationship resolves into the related collection, so traversal queries depend on fields there.

### Resolution stops at polymorphic and unknown paths

Polymorphic relationships and unknown sub-paths end resolution, leaving broader fallback tags to keep the read correct.

## Read tags

A read's tags must cover every write that could change its result, and stay narrow enough to keep
unrelated writes from refreshing it. See [[tags#Read tag computation]].

### Equality queries yield value tags only

An equality `where` on an indexable path yields a value tag and no membership or field tag, so the
list ignores edits to documents it never contained.

### Other operators fall back to membership and field tags

Non-equality operators cannot be matched to single values, so the read depends on membership and on
every change to the filtered field.

### Localized equality is scoped to the read locale

An equality on a localized field yields a value tag for the read's locale, so an edit in another
locale does not refresh it.

### Relationship traversal tags both collections

A `where` path through a relationship (`author.name`) depends on fields in both the queried and the
related collection.

### findByID tags populated relations and bare references

A document read tags itself, every populated relationship at any depth, and existence tags for IDs
it could not populate.

### Over-budget reads collapse to collection tags

When a read returns more documents than the tag budget, their document tags collapse into one
collection tag per collection; still correct, just broader.

### Reads never exceed 128 tags

However large the query or result, a read carries at most
[[packages/payload-cache/src/core/tags.ts#MAX_TAGS_PER_ENTRY]] tags, so Next.js never drops tags and
Vercel never refuses to store the entry.

### Up-front tags collapse instead of being cut off

The `unstable_cache` fallback computes tags before reading; when there are too many it collapses to
collection tags rather than truncating the list, which would lose correctness.

### In and AND-ed equality tag every value

`in` yields one value tag per value and AND-ed equalities tag each constraint, keeping multi-value lookups precise.

### Numbers and numeric strings normalize alike

A numeric id queried as a string and stored as a number produce the same value tag, so reads and writes agree.

### Multi-branch or is not equality-only

An `or` with several branches falls back to membership and field tags; a single-branch `or` is treated as plain equality.

### Empty where is a list query

A read without `where` depends on membership, and on the collection default sort field.

### Too many equality values degrade to a list query

Above the value-tag limit, an equality query switches to membership and field tags rather than emitting an unbounded tag list.

### Trash reads depend on membership

Reads that include trashed documents depend on membership, since trashing and restoring change their result.

### Joins depend on the joined collection

A join field depends on the joined collection through its `on` field, so adding a related document refreshes the owner.

### Polymorphic relationships record the right collections

Each value of a polymorphic relationship is tagged in its own collection.

### Find tags the query and every document

A list read carries its query tags plus a document tag for each returned document.

### Globals carry their global tag

A global read carries its global tag and the tags of documents it embeds.

### Up-front tags reach the requested depth

The `unstable_cache` fallback tags every collection reachable at the requested depth, since it cannot see the result.

### Up-front tags include join fields at depth 0

Join fields depend on their collection even at depth 0, because they still return IDs.

### Up-front tags include existence tags

Every collection an up-front read covers gets an existence tag, so permanently deleting a trashed document still refreshes it.

### Values normalize across representations

Relationships (populated or not), dates and primitives normalize to one string, so a value tag from a query matches the one from a write.

### Collapsing keeps every collection a tag depends on

[[packages/payload-cache/src/core/coarse-tags.ts#coarseTags]] reads the collection out of every tag, so empty joins, paths across relationships and bare references survive a collapse, with an existence tag where one was held; global, custom and foreign tags are kept as they are.

### An over-cap read keeps its empty joins

A read above the tag cap still carries the collection tags of a join that returned no rows and of its bare references, so the first joined document expires it.

### Every dependent collection carries its scope tag

Joined, referenced and traversed collections get their scope tag, which manual purges and writes with an unreadable snapshot send.

### Many joins fall back to membership and field tags

When per-owner join tags would push a read over its cap, the largest joins carry the joined collection's membership and `on` field tags instead, and the documents keep their exact tags.

### Untracked collections get no tags

Documents, references and joins of a collection the plugin does not track are not tagged, because no write would send those tags; tracked documents nested inside them still are.

### A collection tag replaces the finer tags of its collection

Next to a collection tag, [[packages/payload-cache/src/core/coarse-tags.ts#dedupeTags]] drops the document, value, field and membership tags of that collection and keeps its scope and existence tags.

### Signed-in reads carry the signed-in tag of every touched collection

A signed-in read gets the signed-in tag of its collection, of every populated collection, and of the global it read, so a write to any of them expires it.

### Collapsing keeps signed-in tags

A response collapsed to collection tags keeps its signed-in tags, or signed-in answers would survive non-public changes.

## Write tags

A write must emit exactly the tags its public change affects, soft for edits and hard for takedowns.
See [[tags#Write tag computation]] and [[write-side#Soft and hard profiles]].

### Scalar edits emit soft document, field and value tags

Editing a published field emits the document tag, that field's tag, and value tags for the old and
new values, all soft.

### Localized edits reach only the locale and its fallback dependents

Editing one locale emits locale tags for that locale and every locale that falls back to it, not for
unrelated locales.

### Publishing emits membership, existence and every value

A document becoming visible can join any list, so it emits membership, existence and the value tag
of every indexable field, but no field tags.

### Unpublishing expires the document immediately

A document leaving public view gets hard tags, so the removed content is never served again, not
even once stale.

### Draft-only changes emit nothing

When neither snapshot is publicly visible (draft saves, autosave), nothing is invalidated.

### Deletes are hard and invisible deletes still emit existence

Deleting a visible document emits hard document tags; deleting an invisible one still emits
existence tags, since reads may hold it as a bare ID.

### Default-locale edits reach every fallback locale

Editing the default locale reaches every locale that falls back to it, since their visible value changes too.

### Non-localized edits reach every locale

A non-localized field is shown in every locale, so its edit emits tags for all of them.

### hasMany edits emit only added and removed values

Only values added to or removed from a hasMany field emit value tags; unchanged values keep their lists cached.

### Array rows emit child paths and row count

Changing array rows emits tags for the changed child paths and for the array itself.

### Identical snapshots emit nothing

A save that changes nothing public, even if published, invalidates nothing.

### Trash and restore change visibility

Trashing takes a document down (hard) and restoring brings it back, each emitting membership and value tags.

### Unpublishing one locale is a takedown for that locale

With per-locale status (Payload 4), unpublishing one locale expires that locale hard and leaves the others soft.

### Globals never emit membership

A global write emits its global tag; globals cannot join or leave lists.

### Disabled locale tags emit locale-neutral tags

With `localeTags: false`, writes emit only tags without a locale suffix, matching reads tagged the same way.

### Collections without drafts are always visible

A document in a collection without drafts is public whenever it exists, and invisible only when absent.

## Plugin wiring

The plugin must add itself to a Payload config without disturbing user hooks, and only install what the options ask for. See [[write-side]].

### The plugin runs last and is named

The plugin is ordered after other plugins, so it hooks the collections they add, and carries its slug.

### Hooks are added around existing ones

The plugin appends its hooks after user hooks on every collection and global, leaving user hooks first.

### Endpoints, panel and shared options are registered

The plugin registers the purge and status endpoints, the dashboard panel, and the shared options readers use to build matching tags.

### The panel is optional and the job fallback adds a task

`admin.panel: false` removes the panel, and `fallback: job` registers the invalidation job task.

### A disabled plugin only stores shared options

With `enabled: false` no hooks or endpoints are added, but shared options remain so readers keep working uncached.

### Collection and global options resolve

Per-collection and per-global options resolve to settings or `null` (untracked); Payload internal collections are untracked by default.

### trackByDefault false tracks only what is listed

With `trackByDefault: false` only the collections and globals listed in the options are tracked.

### Collections added after the plugin are reported at startup

[[packages/payload-cache/src/plugin/preflight.ts#preflight]] warns about a tracked collection or global that lacks the plugin's write hooks, and stays quiet for untracked ones.

### The panel calls endpoints under the Next.js basePath

The admin panel's status and purge URLs get `NEXT_BASE_PATH` in front of the API route when it is set, and are unchanged when it is not.

### Shared options have defaults without the plugin

Reading shared options from a config without the plugin returns the defaults, so the reader works on its own.

### Without read options only write hooks are added

Read hooks are installed only when some read caching is on, so the default costs nothing on reads.

### Read hooks act only on opted-in collections

When one collection opts in, read hooks are installed but do nothing for the others.

### Untracked collections have no read options

A collection the plugin does not track never gets read caching.

### read.users alone adds the read hooks

With only `read.users` set, the read hooks are installed so signed-in reads in `createApiRoute` are recorded.

## Read options

Read caching options must resolve to safe defaults and per-entity overrides. See [[read-options]].

### Read caching is off without options

Resolving no `read` options turns off every mode, so upgrading never starts caching reads unasked.

### Entity options override plugin-wide ones per key

A collection read option overrides the plugin-wide value key by key, not wholesale.

### HTTP caching uses generic CDN headers off Vercel

Off Vercel, `read.http` uses `CDN-Cache-Control` and `Cache-Tag` with default lifetimes.

### HTTP caching uses Vercel headers on Vercel

On Vercel, `read.http` uses the Vercel-specific header names so the Vercel CDN honors them.

### Local API caching implies tagging

`read.localApi` turns on tagging too, and revalidates by time only at `read.maxAge` by default.

### Lifetimes are capped by read.maxAge

`read.maxAge` lowers longer CDN and `unstable_cache` lifetimes and keeps shorter ones; `false` lifts the cap. The client `clientMaxAge` never exceeds the cap or the CDN `maxAge`.

### Signed-in caching is opt-in per entity

`read.users` resolves per key like the other modes: plugin-wide on, one entity off, off by default.

## Reader

The reader must cache only public data, tag exactly inside cache scopes, and degrade to a working
uncached read everywhere else. See [[reader]].

### Cache-scope reads run anonymously and tag exactly

Inside `"use cache"` the reader reads with `overrideAccess: false` and no user, then attaches the
exact tags computed from the result.

### Draft mode reads attach no tags

With Next.js draft mode on, the reader reads drafts with access overridden and attaches no tags, so
draft content never enters a shared entry.

### Without Cache Components reads use unstable_cache

When Cache Components is off, reads are wrapped in `unstable_cache` with up-front collection-level
tags, so classic ISR apps stay correct.

### Reads outside a cache scope warn once

A read outside any cache scope returns a plain uncached result and logs a one-time warning, rather
than silently caching nothing.

### Caller context reaches Payload and keys the cache

A `context` passed to `find`, `findByID` or `findGlobal` reaches Payload merged under the reader's own marker, and reads with different context get different cache entries.

### A failing store never breaks reads

When the key-value store throws on get or set, the reader logs and reads through Payload; caching is
best-effort, reads are not.

### A store no transport expires is not used

A store whose `expiredBy` transport is missing from the plugin's transport is skipped: reads go to
Payload, nothing is stored, and one warning names the fix.

### The reader needs config or payload

Creating a reader without either fails immediately with a clear message.

### Access can be overridden globally or per call

`access: override` and a per-call `overrideAccess` switch reads to bypass access rules, for data that is public despite them.

### draftMode false ignores draft mode

With `draftMode: false` the reader always reads published content, even when Next.js draft mode is on.

### Missing documents still tag their id

`findByID` returns null for a missing document and still tags its id, so creating it later refreshes the read.

### Store misses write tagged entries and hits skip Payload

A store miss reads Payload and stores the value with its tags; a hit returns the stored value without touching Payload.

### Store hits in a cache scope re-attach their tags

A store hit inside `"use cache"` re-attaches the stored tags, so the outer entry is still invalidated precisely.

### The reader works without Next.js

With no `next/cache` available, reads run uncached instead of failing.

### Tag helpers attach custom tags

`cms.tags()` returns the tagger and `cms.tag()` attaches tags to the current scope, for dependencies the reader cannot see.

### Scope detection matches the installed Next.js

Against the real `next/cache`, the probe classifies "Cache Components off" and "outside a cache scope" correctly, so rewording in a Next.js upgrade fails here.

### Reading as a user applies that user's access and tags

`cms.as` loads the user fresh, reads with `overrideAccess: false` and that user even when the reader overrides access, and adds the user's document tag and the signed-in tags.

### Reading as a user keys caches by user

Store and `unstable_cache` entries of different users, and of anonymous reads, never share a key.

### Reading as a non-auth collection is refused

`cms.as` with a collection that has no auth throws instead of reading as a non-user.

### Reading as a user needs read.users

With the plugin installed and `read.users` off everywhere, `cms.as` throws: writes would not send the signed-in tag its entries depend on, so they would go stale.

### Reads never outlive read.maxAge

A cache scope stored for longer than `read.maxAge` is lowered to it and a shorter one is left alone; `unstable_cache` revalidation and store entries default to the cap.

### An unreadable scope lifetime warns once

When Next.js no longer exposes a cache scope's `revalidate`, reads skip the cap without calling `cacheLife` and log a single warning, so the lost cap is visible.

### Scope lifetime reads what the installed Next.js writes

Inside a real Next.js work-unit storage, the scope revalidate reads the default and then the value the real `cacheLife()` records, so a renamed private field fails here.

## Dispatcher

Invalidation delivery must never fail or slow down the write itself, and must not purge before the
new content is committed. See [[transports#Dispatcher]].

### After-commit transports never block the write

A transport marked `afterCommit` runs in the background; the write returns without waiting for or
failing because of the remote call.

### Fallback transports run after the commit

When the primary transport fails, an after-commit fallback still waits for the transaction to commit
before sending.

### A failing fallback is logged, never thrown

If the fallback fails too, the error is logged with the tags and the write still succeeds.

### No-op transactions are not waited on

A transaction Promise that resolves to nothing (SQLite without transactions) means there is nothing
to wait for, so dispatch proceeds at once.

### A leftover that is not a transaction id does not delay the push

On SQLite, Payload's dataloader replaces the request's leftover transaction Promise with `{}` when a
write populates a relationship; that is no transaction either, so dispatch proceeds at once.

### Empty batches are not sent

A batch with no tags never reaches the transport.

### Successes are reported to onInvalidate

Each successful send is reported through `onInvalidate`, for observability.

### The log fallback warns with the tags

With `fallback: log`, a failed send logs a warning that lists the tags and how to configure a real fallback.

### The job fallback queues inside the write request

With `fallback: job`, the batch is queued as a Payload job on the same request as the write, so it commits or rolls back with it.

### A throwing transport counts as a failure

A transport that throws is treated like one that reports failure, so the fallback runs.

### onInvalidate errors are contained

An error thrown by `onInvalidate` is logged and never fails the write.

### The commit wait times out with a warning

Waiting for the commit ends when the transaction id is removed, or after the timeout with a warning that the send happens before the commit.

## Version map

Tag-version tracking for client-side cache validation. See [[transports#Version map]].

### Stores start at zero and rise with every write

An unwritten tag has version 0. Every write raises it, to the write's time or by one when the clock has not moved, in both built-in stores.

### The full map lists only written tags

`getAll` returns the written tags with their versions, in both built-in stores.

### The Vercel manifest outlives the tags it lists

Every write renews the manifest, so a tag that is still live never goes missing from the full map. Tags whose version expired drop out, so the manifest stays bounded.

### The Vercel store ignores values it did not write

Malformed cache values, and the tag list 0.8.0 stored as its manifest, count as missing instead of breaking reads.

### Filter keeps coarse tags of opted-in entities

Document (`d:`), collection (`c:`) and global (`g:`) tags of opted-in entities pass through; other entities' tags do not.

### Filter drops every finer or wider tag kind

Field, value, membership, scope, existence, signed-in and all-content tags are excluded, as are tags of another prefix.

### Filter understands namespaces and locales

Tags are matched under the configured base, and a locale suffix does not hide the entity.

### A delivered batch raises its tracked tags

After a successful send, the tracked soft and hard tags of the batch rise and nothing else does.

### A failed send leaves versions unchanged

When neither the transport nor the fallback delivers the batch, clients are not told to refetch content that is still cached.

### A batch the fallback delivers raises versions

Writes outside a request reach the frontend through the fallback, so they must raise versions too, whether it runs inline or after commit.

### The queued job raises versions when it runs

With the `'job'` fallback nothing rises when the write is queued, only once the job has delivered the batch.

### Store errors never fail the write

A throwing version store is logged as a warning, and the invalidation is still reported as delivered.

### Without the option nothing is tracked

With no `versionMap`, batches are delivered as before and the dispatcher has no version store.

### The plugin option reaches the dispatcher

The `versionMap` option is resolved against the plugin's prefix and namespace, and tracks only the listed entities.

### Check route returns stale tags

The `POST` handler returns the tags whose server version differs from the client's, plus the current version of every tag asked for.

### A reset store reports held versions as stale

When the server has no version for a tag the client holds one for, the tag is stale.

### A write after a reset is stale for every older client

After a store loses its data, the next write must not produce a version a client already holds, however many writes came before.

### A Vercel version that expired and was rewritten is stale

A Runtime Cache version that expired between two writes comes back higher, so a client holding the first one refetches.

### A counting store behind the client is stale

A custom store that counts from zero can fall behind a client after a reset; the route reports the difference as stale.

### A client that stores the answer becomes fresh

A write makes a client's tag stale, and storing the returned versions makes it fresh until the next write.

### Check route caps the tags of one POST

At most `maxTags` tags are looked up, which bounds the work one request can cause.

### Check route filters by tagPrefix

When `tagPrefix` is set, only tags starting with that prefix are accepted and returned, by `POST` and `GET`.

### Check route ignores versions that are not numbers

Entries with a non-numeric version are skipped, and an empty `tags` object is a valid request.

### Check route answers 400 to malformed bodies

A body that is not JSON, not an object, or has no `tags` object gets 400 in both modes. The public route parses unauthenticated input, so it must never throw.

### Check route rejects bad signatures

`POST` and `GET` with a missing or wrong HMAC signature get 401.

### A signed GET returns the full map

A `GET` whose query carries a valid timestamp and signature gets every version.

### A misconfigured secret never opens the route

A `secret` option that is undefined, empty or under 32 characters answers 500, so an unset environment variable can't turn an authenticated route public.

### Public mode requires tagPrefix

Leaving `secret` out without a non-empty `tagPrefix` throws when the route is created.

### Public mode skips authentication

When the `secret` option is left out, unsigned `POST` and `GET` requests are answered.

### GET carries CDN headers only with the cache option

`cache` adds `Vercel-CDN-Cache-Control` on Vercel and `CDN-Cache-Control` elsewhere; without it the answer has no cache headers.

## Transports

Each transport must apply the profile split, survive renders in flight, and refuse forged or foreign
invalidations. See [[transports]].

### The next transport repeats after the race window

[[packages/payload-cache/src/transports/next.ts#nextTransport]] sends the batch again inside
`after()` once the race window passes, expiring pages whose render started before the write.

### Soft tags use the soft profile and hard tags expire

Soft tags go through `revalidateTag` with the soft profile, hard tags with the immediate-expiry
profile.

### Immediate batches use updateTag

Immediate batches call `updateTag` so a Server Action reads its own write, falling back to an
immediate expiry outside Server Actions.

### No-request-scope errors trigger the fallback

Errors Next.js throws outside a request are classified as `no-request-scope`, so the configured
fallback runs instead of the write being lost.

### Webhook signatures reject tampering and staleness

[[packages/payload-cache/src/transports/webhook.ts#verifyWebhook]] rejects modified bodies and
signatures older than its tolerance, preventing forged or replayed purges.

### The revalidate route rejects bad signatures and foreign tags

[[packages/payload-cache/src/next/route.ts#createRevalidateRoute]] refuses bad signatures, a missing
secret, and tags outside its own prefix.

### The Vercel transport chunks and splits by profile

Tags go in chunks of [[packages/payload-cache/src/vercel/index.ts#VERCEL_TAGS_PER_CALL]]; hard tags
are deleted and soft ones invalidated.

### The Vercel transport backs off on 429

Rate-limited calls wait for the reset and retry; other 4xx fail fast without retrying.

### Immediate batches repeat as immediate expiries

The race-window repeat of an immediate batch expires everything immediately again.

### The repeat is skipped when it cannot help

No repeat when the race window is 0, when the first send failed, or outside a request where `after()` is unavailable.

### Missing next/cache reports unavailable

When `next/cache` cannot load, the transport reports `unavailable` so the fallback runs.

### Webhook options are validated

A webhook transport without a URL or a secret of at least 32 characters does not throw (tools load the config without its env): it carries a `problem`, combined transports pass it on, and every send fails with it.

### The webhook round-trips through the revalidate route

A signed webhook received by the revalidate route applies each tag with its profile.

### The revalidate route repeats after the race window

The route also repeats the invalidation after the race window, like the in-process transport.

### The webhook retries 5xx then fails

Server errors are retried with backoff, then reported as a failure so the fallback can run.

### The Vercel transport fails fast on long rate limits

When the rate-limit reset is further away than `maxRetryWaitMs`, the transport fails instead of holding the function.

### The Vercel transport repeats after the race window

The Vercel purge is repeated in the background after the race window.

### The Vercel transport needs credentials

Without a token and project, the transport reports `unavailable` instead of calling the API.

### The edge cache transport purges through the request context

[[packages/payload-cache/src/vercel/edge-cache.ts#vercelEdgeCacheTransport]] deletes hard tags, invalidates soft ones (immediate batches delete all), runs after commit and repeats after the race window.

### The edge cache transport is unavailable off Vercel

Without a Vercel request context it reports success off Vercel (no CDN to purge, no error noise in dev and tests) and `unavailable` on Vercel or with `outsideRequest: 'report'`; purge API errors report `error`.

### Runtime Cache expiry repeats after the race window

The Runtime Cache transport expires its tags again after `raceWindowMs`, in the background, so an ETag or read stored from old content during the write is expired too.

### Runtime Cache entries never outlive read.maxAge

`vercelRuntimeStore` keeps an entry no longer than both its own `ttl` and the one its caller passes (`read.maxAge`).

### Runtime Cache stores need a matching transport

The store-transport check finds `vercel-runtime-cache` inside nested `combineTransports`, reports a
missing transport or another namespace, and ignores stores without `expiredBy`.

### Combined transports send inline members and report the first failure

Inline members all receive the batch; the combined result is the first failure, so the fallback still runs.

### Combined after-commit members run in the background

After-commit members run after the inline ones, in the background.

### Outside a request can be ignored

With `outsideRequest: 'ignore'`, [[packages/payload-cache/src/transports/next.ts#nextTransport]] reports success when Next.js has no request scope, and still fails on other errors.

### Combining needs at least one transport

Calling `combineTransports()` with nothing throws.

## Write scenarios

Against a real Payload and database, a write must invalidate once, only after it succeeds, and only
through authorized paths. See [[write-side]].

### Skip context disables invalidation

A write with `context.payloadCache` set to `false` or `{ skip: true }` sends nothing.

### A write that fails in a later hook sends nothing

If a hook after the snapshot throws and the write is rolled back, no invalidation is sent for it.

### Bulk updates send one batch

A bulk update of many documents through one request flushes a single batch, keeping platform calls
and rate-limit use low.

### The purge endpoint requires an admin user

Purging over HTTP needs an authenticated admin; anonymous and non-admin requests are refused.

### The purge endpoint rejects cross-origin requests

Cross-origin requests and malformed bodies are refused, so a third-party page cannot purge the cache
through an admin's session.

### After-commit transports wait for the transaction

On a real database, an after-commit transport sends only once Payload has committed the write's
transaction.

### Real next/cache outside a request falls back

A Local API write outside any request makes the real `next/cache` throw, and the configured fallback
takes over.

### Unreadable collection snapshots expire every affected read

When a collection snapshot cannot be read, the write expires every read it could affect, hard: equality reads it was not in, bare-ID references and locale-scoped reads.

### Unreadable global snapshots expire every locale

When a localized global snapshot cannot be read, its tags are expired in every locale, not only the locale-neutral one.

### A failed bulk operation does not defer later writes

A bulk operation that throws before reaching its documents (access, bad query) must not hold back later writes on the same request.

### A failed autosave does not hide later edits

An autosave that throws must not make the plugin skip a later real edit to that collection on the same request.

### Immediate context marks the batch

`context.payloadCache.immediate` marks the batch immediate, so transports expire everything at once.

### extraTags adds custom tags to writes

A collection `extraTags` function adds custom tags to its writes, derived from the document.

### dependsOn adds custom tags to reads

`custom.cache.dependsOn` on a collection adds custom tags to its reads, for data Payload cannot see.

### Immediate collections send every tag hard

A collection with `immediate: true` never serves stale: every tag goes to the hard profile.

### Untracked collections send nothing

`collections: { slug: false }` stops tracking that collection entirely.

### The purge endpoint purges each scope

The endpoint maps each scope to its tags (all, collection scope, document, global, own literal tags only) and honours `hard`.

### purgeCache works from server code

`purgeCache()` purges a scope from scripts and Server Actions and returns the tags it sent.

### The status endpoint is admin-only

The status endpoint reports prefix and transport to admins and refuses others.

### The job fallback invalidates later

With `fallback: job`, a write outside a request queues a job, and running it sends the batch.

### Creating and editing a published post emits tags

Smoke test on a real database: create emits document and membership tags, and an edit emits document and field tags but not membership.

## Read caching scenarios

Opt-in read caching must stay off by default and never put credentialed, draft or mutation results
in a shared cache. See [[read-options]].

### Read caching is off by default

Without `read` options, plain `payload.find` inside a cache scope is not tagged.

### Overridden access on partly readable collections warns

A cached read with `overrideAccess: true` on a collection anonymous visitors may only partly read
logs a warning that private data may enter the cache.

### The public route ignores credentials and hides drafts

[[packages/payload-cache/src/next/public-api.ts#createPublicApiRoute]] answers as an anonymous
visitor even when the request carries credentials, so drafts and private fields stay out of the CDN.

### The public route refuses draft requests

`draft=true` is refused and the refusal is not cacheable.

### GraphQL mutations over GET are refused

A mutation sent to the GET GraphQL route is refused and writes nothing.

### Responses touching non-opted collections are not cacheable

A GraphQL response that also read a collection without `read.http` is marked uncacheable, since that
collection's writes would not purge it.

### Local API caching bypasses server actions and route handlers

With `read.localApi`, reads in Server Actions and route handlers bypass the cache, because they may
depend on who asks.

### Safe reads do not warn

Reads with `overrideAccess: false`, or of collections anyone may read, produce no access warning.

### Local API caching warns about overridden access too

The access warning also covers `read.localApi` renders that read with access overridden.

### Opted-in reads get document and query tags

With `read.tag` on a collection, its reads in a cache scope carry the same document and query tags the reader would attach.

### Collections not opted in are not tagged

Reads of a collection without `read.tag` are left untagged.

### Reads outside a scope are untouched

Outside a cache scope, read hooks tag nothing and leave results unchanged.

### Uncached page renders get one notice

A page render reading an opted-in collection outside `"use cache"` logs one notice per route and collection.

### Server actions and admin renders get no notice

Reads from Server Actions and admin renders are expected to be uncached, so they produce no notice.

### Missing documents are tagged anyway

A `findByID` for a missing document still carries its document tag, so creating it refreshes the read.

### Globals without read options are not tagged

A global without read options is never tagged by the read hooks.

### Anonymous lists get CDN headers and tags

An opted-in collection listed anonymously gets CDN cache headers and its tags, and a browser `Cache-Control` from its `clientMaxAge` and `clientStaleWhileRevalidate`.

### Over-limit queries are refused before reading

Query parameters beyond the limits get a 400 before Payload runs, so the route cannot be used for expensive uncached reads.

### Custom limits and parameters apply

Custom route limits and allowed parameters take effect.

### Collections without read.http answer 404

The public route serves only opted-in collections.

### Non-read endpoints answer 404

Custom endpoints under an opted-in collection are not exposed through the public route.

### Opted-in globals are cacheable over REST

A global with `read.http` is served cacheable, tagged with its global tag; without client options browsers must revalidate every time.

### Missing documents give an uncacheable 404

A 404 for a missing document is not cached, so creating it later is visible at once.

### Large REST lists collapse and stay cacheable

A list with too many documents collapses to collection tags and remains cacheable instead of being refused.

### GraphQL over GET is cacheable and purged by related edits

A GraphQL query of opted-in collections sent over GET is cacheable, and editing a related document purges it.

### GraphQL respects anonymous access

GraphQL queries run as an anonymous visitor, so drafts stay hidden.

### A global never published is tagged before its first publish

Payload answers an empty global without running `afterRead` when access is a query no row matches; the answer still carries the global tag, and the first publish sends it.

### A large list with empty joins is expired by the first joined document

A list of many documents whose join is empty stays within the tag limit without one join tag per document, and creating the first joined document sends one of its tags.

### Populated documents of untracked collections add no tags

A response that holds documents of an untracked collection, populated or as bare ids, carries no tag naming that collection and stays cacheable.

### A collection another plugin adds later is reported

With a real plugin ordered after `payloadCache()` that adds a collection, the start-up check names that collection.

### The remote client reads GraphQL through the route

`graphql()` against `createPublicApiRoute` returns the data, reuses its kept body on the route's 304 and throws with the message of a GraphQL error.

### A lifetime limits the CDN and the store entry

The route's `lifetime` lowers the CDN `max-age` and the ETag entry's lifetime and turns `stale-while-revalidate` off; without one the entry lives as long as the collection's `http.maxAge`; `0` is not cached.

### Opted-in globals are cacheable over GraphQL

A global queried over GraphQL is cacheable with its global tag.

### Invalid GraphQL is not cacheable

Invalid queries and extra parameters produce uncacheable responses.

### GraphQL is off unless configured

Without the `graphql` option, `/graphql` on the public route answers 404.

### Repeated render reads hit unstable_cache

With `read.localApi`, a second identical read during a render is served by `unstable_cache` with collection tags.

### Reads with req bypass Local API caching

A read that passes `req` runs inside another operation and may depend on its user, so it bypasses the cache.

### Admin renders bypass Local API caching

Admin panel renders never use the Local API cache.

### Collections without localApi bypass the cache

Only collections with `read.localApi` are wrapped during renders.

### Cache scopes tag instead of wrapping

Inside a cache scope, `read.localApi` reads are tagged like `read.tag` instead of being wrapped in `unstable_cache`.

### Per-collection opt-out overrides plugin-wide read.tag

With `read.tag` plugin-wide and one collection opted out, only the opted-in collections are tagged.

### Custom prefix and namespace reach every tag

Tags from read hooks and the public route all use the configured prefix and namespace.

### Public route locales scope tags

A locale on the public route scopes the tags of localized collections to that locale.

### A disabled plugin caches no reads

With the plugin disabled, read options tag nothing and the public route marks nothing cacheable.

### All three modes coexist on one collection

`tag`, `http` and `localApi` on one collection each apply only in their own context.

## Remote client

`payload-cache/remote` reads `createApiRoute` from a separate app; the routes' conditional-request helpers are tested alongside. See [[read-options#Signed-in reads and conditional requests]].

### A 304 reuses the kept body

The client sends the kept ETag as `If-None-Match` and `X-Payload-If-None-Match` and returns the kept body on a 304, and a new body once the CMS changes.

### Signed-in reads are kept per token

The visitor's token goes out as `Authorization: JWT`, and each token's body is kept apart from the others and from anonymous reads.

### Reads tag the cache scope with the CMS tags

The tags from `X-Payload-Cache-Tags` are attached to the surrounding cache scope, on 304s too, so a push expires the pages that read them.

### Errors throw

Any status other than 200 or 304 throws instead of returning a body; the error carries the CMS's
error message.

### Untagged answers warn once with the CMS reason

A 200 without cache tags (here `skipped; collection authors has no read.users`) warns once per path
and reason through `onWarn`, quoting the CMS's `X-Payload-Cache` value.

### Too many tags become collection tags

A read with more tags than its limit (`maxTags`, at most what one scope holds) tags the scope per collection instead of cutting tags off; `tags: 'coarse'` does so for every read of a client or for one call.

### GraphQL queries go over GET and errors throw

`graphql()` sends the query with comments and extra whitespace removed (strings untouched) and its variables over GET, returns `data`, throws on `errors` and warns about a very long URL.

### A lifetime bounds per-caller answers too

A route's `lifetime` applies to 200 answers only; without CDN options (`createApiRoute`) it bounds only the store entry, and a lifetime that is over or a GraphQL error makes the answer uncacheable.

### 304s say whether the query ran

A 304 from the store carries `X-Payload-Cache: not-modified; store`; a 304 after running the query carries `not-modified; revalidated`.

### Expired tokens throw and kept bodies end with the token

A token whose `exp` has passed throws before any request; a kept body's ttl is bounded by the
token's remaining lifetime, and a token without `exp` keeps the client's ttl.

### ETags compare weakly

`If-None-Match` matches weakly (Vercel weakens strong ETags), in lists and with `*`.

### Request keys ignore query order and separate callers

The ETag store's key is the same for reordered query parameters and differs per caller.

## Signed-in reads

`read.users` with `createApiRoute` and `cms.as`, against a real Payload. See [[read-options#Signed-in reads and conditional requests]] and [[write-side#Signed-in reads]].

### Visitors and signed-in callers get their own private answers

A visitor and a signed-in editor get different answers (the editor sees drafts), both private with an ETag and no CDN headers; the editor's carry the signed-in tag and the user's document tag.

### A matching If-None-Match answers 304 from the store without querying

A repeat request with the kept ETag (weakened, as Vercel sends it) in `X-Payload-If-None-Match`, the header Vercel passes on, answers 304, repeating `Cache-Control`, without a database query.

### A visitor's ETag does not answer a signed-in request

Entries are per caller: a visitor's ETag sent with a signed-in session gets a full answer.

### A draft-only edit expires signed-in answers and keeps visitors'

An edit that leaves a post a draft sends the signed-in tag: the editor's next request gets the new body, a visitor's still gets a 304.

### Signed-in reads of collections without read.users are not cached

A signed-in read of a `read.http`-only collection is answered but marked `private, no-store`, without an ETag, and says why.

### Collections without read.users or read.http answer 404

The route serves only opted-in collections and globals, whoever asks; the 404's `X-Payload-Cache` says which option the collection lacks, or that no such collection exists.

### A store no transport expires is not used for 304s

With a store whose `expiredBy` transport the plugin lacks, the route stores nothing, still answers
a matching `If-None-Match` with 304 after running the query, and says `store unused` in
`X-Payload-Cache`.

### Signed-in GraphQL queries are cached per caller

A signed-in GraphQL query over GET includes drafts and is cacheable per caller.

### cms.as reads with the user's access

Against a real Payload, `cms.as` returns what the user may read (drafts included) with the signed-in tags, and an unknown user reads as a visitor.

### Writes expire signed-in tags only when read.users is on

With `read.users` on one collection, writes to another collection also expire its signed-in tag, because signed-in reads carry the tags of the collections they populate.

### Without read.users writes carry no signed-in tags

With `read.users` off everywhere, writes send no signed-in tags, so existing setups send nothing new.

## Correctness

Randomized and end-to-end checks that no cached read stays stale, the overall guarantee behind every
rule above.

### Random writes never leave a changed read un-invalidated

[[testing#Invalidation oracle]]: across random writes, every read whose result changed must have had
at least one of its tags invalidated, through both the reader and plain tagged reads.

### Concurrent edits leave no page permanently stale

The race hammer in [[e2e/q5.ts#hammer]] runs edit and fetch bursts against a real build; no page may
stay stale, and a control run at `raceWindowMs: 0` shows the repeat is what prevents it.
