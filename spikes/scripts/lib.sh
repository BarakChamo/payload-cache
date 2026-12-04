# Shared helpers. The local network DNS-poisons *.vercel.app, so pin to Vercel's anycast IP.
H=${H:-pc-spike-main.vercel.app}
IP=76.76.21.21
vc() { curl -sS --max-time 60 --resolve "$H:443:$IP" "https://$H$1"; }
# page: print x-vercel-cache, age, and compact data (renderedAt + inner nonce)
page() {
  local out; out=$(curl -sS --max-time 60 --resolve "$H:443:$IP" -D - "https://$H$1")
  local xc age data
  xc=$(printf '%s' "$out" | grep -i '^x-vercel-cache:' | awk '{print $2}' | tr -d '\r')
  age=$(printf '%s' "$out" | grep -i '^age:' | awk '{print $2}' | tr -d '\r')
  data=$(printf '%s' "$out" | grep -o '<pre id="data">[^<]*' | sed 's/&quot;/"/g;s/<pre id="data">//' | head -c 400)
  echo "xvc=$xc age=$age $data"
}
now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
nonce_of() { grep -o '"nonce":"[a-z0-9]*"' | head -1 | cut -d'"' -f4; }
