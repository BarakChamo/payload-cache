#!/usr/bin/env bash
# Usage: q2.sh <mechanism> ; mechanism: rt-max | rt-expire0 | expireTag | cli-invalidate | cli-delete
set -u
DIR=$(cd "$(dirname "$0")" && pwd); . "$DIR/lib.sh"
M=$1; RUN="${M}-$(date +%s)"; TAG="q2-$RUN"
echo "### Q2 mechanism=$M run=$RUN tag=$TAG"
echo "-- warm (2x each)"
for i in 1 2; do
  echo "page:   $(page /q2/$RUN)"
  echo "remote: $(vc "/api/q2/remote?run=$RUN")"
  echo "rc:     $(vc "/api/q2/rc?run=$RUN")"
done
sleep 2
echo "page:   $(page /q2/$RUN)"
P0=$(page /q2/$RUN | nonce_of); R0=$(vc "/api/q2/remote?run=$RUN" | nonce_of); C0=$(vc "/api/q2/rc?run=$RUN" | nonce_of)
echo "baseline nonces: page.d=$P0 remote=$R0 rc=$C0"
T0=$(now_ms)
case $M in
  rt-max)      echo "trigger: $(vc "/api/revalidate?tag=$TAG&profile=max")";;
  rt-expire0)  echo "trigger: $(vc "/api/revalidate?tag=$TAG&profile=expire0")";;
  expireTag)   echo "trigger: $(vc "/api/q2/expire?tag=$TAG")";;
  cli-invalidate) (cd "$DIR/../app-vercel" && vercel cache invalidate --tag "$TAG" --yes --scope <team> 2>&1 | tail -2);;
  cli-delete)  (cd "$DIR/../app-vercel" && vercel cache dangerously-delete --tag "$TAG" --yes --scope <team> 2>&1 | tail -2);;
esac
T1=$(now_ms); echo "trigger took $((T1-T0))ms"
for i in $(seq 1 6); do
  t=$(( $(now_ms) - T0 ))
  p=$(page /q2/$RUN); r=$(vc "/api/q2/remote?run=$RUN"); c=$(vc "/api/q2/rc?run=$RUN")
  pn=$(echo "$p" | nonce_of); rn=$(echo "$r" | nonce_of); cn=$(echo "$c" | nonce_of)
  hit=$(echo "$c" | grep -o '"hit":[a-z]*')
  printf 't+%5dms page[%s %s] remote[%s] rc[%s %s]\n' "$t" "$(echo "$p" | cut -d' ' -f1,2)" "$([ "$pn" = "$P0" ] && echo same || echo "NEW $pn") renderedAt=$(echo "$p" | grep -o '"renderedAt":[0-9]*' | cut -d: -f2)" "$([ "$rn" = "$R0" ] && echo same || echo "NEW $rn")" "$([ "$cn" = "$C0" ] && echo same || echo "NEW $cn")" "$hit"
  sleep 1.5
done
