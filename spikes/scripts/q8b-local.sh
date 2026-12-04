#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/../app-local"
B=http://localhost:3101
rm -rf .next; Q1_MODE=plain npx next build > /tmp/q8-build.log 2>&1 || { tail -30 /tmp/q8-build.log; exit 1; }
Q1_MODE=plain npx next start -p 3101 > /tmp/q8-start.log 2>&1 &
PID=$!; sleep 3
data() { curl -s "$B$1" | grep -o '<pre id="data">[^<]*' | sed 's/&quot;/"/g;s/<pre id="data">//'; }
j() { curl -s "$B$1"; echo; }
echo "### baseline"; data /q8/nested
echo "### setTimeout(500ms, {expire:0}) after response; poll for 6s"; j "/api/q8/timeout?tag=n-inner&profile=expire0&delay=500"; for i in 1 2 3 4 5 6; do sleep 1; echo "t+${i}s $(data /q8/nested)"; done; j /api/q8/log
echo "### control: route handler revalidate n-inner expire0"; j "/api/revalidate?tag=n-inner&profile=expire0"; data /q8/nested
kill $PID; wait $PID 2>/dev/null
