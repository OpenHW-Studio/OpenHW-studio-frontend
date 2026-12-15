// B7 probe: WT facade _create with ONLY ext_devices.regfile sink at 0x68
// (exact runner sink shape) + engine rtc_test guest (write BCD time, then
// pointer-write + 7-byte streaming read over I2C1). Discriminates
// engine/facade regfile path vs browser-runner path.
import { readFileSync } from 'fs';
import * as bindings from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/stm32f4.js';

const svdXml = readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/.pw-scratch-fe/guest-rpt/guest_rpt.bin'));

const mcu = await STM32F4.create({
  chip: 'stm32f407ve', firmware, bindings, svdXml, wasmInit: wasmBytes,
  enable_irqs: true,
  ext_devices: {
    regfile: [{ peripheral: 'I2C1', address: 0x68, size: 256, init: [] }],
  },
});

let uart = '';
mcu.usart1.onData = (b) => {
  if (typeof b === 'number') uart += String.fromCharCode(b & 0xff);
  else if (b instanceof Uint8Array || Array.isArray(b)) uart += Buffer.from(b).toString('latin1');
  else uart += String(b);
};
for (let i = 0; i < 40; i++) {
  mcu.execute(200000);
  if (uart.includes('RTC test done') || uart.includes('RTC verify FAIL')) break;
}
console.log('UART:', JSON.stringify(uart.slice(0, 600)));
try {
  const regs = [];
  for (let o = 0; o < 8; o++) regs.push(mcu.regfileGet('I2C1', o).toString(16));
  console.log('REGS0-7:', regs.join(' '));
} catch (e) { console.log('regfileGet err', String(e)); }
console.log(uart.includes('RTC verify OK') ? 'PROBE PASS' : 'PROBE FAIL');
try { mcu.close(); } catch {}
process.exit(0);
