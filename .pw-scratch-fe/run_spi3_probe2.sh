#!/bin/bash
# Item-8 browser probe v2: own vite (fresh port, normal watch) + probe,
# mem gate >=3000MB before flock, browser.lock around the whole run.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 9
LOG=.pw-scratch-fe/probe_spi3_browser2.log
: > "$LOG"
for i in $(seq 1 30); do
  avail=$(free -m | awk '/^Mem:/{print $7}')
  echo "memwait avail=${avail}MB $(date +%T)" >> "$LOG"
  [ "$avail" -ge 3000 ] && break
  sleep 20
done
avail=$(free -m | awk '/^Mem:/{print $7}')
if [ "$avail" -lt 3000 ]; then echo "GATE_FAIL avail=${avail}" >> "$LOG"; echo "PROBE_EXIT=3" >> "$LOG"; exit 3; fi
flock -w 1200 "/home/danish1075/Documents/stm32 F4/.pw-scratch/browser.lock" bash -c '
  setsid nohup npx vite --port 5291 --strictPort --host 127.0.0.1 > .pw-scratch-fe/vite-5291.log 2>&1 < /dev/null &
  echo $! > .pw-scratch-fe/vite-5291.pid
  for i in $(seq 1 60); do curl -s -o /dev/null http://localhost:5291/ && break; sleep 2; done
  curl -s http://localhost:5291/src/worker/runners/stm32f4-runner.ts | grep -c NRFDBG > .pw-scratch-fe/vite-5291.dbgcount
  PW_BASE_URL=http://localhost:5291 node .pw-scratch-fe/probe_spi3_browser.mjs >> .pw-scratch-fe/probe_spi3_browser2.log 2>&1
  rc=$?
  kill "$(cat .pw-scratch-fe/vite-5291.pid)" 2>/dev/null
  echo "PROBE_EXIT=$rc $(date +%T)" >> .pw-scratch-fe/probe_spi3_browser2.log
  exit $rc
'
rc=$?
echo "OUTER_EXIT=$rc $(date +%T)" >> "$LOG"
exit $rc
