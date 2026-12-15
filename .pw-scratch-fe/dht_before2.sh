#!/bin/bash
# BEFORE reproduction v2: F429 cyclesPerMicrosecond 72 -> 180 (temp),
# warmup browser (dep-optimizer settle), F429 timing subset, restore 72.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 99
RUNNER=src/worker/runners/stm32f4-runner.ts
LOG=.pw-scratch-fe/dht-before-f429.log
VITELOG=.pw-scratch-fe/vite-dht-before.log
restore() {
  python3 - <<'PY'
import pathlib
p = pathlib.Path("src/worker/runners/stm32f4-runner.ts")
s = p.read_text()
s = s.replace("if (c.includes('429')) return 180;", "if (c.includes('429')) return 72;")
p.write_text(s)
PY
}
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "availMB=$avail start=$(date -Is)"
if [ "$avail" -lt 3000 ]; then echo "GATE FAIL avail<3000"; exit 75; fi
python3 - <<'PY'
import pathlib
p = pathlib.Path("src/worker/runners/stm32f4-runner.ts")
s = p.read_text()
assert "if (c.includes('429')) return 72;" in s, "72 line not found"
p.write_text(s.replace("if (c.includes('429')) return 72;", "if (c.includes('429')) return 180;"))
print("REVERTED 72->180 for BEFORE run")
PY
./node_modules/.bin/vite --config .pw-scratch-fe/vite-dht.config.mjs --port 5247 --host 127.0.0.1 --strictPort > "$VITELOG" 2>&1 &
VPID=$!
echo "vite pid=$VPID"
trap 'restore; kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; echo "vite killed, fix restored (429=$(grep -o "includes('\''429'\'') return [0-9]*" src/worker/runners/stm32f4-runner.ts | head -1))"' EXIT
for i in $(seq 1 60); do
  curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null && { echo "vite ready iter=$i"; break; }
  sleep 2
done
curl -sf -m 3 http://127.0.0.1:5247/ >/dev/null || { echo "VITE NOT READY"; tail -n 30 "$VITELOG"; exit 76; }
PW_BASE_URL=http://127.0.0.1:5247 node .pw-scratch-fe/warmup.mjs || echo "warmup rc=$? (continuing)"
sleep 5
PW_BASE_URL=http://127.0.0.1:5247 npx playwright test tests/e2e/stm32f4-variant.spec.js -g "F429 timing subset" --workers=1 --reporter=list > "$LOG" 2>&1
rc=$?
echo "PLAYWRIGHT rc=$rc"
grep -a "VAR F429\|passed\|failed" "$LOG" | tail -n 10
exit $rc
