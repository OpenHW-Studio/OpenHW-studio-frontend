// B engine-innocence probe: FE-mirror v141, F429 Keil SVD map.
// Register SPI1 tap (cs PA4), poke GPIOA PA4 output-low (CS asserted),
// enable SPI1 (SPE|MSTR), write DR — model must queue a tap byte event.
import { readFileSync } from 'node:fs';
const base = new URL('../src/engines/stm32f4-emu/', import.meta.url);
const bindings = await import(new URL('vendor/stm32_periph_wasm.js', base).href);
const { createEmulator } = await import(new URL('emulator.js', base).href);
for (const chip of ['stm32f429', 'stm32f411']) {
  const svd = chip === 'stm32f429' ? 'stm32f429' : 'stm32f411';
  const svdXml = readFileSync(new URL(`vendor/${svd}.svd`, base), 'utf8');
  const wasmBytes = new Uint8Array(readFileSync(new URL('vendor/stm32_periph_wasm_bg.wasm', base)));
  const spiEvents = [];
  const firmware = new Uint8Array(readFileSync(new URL('../public/firmware/f4/usb_cdc_test.bin', import.meta.url)));
  const emu = await createEmulator({
    firmware, bindings, svdXml, wasmInit: wasmBytes,
    flash_size: chip === 'stm32f429' ? 0x200000 : 0x80000,
    ram_size: chip === 'stm32f429' ? 0x40000 : 0x20000,
    ext_devices: { spiDevices: [{ peripheral: 'SPI1', cs: 'PA4', handler: (ev) => spiEvents.push(...ev) }] },
  });
  const w32 = (a, v) => emu.write32(a, v >>> 0);
  const r32 = (a) => emu.read32(a) >>> 0;
  // GPIOA: PA4 output (MODER bits 9:8 = 01), ODR PA4 = 0 (CS asserted), PA5/6/7 AF1 (SPI1) MODER=10
  w32(0x40020000, (r32(0x40020000) & ~0x0000FF00) | 0x0000AA00 | (1 << 8)); // PA4 out(01<<8), PA5-7 AF(10)
  w32(0x40020014, r32(0x40020014) & ~(1 << 4)); // ODR PA4=0
  // RCC APB2ENR SPI1EN bit12
  w32(0x40023844, r32(0x40023844) | (1 << 12));
  // SPI1 CR1: SPE|MSTR|SSI? = 0x44; CR2=0
  w32(0x40013000, 0x0044);
  w32(0x40013004, 0);
  const sr0 = r32(0x40013008);
  w32(0x4001300c, 0x0c); // DR write
  emu.step(2000); // let driver drain taps
  const sr1 = r32(0x40013008);
  let tap = [];
  try { tap = Array.from(bindings.spi_take_events?.('SPI1') || []); } catch (e) { tap = ['ERR ' + e.message]; }
  console.log(`${chip}: SRpre=0x${sr0.toString(16)} SRpost=0x${sr1.toString(16)} handlerEvents=${JSON.stringify(spiEvents)} rawTap=${JSON.stringify(tap)}`);
  emu.close();
}
console.log('done');
