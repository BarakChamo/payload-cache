# Tags

Tags are the only contract between reads and writes: short strings of the form
`<prefix>[:namespace]:<kind>:…`, built by one tagger shared by both halves.

[[packages/payload-cache/src/core/tags.ts#createTagger]] builds them. The prefix defaults to `pc`; a
`namespace` lets several apps share one cache without collisions. The full table of kinds, with
examples, is in [[docs/concepts.md]].

## Tag kinds

Each kind answers "which writes can change this read?" at a different granularity; finer kinds keep
precision, coarser kinds keep correctness.

- **Document** `d:<col>:<id>[@locale]`: the read returned this document at any depth (relationships,
  uploads, joins, blocks, Lexical nodes).
- **Global** `g:<slug>`: the read returned this global.
- **Value** `v:<col>:<field>=<value>`: the query filtered with equality or `in`. Lets a list ignore
  edits to posts it never contained.
- **Field** `f:<col>:<path>`: the query filtered or sorted non-equally on, or traversed, this field.
- **Membership** `m:<col>`: the result is a list whose members can change.
- **Existence** `e:<col>:<id>`: the read held this document only as an unpopulated ID.
- **Collection** `c:<col>`: document tags collapsed because of the [[tags#Tag budget]].
- **Purge scope** `p:<col>` and **all**: on every read; invalidated by explicit purges, and `p:<col>` also by a write whose snapshot could not be read ([[write-side#Public snapshots#Unreadable snapshots]]).
- **Custom** `x:<name>`: user-declared dependencies (`dependsOn`, `extraTags`, `cms.tag`).
- **Signed-in** `a:<c|g>:<slug>`: a signed-in read touched the collection or global; every write to it expires the tag. See [[write-side#Signed-in reads]].

Overlong tags (over [[packages/payload-cache/src/core/tags.ts#MAX_TAG_LENGTH]]) and unusual
characters are hashed with [[packages/payload-cache/src/core/hash.ts#hash]], so any id or value is
safe.

## Read tag computation

[[packages/payload-cache/src/core/read-tags.ts#computeReadTags]] derives a read's tags from its
query and its actual result, so tags follow what was returned, including `select` and `populate`.

Query-derived tags come from [[packages/payload-cache/src/core/query-tags.ts#queryTags]];
result-derived document and existence tags come from walking the result with
[[packages/payload-cache/src/core/result-walker.ts#ResultWalker]]. When the result is not known
ahead of time (the `unstable_cache` fallback, which needs tags before running),
[[packages/payload-cache/src/core/pre-read-tags.ts#preReadTags]] produces collection-level tags
instead.

## Write tag computation

[[packages/payload-cache/src/core/write-tags.ts#computeWriteTags]] diffs two public snapshots of one
document and returns soft tags, hard tags and a change event; it is pure and has no Payload
dependency.

Visibility (published and not trashed, per locale) comes from
[[packages/payload-cache/src/core/visibility.ts#visibilityOf]]. If neither snapshot is visible
(draft saves, autosave) nothing is emitted. A visibility change emits document, membership,
existence and every value tag of both versions. A plain edit emits the document tag plus field and
value tags for changed leaves only, computed in
[[packages/payload-cache/src/core/write-diff.ts#changedLeaves]]. Localized fields are tagged per
locale, including locales that fall back to the changed one. A tag in the hard set is removed from
the soft set.

## Tag budget

Each read is capped so cache entries stay within Next.js and Vercel limits; over the cap, precise
tags collapse to coarser ones that are still correct.

Measured limits from [[docs/spikes.md]]: Next.js keeps at most
[[packages/payload-cache/src/core/tags.ts#MAX_TAGS_PER_ENTRY]] tags per `cacheTag()` call, and
Vercel silently refuses to store a `"use cache: remote"` entry with more than that in total. So a
read carries at most `tagBudget` (default 32) document and existence tags, collapsing beyond that
into `c:<col>`, and at most [[packages/payload-cache/src/core/tags.ts#MAX_TAGS_PER_READ]] tags in
total. Per-owner join tags are the first to give way: above the cap the largest joins carry the
joined collection's membership and `on` field tags. Beyond that,
[[packages/payload-cache/src/core/coarse-tags.ts#coarseTags]] reduces the read to the collection and
scope tags of every collection any of its tags names (plus the existence tag where a bare
reference was held), and keeps global, custom and foreign tags. It reads the collection out of the
tags themselves, so it needs no schema and the remote client uses the same function.

Every collection a read depends on carries its scope tag, and
[[packages/payload-cache/src/core/coarse-tags.ts#dedupeTags]] drops tags a collection tag already
covers. Collections the plugin does not track get no tags at all
([[packages/payload-cache/src/core/options.ts#trackedLookup]]): no write would send them.
[[packages/payload-cache/src/plugin/preflight.ts#preflight]] warns when a configured budget exceeds
what applies.
