#!/usr/bin/env bash
# Usage: q1-local.sh <mode: plain|transpile|external>
set -u
cd "$(dirname "$0")/../app-local"
MODE=$1; B=http://localhost:3101
rm -rf .next
echo "### build (Q1_MODE=$MODE)"
Q1_MODE=$MODE npx next build > /tmp/q1-build-$MODE.log 2>&1 || { tail -30 /tmp/q1-build-$MODE.log; exit 1; }
grep -E 'q1/|Q1_MODE|warn|Warn' /tmp/q1-build-$MODE.log
grep -o '"x-next-cache-tags": "[^"]*"' .next/server/app/q1/page-pkg.meta .next/server/app/q1/page-app.meta
Q1_MODE=$MODE npx next start -p 3101 > /tmp/q1-start-$MODE.log 2>&1 &
PID=$!; sleep 3
data() { curl -s "$B$1" | grep -o '<pre id="data">[^<]*' | sed 's/&quot;/"/g;s/<pre id="data">//'; }
j() { curl -s "$B$1"; echo; }
echo "### package 'use cache' via route handler (3 calls)"; for i in 1 2 3; do j /api/q1/pkg; done
echo "### app-scope + package cacheTag (3 calls)"; for i in 1 2 3; do j /api/q1/app-scope; done
echo "### pages"; data /q1/page-pkg; data /q1/page-app
echo "### revalidateTag x {expire:0}"; j "/api/revalidate?tag=x&profile=expire0"
for i in 1 2; do j /api/q1/pkg; done; data /q1/page-pkg; data /q1/page-pkg
echo "### revalidateTag y {expire:0}"; j "/api/revalidate?tag=y&profile=expire0"
for i in 1 2; do j /api/q1/app-scope; done; data /q1/page-app; data /q1/page-app
echo "### revalidateTag x 'max' then poll page+route"; j "/api/revalidate?tag=x&profile=max"
for i in 1 2 3; do j /api/q1/pkg; data /q1/page-pkg; sleep 0.5; done
echo "### revalidateTag unrelated tag z (control)"; j "/api/revalidate?tag=z&profile=expire0"; j /api/q1/pkg; data /q1/page-pkg
kill $PID; wait $PID 2>/dev/null
echo "### server log"; cat /tmp/q1-start-$MODE.log
