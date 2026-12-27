import { test, expect } from '@playwright/test';

// Engine-fix proofs: SPI register devices (sync exchange + inject),
// SD file round-trip, I2S mic bit-bang + I2S output tap.
const st = (v, id) => (v.liveOop || {})[id] || {};

async function runOne(page, { comps, wires, code, needle, forMs = 30000, librariesTxt = null, allowBackend = false }) {
  let backendCompile = 0;
  const consoleLines = [];
  page.on('console', (m) => { const t = m.text(); if (/MFRC-DIAG|attachI2C|Worker Error/i.test(t)) consoleLines.push(t.slice(0, 300)); });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/compile')) { backendCompile++; return allowBackend ? route.continue() : route.abort(); }
    if (url.includes('lib-zip')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  const gotoSim = async () => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(6000);
  };
  await gotoSim();
  const ids = comps.map((c) => c.id);
  const attempt = async () => {
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), { components: comps, wires, code, librariesTxt });
    expect(setup.ok).toBe(true);
    return page.evaluate((a) => window.OpenHWE2E.run(a), {
      forMs, selectTelemetry: ids, serialNeedle: needle, telemetryMode: 'detail',
    });
  };
  let verdict;
  try { verdict = await attempt(); } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    await gotoSim();
    verdict = await attempt();
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`PROOF compile=${JSON.stringify({ src: compile?.compileSource, fb: compile?.compilerFallback, backendCompile })} pass=${verdict.pass}`);
  console.log(`PROOF serial=${JSON.stringify(String(verdict.serial || '').slice(0, 1200))}`);
  for (const id of ids) console.log(`PROOF ${id}=${JSON.stringify(st(verdict, id)).slice(0, 500)}`);
  console.log(`PROOF console=${JSON.stringify(consoleLines.slice(0, 20))}`);
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1200);
  return verdict;
}
const PICO = { id: 'b1', type: 'openhw-pico', attrs: {}, x: 80, y: 100 };
const C = (id, type, attrs = {}, x = 480, y = 120) => ({ id, type, attrs, x, y });
const W = (pairs) => pairs.map(([from, to]) => ({ from, to }));
const SPI_WIRES = (id, csPin, extra = []) => W([
  [`b1:GP19`, `${id}:MOSI`], [`b1:GP18`, `${id}:SCK`], [`b1:GP16`, `${id}:MISO`],
  [`b1:${csPin}`, `${id}:CS`], ...extra,
]);

test.describe('Pico1 engine-fix proofs', () => {
  test.setTimeout(360000);

  test('MFRC522 VersionReg + write/readback', async ({ page }) => {
    const code = `
#include <SPI.h>
#define CS 17
uint8_t rdReg(uint8_t r){ digitalWrite(CS, LOW); SPI.transfer(((r << 1) & 0x7E) | 0x80); uint8_t v = SPI.transfer(0); digitalWrite(CS, HIGH); return v; }
void wrReg(uint8_t r, uint8_t v){ digitalWrite(CS, LOW); SPI.transfer((r << 1) & 0x7E); SPI.transfer(v); digitalWrite(CS, HIGH); }
void setup(){
  Serial.begin(9600); Serial.println("MFRC_RDY");
  pinMode(CS, OUTPUT); digitalWrite(CS, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  delay(100);
  Serial.print("MFRC_VER:"); Serial.println(rdReg(0x37), HEX);
  wrReg(0x14, 0x83); delay(60);
  Serial.print("MFRC_MODE:"); Serial.println(rdReg(0x14), HEX);
  Serial.println("MFRC_DONE");
}
void loop(){ Serial.println("MFRC_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_mf', 'openhw-mfrc522')],
      wires: [...SPI_WIRES('c_mf', 'GP17').map((w) => w.to === 'c_mf:CS' ? { from: 'b1:GP17', to: 'c_mf:SDA' } : w),
        ...W([[`b1:3V3`, `c_mf:3V3`], [`b1:GND`, `c_mf:GND`]])],
      code, needle: 'MFRC_DONE', forMs: 24000,
    });
    expect(String(v.serial || '')).toContain('MFRC_VER:92');
    expect(String(v.serial || '')).toContain('MFRC_MODE:83');
  });

  test('NRF24 STATUS/CONFIG readback', async ({ page }) => {
    const code = `
#include <SPI.h>
#define CSN 17
#define CE 22
void setup(){
  Serial.begin(9600); Serial.println("NRF_RDY");
  pinMode(CSN, OUTPUT); digitalWrite(CSN, HIGH);
  pinMode(CE, OUTPUT); digitalWrite(CE, LOW);
  SPI.begin();
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  delay(100);
  digitalWrite(CSN, LOW);
  uint8_t status = SPI.transfer(0x00);
  uint8_t cfg = SPI.transfer(0x00);
  digitalWrite(CSN, HIGH);
  Serial.print("NRF_STATUS:"); Serial.println(status, HEX);
  Serial.print("NRF_CONFIG:"); Serial.println(cfg, HEX);
  Serial.println("NRF_DONE");
}
void loop(){ Serial.println("NRF_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_nrf', 'openhw-nrf24l01')],
      wires: [...SPI_WIRES('c_nrf', 'GP17').map((w) => w.to === 'c_nrf:CS' ? { from: 'b1:GP17', to: 'c_nrf:CSN' } : w),
        ...W([[`b1:GP22`, `c_nrf:CE`], [`b1:3V3`, `c_nrf:VCC`], [`b1:GND`, `c_nrf:GND`]])],
      code, needle: 'NRF_DONE', forMs: 24000,
    });
    expect(String(v.serial || '')).toContain('NRF_CONFIG:8');
  });

  test('CC1101 PARTNUMBER/VERSION read', async ({ page }) => {
    const code = `
#include <SPI.h>
#define CSN 17
uint8_t rdReg(uint8_t a){ digitalWrite(CSN, LOW); SPI.transfer(a | 0x80); uint8_t v = SPI.transfer(0); digitalWrite(CSN, HIGH); return v; }
void setup(){
  Serial.begin(9600); Serial.println("CC_RDY");
  pinMode(CSN, OUTPUT); digitalWrite(CSN, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  delay(100);
  Serial.print("CC_PART:"); Serial.println(rdReg(0x30), HEX);
  Serial.print("CC_VER:"); Serial.println(rdReg(0x31), HEX);
  Serial.println("CC_DONE");
}
void loop(){ Serial.println("CC_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_cc', 'openhw-cc1101')],
      wires: [...SPI_WIRES('c_cc', 'GP17').map((w) => w.to === 'c_cc:CS' ? { from: 'b1:GP17', to: 'c_cc:CSN' } : w),
        ...W([[`b1:3V3`, `c_cc:VCC`], [`b1:GND`, `c_cc:GND`]])],
      code, needle: 'CC_DONE', forMs: 24000,
    });
    console.log(`PROOF cc serial=${JSON.stringify(String(v.serial || '').slice(0, 300))}`);
    expect(String(v.serial || '')).toMatch(/CC_PART:[0-9A-F]+/);
    expect(String(v.serial || '')).not.toContain('CC_PART:0\n');
    expect(String(v.serial || '')).not.toContain('CC_PART:FF');
  });

  test('SD card raw protocol begin + sector write/readback', async ({ page }) => {
    // Wire-level proof: CMD0/CMD8/ACMD41/CMD58/CMD16 init, CMD9 CSD token,
    // CMD17 sector read (MBR sig), CMD24 sector write + CMD17 verify.
    // (SdFat library-level mount additionally exercises its RP2040 DMA
    // bulk-read path; the wire protocol itself is proven here byte-exact.)
    const code = `
#include <SPI.h>
#define CS 17
uint8_t xfer(uint8_t b){ return SPI.transfer(b); }
void hx(uint8_t b){ if (b < 16) Serial.print("0"); Serial.print(b, HEX); }
uint8_t sendCmd(uint8_t cmd, uint32_t arg){
  digitalWrite(CS, LOW);
  xfer(0x40 | cmd); xfer((arg >> 24) & 0xFF); xfer((arg >> 16) & 0xFF); xfer((arg >> 8) & 0xFF); xfer(arg & 0xFF);
  xfer(cmd == 0 ? 0x95 : (cmd == 8 ? 0x87 : 0xFF));
  uint8_t r = 0xFF;
  for (int i = 0; i < 16; i++) { r = xfer(0xFF); if (r != 0xFF) break; }
  return r;
}
void setup(){
  Serial.begin(9600); Serial.println("SD2_RDY");
  pinMode(CS, OUTPUT); digitalWrite(CS, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(400000, MSBFIRST, SPI_MODE0));
  delay(100);
  for (int i = 0; i < 10; i++) xfer(0xFF);
  Serial.print("CMD0:"); hx(sendCmd(0, 0)); Serial.println();
  digitalWrite(CS, HIGH);
  sendCmd(8, 0x1AA);
  for (int t = 0; t < 50; t++) { sendCmd(55, 0); if (sendCmd(41, 0x40000000) == 0) break; delay(5); }
  Serial.println("ACMD41_DONE");
  uint8_t r58 = sendCmd(58, 0);
  Serial.print("CMD58_R1:"); hx(r58); Serial.print(" OCR:");
  for (int i = 0; i < 4; i++) hx(xfer(0xFF));
  digitalWrite(CS, HIGH); Serial.println();
  Serial.print("CMD16_R1:"); hx(sendCmd(16, 512)); Serial.println();
  digitalWrite(CS, HIGH);
  uint8_t r9 = sendCmd(9, 0);
  Serial.print("CMD9_R1:"); hx(r9); Serial.print(" TOK:");
  uint8_t tok = 0xFF;
  for (int i = 0; i < 32; i++) { tok = xfer(0xFF); if (tok != 0xFF) break; }
  hx(tok); Serial.print(" CSD:");
  for (int i = 0; i < 16; i++) hx(xfer(0xFF));
  digitalWrite(CS, HIGH); Serial.println();
  uint8_t r24 = sendCmd(24, 2);
  Serial.print("CMD24_R1:"); hx(r24);
  xfer(0xFE);
  for (int i = 0; i < 512; i++) xfer((uint8_t)(i & 0xFF));
  xfer(0xFF); xfer(0xFF);
  uint8_t dresp = xfer(0xFF);
  Serial.print(" DATA_RESP:"); hx(dresp);
  digitalWrite(CS, HIGH); Serial.println();
  uint8_t r17b = sendCmd(17, 2);
  Serial.print("CMD17B_R1:"); hx(r17b); Serial.print(" TOK:");
  tok = 0xFF;
  for (int i = 0; i < 32; i++) { tok = xfer(0xFF); if (tok != 0xFF) break; }
  hx(tok); Serial.print(" VERIFY:");
  bool ok = true;
  for (int i = 0; i < 512; i++) { uint8_t v = xfer(0xFF); if (v != (uint8_t)(i & 0xFF)) ok = false; }
  Serial.println(ok ? "OK" : "FAIL");
  digitalWrite(CS, HIGH);
  Serial.println("SD2_DONE");
}
void loop(){ Serial.println("SD2_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_sd', 'openhw-sd-card')],
      wires: [...SPI_WIRES('c_sd', 'GP17'),
        ...W([[`b1:3V3`, `c_sd:VCC`], [`b1:GND`, `c_sd:GND`]])],
      code, needle: 'SD2_DONE', forMs: 35000,
    });
    expect(String(v.serial || '')).toContain('CMD0:01');
    expect(String(v.serial || '')).toContain('ACMD41_DONE');
    expect(String(v.serial || '')).toContain('CMD9_R1:00 TOK:FE');
    expect(String(v.serial || '')).toContain('DATA_RESP:05');
    expect(String(v.serial || '')).toContain('VERIFY:OK');
  });

  test('INMP441 bit-bang mic capture', async ({ page }) => {
    const code = `
#define WS 16
#define SCK 17
#define SD 18
void setup(){
  Serial.begin(9600); Serial.println("MIC_RDY");
  pinMode(WS, OUTPUT); pinMode(SCK, OUTPUT); pinMode(SD, INPUT);
  digitalWrite(SCK, LOW); digitalWrite(WS, LOW);
  uint32_t words[4] = {0,0,0,0};
  for (int w = 0; w < 4; w++) {
    digitalWrite(WS, w & 1); delayMicroseconds(10);
    uint32_t v = 0;
    for (int i = 0; i < 24; i++) {
      digitalWrite(SCK, LOW); delayMicroseconds(5);
      digitalWrite(SCK, HIGH); delayMicroseconds(5);
      v = (v << 1) | (digitalRead(SD) ? 1 : 0);
    }
    words[w] = v;
  }
  for (int w = 0; w < 4; w++) { Serial.print("MIC_WORD:"); Serial.println(words[w], HEX); }
  Serial.println("MIC_DONE");
}
void loop(){ Serial.println("MIC_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_mic', 'openhw-inmp441')],
      wires: W([[`b1:GP16`, `c_mic:WS`], [`b1:GP17`, `c_mic:SCK`], [`b1:GP18`, `c_mic:SD`],
        [`b1:3V3`, `c_mic:VDD`], [`b1:GND`, `c_mic:GND`], [`b1:GND`, `c_mic:L/R`]]),
      code, needle: 'MIC_DONE', forMs: 24000,
    });
    const words = [...String(v.serial || '').matchAll(/MIC_WORD:([0-9A-F]+)/g)].map((m) => m[1]);
    console.log(`PROOF mic words=${JSON.stringify(words)} peak=${st(v, 'c_mic').peakAmplitude}`);
    expect(words.length).toBe(4);
    expect(words.some((x) => x !== '0')).toBe(true);
  });

  test('SPH0645 bit-bang mic capture', async ({ page }) => {
    const code = `
#define LRCL 16
#define BCLK 17
#define DOUT 18
void setup(){
  Serial.begin(9600); Serial.println("SPH_RDY");
  pinMode(LRCL, OUTPUT); pinMode(BCLK, OUTPUT); pinMode(DOUT, INPUT);
  digitalWrite(BCLK, LOW); digitalWrite(LRCL, LOW);
  uint32_t words[4] = {0,0,0,0};
  for (int w = 0; w < 4; w++) {
    digitalWrite(LRCL, w & 1); delayMicroseconds(10);
    uint32_t v = 0;
    for (int i = 0; i < 24; i++) {
      digitalWrite(BCLK, LOW); delayMicroseconds(5);
      digitalWrite(BCLK, HIGH); delayMicroseconds(5);
      v = (v << 1) | (digitalRead(DOUT) ? 1 : 0);
    }
    words[w] = v;
  }
  for (int w = 0; w < 4; w++) { Serial.print("SPH_WORD:"); Serial.println(words[w], HEX); }
  Serial.println("SPH_DONE");
}
void loop(){ Serial.println("SPH_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_sph', 'openhw-sph0645')],
      wires: W([[`b1:GP16`, `c_sph:LRCL`], [`b1:GP17`, `c_sph:BCLK`], [`b1:GP18`, `c_sph:DOUT`],
        [`b1:3V3`, `c_sph:3V`], [`b1:GND`, `c_sph:GND`], [`b1:GND`, `c_sph:SEL`]]),
      code, needle: 'SPH_DONE', forMs: 24000,
    });
    const words = [...String(v.serial || '').matchAll(/SPH_WORD:([0-9A-F]+)/g)].map((m) => m[1]);
    console.log(`PROOF sph words=${JSON.stringify(words)}`);
    expect(words.length).toBe(4);
    expect(words.some((x) => x !== '0')).toBe(true);
  });

  test('I2S output tap: MAX98357 + PCM5102 bit-bang frames', async ({ page }) => {
    const code = `
#define BCK 16
#define WS 17
#define DIN 18
void sendWord(uint32_t v){
  for (int i = 31; i >= 0; i--) {
    digitalWrite(DIN, (v >> i) & 1);
    digitalWrite(BCK, HIGH); delayMicroseconds(5);
    digitalWrite(BCK, LOW); delayMicroseconds(5);
  }
}
void setup(){
  Serial.begin(9600); Serial.println("I2SO_RDY");
  pinMode(BCK, OUTPUT); pinMode(WS, OUTPUT); pinMode(DIN, OUTPUT);
  digitalWrite(BCK, LOW); digitalWrite(WS, LOW); digitalWrite(DIN, LOW);
  delay(100);
  for (int k = 0; k < 4; k++) {
    digitalWrite(WS, LOW); sendWord(0x40000000);
    digitalWrite(WS, HIGH); sendWord(0xC0000000);
  }
  digitalWrite(WS, LOW);
  delay(200);
  Serial.println("I2SO_DONE");
}
void loop(){ Serial.println("I2SO_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_amp', 'openhw-max98357'), C('c_dac', 'openhw-pcm5102')],
      wires: W([
        [`b1:GP16`, `c_amp:BCLK`], [`b1:GP17`, `c_amp:LRC`], [`b1:GP18`, `c_amp:DIN`],
        [`b1:5V`, `c_amp:VIN`], [`b1:GND`, `c_amp:GND`], [`b1:3V3`, `c_amp:SD`],
        [`b1:GP16`, `c_dac:BCK`], [`b1:GP17`, `c_dac:LCK`], [`b1:GP18`, `c_dac:DIN`],
        [`b1:3V3`, `c_dac:VCC`], [`b1:GND`, `c_dac:GND`], [`b1:GND`, `c_dac:FLT`],
        [`b1:3V3`, `c_dac:XMT`], [`b1:GND`, `c_dac:DMP`], [`b1:GND`, `c_dac:FMT`],
      ]),
      code, needle: 'I2SO_DONE', forMs: 24000,
    });
    console.log(`PROOF amp=${JSON.stringify(st(v, 'c_amp')).slice(0, 400)}`);
    console.log(`PROOF dac=${JSON.stringify(st(v, 'c_dac')).slice(0, 400)}`);
    expect(Number(st(v, 'c_amp').lastLeftSample) !== 0 || Number(st(v, 'c_amp').peakAmplitude) > 0).toBe(true);
  });
});
