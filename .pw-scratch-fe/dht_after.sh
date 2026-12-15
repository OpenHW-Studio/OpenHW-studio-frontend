#!/bin/bash
# AFTER verification: F429 cyclesPerMicrosecond=72 in place; run all four
# timing subsets (F401/F411/V407/F429) on the v129 mirror.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 99
LOG=.pw-scratch-fe/dht-after-all4.log
VITELOG=.pw-scratch-fe/vite-dht-after.log
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "availMB=$avail start=$(date -Is)"
if [ "$avail" -lt 3000 ]; then echo "GATE FAIL avail<3000"; exit 75; fi
sha256sum src/worker/runners/stm32f4-runner.ts
grep -n "includes('429')) return" src/worker/runners/stm32f4-runner.ts
./node_modules/.bin/vite --config .pw-scratch-fe/vite-dht.config.mjs --port 5247 --host 127.0.0.1 --strictPort > "$VITELOG" 2>&1 &
VPID=$!
echo "vite pid=$VPID"
trap 'kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; echo "vite killed"; sha256sum src/worker/runners/stm32f4-runner.ts' EXIT
for i in $(seq 1 60); do
  curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null && { echo "vite ready iter=$i"; break; }
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null || { echo "VITE NOT READY"; tail -n 30 "$VITELOG"; exit 76; }
PW_BASE_URL=http://127.0.0.1:5247 node .pw-scratch-fe/warmup.mjs || echo "warmup rc=$? (continuing)"
sleep 5
PW_BASE_URL=http://127.0.0.1:5247 npx playwright test tests/e2e/stm32f4-variant.spec.js -g "timing subset" --workers=1 --reporter=list > "$LOG" 2>&1
rc=$?
echo "PLAYWRIGHT rc=$rc"
grep -a "VAR F\|VAR V\|passed\|failed" "$LOG" | tail -n 15
exit $rc
