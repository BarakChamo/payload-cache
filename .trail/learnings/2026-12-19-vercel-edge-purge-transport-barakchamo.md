---
title: Vercel edge purge transport
author: Barakchamo
date: 2026-12-19
branch: main
cost: { minutes: 1, tokens: 964 }
id: l-6427b357
scope: repo
status: active
src: agent
---

@vercel/functions invalidateByTag/dangerouslyDeleteByTag silently resolve (no purge) when there is no Vercel request context (getContext().purge missing), e.g. local dev or scripts. vercelEdgeCacheTransport therefore reads purge from the Symbol.for('@vercel/request-context') global itself (same pattern as the dispatcher's waitUntil) and, without a context, follows `outsideRequest`: 'ignore' by default when env VERCEL is unset, 'report' (unavailable) on Vercel.

## Watch out
Reporting unavailable everywhere (0.6.0) was reverted in 0.6.1 (#27): inside combineTransports an afterCommit member's failure never reaches the fallback, it is only logged at error level, so off Vercel it produced an ERROR per write in dev/CI/tests and bought nothing. Off Vercel there are no Vercel CDN entries this process could purge anyway. Reading the global also avoids importing @vercel/functions, whose purge exports need >=3.1.0 while the optional peer range is >=2.0.0, so no peer bump was needed and it lives in payload-cache/vercel. Not verified on a live Vercel deployment; unit-tested against a fake context.
