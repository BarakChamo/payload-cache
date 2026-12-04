#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/../app-local"
B=http://localhost:3101
rm -rf .next; Q1_MODE=plain npx next build > /tmp/q8-build.log 2>&1 || { tail -30 /tmp/q8-build.log; exit 1; }
grep -E 'q8' /tmp/q8-build.log
grep -o '"x-next-cache-tags": "[^"]*"' .next/server/app/q8/nested.meta
Q1_MODE=plain npx next start -p 3101 > /tmp/q8-start.log 2>&1 &
PID=$!; sleep 3
data() { curl -s "$B$1" | grep -o '<pre id="data">[^<]*' | sed 's/&quot;/"/g;s/<pre id="data">//'; }
j() { curl -s "$B$1"; echo; }
echo "### nested page x2"; data /q8/nested; data /q8/nested
echo "### revalidateTag n-inner (innermost scope tag) {expire:0} from route handler"; j "/api/revalidate?tag=n-inner&profile=expire0"; data /q8/nested; data /q8/nested
echo "### revalidateTag n-mid {expire:0}"; j "/api/revalidate?tag=n-mid&profile=expire0"; data /q8/nested
echo "### revalidateTag _N_T_/q8/nested (implicit path tag) {expire:0}"; j "/api/revalidate?tag=_N_T_/q8/nested&profile=expire0"; data /q8/nested
echo "### revalidateTag inside after() (tag n-inner, 'max'), then poll"; j "/api/q8/after?tag=n-inner"; for i in 1 2 3 4; do sleep 0.5; data /q8/nested; done; j /api/q8/log
echo "### revalidateTag inside setTimeout(500ms) after response, then poll"; j "/api/q8/timeout?tag=n-inner"; for i in 1 2 3; do sleep 0.7; data /q8/nested; done; j /api/q8/log
echo "### revalidateTag during render (Server Component)"; data /q8/render-revalidate
kill $PID; wait $PID 2>/dev/null
echo "### server log"; grep -v -E 'partialPrefetching|^$|migrating|Both Cache|Learn more|The only reason' /tmp/q8-start.log
