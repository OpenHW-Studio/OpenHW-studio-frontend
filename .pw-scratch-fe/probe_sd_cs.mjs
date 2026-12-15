// SD-with-CS-pin timing probe: does CMD0 answer (with idle polling like
// SdFat/SdFat-style drivers do) when spi_sd is registered cs:'PC6'?
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';
const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/stm32 F4/firmware/blinky/blinky.bin'));

for (const cs of ['PC6', null]) {
  const mcu = await STM32F4.create({
    firmware, bindings, svdXml, wasmInit: wasmBytes, tb: true,
    ext_devices: { spi_sd: [{ peripheral: 'SPI1', blocks: 8192, cs }] },
  });
  const GPIOC = 0x40020800, SPI1 = 0x40013000, DR = SPI1 + 0x0C, CR1 = SPI1 + 0x00;
  mcu.write32(GPIOC + 0x00, (mcu.read32(GPIOC + 0x00) & ~(0x3 << 12)) | (0x1 << 12)); // PC6 out
  mcu.write32(GPIOC + 0x14, mcu.read32(GPIOC + 0x14) | (1 << 6)); // CS high
  mcu.write32(CR1, 0x44); mcu.execute(2000);
  const byte = (b) => { mcu.write32(DR, b); mcu.execute(300); return mcu.read32(DR) & 0xFF; };
  mcu.write32(GPIOC + 0x14, mcu.read32(GPIOC + 0x14) & ~(1 << 6)); mcu.execute(300);
  let rx = [0x40, 0, 0, 0, 0, 0x95].map(byte);
  for (let i = 0; i < 10; i++) rx.push(byte(0xFF));
  console.log(`cs=${cs} CMD0+poll rx=${rx.map((b) => b.toString(16).padStart(2, '0')).join(' ')} r1found=${rx.includes(0x01)}`);
  mcu.write32(GPIOC + 0x14, mcu.read32(GPIOC + 0x14) | (1 << 6));
  mcu.close();
}
