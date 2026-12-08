# Testing

Tests target correctness of invalidation above all: no cached read may stay stale after a write that
changed it, measured against real Payload and real Next.js.

Every test has a spec in [[tests]] and references it with a `// @lat:` comment on the line above.

## Spec enforcement

`bun run check:lat` (in `bun run check` and CI's quality job) fails unless specs and tests match in both directions.

`lat check` requires every spec in [[tests]] to be referenced by one test; it scans only files git tracks, so a new test file counts once it is added. [[.config/check-test-specs.mjs]] requires the reverse, a spec comment above every `it`/`test` in the unit and integration suites, reading the filesystem so untracked files are caught too. `lat.md/` is excluded from oxfmt and rumdl because `lat check` validates it.

How to run them: [[docs/testing-and-debugging.md]] and the Development section of [[README.md]].

## Unit tests

Pure tagging logic and plugin wiring with fakes, in [[packages/payload-cache/test/unit]]; run on
every `bun run check`.

They cover the tagger ([[packages/payload-cache/test/unit/tags.test.ts]]), schema indexing, read and
write tag computation ([[packages/payload-cache/test/unit/read-tags.test.ts]],
[[packages/payload-cache/test/unit/write-tags.test.ts]]), the reader's backend selection
([[packages/payload-cache/test/unit/reader.test.ts]]), the dispatcher's timing and fallbacks
([[packages/payload-cache/test/unit/dispatcher.test.ts]]) and each transport
([[packages/payload-cache/test/unit/transports.test.ts]]).

## Integration tests

Real Payload instances on SQLite, Postgres or MongoDB (`PC_DB`), on Payload 3 here and Payload 4
through [[compat/payload4]], in [[packages/payload-cache/test/integration]].

[[packages/payload-cache/test/integration/scenarios.test.ts]] checks request controls, bulk
batching, a write that fails in a later hook sending nothing, collection options, purge endpoint
authorization, after-commit ordering and the job fallback.
[[packages/payload-cache/test/integration/read-caching.test.ts]] checks the three [[read-options]]
modes and their combinations. Fixtures that build the Payload config and seed content are in
[[packages/payload-cache/test/fixtures]].

## Invalidation oracle

A randomized property test: for every cached read, if a write changed its result then the read's
tags must intersect the written tags.

[[packages/payload-cache/test/integration/oracle.test.ts]] seeds a structurally complete content
graph, runs a catalog of reads through both [[reader]] and
[[read-options#Tagging plain Local API reads]] in every locale, applies random writes of many kinds,
and re-runs everything. It also reports precision, the share of unchanged reads that stayed cached.
Iterations and seed come from `PC_ORACLE_ITERATIONS` and `PC_ORACLE_SEED`, so a failure is
reproducible.

## End-to-end suite

[[e2e/run.ts]] packs the library, installs the tarball into a copy of an example, and drives
`next build && next start` over HTTP across Payload versions and databases.

[[e2e/scenarios.ts]] checks pages through `data-rendered-at` markers: precise refresh on edits,
takedowns fresh on the first request, draft preview, Server Action read-your-own-writes, plain-read
pages and the public API route. [[e2e/q5.ts]] is the race hammer behind
[[transports#Renders in flight]]: concurrent edit/fetch bursts, with a control run at
`raceWindowMs: 0` that shows pages staying stale without the repeat. Details and Vercel results are
in [[e2e/README.md]].
