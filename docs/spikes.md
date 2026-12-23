# Spike results

Date: 2026-12-03. Next.js 16.5.0 (Turbopack builds), React 19.3.1, `@vercel/functions` 3.12.1, Node
26 (local) / Node 26.x (Vercel), `cacheComponents: true`. Vercel: team `<team>` (Pro), projects
`pc-spike-main` and `pc-spike-durable`, production deployments, function region `iad1`. All requests
went through the `hnd1` (Tokyo) edge. Both projects have since been deleted.

This is a record of what was measured on those dates, and it isn't updated. The recommendations
under [Design implications](#design-implications) fed the [proposal](proposal.md); where they differ
from what shipped, the current docs ([concepts](concepts.md), [configuration](configuration.md))
describe the shipped behaviour.

The spike source and raw outputs were removed from the repository after the plugin shipped. They
remain in its history, under
[`spikes/` at commit d45e0a7](https://github.com/BarakChamo/payload-cache/tree/d45e0a7/spikes):

| Path                                             | What                                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `spikes/pkg-use-cache`, `spikes/pkg-tagger`      | Tiny published-style ESM packages (installed from `npm pack` tarballs)                  |
| `spikes/app-local`                               | Local Next app for Q1 and Q8 (`Q1_MODE` env switches `next.config`)                     |
| `spikes/app-vercel`                              | Vercel app for Q2, Q3 and Q4                                                            |
| `spikes/app-durable`                             | Copy of `app-vercel` used for the Q6 redeploy sequence (left in its final edited state) |
| `spikes/scripts/*.sh`                            | Test drivers; `*.out` are their raw outputs                                             |
| `spikes/scripts/vercel-runtime-logs-excerpt.txt` | Non-routine runtime log lines (warnings, cache-set failures)                            |

**Measurement.** Every cached unit returns `{ at: Date.now(), nonce: random }` when it runs. A
changed nonce means the unit re-ran. ISR pages also render `renderedAt` from a page-level
`'use cache'` wrapper, so a page re-render and a refresh of the inner data scope show up separately.
On Vercel I recorded `x-vercel-cache` and `age` for every page request.

**Network caveat.** The local network's DNS returns bogus addresses for `*.vercel.app`, so TLS
failed. Every request therefore used `curl --resolve <host>:443:76.76.21.21` (Vercel's anycast IP;
`api.vercel.com` resolves there normally). Responses were normal Vercel responses (`server: Vercel`,
`x-vercel-id: hnd1::iad1::…`). A few requests in the large Q4 bursts failed on the client side (TLS
or HTTP/2 framing errors in the local network). Those failures are reported with the results.

---

## Q1. `"use cache"` inside a published package (local)

**Verdict: Confirmed, with one hard exception.** A `'use cache'` function shipped as plain ESM in
`node_modules` (a real directory installed from a tarball, not a symlink) is transformed by Next
16.5/Turbopack:

- it caches across requests;
- its `cacheLife('hours')` sets the route's revalidate to 1h;
- its `cacheTag('x')` reaches the page's prerender entry;
- `revalidateTag('x', …)` refreshes both the function and the page.

This holds with no config and with `transpilePackages`.

The library's main pattern also works: package code without a directive calls `cacheTag()` inside
the app's own `'use cache'` function, the tags apply to the app's entry and its page, and
invalidation works.

**The exception is `serverExternalPackages`, which breaks both patterns.** An externalized package's
`cacheTag()` throws "`cacheTag()` is only available with the `cacheComponents` config." The
directive is not transformed either. The cause is in `next/dist/server/use-cache/cache-tag.js`: it
checks `process.env.__NEXT_USE_CACHE`, which is inlined only into bundled code. If the library
catches that error, the entry is cached **without the tag** and never invalidates.

Note: `withPayload` (3.94.2) adds `payload` and the db adapters to `serverExternalPackages` in
`next dev`. The library's own modules are not affected as long as they are not on that list.

### Evidence

Packages (`spikes/pkg-use-cache/dist/index.js`, `spikes/pkg-tagger/dist/index.js`):

```js
// pkg-use-cache
import { cacheTag, cacheLife } from 'next/cache.js'
export async function getCachedValue(label) {
  'use cache'
  cacheTag('x'); cacheLife('hours')
  return { label, at: Date.now(), nonce: … }
}
// pkg-tagger (no directive)
export async function readAndTag(tags) { …; cacheTag(...tags); … }
```

App: `app/api/q1/pkg` (route handler calling `getCachedValue('a')` after `connection()`),
`app/q1/page-pkg` (prerendered page calling it), `app/q1/page-app` + `app/api/q1/app-scope` (app's
own `'use cache'` function `appScopeWithPkgTags('y')` that calls `readAndTag(['y'])`). Driver:
`spikes/scripts/q1-local.sh <mode>`.

**(a) Plain install from the tarball** (`q1-plain.out`, and `q1-plain-v2.out` with the
`next/cache.js` import):

```text
├ ○ /q1/page-app                   1h      1d      <- cacheLife('hours') from the package honored
├ ○ /q1/page-pkg                   1h      1d
page-pkg.meta  x-next-cache-tags: _N_T_/layout,…,_N_T_/q1/page-pkg,x     <- package tag on the route entry
page-app.meta  x-next-cache-tags: _N_T_/layout,…,_N_T_/q1/page-app,y     <- tag from directive-less package code
### package 'use cache' via route handler (3 calls)
{"served":…6546,"v":{"label":"a","at":1796306996544,"nonce":"0dq5alg5"}}
{"served":…6561,"v":{"label":"a","at":1796306996544,"nonce":"0dq5alg5"}}   <- cached
{"served":…6572,"v":{"label":"a","at":1796306996544,"nonce":"0dq5alg5"}}
### app-scope + package cacheTag (3 calls)
{"v":{"at":1796306996582,"nonce":"owob5h6z","tagged":true}, …}  x3 same
### revalidateTag x {expire:0}
route: nonce y5jspscg (new), then y5jspscg (cached again); page-pkg: m35wmv4y (new) x2
### revalidateTag y {expire:0}
app-scope: 44fj9sgq (new) x2; page-app: 44fj9sgq x2 (page re-rendered, shares the entry)
### revalidateTag x 'max' then poll page+route (0.5s apart)
route: y5jspscg (stale) -> tvc1xbds -> tvc1xbds
page : m35wmv4y (stale) -> 42tihj9m -> 42tihj9m
### control: revalidateTag z  -> nothing changed
```

**(b) `transpilePackages: ['pkg-use-cache','pkg-tagger']`** (`q1-transpile.out`): the same results
line for line. The build table, both tags, caching, `{expire:0}` refresh and `'max'`
stale-then-fresh all match (a).

**(c) `serverExternalPackages`**:

- With `import … from 'next/cache'` (no extension), the build fails because Node ESM cannot resolve
  `next/cache` without an exports map (`q1-external.out`):

  ```text
  Failed to load external module pkg-use-cache-…: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '…/node_modules/next/cache' imported from …/pkg-use-cache/dist/index.js
  Did you mean to import "next/cache.js"?
  ```

- With `next/cache.js`, the build fails while prerendering (`q1-external-v2.out`; the same happens
  with only `pkg-use-cache` external, `q1-external-usecache-v2.out`):

  ```text
  Error occurred prerendering page "/q1/page-pkg".
  Error: `cacheTag()` is only available with the `cacheComponents` config.
  ```

- With only `pkg-tagger` external, the build succeeds but tagging is silently lost
  (`q1-external-tagger-v2.out`):

  ```text
  page-app.meta x-next-cache-tags: _N_T_/layout,…,_N_T_/q1/page-app          <- no "y"
  {"v":{"at":…9634,"nonce":"jky603rv","tagged":false,"err":"`cacheTag()` is only available with the `cacheComponents` config."}}
  ### revalidateTag y {expire:0}
  {"v":{"at":…9634,"nonce":"jky603rv", …}}   <- NOT refreshed
  ```

**Error text for `cacheTag()` outside a cache scope** (bundled package code called from a plain
route handler):

```text
Route "/api/q1/app-scope": `cacheTag()` can only be called inside a "use cache" or "use cache: private" function.
Learn more: https://nextjs.org/docs/messages/cache-tag-outside-use-cache
```

So `cacheTag()` has two distinct failure messages: "outside a scope", which is benign for a reader
that also runs uncached, and "not bundled / cacheComponents off", which means tags are silently
lost.

---

## Q2. One invalidation vs. remote cache, ISR route, and `getCache()` (Vercel)

**Verdict: Confirmed for every mechanism tested.** A single `revalidateTag(tag, 'max')` from a route
handler invalidated all three:

- a `'use cache: remote'` entry;
- the ISR entry of a page whose nested `'use cache'` data function carried the tag;
- an entry written with `getCache().set(key, v, { tags: [tag] })`.

`revalidateTag(tag, { expire: 0 })`, `getCache().expireTag(tag)`, `vercel cache invalidate --tag`
and `vercel cache dangerously-delete --tag` did the same. The Vercel function-reference claim that
`revalidateTag` does not reach `getCache` entries is **refuted**.

Each trigger had taken effect everywhere by the first poll after it returned: about 0.85 s for
in-app triggers, about 2 s for the CLI including its own round trip.

Profiles differ only on the ISR page:

- `'max'` and `vercel cache invalidate` serve exactly one `STALE` response, then the regenerated
  page (`HIT`).
- `{expire:0}`, `getCache().expireTag` and `dangerously-delete` make the next request block
  (`REVALIDATED`, fresh).

Remote-cache and `getCache` entries were never served stale. They were recomputed on the first
request under every mechanism, and `getCache().get` reported a miss.

### Evidence

App: `spikes/app-vercel`.

- `/q2/[run]` is the ISR page. A page-level `'use cache'` wrapper calls `q2Data(run)`
  (`'use cache'`, `cacheTag('q2-'+run)`, `cacheLife('days')`).
- `/api/q2/remote` calls a `'use cache: remote'` function with the same tag.
- `/api/q2/rc` does `getCache().get`, and on a miss
  `set(key, stamp, { tags: ['q2-'+run], ttl: 86400 })`.
- `/api/revalidate` calls `revalidateTag` for each tag.
- `/api/q2/expire` calls `getCache().expireTag`.

Driver: `spikes/scripts/q2.sh <mechanism>`. It uses a fresh tag per run, warms everything twice,
triggers, then polls page, remote and rc together. Each poll round takes about 3.8 s because every
request is a Tokyo→iad1 round trip.

| Mechanism                                                       | Trigger latency                                  | ISR page, 1st request after | ISR page, next                              | `use cache: remote` | `getCache` entry      |
| --------------------------------------------------------------- | ------------------------------------------------ | --------------------------- | ------------------------------------------- | ------------------- | --------------------- |
| `revalidateTag(t,'max')` (`q2-rt-max.out`)                      | 814 ms                                           | `STALE age=11`, old data    | `HIT`, new; `renderedAt` = trigger + 0.99 s | new at +0.84 s      | miss → new at +0.84 s |
| `revalidateTag(t,{expire:0})` (`q2-rt-expire0.out`)             | 848 ms                                           | `REVALIDATED age=0`, new    | `HIT`, same new                             | new at +0.87 s      | miss → new            |
| `getCache().expireTag(t)` (`q2-expireTag.out`)                  | 817 ms (call itself: 5 ms, resolved `undefined`) | `REVALIDATED`, new          | `HIT`                                       | new at +0.84 s      | miss → new            |
| `vercel cache invalidate --tag t` (`q2-cli-invalidate.out`)     | 2050 ms                                          | `STALE age=11`, old         | `HIT`, new                                  | new at +2.1 s       | miss → new            |
| `vercel cache dangerously-delete --tag t` (`q2-cli-delete.out`) | 1785 ms                                          | `REVALIDATED`, new          | `HIT`                                       | new at +1.8 s       | miss → new            |

Raw excerpt (`revalidateTag(t,'max')`):

```text
baseline nonces: page.d=wqkc4mg6 remote=wmclcroj rc=u6c76yn5
trigger: {"count":1,"first":"q2-rt-max-1796307388",…,"profile":"max","at":1796307400982}
t+  840ms page[xvc=STALE age=11 same renderedAt=1796307390060] remote[NEW 4dhr9uqc] rc[NEW 15qhuske "hit":false]
t+ 4637ms page[xvc=HIT age=3 NEW pf8od1lv renderedAt=1796307401971] remote[NEW 4dhr9uqc] rc[NEW 15qhuske "hit":true]
t+ 8628ms page[xvc=HIT age=7 NEW pf8od1lv …]   (stable for 40 s)
```

The `pf8od1lv` nonce belongs to the **inner** `'use cache'` (in-memory) data function, not only the
page wrapper. Regenerating the ISR page therefore also re-ran the nested in-memory entry; no stale
in-memory data leaked into the regenerated page.

Not measured: cross-region propagation. There was one function region, and every request went
through one edge PoP.

---

## Q3. More than 128 tags (Vercel)

**Verdict: Partially confirmed. The limits are real but apply in different places than the proposal
assumed.** Three rules came out of the spike.

1. **Next caps tags per `cacheTag()` call, not per scope, entry or route.** One call keeps the first
   **129** tags (an off-by-one: `validTags.length > 128` is checked after the push). The warning
   lists tags from index 128 onward as "dropped", but index 128 is actually kept. Several calls in
   one scope add up with no cap, and propagation to the route prerender has no cap either: 186 tags
   appeared in the build `.meta`.
2. **Vercel ISR / route entries did not truncate at 128.** For pages carrying 186 tags (3 nested
   scopes × 60), and 300, 1,000 and 3,000 tags in one scope, invalidating the _last_ tag refreshed
   the page.
3. **Vercel Runtime Cache (`'use cache: remote'`) rejects any entry with more than 128 tags. It
   drops the whole entry, not the extra tags.** At 129 or more tags, including tags propagated from
   nested `'use cache'` scopes, the set call gets HTTP 400 and the function recomputes on every
   request. The only signal is an **info**-level log line:
   <!-- rumdl-disable-next-line MD013 -->
   `VercelRemoteCacheHandler: Failed to set <key> in remote cache Error: invalid response from cache for <key>: 400`.
   Because of rule 1, a single `cacheTag()` call with more than 128 tags always makes a remote entry
   uncacheable.

Answers to the question as asked:

- **Which tags invalidate the 180-tag page?** All of them.
- **Which tags of `cacheTag(...150)` work?** Tags 0–128. Tags 129–149 do not, because Next dropped
  them with a warning in the build log and the runtime log.
- **Is anything silently truncated?** Not on ISR. On the remote cache the entire entry is silently
  not stored.

### Evidence

Next source (`next/dist/server/lib/patch-fetch.js`, `validateTags`, constants
`NEXT_CACHE_TAG_MAX_ITEMS = 128`, `NEXT_CACHE_TAG_MAX_LENGTH = 256`):

```js
validTags.push(encodeHeaderSafe(tag))
if (validTags.length > NEXT_CACHE_TAG_MAX_ITEMS) {
	// true only once 129 are kept
	console.warn(
		`Warning: exceeded max tag count for ${description}, dropped tags:`,
		tags.slice(i).join(', '),
	)
	break
}
```

`cacheTag()` (`use-cache/cache-tag.js`) validates each call separately and then appends with
`workUnitStore.tags.push(...validTags)`, so there is no limit per scope.

**Build output** (local `next build`, identical in the Vercel build log):

```text
Warning: exceeded max tag count for `cacheTag()`, dropped tags: q3s-build-128, q3s-build-129, …, q3s-build-149
q3/nested/build.meta: 186 tags (6 implicit _N_T_ + a-0..59 + b-0..59 + c-0..59), no warning
q3/single/build.meta: 135 tags = 6 implicit + q3s-build-0..128 (129 kept)
```

**ISR pages** (`q3.out`, `q3b.sh`/`q3b.out`). Each row uses a fresh page, warmed, then
`revalidateTag(<tag>, {expire:0})`:

```text
nested  tag=…-a-0   warm[HIT] after1[REVALIDATED NEW] => INVALIDATED
nested  tag=…-b-59  (list index 125)                    => INVALIDATED
nested  tag=…-c-1   (index 127)                         => INVALIDATED
nested  tag=…-c-2   (index 128)                         => INVALIDATED
nested  tag=…-c-3   (index 129)                         => INVALIDATED
nested  tag=…-c-59  (index 185, last)                   => INVALIDATED
single  tag=…-0 / -127 / -128                           => INVALIDATED
single  tag=…-129   warm[HIT] after1[HIT same] after2[HIT same] => NOT-INVALIDATED
single  tag=…-149                                       => NOT-INVALIDATED
big n=300   last tag  after1[REVALIDATED NEW]
big n=1000  last tag  after1[REVALIDATED NEW]
big n=3000  last tag  after1[REVALIDATED NEW]   (page caches normally: MISS, then HIT age=1,3,5,6)
```

**Remote cache entries** (`q3b.out`, 4 consecutive calls with no invalidation):

```text
remoteN n=1    nonces: elpydb1f elpydb1f elpydb1f elpydb1f
remoteN n=127  nonces: gqu44ilo gqu44ilo gqu44ilo gqu44ilo
remoteN n=128  nonces: k8o5n3mb k8o5n3mb k8o5n3mb k8o5n3mb     <- cached
remoteN n=129  nonces: 9da0sv3y yb317iz2 70atp09j u6pv2bdz     <- never cached
remoteN n=130  nonces: p4213k0j 7l5venzq b6uj9lx6 1ryx3bq8
remoteN n=200  nonces: jq0htcgs tbxlr7no s9vzrtyd n0092vny
remoteNested (no own tags; 180 propagated from f1>f2>f3)  nonces: bcnefy4w 8g5amq8y vtcjawdn e75xgydc
remote150 (one cacheTag(150) -> 129 kept)                 nonces: hsp49ob0 5211slha qiy2lr3y wy9e0y60
```

`remoteN` tags via several `cacheTag()` calls of at most 100 tags each, so Next keeps all n tags. A
remote entry in a route handler with exactly 128 user tags was cached, so implicit route tags do not
count toward that entry's limit.

Runtime logs (`vercel-runtime-logs-excerpt.txt`). There is one `Failed to set` per uncacheable
remote key, and no other warning:

```text
2026-12-03T14:24:13.620Z info /api/q3/remoten VercelRemoteCacheHandler: Failed to set dcef04bc… in remote cache Error: invalid response from cache for dcef04bc…: 400 | at Z.set (/opt/rust/next-data.js:2:13292)
2026-12-03T14:24:18.850Z info /api/q3/remotenested VercelRemoteCacheHandler: Failed to set fe0e5686… … 400
2026-12-03T14:22:07.515Z warn /q3/single/q3single-149-… Warning: exceeded max tag count for `cacheTag()`, dropped tags: …-128, …-129, …
```

Caveat: the first `q3.sh` run reported the 150-tag remote entry as "INVALIDATED" for every tag. That
was an artifact: the entry was never stored, as the follow-up above shows.

---

## Q4. Rate-limit accounting (Vercel)

**Verdict: Confirmed: tags are batched per request, not sent one call per tag.** Next's flush
(`next/dist/server/revalidation-utils.js`, `revalidateTags`) works like this:

- it groups a request's pending tags **by profile**;
- for each group it makes one `handler.updateTags(tags[], durations)` call per configured cache
  handler, plus one `incrementalCache.revalidateTag(tags[], durations)`.

A request that revalidates 300 tags with `'max'` is therefore one batched call per handler. How
Vercel's handler (`/opt/rust/next-data.js`) talks to its backend is not visible.

Empirically:

- Ten concurrent requests of 300 tags each (3,000 tag invalidations in about 1.5 s) logged no
  rate-limit warnings, and the pages tagged with the first, middle and last tag all went STALE, then
  fresh.
- Bursts of single-tag revalidation requests peaked at 299 flushes/s, above the documented Pro limit
  of 200/s. They logged no rate-limit warnings and dropped no checked invalidations: 20/20
  verification pages refreshed at the tail of a 1,200-request burst.

I could not trigger the documented limit, so its observable behaviour (warning text, whether tags
are dropped) was not captured.

### Evidence

`q4.sh` → `q4.out`. Pages `/q4/<run>/<i>` are tagged `q4-<run>-<i>`; each request revalidates
`q4-<run>-0 … q4-<run>-299` with `'max'`:

```text
warm 0/150/299: HIT  renderedAt 1796307936822 / 1796307938619 / 1796307940268
### firing 10 concurrent requests, each revalidateTag x300 ('max')
req7 799ms {"count":300,"first":"q4-q4r1796307936-0","last":"q4-q4r1796307936-299","profile":"max",…}
… req2 1463ms …
all done in 1510ms
t+1527ms  | 0: STALE 1796307936822 | 150: STALE 1796307938619 | 299: STALE 1796307940268
t+5425ms  | 0: HIT 1796307945227   | 150: HIT 1796307945849   | 299: HIT 1796307946476
t+13815ms | (unchanged, HIT)
```

Runtime logs for that window contain only the ten `[revalidate] count=300 …` lines, with no warning
or error.

Bursts. Each request revalidates 1 distinct tag, so each request is a separate flush. Rates are from
runtime-log timestamps:

| Run                                                   | Requests (OK / client-side fail) | Peak flushes/s | Rate-limit log lines | Verified                                                            |
| ----------------------------------------------------- | -------------------------------- | -------------- | -------------------- | ------------------------------------------------------------------- |
| `q4burst1796307999` (`q4-burst.out`)                  | 400 / 0                          | 158            | 0                    | n/a                                                                 |
| `q4burst2-…`                                          | 1183 / 17                        | 299            | 0                    | n/a                                                                 |
| `q4v1796308166` (`q4-burst-verify.out`, `{expire:0}`) | 1169 / 31                        | 249            | 0                    | 20/20 warmed pages, whose tags were the last 20 requests, refreshed |

Log levels in the 10-minute window after the verify burst were `info: 2865, warn: 24`. All 24
warnings were Q3's `cacheTag()` tag-count warnings.

---

## Q6. Durable `'use cache: remote'` across deployments (Vercel)

**Verdict: Confirmed: entries survive redeploys with Skew Protection both off and on.** The key does
not include the deployment ID.

The key does depend on the cached function's code, including modules it imports. Changing a file the
function imports (`lib/stamp.ts`) produced a new entry. Changing an unrelated page did not.

Skew Protection was toggled with
`vercel api /v9/projects/pc-spike-durable -X PATCH -F skewProtectionMaxAge=0|43200`. New Pro
projects start with Skew Protection **on**: `skewProtectionMaxAge: 43200` was set by default on both
spike projects, so Q2–Q4 also ran with it on.

### Evidence

`/api/q6?key=…` calls `q6Remote(key)` in `lib/q6.ts`: `'use cache: remote'`, `cacheLife('days')`,
`cacheTag('q6-'+key)`. It returns `stamp()` from `lib/stamp.ts`. All calls went to the production
alias.

| Step | Skew   | Deployment      | Change                                                                                 | `key=off1`                                 | `key=on1`                 |
| ---- | ------ | --------------- | -------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------- |
| D1   | off    | `dpl_2v9mMhVV…` | initial                                                                                | warmed: `0b0npd8w` (at …397633), cached x3 | –                         |
| D2   | off    | `dpl_6QyCiBc6…` | `app/unrelated/page.tsx` text                                                          | **`0b0npd8w`** (survived)                  | –                         |
| D3   | off    | `dpl_BH1nDYt4…` | appended `export const STAMP_VERSION = 2` to `lib/stamp.ts` (imported by the function) | `1p8tmfhk` (**new entry**)                 | –                         |
| D4   | **on** | `dpl_BiuUujwQ…` | unrelated page text                                                                    | **`1p8tmfhk`** (survived)                  | warmed: `eybxj36w`        |
| D5   | on     | `dpl_AQK7atnx…` | unrelated page text                                                                    | **`1p8tmfhk`**                             | **`eybxj36w`** (survived) |

```text
D2: {"served":1796308473121,"deployment":"dpl_6QyCiBc6sMNBtsMZpZrp1a8iDo3L","v":{"label":"q6-remote","at":1796308397633,"nonce":"0b0npd8w"}}
D5: {"served":1796308632494,"deployment":"dpl_AQK7atnxRSwNdR7CZszUzNonjMQz","v":{"label":"q6-remote","at":1796308611410,"nonce":"eybxj36w"}}
```

Not tested: reading through an _old_ deployment's URL while it was pinned by skew protection.
Per-deployment URLs sit behind Vercel Authentication, and `vercel curl` (which adds a bypass) could
not be combined with the DNS workaround. The question here was the key, and the production alias
answers that.

---

## Q8. Local semantics (`next build && next start`)

**Verdict: Confirmed, with one trap.**

- Tags from nested `'use cache'` scopes reach the page's prerender entry, and a route-handler
  `revalidateTag` of the innermost tag re-renders the page.
- `revalidateTag` inside `after()` works.
- Outside any request (instrumentation, both synchronously and from a timer) `revalidateTag` throws
  `Invariant: static generation store missing in revalidateTag("<tag>")`.
- During render it throws
  <!-- rumdl-disable-next-line MD013 -->
  ``Route "<route>": `revalidateTag("<tag>")` can't be called during render. Call it from a Server Action or Route Handler instead.``

**The trap:** a `setTimeout` started inside a route handler that calls `revalidateTag` after the
response was sent **does not throw and does nothing**. The async context still holds the request's
store, but that store has already been flushed. The invalidation is lost silently, even with
`{expire:0}`; it was observed for 6 s.

### Evidence

`q8-local.sh` → `q8.out`, `q8b-local.sh` → `q8b.out`. Page `/q8/nested` → `middle()` (`'use cache'`,
tag `n-mid`) → `inner()` (`'use cache'`, tag `n-inner`).

```text
q8/nested.meta x-next-cache-tags: _N_T_/layout,_N_T_/q8/layout,_N_T_/q8/nested/layout,_N_T_/q8/nested/page,_N_T_/q8/nested,n-mid,n-inner
### revalidateTag n-inner {expire:0} from route handler  -> middle + inner both new (kleapx / 7aspnu)
### revalidateTag n-mid {expire:0}                       -> middle new (pydno0), inner reused (7aspnu)
### revalidateTag _N_T_/q8/nested {expire:0}             -> both new (implicit path tag = revalidatePath)
### revalidateTag inside after() ('max'), poll every 0.5s
  t0 stale (t0djdj) -> bbj68u -> bbj68u -> bbj68u      log: [{"where":"after","ok":true}]
### revalidateTag in setTimeout(500ms) after response ({expire:0}), poll 1s x6
  t+1s..t+6s  all "ppmue7"/"i5wq8r" (unchanged)         log: [{"where":"setTimeout","delay":500,"ok":true,…}]  <- no throw
### control: route handler revalidate n-inner           -> new (bgm9eq)
### revalidateTag during render
  threw: Route "/q8/render-revalidate": `revalidateTag("n-inner")` can't be called during render. Call it from a Server Action or Route Handler instead.
### instrumentation.ts (register() sync, and setTimeout 3s)
  [instr] sync-in-register revalidateTag threw: Error "Invariant: static generation store missing in revalidateTag(\"n-inner\")"
  [instr] setTimeout-3s revalidateTag threw: Error "Invariant: static generation store missing in revalidateTag(\"n-inner\")"
```

Not run on Vercel: `after()` and the late `setTimeout`. On Vercel `after()` is backed by
`waitUntil`, and its revalidates go through the same `withExecuteRevalidates` path.

---

## Design implications

Mapped to the proposal's open questions 1–6.

**1. `"use cache"` in published packages.** It works when the package is bundled, which is the
default, and with `transpilePackages`. A zero-directive `cms.cached.*` convenience is therefore
feasible. The directive-in-user-code design remains the primary path and is validated. (In the
end `cms.cached.*` was not built.)

- Document that `payload-cache` must **never** go in `serverExternalPackages`.
- Add a startup self-check: call `cacheTag()` outside a scope at init.
  - If the error message contains "only available with the `cacheComponents` config", log a loud
    warning: tags would be silently lost.
- Make the read-side guard distinguish the two messages:
  - "can only be called inside a \"use cache\"" means a plain read; proceed.
  - "only available with the `cacheComponents` config" means misconfiguration; warn once.
  - Rethrow anything else.
- Keep `next/*` imports in modules that are bundled.

**2. One invalidation covers everything.** On Vercel, `revalidateTag`, `getCache().expireTag`, and
the CLI/REST invalidate and delete all cover the remote cache, ISR and `getCache` entries.

- The `vercel-runtime` backend can share the same tags and transports with no extra purge path.
- The REST transport (`invalidate-by-tags`) is a full substitute for `revalidateTag` in split
  deployments and jobs. Use `invalidate` for edits and `dangerously-delete` for takedowns, matching
  `'max'` and `{expire:0}`.
- Keep the profile split:
  - `'max'` serves exactly one stale ISR response, then fresh;
  - `{expire:0}` blocks and is never stale;
  - remote and `getCache` entries were never served stale under either profile.

**3. Tag budget.** On Vercel ISR the route entry is _not_ the constraint: 3,000 propagated tags all
worked, so route-level collapsing is unnecessary for ISR. The real limits are:

- **Per `cacheTag()` call: at most 128.** Next keeps 129 and drops the rest with a warning. The
  reader should emit tags in chunks of at most 128 per call, so no tag is ever dropped by Next.
- **Per `'use cache: remote'` entry: at most 128 total**, counting every tag propagated from nested
  scopes. Over that, the entry is silently not cached at all.

Recommendations:

- Default per-read budget: **32 `d:` tags**, overflow collapsed into `c:{col}`, plus that read's
  query tags (`v:`/`f:`/`m:`/`g:`, typically under 8). That leaves room for about 3 reads in one
  remote scope.
- Expose `maxDocTags` per read and a `remote: true` hint that tightens the budget.
- In dev, track tags emitted per `cms.*` call and warn when a single read exceeds 128. Document the
  remote-scope sum rule. A scope's total is not observable through public API.
- Also surface the `Failed to set … 400` symptom in the docs: it is info-level and easy to miss.
- For the directive backend with plain `'use cache'` and ISR, the budget can be generous; 64 is
  fine.

What shipped differs: one `tagBudget` (default 32; plugin-wide as `read.tagBudget`, or per reader
with `createCache({ tagBudget })`) replaced `maxDocTags` and the `remote: true` hint, and every read
is capped at 64 tags in total, so a single `cacheTag()` call never needs chunking. See
[tag budget](concepts.md#tag-budget).

**4. Rate limits.** Next flushes **one batched call per profile group per request**, not one per
tag.

- The per-request change set with dedupe is the right shape.
- A 30-plus-tag visibility change costs about two calls: one `'max'` group and one `{expire:0}`
  group.
- Do not add chunking or throttling to next-inline.
- Bulk operations should keep sharing one `req`, which the design already does, so they flush once.
- The REST transport still needs the documented 16-tags-per-call chunking and 429 backoff. That path
  was not exercised here.
- I could not reach a Vercel rate-limit warning even at 299 flushes/s, so the "only logs a warning"
  behaviour stays unverified.

**5. Commit ordering and out-of-request writes.** Payload was not involved, so commit order against
Payload was not tested here; the end-to-end tests settled it later (see the
[proposal's answer](proposal.md#open-questions-to-settle-with-spikes)). Q8 settles the detection
logic:

- **Truly out-of-request** (jobs, scripts, `instrumentation`, timers not started from a request):
  `revalidateTag` throws an Error whose message contains `static generation store missing`. Catch
  that and fall back to the deferred or remote transport.
- **During render** (for example, a Local API write from a Server Component): it throws
  `can't be called during render`. Catch it, fall back to deferred, and warn.
- **Detached continuations of a request** (a non-awaited promise or timer that runs after the
  response): **no error, silently dropped.** The library cannot detect this by catching. Therefore:
  - never fire invalidation from un-awaited work;
  - queue tags into the per-`req` change set synchronously in hooks;
  - flush either inline before the handler returns or inside `after()`, which was verified to work,
    never from `setTimeout` or a dangling promise;
  - document that user hooks calling Local API writes must be awaited.

**6. Durable remote entries across deployments.** Entries survive redeploys with Skew Protection off
**and** on, so the deployment ID is not in the key on 16.5 + Turbopack, and the Runtime Cache docs
are stale on this point. The key does change when the cached function or **any module it imports**
changes. Consequences:

- Upgrading `payload-cache`, Payload or Next, or editing shared helpers, will likely re-key every
  remote entry, so expect a cold cache after such deploys. Only the `stamp.ts` case was verified;
  package upgrades are inferred.
- Superseded entries become orphans, left until TTL or LRU eviction.
- Invalidations are tag-based and shared across deployments, so a write handled by the new
  deployment also expires entries an older deployment (under skew protection) still reads.
- No version-salt tag or key is needed for correctness.
- Recommend `'use cache: remote'` for expensive reads that should survive deploys, keeping the tag
  limit from item 3 in mind.

### Not tested, and why

- Open question 5, Payload commit ordering on Postgres and Mongo, and the request shape of unpublish
  and autosave: needs Payload with a database, which was out of scope for these no-database spikes.
- The Vercel rate-limit-exceeded behaviour (warning text, dropped tags): not triggered at up to
  about 300 flushes/s.
- Reading an old deployment's URL under Skew Protection: per-deployment URLs are behind Vercel
  Authentication, and `vercel curl` could not be combined with the DNS workaround.
- `getCache().set` with more than 128 tags: presumably rejected like remote entries, but not tested.
- Whether `revalidateTag` from an externalized package works. Only `cacheTag` was tested
  externalized.
- `after()` and the late-`setTimeout` behaviour on Vercel: both were tested locally only.
- Cross-region propagation: one function region, one edge PoP.

All figures above come from single runs on 2026-12-03. Verify independently before relying on exact
timings or limits, since platform behaviour can change without a Next.js release.

## Partial GraphQL caching (tried 2026-12-09, not shipped)

**Question.** Can one GraphQL query mix cached public data with live private data, so the public
part is stored once for everyone and the rest runs as the caller? Whole-response caching can't:
one private read makes the whole answer uncacheable on the public route, and per-caller on
`createApiRoute`.

**What was built.** A prototype plugin option, `graphql: { collections, store }`, on Payload
3.94.2. It was never merged; the branch and the test deployment have been deleted.

- Payload resolves each level of a query as its own depth-0 read. Root fields (`Posts`, `Post`)
  call `findOperation` directly. Relationships and uploads go through the request's dataloader,
  which calls `payload.find` once per collection and level.
- **Root fields:** Payload's `graphQL.queries` hook receives the built-in root fields, so the
  prototype replaced their resolvers. A wrapped resolver ran the read as an anonymous caller,
  stored the result in a `CacheStore` with the tags the plugin already computes, and answered every
  caller from it. The resolvers had to be replaced in place: Payload gives fields _returned_ from
  the hook a copy of the context, so nested fields would miss the locale the root resolver sets.
- **Nested fields:** a wrapper around `payload.find` recognized the dataloader's batched read
  (`where: { id: { in } }`, `pagination: false`, depth 0) and stored each batch of related documents
  with per-document tags. The dataloader passes its arguments through JSON, so absent options
  arrive as `null`, not `undefined`.
- Queries with `draft`, `select` or `trash` ran live. It also covered Payload's own `/api/graphql`
  over POST.

**It worked.** Integration tests on SQLite, Postgres and MongoDB showed: a signed-in query mixing
`Posts` with `meUser` and `Users` got the shared public list plus its own private data; an edit
expired exactly the entries that showed the document; nothing was blocked.

**Why it wasn't shipped: a store lookup costs about as much as the query it replaces.** Median
time per request, 100 sequential requests measured inside the function:

| Query                                     | Local Postgres, in-memory store | Vercel `iad1` + Neon `iad1`, Runtime Cache |
| ----------------------------------------- | ------------------------------- | ------------------------------------------ |
| List of 50, own fields (95 KB)            | 7.9 → 0.31 ms                   | 9.4–10.9 → 5.5–7.6 ms                      |
| List of 50 + nested author and categories | 9.3 → 0.31 ms (author only)     | 14.6–15.6 → 13.5–14.6 ms                   |
| One post by id                            | 2.5 → 0.12 ms                   | 3.5–3.9 → 4.2–4.4 ms (slower)              |
| List of 50 + private fields, signed in    | 7.6 → 3.1 ms                    | 12.9–13.2 → 9.4–11.1 ms                    |

One Runtime Cache lookup took 3.4–5.9 ms at the median (up to 17 ms at the 95th percentile), and a
Neon query in the same region about the same. Caching per level means one lookup per level, so
three lookups replaced three queries of similar cost. The large gains with an in-memory store do
not carry over to a store behind the network.

Other costs that counted against it: a signed-in editor gets the anonymous view of shared fields
(no drafts, no fields only signed-in users may read) unless they pass `draft: true`; the response
as a whole stays private, so no CDN caches it; and the wrapping depends on Payload internals that
were verified on 3.94.2 only.

**Not tested.** One entry per root field _including_ its nested public fields (one lookup instead
of several queries; from the lookup cost above the nested query might drop from about 15 ms to
about 5 ms, but that is an estimate). A database in another region, expensive `afterRead` hooks,
concurrent load, and Payload 4.

**What to do instead.** Split the query in the client: send the public part over GET to the
[public route](without-the-reader.md#graphql), where a CDN caches it, and the private part to
Payload's `/api/graphql`. The [streaming example](examples.md) does this with REST.

Figures come from single runs on 2026-12-09. Verify independently before relying on them.
