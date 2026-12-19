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

@vercel/functions invalidateByTag/dangerouslyDeleteByTag silently resolve (no purge) when there is no Vercel request context (getContext().purge missing), e.g. local dev or scripts. vercelEdgeCacheTransport therefore reads purge from the Symbol.for('@vercel/request-context') global itself (same pattern as the dispatcher's waitUntil) and reports 'unavailable' so the fallback runs. Reading the global also avoids importing @vercel/functions, whose purge exports need >=3.1.0 while the optional peer range is >=2.0.0, so no peer bump was needed and it lives in payload-cache/vercel. Not verified on a live Vercel deployment; unit-tested against a fake context.
