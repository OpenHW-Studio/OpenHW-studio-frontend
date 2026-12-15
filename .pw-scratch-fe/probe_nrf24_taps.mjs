// Bisect: runner-identical facade wiring (tap specs + suppression-style
// onByte telemetry-only + enable_irqs + tb) with host pokes, vs variants.
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';
const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/stm32 F4/firmware/blinky/blinky.bin'));
const rfInitMfrc = new Array(128).fill(0); rfInitMfrc[0x37] = 0x92;
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const ext = {
  spi_sd: [{ peripheral: 'SPI1', blocks: 8192, cs: 'PC6' }],
  spiRegfiles: [
    { peripheral: 'SPI1', cs: 'PA4', size: 128, init: rfInitMfrc, status: 0, framing: 0 },
    { peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' },
  ],
};
const tapSpec = (cs) => ({ peripheral: 'SPI1', cs, onByte: () => {}, onTransfer: () => {} });

async function trial(name, opts) {
  const mcu = await STM32F4.create({ firmware, bindings, svdXml, wasmInit: wasmBytes, tb: true, tbMinRun: 600, ext_devices: ext, ...opts });
  const GPIOA = 0x40020000, GPIOB = 0x40020400, GPIOC = 0x40020800;
  const SPI1 = 0x40013000, DR = SPI1 + 0x0C, CR1 = SPI1 + 0x00;
  const out = (b, p) => mcu.write32(b, (mcu.read32(b) & ~(0x3 << (p * 2))) | (0x1 << (p * 2)));
  const set = (b, p, hi) => mcu.write32(b + 0x14, hi ? (mcu.read32(b + 0x14) | (1 << p)) : (mcu.read32(b + 0x14) & ~(1 << p)));
  out(GPIOA, 8); out(GPIOB, 26); out(GPIOC, 12);
  set(GPIOA, 4, true); set(GPIOB, 13, true); set(GPIOC, 6, true);
  mcu.write32(CR1, 0x44); mcu.execute(2000);
  const xfer = (port, pin, bytes) => {
    set(port, pin, false); mcu.execute(300);
    const rx = [];
    for (const b of bytes) { mcu.write32(DR, b); mcu.execute(300); rx.push(mcu.read32(DR) & 0xFF); }
    set(port, pin, true); mcu.execute(300);
    return rx;
  };
  const nrf = xfer(GPIOB, 13, [0xFF])[0];
  const mf = xfer(GPIOA, 4, [0xB7, 0x00]);
  console.log(`${name}: NRF_STATUS=0x${nrf.toString(16)} MFRC_VER=0x${mf[1].toString(16)}`);
  mcu.close();
  return nrf === 0x0E && mf[1] === 0x92;
}

let ok = true;
ok = await trial('F irqs+no-taps     ', { enable_irqs: true }) && ok;
ok = await trial('E irqs+taps        ', { enable_irqs: true, spi: [tapSpec('PB13'), tapSpec('PB15'), tapSpec('PC6'), tapSpec('PC7')] }) && ok;
ok = await trial('E2 noirsq+taps     ', { spi: [tapSpec('PB13'), tapSpec('PB15'), tapSpec('PC6'), tapSpec('PC7')] }) && ok;
console.log(ok ? 'BISECT PASS (all answered)' : 'BISECT FAIL (see above)');
process.exit(ok ? 0 : 1);
