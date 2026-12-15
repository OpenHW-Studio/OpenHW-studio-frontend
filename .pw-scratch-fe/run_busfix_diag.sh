#!/bin/bash
# usage: run_busfix_diag.sh <TAG> <spec> <grep>   (TAG e.g. diag-f401)
set -u
cd "/home/danish1075/Documents/simulator/wt-stm32f4" || exit 99
TAG="$1"; SPEC="$2"; GREP="$3"
LOG=".pw-scratch-fe/${TAG}.log"
VLOG=".pw-scratch-fe/busfix-vite5271.log"
rm -f "$LOG" ".pw-scratch-fe/${TAG}.exit"
setsid nohup ./node_modules/.bin/vite --config .pw-scratch-fe/busfix-vite.config.mjs --port 5271 --host 127.0.0.1 --strictPort >"$VLOG" 2>&1 &
VPID=$!
echo "vite pid=$VPID tag=$TAG spec=$SPEC grep=$GREP" > ".pw-scratch-fe/${TAG}.exit"
cleanup() { kill "$VPID" 2>/dev/null; wait "$VPID" 2>/dev/null; }
trap cleanup EXIT
ok=0
for i in $(seq 1 60); do
  if curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:5271/ 2>/dev/null | grep -q 200; then ok=1; break; fi
  sleep 2
done
echo "vite_up=$ok after=${i}x2s" >> ".pw-scratch-fe/${TAG}.exit"
if [ "$ok" != 1 ]; then echo "VITE_DOWN" >> ".pw-scratch-fe/${TAG}.exit"; exit 3; fi
PW_BASE_URL="http://127.0.0.1:5271" ./node_modules/.bin/playwright test "$SPEC" -g "$GREP" --workers=1 --reporter=list >"$LOG" 2>&1
echo "pw_exit=$?" >> ".pw-scratch-fe/${TAG}.exit"
grep -a "DIAG5\|VAR .*bus\|passed\|failed" "$LOG" | head -20 >> ".pw-scratch-fe/${TAG}.exit" || true
cat ".pw-scratch-fe/${TAG}.exit"
