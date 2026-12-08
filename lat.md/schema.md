# Schema index

Both halves read the Payload config through one version-neutral index of fields, paths, locales and blocks, so read tags and write diffs name the same things.

[[packages/payload-cache/src/core/schema.ts#getSchemaIndex]] builds it once per config object. It includes Payload's internal collections; the plugin's options decide which are tracked.

## Field access across Payload versions

Payload 3 and 4 type field configs differently, so [[packages/payload-cache/src/core/fields.ts]] reads only properties both share and narrows every value before use.

[[packages/payload-cache/src/core/fields.ts#childFields]] prefers sanitized `flattenedFields` and falls back to raw `fields`. Block definitions come from inline blocks, `blockReferences` and, best-effort, Lexical's BlocksFeature ([[packages/payload-cache/src/core/fields.ts#blocksOf]]); Lexical's internals are not a public API, so unknown blocks are still walked heuristically by the result walker.

## Query paths

[[packages/payload-cache/src/core/paths.ts#indexPaths]] records every stored field as the dot path a `where` clause would use, with array and block indices removed.

Each [[packages/payload-cache/src/core/paths.ts#PathInfo]] says whether the value is localized (the field or an ancestor), whether equality on it is indexable (text, number, select, checkbox, date, email, radio, single relationship or upload, so it can get value tags), whether it is hasMany, and what it relates to. [[packages/payload-cache/src/core/schema.ts#resolvePath]] follows relationships, so `author.name` on posts touches both collections, and stops at polymorphic relationships, leaving broader tags to keep the read correct.

## Stored values

[[packages/payload-cache/src/core/values.ts#flattenDocument]] turns a depth-0, all-locales snapshot into one leaf per path and locale, which the write diff compares.

[[packages/payload-cache/src/core/values.ts#normalizeValue]] maps equal values in different shapes (number or numeric-string ids, populated or bare relationships, Date or ISO string) to one string, so a value tag built from a query matches the one built from a stored document. Join, virtual and `ui` fields store nothing and are skipped.

## Locale fallbacks

[[packages/payload-cache/src/core/locales.ts#buildLocales]] builds the fallback graph: for each locale, every locale whose visible value can change when it changes.

Chains are followed (German falling back to French falling back to English), and the default locale reaches every locale that falls back to it. Write tags use this so an edit in one locale refreshes reads in the locales that show it through fallback.

## Joins and declared dependencies

Join fields and `dependsOn` cover data a read shows but does not store in the document itself.

[[packages/payload-cache/src/core/join-tags.ts#joinTags]] makes a join depend on the joined collection's membership and on its `on` field. `custom.cache.dependsOn` on an entity or field, collected by [[packages/payload-cache/src/core/fields.ts#addDependsOn]], adds custom tags to reads for data Payload cannot see.
