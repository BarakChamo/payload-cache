#!/usr/bin/env bash
set -u
DIR=$(cd "$(dirname "$0")" && pwd); . "$DIR/lib.sh"
RUN="q4r$(date +%s)"; N=${N:-10}
rn() { grep -o '"renderedAt":[0-9]*' | cut -d: -f2; }
echo "### Q4 run=$RUN: warm pages tagged q4-$RUN-{0,150,299}"
declare -a R0
for i in 0 150 299; do page /q4/$RUN/$i >/dev/null; w=$(page /q4/$RUN/$i); echo "warm $i: $w"; done
B0=$(for i in 0 150 299; do page /q4/$RUN/$i | rn; done | tr '\n' ' ')
echo "baseline renderedAt: $B0"
T0=$(now_ms)
echo "### firing $N concurrent requests, each revalidateTag x300 ('max')"
for k in $(seq 1 $N); do ( s=$(now_ms); r=$(vc "/api/revalidate?prefix=q4-$RUN-&from=0&to=299&profile=max"); echo "req$k $(( $(now_ms)-s ))ms $r" ) & done; wait
echo "all done in $(( $(now_ms)-T0 ))ms"
for p in 1 2 3 4; do
  line="t+$(( $(now_ms)-T0 ))ms"
  for i in 0 150 299; do x=$(page /q4/$RUN/$i); line="$line | $i: $(echo "$x" | cut -d' ' -f1) $(echo "$x" | rn)"; done
  echo "$line"; sleep 2
done
