#!/usr/bin/env bash
set -u
DIR=$(cd "$(dirname "$0")" && pwd); . "$DIR/lib.sh"
TS=$(date +%s)
echo "### Q3b: is a 'use cache: remote' entry stored at all, by tag count? (4 consecutive calls, no invalidation)"
for n in 1 64 127 128 129 130 200; do
  run="rn$n-$TS"; s=""
  for i in 1 2 3 4; do s="$s $(vc "/api/q3/remoten?run=$run&n=$n" | nonce_of)"; sleep 0.5; done
  echo "remoteN n=$n nonces:$s"
done
run="rnest-$TS"; s=""
for i in 1 2 3 4; do s="$s $(vc "/api/q3/remotenested?run=$run" | nonce_of)"; sleep 0.5; done
echo "remoteNested (180 propagated tags from f1>f2>f3) nonces:$s"
run="rq3r-$TS"; s=""
for i in 1 2 3 4; do s="$s $(vc "/api/q3/remote150?run=$run" | nonce_of)"; sleep 0.5; done
echo "remote150 (single cacheTag(150) -> 129 kept) nonces:$s"
echo "### Q3b: ISR page with N tags in one scope; invalidate the LAST tag"
rn() { grep -o '"renderedAt":[0-9]*' | cut -d: -f2; }
for n in 300 1000 3000; do
  run="big$n-$TS"; path=/q3/big/$run/$n; last=$((n-1))
  page $path >/dev/null; w=$(page $path); r0=$(echo "$w" | rn)
  vc "/api/revalidate?tag=q3b-$run-$last&profile=expire0" >/dev/null
  a=$(page $path); sleep 3; b=$(page $path)
  echo "big n=$n tag=q3b-$run-$last warm[$(echo "$w"|cut -d' ' -f1)] after1[$(echo "$a"|cut -d' ' -f1) $([ "$(echo "$a"|rn)" = "$r0" ] && echo same || echo NEW)] after2[$(echo "$b"|cut -d' ' -f1) $([ "$(echo "$b"|rn)" = "$r0" ] && echo same || echo NEW)]"
done
