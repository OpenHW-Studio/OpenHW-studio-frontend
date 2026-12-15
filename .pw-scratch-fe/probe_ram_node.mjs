// #7 RAM budgets: FE-mirror facade probe through the runner's exact create
// path (STM32F4._create({chip, bindings, svdXml, wasmInit})). For each chip:
//  - facade chip record ram_size must equal the datasheet budget
//  - write/read at RAM top-4 round-trips (inside)
//  - write at RAM top (first byte past budget) must NOT alias into RAM:
//    readback must not equal the written sentinel (dropped/fault/0), and
//    top-4 word must be untouched afterwards.
import { readFileSync } from 'node:fs';
const base = new URL('../src/engines/stm32f4-emu/', import.meta.url);
const bindings = await import(new URL('vendor/stm32_periph_wasm.js', base).href);
const { STM32F4 } = await import(new URL('stm32f4.js', base).href);
const wasmBytes = new Uint8Array(readFileSync(new URL('vendor/stm32_periph_wasm_bg.wasm', base)));
const EXPECT = {
  stm32f401: 0x18000, stm32f411: 0x20000, stm32f407: 0x30000, stm32f407ve: 0x30000, stm32f429: 0x40000,
};
const SVD = { stm32f401: 'stm32f401', stm32f411: 'stm32f411', stm32f407: 'stm32f407', stm32f407ve: 'stm32f407', stm32f429: 'stm32f429' };
let fail = 0;
for (const [chip, expRam] of Object.entries(EXPECT)) {
  const svdXml = readFileSync(new URL(`vendor/${SVD[chip]}.svd`, base), 'utf8');
  const mcu = await STM32F4._create({ chip, bindings, svdXml, wasmInit: wasmBytes });
  const recRam = mcu.chip?.ram_size;
  const top = 0x20000000 + expRam;
  const rd = (a) => { try { return Number(mcu.read32(a)); } catch (e) { return 'ERR:' + (e.message || e); } };
  const wr = (a, v) => { try { mcu.write32(a, v); return 'ok'; } catch (e) { return 'ERR:' + (e.message || e); } };
  // inside: last word of RAM
  const w1 = wr(top - 4, 0xDEADBEEF);
  const r1 = rd(top - 4);
  // outside: first word past RAM end
  const w2 = wr(top, 0x12345678);
  const r2 = rd(top);
  const r1b = rd(top - 4);
  const inOk = recRam === expRam && w1 === 'ok' && (r1 >>> 0) === 0xDEADBEEF && (r1b >>> 0) === 0xDEADBEEF;
  const outOk = !(typeof r2 === 'number' && (r2 >>> 0) === 0x12345678);
  console.log(`${chip}: recordRam=0x${(recRam || 0).toString(16)} expect=0x${expRam.toString(16)} top=0x${top.toString(16)}`
    + ` inside(w=${w1} r=0x${(r1 >>> 0).toString(16)}) outside(w=${w2} r=${typeof r2 === 'number' ? '0x' + (r2 >>> 0).toString(16) : r2})`
    + ` => ${inOk && outOk ? 'PASS' : 'FAIL'}`);
  if (!inOk || !outOk) fail++;
  try { mcu.close?.(); } catch { /* ignore */ }
}
console.log(fail ? `RAM PROBE FAIL (${fail})` : 'RAM PROBE PASS');
process.exit(fail ? 1 : 0);
