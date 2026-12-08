# Overview

payload-cache tags every cached Payload CMS read with exactly what it depends on, and invalidates
exactly what a write changed, on Next.js 16 and Vercel.

The problem it replaces: hand-written `revalidatePath` hooks per collection, which either miss pages
or purge the whole site. User-facing docs live in [[docs]]; the original research and design
rationale is [[docs/proposal.md]], and the platform facts it rests on are measured in
[[docs/spikes.md]].

## Two halves, one vocabulary

The reader tags reads and the plugin invalidates writes; they never talk directly, only through
shared [[tags]] strings that both derive from the Payload config.

- The **reader**, [[packages/payload-cache/src/next/reader.ts#createCache]], runs a Local API read
  and attaches tags to the surrounding cache entry. See [[reader]].
- The **plugin**, [[packages/payload-cache/src/plugin/index.ts#payloadCache]], hooks every
  collection and global, diffs public snapshots before and after a write, and sends the affected
  tags through a transport. See [[write-side]] and [[transports]].

Neither side needs per-collection configuration: both read the schema through
[[packages/payload-cache/src/core/schema.ts#getSchemaIndex]]. The plugin publishes its resolved
options (prefix, namespace, tag budget, enabled) on `config.custom` under
[[packages/payload-cache/src/core/options.ts#SHARED_OPTIONS_KEY]], and the reader reads them back
with [[packages/payload-cache/src/core/options.ts#readSharedOptions]], so a reader built from the
same config always produces tags the plugin will invalidate.

The runtime is found from a config by duck typing in
[[packages/payload-cache/src/plugin/index.ts#getRuntime]], not `instanceof`, because a bundler may
load two copies of the package.

## Package entry points

The published package is [[packages/payload-cache]]; each subpath export keeps framework-specific
code out of the core.

- `payload-cache` ([[packages/payload-cache/src/index.ts]]): the plugin, tag builders,
  [[packages/payload-cache/src/index.ts#purgeCache]],
  [[packages/payload-cache/src/index.ts#getTags]], core transports.
- `payload-cache/next` ([[packages/payload-cache/src/next/index.ts]]): the reader,
  [[packages/payload-cache/src/next/public-api.ts#createPublicApiRoute]],
  [[packages/payload-cache/src/next/route.ts#createRevalidateRoute]].
- `payload-cache/vercel` and `/vercel/runtime-cache`:
  [[packages/payload-cache/src/vercel/index.ts#vercelTransport]],
  [[packages/payload-cache/src/vercel/runtime-cache.ts#vercelRuntimeStore]].
- `payload-cache/client`: the admin dashboard
  [[packages/payload-cache/src/client/index.tsx#CachePanel]].
- `payload-cache/testing`: [[packages/payload-cache/src/transports/memory.ts#memoryTransport]] and
  [[packages/payload-cache/src/testing/index.ts#isInvalidatedBy]] for users' own tests.

`next`, `react` and `@vercel/functions` are optional peers; `next/*` is loaded dynamically so the
plugin works in non-Next runtimes.

## Repository layout

A bun workspace: the package, two example apps, an end-to-end runner and a Payload 4 compatibility
workspace.

- [[packages/payload-cache]]: the library and its unit and integration tests.
- [[examples/website]]: Cache Components (`"use cache"`) example.
  [[examples/without-cache-components]]: classic ISR example using the `unstable_cache` fallback.
- [[e2e]]: real `next build && next start` runner. See [[testing#End-to-end suite]].
- [[compat/payload4]]: installs separately and runs the same source and tests against Payload 4
  beta.
- [[spikes]]: throwaway apps behind [[docs/spikes.md]]; not part of the product.

## Supported platforms

Payload 3.80+ and 4 beta, Next.js 16, React 19, on SQLite, Postgres and MongoDB; peer ranges are in
[[packages/payload-cache/package.json]].

The verified matrix is in [[docs/payload-versions.md]].
