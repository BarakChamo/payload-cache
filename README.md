<div align="center">

<h1>payload-cache</h1>

<p><strong>Precise, automatic caching for Payload CMS on Next.js 16 and Vercel.</strong></p>

<p>Cache every Payload read. When content changes, refresh exactly the pages that showed it, and nothing else.</p>

<p>
  <a href="https://github.com/BarakChamo/payload-cache/actions/workflows/ci.yml"><img src="https://github.com/BarakChamo/payload-cache/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Payload-3%20%7C%204%20beta-black" alt="Payload 3 and 4 beta">
  <img src="https://img.shields.io/badge/Next.js-16-black" alt="Next.js 16">
</p>

<p>
  <a href="#quick-start">Quick start</a> &bull;
  <a href="docs/capabilities.md">Which feature?</a> &bull;
  <a href="#documentation">Docs</a> &bull;
  <a href="docs/examples.md">Examples</a> &bull;
  <a href="docs/packages.md">Packages</a> &bull;
  <a href="docs/vercel.md">Vercel</a> &bull;
  <a href="docs/faq.md">FAQ</a>
</p>

</div>

## Why payload-cache

Most Payload sites cache whole pages and purge them by hand: a `revalidatePath` hook per collection,
a list of paths to remember, and the whole site purged when in doubt. payload-cache does it for you:

- **Caches data, not just pages.** Every read is tagged with exactly the documents, fields and query
  values it depends on. It works with `"use cache"`, `"use cache: remote"`, ISR, Partial
  Prerendering and the Vercel Runtime Cache, through a small reader or, opt-in, your existing
  `payload.find()` calls.
- **Invalidates for you.** The plugin watches every create, update, publish, unpublish, trash,
  restore and delete, and refreshes only the cached reads that write could have changed.
- **Correct by default.** Cached reads run as an anonymous visitor, drafts are never cached, and
  takedowns never serve stale content. Writes outside a request fall back to a job or webhook
  instead of being lost.
- **Runs where you do.** Payload 3 and 4 beta, on SQLite, Postgres and MongoDB, with or without
  Cache Components, on Vercel or your own server.

## Quick start

### 1. Install

```bash
npm install payload-cache
```

### 2. Add the plugin

```ts
// payload.config.ts
import { payloadCache } from 'payload-cache'

export default buildConfig({
	// ...
	plugins: [payloadCache()],
})
```

### 3. Turn on Cache Components (recommended)

```ts
// next.config.ts
import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
	cacheComponents: true,
	partialPrefetching: false,
})
```

### 4. Read through the cache

```ts
// lib/cms.ts
import config from '@payload-config'
import { createCache } from 'payload-cache/next'

export const cms = createCache({ config })
```

```tsx
// app/posts/[slug]/page.tsx
import { cms } from '@/lib/cms'

async function getPost(slug: string) {
	'use cache'
	return cms.findOne({ collection: 'posts', where: { slug: { equals: slug } }, depth: 1 })
}
```

That's it. Edit the post and its page refreshes. So does the home page that lists it, and every page
showing its author if you rename the author. A page showing an unrelated post stays cached.

**Already calling `payload.find()` everywhere?** Keep those calls. Opt in with
`payloadCache({ read: { tag: true } })`, globally or per collection, and the plugin tags Local API
reads inside `"use cache"` the same way. Pass `overrideAccess: false` so cached results only hold
what visitors may see. The same opt-in style covers
[CDN caching for REST](docs/without-the-reader.md#cdn-caching-for-rest) and, experimentally,
[pages without `"use cache"`](docs/without-the-reader.md#local-api-caching-experimental). See
[Caching without `cms`](docs/without-the-reader.md).

The [getting started guide](docs/getting-started.md) walks through each step, and
[Caching your pages](docs/caching-pages.md) has recipes for lists, layouts, personal parts and
classic ISR.

**Not sure which feature you need?** [Which feature do I need?](docs/capabilities.md) maps common
situations (signed-in pages, REST at a CDN, a separate frontend, Vercel) to the right option.

**Using a coding agent?** Point it at `node_modules/payload-cache/docs/agents.md`. That guide ships
in the package for your installed version: rules for choosing a feature, minimal code, wiring
checklists, common mistakes and how to verify a setup.

## How it works

payload-cache has two halves that share one vocabulary of **tags**:

- The **reader** (`createCache`) runs a normal Payload read and tags the surrounding cache entry
  with what it returned and queried: `pc:d:posts:42` for a document, `pc:v:posts:slug=hello` for a
  query value, `pc:g:header` for a global.
- The **plugin** (`payloadCache()`) compares what the public could see before and after each write
  and invalidates the matching tags.

| When you…                                    | payload-cache refreshes                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| Edit a published post                        | Reads that returned that post, and queries on the fields you changed                   |
| Publish, unpublish, trash, restore or delete | Every list it could join or leave, plus the post itself. Takedowns expire immediately. |
| Rename an author                             | Every read that populated that author, at any depth                                    |
| Edit a global                                | Every read of that global                                                              |
| Save a draft or autosave                     | Nothing. The public didn't see it.                                                     |

Edits are served stale-while-revalidate, and takedowns expire at once. Read more in
[How it works](docs/concepts.md).

## Features

### Reading

`cms` has the Local API's read methods (`find`, `findOne`, `findByID`, `findGlobal`, `count`), with
your generated types. Call them inside `"use cache"`, `"use cache: remote"` or
`"use cache: private"`. Without Cache Components the reader falls back to `unstable_cache` with
collection-level tags, so the same code works on classic ISR.

Not ready to switch to `cms`? These are off until you turn them on, globally or per collection:

| `read` option             | Caches                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `tag`                     | your existing `payload.find()` calls inside `"use cache"`, tagged precisely                                   |
| `http`                    | anonymous REST reads and GraphQL queries (over GET) at the CDN, through `createPublicApiRoute`, purged by tag |
| `localApi` (experimental) | `payload.find()` while a page renders, without `"use cache"`                                                  |
| `users`                   | signed-in reads: per caller through `createApiRoute` (ETags, 304s), per user with `cms.as(user)`              |

Every `"use cache"` scope that reads through the plugin is refreshed at least once a day
(`read.maxAge`), so a missed purge can't leave it stale for longer. A wrapping scope keeps its own
`cacheLife`: give wrappers `'days'` or less.

→ [Reading data](docs/reading.md) · [Caching without `cms`](docs/without-the-reader.md) ·
[Signed-in users](docs/signed-in-users.md) · [A separate frontend](docs/separate-frontend.md)

### Invalidation

Automatic by default, with escape hatches when you need them:

- `context: { payloadCache: { immediate: true } }` expires a write's tags right away, and Server
  Actions see their own writes.
- Custom tags and `dependsOn` cover pages that depend on data the reader didn't read.
- `purgeCache()`, an admin dashboard panel and an authenticated endpoint purge one document, a
  collection, a global, specific tags or everything.
- An opt-in version map (`versionMap` and `createCheckRoute`) lets mobile apps and SPAs ask which
  of their locally cached data is stale. See [Version map](docs/configuration.md#version-map).

→ [Invalidation](docs/invalidation.md)

### Transports

Where invalidations go:

| Transport                                        | Use it when                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `nextTransport()` (default)                      | Payload runs inside the Next.js app that serves your pages                     |
| `webhookTransport()` + `createRevalidateRoute()` | Payload and the frontend are separate deployments                              |
| `vercelTransport()`                              | Rare writes from scripts and jobs, as a fallback. Vercel rate-limits this API. |
| `vercelRuntimeCacheTransport()`                  | You use `vercelRuntimeStore()`: it expires the store's entries                 |
| `combineTransports()`                            | Several caches at once                                                         |

Writes outside a request, such as seeds, migrations and scheduled publishing, fall back to a job, a
webhook or the Vercel API.

→ [Transports](docs/transports.md)

### Drafts, preview and localization

Draft mode reads bypass the cache. Localized fields get per-locale tags, and fallback locales are
invalidated with the locale they fall back to.

→ [Drafts, preview and localization](docs/drafts-and-localization.md)

### Vercel

One tag reaches the CDN, ISR, `"use cache: remote"` and the Runtime Cache. The two blog examples
were deployed to Vercel and passed the full test suite there.

→ [Deploying on Vercel](docs/vercel.md)

## Documentation

| Guide                                                               | What's in it                                                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Which feature do I need?](docs/capabilities.md)                    | Your situation mapped to a feature, entry points, guarantees and limits                     |
| [Getting started](docs/getting-started.md)                          | Install, Cache Components setup, your first cached read                                     |
| [How it works](docs/concepts.md)                                    | Tags, soft and hard invalidation, renders in flight, the tag budget                         |
| [Reading data](docs/reading.md)                                     | `createCache`, cache scopes, access, without Cache Components, key-value stores             |
| [Caching your pages](docs/caching-pages.md)                         | Recipes: pages per document, lists, layouts, personal parts, classic ISR, checking it works |
| [Caching without `cms`](docs/without-the-reader.md)                 | Opt-in: tag plain Local API reads, CDN caching for REST, experimental Local API caching     |
| [Signed-in users](docs/signed-in-users.md)                          | Split pages, per-user data with `cms.as`, `createApiRoute` with ETags                       |
| [A separate frontend](docs/separate-frontend.md)                    | `payload-cache/remote`: conditional requests, cache tags, push or timer                     |
| [Invalidation](docs/invalidation.md)                                | Request flags, custom tags, `dependsOn`, purging, the admin panel                           |
| [Transports](docs/transports.md)                                    | In-process, webhook, Vercel API, fallbacks and jobs                                         |
| [Drafts, preview and localization](docs/drafts-and-localization.md) | Draft mode, preview, per-locale tags                                                        |
| [Deploying on Vercel](docs/vercel.md)                               | Cache layers, limits, rate limits, observed behaviour                                       |
| [Configuration](docs/configuration.md)                              | Every plugin, reader and transport option                                                   |
| [Payload 3 and 4](docs/payload-versions.md)                         | Version support and the verified matrix                                                     |
| [Testing and debugging](docs/testing-and-debugging.md)              | Debug logs, common problems, testing your app                                               |
| [Migrating](docs/migrating.md)                                      | From the website template, `revalidatePath` hooks or other plugins                          |
| [Limits and FAQ](docs/faq.md)                                       | Known limits and answers                                                                    |
| [Examples](docs/examples.md)                                        | The five example apps and what each shows                                                   |
| [Packages](docs/packages.md)                                        | Every entry point and what it exports                                                       |
| [Guide for coding agents](docs/agents.md)                           | One self-contained page for AI agents; ships in the package                                 |

Background reading: the [design proposal](docs/proposal.md) and the
[Vercel platform spike report](docs/spikes.md).

## Requirements

- `payload` 3.80+ or 4.0 beta
- `next` 16.x (Cache Components recommended)
- `react` 19
- Node.js 20.9+

## Tested

Every pull request runs unit tests, integration tests on Payload 3 and 4 × SQLite, Postgres and
MongoDB, and the end-to-end suite on the two blog examples under `next build && next start`. The
integration tests include a randomized **invalidation oracle**, which checks that no cached read
goes stale across thousands of random writes. The end-to-end suite includes a concurrency "race
hammer". Both blog examples also passed the end-to-end suite on Vercel. Details are in
[`e2e/`](e2e/README.md) and the [verified matrix](docs/payload-versions.md).

## Development

The repository is a [bun](https://bun.sh) workspace (bun 1.4.5, Node.js 22.18+): the package in
`packages/payload-cache`, the five example apps and the end-to-end runner. `compat/payload4`
installs separately and runs the same source and tests against Payload 4.

```bash
bun run setup                     # install, and turn on the pre-commit hook
bun run check                     # build, format, lint, Markdown, lat specs, knip, types, unit tests (applies fixes)
bun run check:tests:integration   # PC_DB=sqlite by default; also postgres, mongo
bun run check:tests:e2e --matrix  # end-to-end; Docker for Postgres and MongoDB
```

| Check                                  | Tool                                                           | Command                                                                 |
| -------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Formatting                             | [oxfmt](https://oxc.rs) (`.oxfmtrc.json`)                      | `bun run check:format`                                                  |
| Lint, type-aware                       | [oxlint](https://oxc.rs) (`.oxlintrc.json`)                    | `bun run check:lint`                                                    |
| Markdown                               | [rumdl](https://github.com/rvben/rumdl) (`.config/rumdl.toml`) | `bun run check:docs`                                                    |
| Knowledge graph and test specs         | [lat.md](https://www.npmjs.com/package/lat.md) (`lat.md/`)     | `bun run check:lat`                                                     |
| Unused files, exports and dependencies | [knip](https://knip.dev) (`.config/knip.jsonc`)                | `bun run check:knip`                                                    |
| Types: package, e2e runner, examples   | TypeScript                                                     | `bun run check:types`                                                   |
| Types against Payload 4                | TypeScript                                                     | `bun run check:types:compat` (after `bun install` in `compat/payload4`) |
| Unit, integration, end-to-end tests    | Vitest, `e2e/run.ts`                                           | `bun run check:tests:unit`, `:integration`, `:e2e`                      |
| Dependency audit                       | `bun audit`                                                    | `bun run check:dependencies`                                            |

CI runs all of them on every pull request. The pre-commit hook runs formatting, lint and Markdown.
See [Testing and debugging](docs/testing-and-debugging.md#running-this-repositorys-tests) for
database setup.

**Releasing.** Add the release to [CHANGELOG.md](CHANGELOG.md), bump `version` in
`packages/payload-cache/package.json` and merge to `main`. Versions follow semver; before 1.0, a
minor version (0.2.0) adds features or changes behavior, and a patch version (0.2.1) only fixes
bugs. Once CI passes, tag that commit and push the tag:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

The [release workflow](.github/workflows/release.yml) then checks that the tag matches the version
and that CI passed on that commit. It publishes to npm with provenance and creates a GitHub release
with that version's CHANGELOG section as its notes. Prereleases such as `0.2.0-beta.1` go to the
`next` dist-tag.

Publishing uses npm [trusted publishing](https://docs.npmjs.com/trusted-publishers): npm trusts
`release.yml` in this repository, run in the `npm` environment, so there is no token to manage.
`npm trust list payload-cache` shows the setting; the workflow file explains how to recreate it.
Don't publish by hand: it skips these checks and the package gets no provenance.

## License

MIT
