#!/bin/bash
# Item-8 NRF24 spi3-readback cell: browser.lock flock + >=3000MB gate inside.
cd /home/danish1075/Documents/simulator/wt-stm32f4 || exit 9
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "avail=${avail}MB locked=$(date +%T)"
if [ "$avail" -lt 3000 ]; then echo "GATE_FAIL avail=${avail}"; echo "CELL_EXIT=3" >> .pw-scratch-fe/cell-nrf24-item8.log; exit 3; fi
F4_COMP_ONLY=spi3-readback PW_BASE_URL=http://localhost:5219 \
  npx playwright test tests/e2e/stm32f4-components.spec.js -g "spi3-readback" --workers=1 --reporter=list \
  >> .pw-scratch-fe/cell-nrf24-item8.log 2>&1
rc=$?
echo "CELL_EXIT=$rc $(date +%T)" >> .pw-scratch-fe/cell-nrf24-item8.log
exit $rc
