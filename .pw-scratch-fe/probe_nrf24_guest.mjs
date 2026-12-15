// Real-sketch guest replica: runner-identical wiring variants.
// Usage: node probe_nrf24_guest.mjs <variant>
//   notaps      regfile only
//   taps-noop   + spi tap spec onByte noop (trial E wiring)
//   taps-respond + tap onByte respond(0xFF) (JS-idle-answer poisoning model)
//   taps-suppress + tap onByte exchange-only (runner suppression behavior)
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';
const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync(new URL('./nrf_sketch/build/nrf_sketch.ino.bin', import.meta.url).pathname));
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const variant = process.argv[2] || 'notaps';
const ext = { spiRegfiles: [{ peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' }] };
const opts = { firmware, bindings, svdXml, wasmInit: wasmBytes, tb: true, tbMinRun: 600, enable_irqs: true, uart_addr: 0x40004400, ext_devices: ext };
let jsBytes = 0;
if (variant === 'taps-noop') opts.spi = [{ peripheral: 'SPI1', cs: 'PB13', onByte: () => {}, onTransfer: () => {} }];
if (variant === 'taps-respond') opts.spi = [{ peripheral: 'SPI1', cs: 'PB13', onByte: (ch, b, respond) => { jsBytes++; respond(0xFF); }, onTransfer: () => {} }];
if (variant === 'taps-suppress') opts.spi = [{ peripheral: 'SPI1', cs: 'PB13', onByte: () => { jsBytes++; }, onTransfer: () => {} }];
const mcu = await STM32F4.create(opts);
if (variant === 'inputdrive') { try { mcu.gpio.pin('B', 13).setInput(true); console.log('inputdrive: PB13 input_state=HIGH forced'); } catch (e) { console.log('setInput err', e); } }
let uart = '';
try { mcu.usart1.onData = (b) => { uart += String.fromCharCode(b & 0xff); }; } catch {}
try { mcu.usart2.onData = (b) => { uart += String.fromCharCode(b & 0xff); }; } catch {}
for (let i = 0; i < 400 && !uart.includes('NRF_DONE'); i++) mcu.execute(100000);
console.log(`VARIANT=${variant} jsBytes=${jsBytes}`);
console.log(uart.split('\n').filter((l) => l.includes('NRF_')).join(' | '));
const ok = ['NRF_STATUS:0E', 'NRF_CFG:08', 'NRF_CH:02', 'NRF_CFG2:0A', 'NRF_CH2:28', 'NRF_TXFULL:1', 'NRF_FLUSH:0E'].every((m) => uart.includes(m));
console.log(ok ? 'GUEST PASS' : 'GUEST FAIL');
mcu.close();
process.exit(ok ? 0 : 1);
