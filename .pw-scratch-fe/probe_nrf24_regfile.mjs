// NRF24 regfile adoption probe (FE lane, item 8) — through the FE ENGINE
// MIRROR (src/engines/stm32f4-emu), replicating the exact device-config
// shapes stm32f4-runner.ts registers (spiRegfiles + spi_sd) plus guest
// SPI1 DR pokes. Variants:
//   A: spi_sd cs:null (runner today) + MFRC/NRF regfiles -> shadow test
//   B: spi_sd cs:'PC6' (discovered SD CS) + same regfiles -> fix candidate
//   C: RX payload (pushRxPayload -> STATUS/R_RX_PAYLOAD/pop), traces the
//      first-regfile discriminator behaviour with MFRC registered first
//   D: W_TX_PAYLOAD commits -> TX_FULL in STATUS (guest-observable)
// Exit 0 = all checks pass.
import { readFileSync } from 'fs';
import * as bindings from '../src/engines/stm32f4-emu/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '../src/engines/stm32f4-emu/stm32f4.js';

const MIRROR = new URL('../src/engines/stm32f4-emu/vendor/', import.meta.url).pathname;
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/stm32 F4/firmware/blinky/blinky.bin'));

// Exact runner shapes (stm32f4-runner.ts buildBusSpecs):
const rfInitMfrc = new Array(128).fill(0); rfInitMfrc[0x37] = 0x92;
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const mfrcCfg = { peripheral: 'SPI1', cs: 'PA4', size: 128, init: rfInitMfrc, status: 0, framing: 0 };
const nrfCfg = { peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' };

let fails = 0;
const ck = (name, got, want) => {
  const ok = got === want;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: got=${got} want=${want}`);
  if (!ok) fails++;
};

// Guest poke rig (probe_regfiles pattern): GPIOA/B/C outputs + CS idle HIGH,
// SPI1 SPE|MSTR, byte xfer = CS low, DR write, step, read DR.
async function boot(extra) {
  const mcu = await STM32F4.create({
    firmware, bindings, svdXml, wasmInit: wasmBytes, tb: true, tbMinRun: 600,
    ext_devices: extra,
  });
  const GPIOA = 0x40020000, GPIOB = 0x40020400, GPIOC = 0x40020800;
  const SPI1 = 0x40013000, DR = SPI1 + 0x0C, CR1 = SPI1 + 0x00;
  const out = (base, pin) => mcu.write32(base + 0x00,
    (mcu.read32(base + 0x00) & ~(0x3 << (pin * 2))) | (0x1 << (pin * 2)));
  const set = (base, pin, hi) => mcu.write32(base + 0x14,
    hi ? (mcu.read32(base + 0x14) | (1 << pin)) : (mcu.read32(base + 0x14) & ~(1 << pin)));
  out(GPIOA, 4); out(GPIOB, 13); out(GPIOC, 6);
  set(GPIOA, 4, true); set(GPIOB, 13, true); set(GPIOC, 6, true);
  mcu.write32(CR1, 0x44); mcu.execute(2000);
  // xfer(csPort, csPin, bytes) -> MISO bytes (first byte = cmd/status phase)
  const xfer = (base, pin, bytes) => {
    set(base, pin, false); mcu.execute(300);
    const rx = [];
    for (const b of bytes) { mcu.write32(DR, b); mcu.execute(300); rx.push(mcu.read32(DR) & 0xFF); }
    set(base, pin, true); mcu.execute(300);
    return rx;
  };
  return { mcu, xfer, A: [GPIOA, 4], B: [GPIOB, 13], C: [GPIOC, 6] };
}

// ── A: SD cs:null shadows regfiles (documented engine sel_state behaviour;
// the runner only registers cs:null SD when NO regfile peer is present) ──
{
  const { mcu, xfer, A, B } = await boot({
    spi_sd: [{ peripheral: 'SPI1', blocks: 8192, cs: null }],
    spiRegfiles: [mfrcCfg, nrfCfg],
  });
  const st = xfer(B[0], B[1], [0xFF])[0];
  ck('A NRF NOP STATUS shadowed by sd cs:null (documented)', st, 0xFF);
  const ver = xfer(A[0], A[1], [0xB7, 0x00]);
  ck('A MFRC VersionReg shadowed (documented)', ver[1], 0xFF);
  mcu.close();
}

// ── B: SD cs:'PC6' (discovered) — regfiles reachable ──
{
  const { mcu, xfer, A, B, C } = await boot({
    spi_sd: [{ peripheral: 'SPI1', blocks: 8192, cs: 'PC6' }],
    spiRegfiles: [mfrcCfg, nrfCfg],
  });
  ck('B NRF NOP STATUS', xfer(B[0], B[1], [0xFF])[0], 0x0E);
  ck('B NRF CONFIG seed', xfer(B[0], B[1], [0x00, 0x00])[1], 0x08);
  // register write/readback: W CONFIG=0x0A then R
  xfer(B[0], B[1], [0x20, 0x0A]);
  ck('B NRF CONFIG wr/rd', xfer(B[0], B[1], [0x00, 0x00])[1], 0x0A);
  ck('B MFRC VersionReg', xfer(A[0], A[1], [0xB7, 0x00])[1], 0x92);
  // SD still answers with its CS pin: CMD0 via PC6, R1 0x01 after idle
  // polling (SdFat-style; byte 6 alone reads 0xFF — earlier check's bug).
  const sdRx = xfer(C[0], C[1], [0x40, 0, 0, 0, 0, 0x95, 0xFF, 0xFF, 0xFF, 0xFF]);
  ck('B SD CMD0 R1 present in poll window', sdRx.includes(0x01) ? 1 : 0, 1);

  // ── C: RX payload via facade pushRxPayload (MFRC registered FIRST) ──
  // Engine push matches the first SPI1 regfile (MFRC) -> payload lost here.
  // Documented engine gap: spi_regfile_push_payload has no CS/device
  // discriminator (lib.rs matches first regfile on the peripheral).
  mcu.spi.pushRxPayload('SPI1', 0, [0x50, 0x49, 0x4E, 0x47]); // "PING"
  const stC = xfer(B[0], B[1], [0xFF])[0];
  console.log(`C NRF STATUS after push (mfrc-first)=0x${stC.toString(16)} (0x40=RX_DR landed on NRF)`);
  ck('C push lands on first regfile only (documented gap)', stC, 0x0E);

  // ── D: TX payload commits -> TX_FULL after 3 ──
  for (let i = 0; i < 3; i++) xfer(B[0], B[1], [0xA0, 0x41 + i]);
  ck('D NRF STATUS TX_FULL after 3 commits', xfer(B[0], B[1], [0xFF])[0] & 0x01, 0x01);
  mcu.close();
}

// ── C2: RX payload with NRF as the ONLY/first regfile ──
{
  const { mcu, xfer, B } = await boot({ spiRegfiles: [nrfCfg] });
  mcu.spi.pushRxPayload('SPI1', 0, [0x50, 0x49, 0x4E, 0x47]);
  ck('C2 NRF STATUS RX_DR pipe0', xfer(B[0], B[1], [0xFF])[0], 0x40);
  ck('C2 R_RX_PL_WID', xfer(B[0], B[1], [0x60, 0x00])[1], 4);
  const pl = xfer(B[0], B[1], [0x61, 0, 0, 0, 0]);
  ck('C2 payload bytes', pl.slice(1).map((b) => String.fromCharCode(b)).join(''), 'PING');
  ck('C2 STATUS after pop', xfer(B[0], B[1], [0xFF])[0], 0x0E);
  mcu.close();
}

console.log(fails ? `PROBE FAIL (${fails})` : 'PROBE PASS');
process.exit(fails ? 1 : 0);
