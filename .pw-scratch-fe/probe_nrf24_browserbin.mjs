// Browser-compiled artifact (dumped from app IDB cache) under node replica.
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';
const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const dump = readFileSync(new URL('./browser-nrf.hex', import.meta.url).pathname, 'utf8').trim();
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const opts = {
  chip: 'stm32f407', bindings, svdXml, wasmInit: wasmBytes, tb: true, tbMinRun: 600,
  enable_irqs: true, uart_addr: 0x40004400,
  ext_devices: { spiRegfiles: [{ peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' }] },
};
let mcu;
if (dump.startsWith(':')) mcu = await STM32F4.fromHex(dump, opts);
else mcu = await STM32F4.fromBin(new Uint8Array(Buffer.from(dump, 'base64')), opts);
let uart = '';
try { mcu.usart1.onData = (b) => { uart += String.fromCharCode(b & 0xff); }; } catch {}
try { mcu.usart2.onData = (b) => { uart += String.fromCharCode(b & 0xff); }; } catch {}
for (let i = 0; i < 400 && !uart.includes('NRF_DONE'); i++) mcu.execute(100000);
console.log(uart.split('\n').filter((l) => l.includes('NRF_')).join(' | '));
const ok = ['NRF_STATUS:0E', 'NRF_CFG:08', 'NRF_CH:02', 'NRF_CFG2:0A', 'NRF_CH2:28', 'NRF_TXFULL:1', 'NRF_FLUSH:0E'].every((m) => uart.includes(m));
console.log(ok ? 'BROWSERBIN PASS' : 'BROWSERBIN FAIL');
mcu.close();
process.exit(ok ? 0 : 1);
