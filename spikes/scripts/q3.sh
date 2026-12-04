#!/usr/bin/env bash
set -u
DIR=$(cd "$(dirname "$0")" && pwd); . "$DIR/lib.sh"
TS=$(date +%s)
rn() { grep -o '"renderedAt":[0-9]*' | cut -d: -f2; }
testpage() { # kind suffix
  local kind=$1 suf=$2; local run="q3${kind}-${suf}-${TS}"
  local path tag
  if [ "$kind" = nested ]; then path=/q3/nested/$run; tag="q3-$run-$suf"; else path=/q3/single/$run; tag="q3s-$run-$suf"; fi
  page $path >/dev/null; local w; w=$(page $path); local r0; r0=$(echo "$w" | rn)
  vc "/api/revalidate?tag=$tag&profile=expire0" >/dev/null
  local a b; a=$(page $path); sleep 3; b=$(page $path)
  local ra rb; ra=$(echo "$a" | rn); rb=$(echo "$b" | rn)
  printf '%-7s tag=%-38s warm[%s] after1[%s %s] after2[%s %s] => %s\n' "$kind" "$tag" "$(echo "$w" | cut -d' ' -f1)" "$(echo "$a" | cut -d' ' -f1)" "$([ "$ra" = "$r0" ] && echo same || echo NEW)" "$(echo "$b" | cut -d' ' -f1)" "$([ "$rb" = "$r0" ] && echo same || echo NEW)" "$([ "$ra" != "$r0" ] || [ "$rb" != "$r0" ] && echo INVALIDATED || echo NOT-INVALIDATED)"
}
testremote() {
  local suf=$1; local run="q3r-${suf}-${TS}"; local tag="q3r-$run-$suf"
  vc "/api/q3/remote150?run=$run" >/dev/null; local n0; n0=$(vc "/api/q3/remote150?run=$run" | nonce_of)
  vc "/api/revalidate?tag=$tag&profile=expire0" >/dev/null
  local n1; n1=$(vc "/api/q3/remote150?run=$run" | nonce_of); sleep 2; local n2; n2=$(vc "/api/q3/remote150?run=$run" | nonce_of)
  printf 'remote  tag=%-38s n0=%s n1=%s n2=%s => %s\n' "$tag" "$n0" "$n1" "$n2" "$([ "$n1" != "$n0" ] || [ "$n2" != "$n0" ] && echo INVALIDATED || echo NOT-INVALIDATED)"
}
echo "### Q3 nested: 3 nested scopes x 60 tags (a,b,c) = 180 + 6 implicit"
for s in a-0 a-59 b-0 b-59 c-0 c-1 c-2 c-3 c-30 c-59; do testpage nested $s; done
echo "### Q3 single cacheTag() with 150 tags"
for s in 0 127 128 129 149; do testpage single $s; done
echo "### Q3 'use cache: remote' entry with 150 tags (single call)"
for s in 0 127 128 129 149; do testremote $s; done
