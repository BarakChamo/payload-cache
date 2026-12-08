# Knowledge graph

The project's architecture, design decisions and test specs, as linked Markdown.

This directory defines the high-level concepts, business logic, and architecture of this project
using markdown. It is managed by [lat.md](https://www.npmjs.com/package/lat.md) — a tool that
anchors source code to these definitions. Install the `lat` command with `npm i -g lat.md` and run
`lat --help`.

- [[overview]] — what payload-cache is, its two halves, entry points and repository layout
- [[tags]] — the tag vocabulary, how read and write tags are computed, and the tag budget
- [[reader]] — `createCache`: backend selection and public-only reads
- [[write-side]] — plugin hooks, public snapshots, batching, soft/hard profiles, purging
- [[transports]] — dispatcher, fallbacks, built-in transports, renders in flight
- [[read-options]] — opt-in caching of plain Local API, REST and GraphQL reads
- [[testing]] — unit, integration, oracle and end-to-end test intent
- [[tests]] — specs for the tests that guard invalidation and safety rules, each tied to its test by
  an `@lat:` comment
- [[schema]] — the schema index: field paths, value normalization, locale fallbacks, joins
