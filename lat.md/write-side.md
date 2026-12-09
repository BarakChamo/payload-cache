# Write side

The plugin wraps every tracked collection and global with hooks that snapshot public state before
and after a write, diff it, and dispatch the tags once per request.

Hooks are installed by [[packages/payload-cache/src/plugin/wiring.ts#withCollectionHooks]] and
[[packages/payload-cache/src/plugin/wiring.ts#withGlobalHooks]]; their logic is in
[[packages/payload-cache/src/plugin/runtime.ts#CacheRuntime]]. User guide: [[docs/invalidation.md]].

## Tracking scope

Every collection and global is tracked unless opted out; Payload's internal collections are excluded
by [[packages/payload-cache/src/core/options.ts#isTrackedByDefault]].

Per-collection options (`false`, `immediate`, `extraTags`) are resolved in
[[packages/payload-cache/src/plugin/runtime-core.ts#RuntimeCore#collectionOptions]]. The whole
plugin can be disabled with the `enabled` option or `PAYLOAD_CACHE_DISABLED`; it then still
publishes its shared options so readers keep working, uncached.

With `trackByDefault: false` only listed collections and globals are tracked. Hooks are added when
the plugin runs, so a collection another plugin adds afterwards has none:
[[packages/payload-cache/src/plugin/preflight.ts#preflight]] warns at startup when a tracked
collection or global lacks them.

## Public snapshots

Before and after each write the plugin reads the document as stored: depth 0, published version
only, all locales, hidden fields included, access overridden, trash included.

[[packages/payload-cache/src/plugin/snapshot.ts#readCollectionSnapshot]] and
[[packages/payload-cache/src/plugin/snapshot.ts#readGlobalSnapshot]] do this on a copy of the hook's
request, because Payload's `createLocalReq` mutates the request it is given; the copy shares
`transactionID` so it sees the write's uncommitted state. Hidden fields are included so a change
exposed publicly through hooks is not missed. The "before" snapshot is taken once per document per
request ([[packages/payload-cache/src/plugin/runtime-core.ts#snapshotOnce]]).

### Unreadable snapshots

A snapshot that cannot be read yields `undefined` (distinct from `null`, "does not exist"); the change is then unknown, so every read it could affect is expired, hard.

For a collection that means the purge-scope tag, which every read of the collection carries (equality reads carry no collection or membership tag), existence tags for reads holding the document as a bare ID, and document tags in every locale; for a global, its tag in every locale. Hard because the unknown change may be a takedown. See [[tests#Write scenarios#Unreadable collection snapshots expire every affected read]].

## Signed-in reads

Signed-in readers may see state the public snapshots never diff (drafts, documents their access allows), so with `read.users` on anywhere every tracked write also expires its entity's signed-in tag, hard.

[[packages/payload-cache/src/core/read-options.ts#usesSignedInReads]] decides it from the plugin options on each write. The tag goes out before the snapshot check, so even a write that changes nothing public (a draft edit) expires signed-in entries, and it goes for every entity, not just those with `read.users`, because signed-in reads also carry the signed-in tags of the collections they populate. Anonymous entries never carry it, so they keep their precise invalidation. Autosaves record nothing, which is safe: they write versions only, never what a read without `draft=true` returns. See [[tests#Signed-in reads#A draft-only edit expires signed-in answers and keeps visitors']].

## Per-request batching

Tags accumulate in per-request state and are flushed once when the operation finishes, so a bulk
update of many documents sends one batch.

State lives in a `WeakMap` keyed by the Payload request
([[packages/payload-cache/src/plugin/runtime-core.ts#RuntimeCore#state]]). Bulk `update`/`delete`
with `where` raise a depth counter in `beforeOperation` and the flush waits until `afterOperation`
brings it back to zero. Autosave writes are recognised up front and skipped entirely. Flushing is
awaited inside the hook, never from detached work, because [[docs/spikes.md]] found Next.js silently
drops `revalidateTag` from un-awaited continuations.

### Failed operations

Payload skips `afterOperation` when an operation throws, so per-request state set in `beforeOperation` is reset by the next operation instead of being trusted to clear.

Payload catches per-document errors inside bulk operations and still runs `afterOperation`; only errors before the document loop (missing `where`, access denied, bad query) skip it. [[packages/payload-cache/src/plugin/runtime.ts#CacheRuntime]] therefore resets the bulk depth at the start of every single-document write, and sets or clears the autosave marker on every update. Both are only optimizations (one batch per bulk operation; no snapshots for autosaves, whose draft-only changes emit nothing anyway), so resetting costs at most extra batches when a hook writes during a bulk operation. Without it, a later write on the same request object would be deferred forever or skipped. See [[tests#Write scenarios#A failed bulk operation does not defer later writes]].

## Soft and hard profiles

Every tag is sent as soft (stale-while-revalidate, default `'max'`) or hard (expire now, default
`{ expire: 0 }`); takedowns are always hard so removed content is never served again.

Unpublish, trash, delete and locales that stop being public go hard. A collection with
`immediate: true` sends all its tags hard. The profiles are configurable via `profiles`.

## Request controls

A write can opt out or escalate through `req.context.payloadCache`, typed by
[[packages/payload-cache/src/plugin/runtime-core.ts#RequestCacheContext]].

`false` or `{ skip: true }` invalidates nothing
([[packages/payload-cache/src/plugin/runtime-core.ts#isSkipped]]). `{ immediate: true }` marks the
batch immediate: [[packages/payload-cache/src/transports/next.ts#nextTransport]] then sends
everything hard and, inside a Server Action, uses `updateTag` so the action reads its own write.

## Purging

Explicit purges bypass diffing and dispatch a manual batch for one scope: everything, a collection,
one document (all locales), a global, or literal tags.

Entry points: [[packages/payload-cache/src/index.ts#purgeCache]] for server code,
[[packages/payload-cache/src/plugin/endpoints.ts#purgeEndpoint]] (admin user, same-origin) used by
the dashboard [[packages/payload-cache/src/client/index.tsx#CachePanel]], and
[[packages/payload-cache/src/plugin/endpoints.ts#statusEndpoint]] for diagnostics. All go through
[[packages/payload-cache/src/plugin/runtime-core.ts#RuntimeCore#purge]].

## Known blind spots

Writes the plugin cannot see invalidate nothing; these are documented limits in [[docs/faq.md]], not
bugs.

Direct database writes (`payload.db.*`, raw SQL, migrations that bypass the Local API), values
computed in `afterRead` from other collections or external sources (declare them with `dependsOn` or
custom tags), and reads made with plain `payload.find` inside `"use cache"` without
[[read-options#Tagging plain Local API reads]].
