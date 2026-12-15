// Item5: same guest-wire sketch through facade with tb on/off, f401+f407ve.
import { readFileSync } from 'fs';
import * as bindings from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/stm32f4.js';

const wasmBytes = new Uint8Array(readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/.pw-scratch-fe/guest-wire/build/guest-wire.ino.bin'));
const svdFor = (c) => readFileSync(`/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/${c === 'stm32f401' ? 'stm32f401' : 'stm32f407'}.svd`, 'utf8');

async function run(chip, tb, chunk) {
  const mcu = await STM32F4.create({
    chip, firmware, bindings, svdXml: svdFor(chip), wasmInit: wasmBytes,
    enable_irqs: true, tb, tbMinRun: 600,
    ext_devices: { regfile: [{ peripheral: 'I2C1', address: 0x68, size: 256, init: [] }] },
  });
  let uart = '';
  mcu.usart1.onData = (b) => {
    if (typeof b === 'number') uart += String.fromCharCode(b & 0xff);
    else if (b instanceof Uint8Array || Array.isArray(b)) uart += Buffer.from(b).toString('latin1');
    else uart += String(b);
  };
  for (let i = 0; i < 200 && !uart.includes('W7_DONE'); i++) mcu.execute(chunk);
  let regs = [];
  try { for (let o = 0; o < 8; o++) regs.push(mcu.regfileGet('I2C1', o).toString(16)); } catch (e) { regs = ['ERR']; }
  console.log(`chip=${chip} tb=${tb} chunk=${chunk} regs=${regs.join(' ')} uart=${JSON.stringify(uart.slice(0, 220))}`);
  try { mcu.close(); } catch {}
}
await run('stm32f407ve', false, 200000);
await run('stm32f407ve', true, 200000);
await run('stm32f401', true, 200000);
await run('stm32f401', false, 200000);
await run('stm32f401', true, 4096);
process.exit(0);
