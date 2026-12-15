#!/bin/bash
# Usage: dht_single.sh <TAG>   e.g. F429 — single timing-subset invocation.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 99
TAG=$1
LOG=.pw-scratch-fe/dht-single-$TAG.log
VITELOG=.pw-scratch-fe/vite-dht-single.log
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "availMB=$avail start=$(date -Is) tag=$TAG"
if [ "$avail" -lt 3000 ]; then echo "GATE FAIL avail<3000"; exit 75; fi
sha256sum src/worker/runners/stm32f4-runner.ts
grep -n "includes('429')) return 72" src/worker/runners/stm32f4-runner.ts
./node_modules/.bin/vite --config .pw-scratch-fe/vite-dht.config.mjs --port 5247 --host 127.0.0.1 --strictPort > "$VITELOG" 2>&1 &
VPID=$!
echo "vite pid=$VPID"
trap 'kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; echo "vite killed"' EXIT
for i in $(seq 1 60); do
  curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null && { echo "vite ready iter=$i"; break; }
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null || { echo "VITE NOT READY"; tail -n 30 "$VITELOG"; exit 76; }
PW_BASE_URL=http://127.0.0.1:5247 node .pw-scratch-fe/warmup.mjs || echo "warmup rc=$? (continuing)"
sleep 5
PW_BASE_URL=http://127.0.0.1:5247 npx playwright test tests/e2e/stm32f4-variant.spec.js -g "$TAG timing subset" --workers=1 --reporter=list > "$LOG" 2>&1
rc=$?
echo "PLAYWRIGHT rc=$rc"
grep -a "VAR $TAG\|passed\|failed" "$LOG" | tail -n 8
exit $rc
