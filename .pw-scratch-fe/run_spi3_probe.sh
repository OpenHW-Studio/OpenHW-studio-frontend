#!/bin/bash
# Item-8 browser probe: wait mem>=3000 (<=600s), then browser.lock flock.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 9
LOG=.pw-scratch-fe/probe_spi3_browser.log
: > "$LOG"
for i in $(seq 1 30); do
  avail=$(free -m | awk '/^Mem:/{print $7}')
  echo "memwait avail=${avail}MB $(date +%T)" >> "$LOG"
  [ "$avail" -ge 3000 ] && break
  sleep 20
done
avail=$(free -m | awk '/^Mem:/{print $7}')
if [ "$avail" -lt 3000 ]; then echo "GATE_FAIL avail=${avail}" >> "$LOG"; echo "PROBE_EXIT=3" >> "$LOG"; exit 3; fi
PW_BASE_URL=http://localhost:5219 node .pw-scratch-fe/probe_spi3_browser.mjs >> "$LOG" 2>&1
rc=$?
echo "PROBE_EXIT=$rc $(date +%T)" >> "$LOG"
exit $rc
