// FE re-verify lane probes (Node facade, FE mirror bytes — engine read-only):
//  A) RAM budgets: per-chip top-of-RAM write/read + beyond-top behavior.
//  B) Multi-I2C: two buses (I2C1 RTC 0x68 + I2C2 EEPROM regfile 0x50) in one guest.
import { readFileSync } from 'fs';
import * as bindings from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4, chipInfo } from '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/stm32f4.js';

const V = '/home/danish1075/Documents/simulator/wt-stm32f4/src/engines/stm32f4-emu/vendor/';
const wasmBytes = new Uint8Array(readFileSync(V + 'stm32_periph_wasm_bg.wasm'));
const svdFor = (c) => readFileSync(V + chipInfo(c).svd, 'utf8');

// ---- A: RAM tops ----
const CHIPS = ['stm32f401','stm32f411','stm32f407','stm32f407ve','stm32f429'];
function synthImage(top) {
  const img = new Uint8Array(0x400);
  const dv = new DataView(img.buffer);
  dv.setUint32(0, top, true);            // SP
  dv.setUint32(4, 0x08000021, true);     // reset handler (thumb, offset 0x20)
  img.set([0xFE,0xE7], 0x20);            // b .  (spin)
  return img;
}
for (const c of CHIPS) {
  const info = chipInfo(c);
  const top = 0x20000000 + info.ram_size;
  const mcu = await STM32F4.create({ chip: c, firmware: synthImage(top), bindings, svdXml: svdFor(c), wasmInit: wasmBytes });
  mcu.execute(500);
  const sp = mcu.getSp ? mcu.getSp() : (mcu.getRegisters ? mcu.getRegisters().sp : '?');
  let inTop='?', beyondR='?', beyondW='?';
  try { mcu.write32(top-4, 0xDEADBEEF); inTop = '0x'+(mcu.read32(top-4)>>>0).toString(16); } catch(e){ inTop='ERR '+e; }
  try { beyondR = '0x'+(mcu.read32(top)>>>0).toString(16); mcu.write32(top, 0x12345678); beyondW='0x'+(mcu.read32(top)>>>0).toString(16); } catch(e){ beyondR='ERR '+String(e).slice(0,60); }
  let fault='none'; try { const f = mcu.faultInfo ? mcu.faultInfo() : (mcu.takeFault ? mcu.takeFault() : null); if (f) fault = JSON.stringify(f).slice(0,120); } catch {}
  console.log(`RAM ${c} size=0x${info.ram_size.toString(16)} (${info.ram_size/1024}K) top=0x${top.toString(16)} sp=${sp} topWord=${inTop} beyond(r/w)=${beyondR}/${beyondW} fault=${fault}`);
  try { mcu.close(); } catch {}
}

// ---- B: multi-I2C two buses ----
{
  const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/simulator/wt-stm32f4/.pw-scratch-fe/verify135-multi-sketch/build/verify135-multi-sketch.ino.bin'));
  const mcu = await STM32F4.create({
    chip: 'stm32f407', firmware, bindings, svdXml: svdFor('stm32f407'), wasmInit: wasmBytes,
    enable_irqs: true,
    ext_devices: { regfile: [
      { peripheral: 'I2C1', address: 0x68, size: 256, init: [] },
      { peripheral: 'I2C2', address: 0x50, size: 256, init: [] },
    ]},
  });
  let uart = '';
  mcu.usart1.onData = (b) => { uart += (b instanceof Uint8Array || Array.isArray(b)) ? Buffer.from(b).toString('latin1') : String.fromCharCode(b & 0xff); };
  for (let i=0;i<80 && !uart.includes('MULTI_DONE');i++) mcu.execute(200000);
  console.log('MULTI UART:', JSON.stringify(uart.slice(0,500)));
  try { console.log('MULTI regfile I2C2[0x10..11]=', mcu.regfileGet('I2C2',0x10).toString(16), mcu.regfileGet('I2C2',0x11).toString(16),
                             ' I2C1[0..2]=', [0,1,2].map(o=>mcu.regfileGet('I2C1',o).toString(16)).join(',')); } catch(e){ console.log('regfileGet err', String(e)); }
  const ok = uart.includes('BUS1_RTC_E:0') && uart.includes('RTC:12:34:56') && uart.includes('BUS2_EEP_E:0') && uart.includes('B0:AB') && uart.includes('B1:CD');
  console.log(ok ? 'MULTI PROBE PASS' : 'MULTI PROBE FAIL');
  try { mcu.close(); } catch {}
}
process.exit(0);
