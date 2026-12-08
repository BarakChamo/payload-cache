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

### A failing store never breaks reads

When the key-value store throws on get or set, the reader logs and reads through Payload; caching is
best-effort, reads are not.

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

## Correctness

Randomized and end-to-end checks that no cached read stays stale, the overall guarantee behind every
rule above.

### Random writes never leave a changed read un-invalidated

[[testing#Invalidation oracle]]: across random writes, every read whose result changed must have had
at least one of its tags invalidated, through both the reader and plain tagged reads.

### Concurrent edits leave no page permanently stale

The race hammer in [[e2e/q5.ts#hammer]] runs edit and fetch bursts against a real build; no page may
stay stale, and a control run at `raceWindowMs: 0` shows the repeat is what prevents it.
