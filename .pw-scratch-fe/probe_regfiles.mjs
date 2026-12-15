// FE-C round-9 node probe: FT5336 I2C regfile + MFRC522/NRF24 SPI regfiles
// through the ENGINE createEmulator (main repo read-only), with the exact
// device-config shapes the runner patch will register. Guest pokes SPI1
// DR + GPIO CS pins like real firmware; FT via emu.i2cRegfile (the API the
// runner mirror uses). Blinky firmware is just a harmless executing guest.
import { readFileSync } from 'fs';
import * as bindings from '/home/danish1075/Documents/stm32 F4/site/vendor/stm32_periph_wasm.js';
import { createEmulator } from '/home/danish1075/Documents/stm32 F4/site/emulator.js';

const base = '/home/danish1075/Documents/stm32 F4/site/vendor/';
const svdXml = readFileSync(base + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(base + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync('/home/danish1075/Documents/stm32 F4/firmware/blinky/blinky.bin'));

// FT5336 seed: 256 regs; 0xBE chip-id slot seeded 0x51 (runner patch seeds
// the same), TD_STATUS starts 0.
const ftInit = new Uint8Array(256);
ftInit[0xBE] = 0x51;
// MFRC522 seed: VersionReg 0x37 = 0x92 (v2), per engine FRAMING_MFRC.
const mfrcInit = new Uint8Array(128);
mfrcInit[0x37] = 0x92;
// NRF24 seed: CONFIG,EN_AA,EN_RXADDR,SETUP_AW,SETUP_RETR,RF_CH,RF_SETUP,STATUS
// (mirror of NRF24L01Logic ctor defaults; STATUS byte is computed live).
const nrfInit = new Uint8Array([0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E]);

const emu = await createEmulator({
  firmware, bindings, svdXml, wasmInit: wasmBytes,
  ext_devices: {
    regfile: [{ peripheral: 'I2C1', address: 0x38, size: 256, init: ftInit }],
    spiRegfiles: [
      { peripheral: 'SPI1', cs: 'PA4', size: 128, init: mfrcInit, status: 0, framing: 0 },
      { peripheral: 'SPI1', cs: 'PB13', size: 32, init: nrfInit, status: 0, framing: 'nrf24' },
    ],
  },
});

const fails = [];
const ck = (name, got, want) => {
  const ok = got === want;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: got=${got} want=${want}`);
  if (!ok) fails.push(name);
};
const hex = (v) => '0x' + (v >>> 0).toString(16).toUpperCase();

// ── FT5336 regfile roundtrip (runner mirror writes via this exact API) ──
const ft = emu.i2cRegfile('I2C1');
ck('FT seed 0xBE chip-id', ft.get(0xBE), 0x51);
ck('FT TD_STATUS idle', ft.get(0x02), 0);
ft.set(0x02, 1); ft.set(0x03, 0x01); ft.set(0x04, 44); ft.set(0x05, 0x01); ft.set(0x06, 144);
ck('FT TD_STATUS touch', ft.get(0x02), 1);
ck('FT touch1 XH', ft.get(0x03), 0x01);
ck('FT touch1 XL (300)', ft.get(0x04), 44);
ck('FT touch1 YH (400)', ft.get(0x05), 0x01);
ck('FT touch1 YL (400)', ft.get(0x06), 144);
ft.set(0x02, 0);
ck('FT TD_STATUS released', ft.get(0x02), 0);

// ── SPI1 pokes ──
const GPIOA = 0x40020000, GPIOB = 0x40020400;
const SPI1 = 0x40013000, DR = SPI1 + 0x0C, CR1 = SPI1 + 0x00;
const step = (n) => emu.step(n || 2000);
// PA4 + PB13 as outputs, idle HIGH (CS deasserted)
emu.write32(GPIOA + 0x00, (emu.read32(GPIOA + 0x00) & ~(0x3 << 8)) | (0x1 << 8));
emu.write32(GPIOB + 0x00, (emu.read32(GPIOB + 0x00) & ~(0x3 << 26)) | (0x1 << 26));
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) | (1 << 4));
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) | (1 << 13));
emu.write32(CR1, 0x44); // SPE | MSTR
step();

// MFRC522: CS(PA4) LOW; addr byte 0x80|0x37=0xB7 (read VersionReg)
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) & ~(1 << 4)); step(500);
emu.write32(DR, 0xB7); step(500);
const mfrcStatus = emu.read32(DR) & 0xFF;
emu.write32(DR, 0x00); step(500);
const mfrcVer = emu.read32(DR) & 0xFF;
console.log(`MFRC addr-phase=${hex(mfrcStatus)} VersionReg=${hex(mfrcVer)}`);
ck('MFRC VersionReg', mfrcVer, 0x92);
// MFRC write FIFOData(0x09)=0x5A then read back (0x80|0x09=0x89)
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) | (1 << 4)); step(500);
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) & ~(1 << 4)); step(500);
emu.write32(DR, 0x09); emu.write32(DR, 0x5A); step(500);
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) | (1 << 4)); step(500);
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) & ~(1 << 4)); step(500);
emu.write32(DR, 0x89); step(500); emu.write32(DR, 0x00); step(500);
ck('MFRC FIFOData wr/rd', emu.read32(DR) & 0xFF, 0x5A);
emu.write32(GPIOA + 0x14, emu.read32(GPIOA + 0x14) | (1 << 4)); step(500);

// NRF24: CSN(PB13) LOW; NOP -> STATUS 0x0E (RX FIFO empty)
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) & ~(1 << 13)); step(500);
emu.write32(DR, 0xFF); step(500);
const nrfStatus = emu.read32(DR) & 0xFF;
console.log(`NRF NOP STATUS=${hex(nrfStatus)}`);
ck('NRF STATUS empty', nrfStatus, 0x0E);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) | (1 << 13)); step(500);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) & ~(1 << 13)); step(500);
// R_REGISTER CONFIG(0x00): cmd byte then dummy
emu.write32(DR, 0x00); step(500);
const nrfCmdStatus = emu.read32(DR) & 0xFF;
emu.write32(DR, 0x00); step(500);
const nrfCfg = emu.read32(DR) & 0xFF;
console.log(`NRF R_CONFIG cmd-status=${hex(nrfCmdStatus)} data=${hex(nrfCfg)}`);
ck('NRF cmd STATUS', nrfCmdStatus, 0x0E);
ck('NRF CONFIG seed', nrfCfg, 0x08);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) | (1 << 13)); step(500);
// W_REGISTER CONFIG=0x0A, read back
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) & ~(1 << 13)); step(500);
emu.write32(DR, 0x20); emu.write32(DR, 0x0A); step(500);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) | (1 << 13)); step(500);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) & ~(1 << 13)); step(500);
emu.write32(DR, 0x00); step(500); emu.write32(DR, 0x00); step(500);
ck('NRF CONFIG wr/rd', emu.read32(DR) & 0xFF, 0x0A);
emu.write32(GPIOB + 0x14, emu.read32(GPIOB + 0x14) | (1 << 13));

console.log(fails.length ? `PROBE FAIL (${fails.length}): ${fails.join(', ')}` : 'PROBE PASS');
emu.close();
process.exit(fails.length ? 1 : 0);
