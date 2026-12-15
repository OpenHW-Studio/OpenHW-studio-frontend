// Mirror of the planned e2e sketch ops against the FE engine regfile (NRF-only board).
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';
const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/stm32 F4/firmware/blinky/blinky.bin'));
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const mcu = await STM32F4.create({ firmware, bindings, svdXml, wasmInit: wasmBytes, tb: true, tbMinRun: 600,
  ext_devices: { spiRegfiles: [{ peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' }] } });
const GPIOB = 0x40020400, SPI1 = 0x40013000, DR = SPI1 + 0x0C;
const out = (b, p) => mcu.write32(b, (mcu.read32(b) & ~(0x3 << (p * 2))) | (0x1 << (p * 2)));
const set = (p, hi) => mcu.write32(GPIOB + 0x14, hi ? (mcu.read32(GPIOB + 0x14) | (1 << p)) : (mcu.read32(GPIOB + 0x14) & ~(1 << p)));
out(GPIOB, 13); out(GPIOB, 14); set(13, true); set(14, false);
mcu.write32(SPI1, 0x44); mcu.execute(2000);
const xfer = (bytes) => { set(13, false); mcu.execute(300); const rx = []; for (const b of bytes) { mcu.write32(DR, b); mcu.execute(300); rx.push(mcu.read32(DR) & 0xFF); } set(13, true); mcu.execute(300); return rx; };
console.log('STATUS(NOP)=0x' + xfer([0xFF])[0].toString(16));
console.log('CONFIG=0x' + xfer([0x00, 0x00])[1].toString(16));
console.log('RF_CH=0x' + xfer([0x05, 0x00])[1].toString(16));
xfer([0x20, 0x0A]); console.log('CONFIG wr0A rd=0x' + xfer([0x00, 0x00])[1].toString(16));
xfer([0x25, 0x28]); console.log('RF_CH wr28 rd=0x' + xfer([0x05, 0x00])[1].toString(16));
for (let i = 0; i < 3; i++) xfer([0xA0, 0x41 + i]);
console.log('STATUS txfull=0x' + (xfer([0xFF])[0] & 1).toString(16));
xfer([0xE1]);
console.log('STATUS after FLUSH_TX=0x' + xfer([0xFF])[0].toString(16));
mcu.close();
