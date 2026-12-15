#!/bin/bash
set -eu
MAIN="/home/danish1075/Documents/stm32 F4"
FE="/home/danish1075/Documents/simulator/wt-stm32f4"
avail=$(free -m | awk '/^Mem:/{print $7}')
echo "available=${avail}MB"
if [ "$avail" -lt 500 ]; then echo "LOW MEM - abort"; exit 1; fi  # copies-only needs ~10MB; cargo gate is 3000, no cargo here
for d in "$FE/src/engines/stm32f4-emu/vendor" "$FE/public/vendor/board-engines/stm32f4-emu/site/vendor"; do
  cp "$MAIN/site/vendor/stm32_periph_wasm.js" "$MAIN/site/vendor/stm32_periph_wasm_bg.wasm" "$MAIN/site/vendor/stm32_periph_wasm_bg.wasm.d.ts" "$MAIN/site/vendor/stm32_periph_wasm.d.ts" "$MAIN/site/vendor/package.json" "$d/"
done
cp "$MAIN/site/vendor/stm32_periph_wasm_bg.wasm" "$FE/public/wasm/stm32_periph_wasm_bg.wasm"
cp "$MAIN/site/emulator.js" "$MAIN/site/stm32f4.js" "$FE/src/engines/stm32f4-emu/"
cp "$MAIN/site/emulator.js" "$MAIN/site/stm32f4.js" "$FE/public/vendor/board-engines/stm32f4-emu/site/"
echo "--- SHA MATCH CHECK ---"
for f in stm32_periph_wasm_bg.wasm stm32_periph_wasm.js emulator.js stm32f4.js; do
  case $f in
    emulator.js) src="$MAIN/site/emulator.js";;
    stm32f4.js) src="$MAIN/site/stm32f4.js";;
    *) src="$MAIN/site/vendor/$f";;
  esac
  echo "MAIN $f $(sha256sum "$src" | cut -d' ' -f1)"
  for dst in "$FE/src/engines/stm32f4-emu/vendor/$f" "$FE/public/vendor/board-engines/stm32f4-emu/site/vendor/$f" "$FE/public/wasm/$f" "$FE/src/engines/stm32f4-emu/$f" "$FE/public/vendor/board-engines/stm32f4-emu/site/$f"; do
    if [ -f "$dst" ]; then echo "FE   $dst $(sha256sum "$dst" | cut -d' ' -f1)"; fi
  done
done
