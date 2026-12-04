#!/usr/bin/env bash
# Burst of single-tag revalidate requests; the LAST 20 target tags of warmed pages, to see if any were dropped under load.
set -u
DIR=$(cd "$(dirname "$0")" && pwd); . "$DIR/lib.sh"
RUN="q4v$(date +%s)"; rn() { grep -o '"renderedAt":[0-9]*' | cut -d: -f2; }
echo "run=$RUN warming pages 1180..1199"
for i in $(seq 1180 1199); do page /q4/$RUN/$i >/dev/null & done; wait
sleep 2
for i in $(seq 1180 1199); do echo "$i $(page /q4/$RUN/$i | rn)"; done > /tmp/q4v-base.txt
T0=$(now_ms)
seq 0 1199 | xargs -P 200 -I{} curl -sS -o /dev/null -w '%{http_code}\n' --max-time 60 --resolve "$H:443:$IP" "https://$H/api/revalidate?tag=q4-$RUN-{}&profile=expire0" | sort | uniq -c
echo "burst done in $(( $(now_ms)-T0 ))ms"
ok=0; bad=""
for i in $(seq 1180 1199); do a=$(page /q4/$RUN/$i | rn); b=$(grep "^$i " /tmp/q4v-base.txt | cut -d" " -f2); if [ "$a" != "$b" ]; then ok=$((ok+1)); else bad="$bad $i"; fi; done
echo "pages refreshed: $ok/20; not refreshed:${bad:- none}"
