#!/bin/bash
# Usage: dht_diag.sh <TAG> — temp-enable DHT_LOG in the emulator-package
# DHT22 logic (trap-restored), run the diag spec forwarding [DHT22] logs.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 99
TAG=$1
LOGIC=../openhw-studio-emulator/src/components/DHT-22/logic.ts
LOG=.pw-scratch-fe/dht-diag-$TAG.log
VITELOG=.pw-scratch-fe/vite-dht-diag.log
BEFORE_SHA=$(sha256sum "$LOGIC" | cut -d' ' -f1)
restore_logic() {
  python3 - <<PY
import pathlib
p = pathlib.Path("$LOGIC")
s = p.read_text()
s = s.replace("const DHT_LOG = true;", "const DHT_LOG = false;")
p.write_text(s)
PY
}
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "availMB=$avail start=$(date -Is) tag=$TAG logicShaBefore=$BEFORE_SHA"
if [ "$avail" -lt 3000 ]; then echo "GATE FAIL avail<3000"; exit 75; fi
python3 - <<PY
import pathlib
p = pathlib.Path("$LOGIC")
s = p.read_text()
assert "const DHT_LOG = false;" in s, "DHT_LOG=false not found"
p.write_text(s.replace("const DHT_LOG = false;", "const DHT_LOG = true;"))
print("DHT_LOG enabled (temp)")
PY
./node_modules/.bin/vite --config .pw-scratch-fe/vite-dht.config.mjs --port 5247 --host 127.0.0.1 --strictPort > "$VITELOG" 2>&1 &
VPID=$!
echo "vite pid=$VPID"
trap 'restore_logic; kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; echo "vite killed"; AFTER_SHA=$(sha256sum "$LOGIC" | cut -d" " -f1); echo "logicShaAfter=$AFTER_SHA match=$([ "$AFTER_SHA" = "$BEFORE_SHA" ] && echo YES || echo NO)"' EXIT
for i in $(seq 1 60); do
  curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null && { echo "vite ready iter=$i"; break; }
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null || { echo "VITE NOT READY"; tail -n 30 "$VITELOG"; exit 76; }
PW_BASE_URL=http://127.0.0.1:5247 node .pw-scratch-fe/warmup.mjs || echo "warmup rc=$? (continuing)"
sleep 5
DHT_TAG=$TAG DHT_TB=$DHT_TB PW_BASE_URL=http://127.0.0.1:5247 npx playwright test tests/e2e/stm32f4-dhtdiag.spec.js --workers=1 --reporter=list > "$LOG" 2>&1
rc=$?
echo "PLAYWRIGHT rc=$rc"
grep -a "DIAG $TAG\|wakeUs\|passed\|failed" "$LOG" | head -n 30
exit $rc
