import { test, expect } from '@playwright/test';

// I2C-master + SPI-master exact cells for ESP32-C5 / ESP32-H2 on pinned
// bridge 3887ce52 (chips PINNED_WASM_SHA256 in esp32sim-chips.spec.js;
// authored on e59a5a2f, live-proven on 3887ce52 — see LIVE below).
//
// AUDIT (2026-12-15, FE md 7c519fbd) — existing cells found before authoring:
//   H2 I2C DS3231 exact : LIVE in esp32sim-chips.spec.js
//     ('openhw-esp32h2 I2C DS3231 exact readback (Wire/I2C0, pins 12/22)').
//   H2 SPI MCP3008 exact: LIVE in esp32sim-chips.spec.js
//     ('openhw-esp32h2 SPI MCP3008 exact SAR readback (CH2=512)').
//   C5 SPI MCP3008 exact: LIVE in esp32sim-sweepd3.spec.js Cell 3
//     ('MCP3008 exact 512 on openhw-esp32c5 ...', filter D3_ONLY=spislave
//     D3_CHIP=c5) and SD-over-SPI in esp32sim-sdspi-chips.spec.js (C5 row).
//     The older esp32-spi-slaves-chips.spec.js C5 cell is test.skip
//     BLOCKED (USB_BOOT boot-mode gap) — stale since the rev100/eco2
//     ROM-to-app boot; superseded by sweepd3/sdspi, not edited here.
//   C5 I2C exact        : ABSENT everywhere (grep tests/e2e for
//     esp32c5+DS3231/Wire finds only the bridge-construct i2cRc probe in
//     esp32sim-chips.spec.js). This file adds it, mirroring the H2/P4
//     DS3231 regfile pattern (seconds register written LAST — model
//     rebuild quirk) and the sweepd3 C5 MCP3008 SPI-master pattern.
// LIVE (2026-12-15, FE md a0c09620, pin 3887ce52, preview :5207 served
// sha256 3887ce52735bbfdabfdd1f55c6dbfc4163e414d17baf9c8455812a1e05f6a877
// == chips PINNED_WASM_SHA256, build fresh, serial --workers=1/file,
// software-GL env; gates MemAvailable >=4096MiB x2 + load1 <=12 per run):
//   C5 I2C (this file, I2CSPI_ONLY=c5i2c): PASS 2.3m — C5_I2C:0
//     DS3231_SET:2025/6/15 12:34:50 DOW7 DS_T1:23 DS_T2:128 DS3231_DONE,
//     fqbn esp32:esp32:esp32c5.
//   C5 SPI (this file, I2CSPI_ONLY=c5spi): PASS 2.3m — MCP_RDY
//     MCP3008_1:512 MCP3008:512 MCP_DONE, host state channel=2 code=512.
//   H2 I2C + SPI (esp32sim-chips.spec.js :1590/:1646, same pin/preview):
//     PASS 2.4m+2.3m — H2_I2C:0 DS3231_SET:2025/6/15 12:34:50 DOW7
//     DS_T1:23 DS_T2:128 DS3231_DONE; MCP3008_1:512 MCP3008:512
//     MCP_DONE, host state channel=2 code=512.
// Filter: I2CSPI_ONLY=c5i2c|c5spi (empty = all cells in this file).

const ONLY = (process.env.I2CSPI_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const on = (g) => !ONLY.length || ONLY.includes(g);

async function setupPage(page, tag) {
  page.on('pageerror', (e) => console.log(`${tag}_PAGEERROR:`, String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|slavereg|Error|error|abort|Aborted/i.test(t)) {
      console.log(`${tag}_CONSOLE:`, t.slice(0, 350));
    }
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runOnce(page, cfg, opts) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), opts);
  console.log('I2CSPI_VERDICT', JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-700),
  }).slice(0, 1800));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
};

// --- C5 I2C master exact: DS3231 bridge-slave regfile read/write -------
// Pins per arduino-esp32 3.3.10 variants/esp32c5/pins_arduino.h:
// SDA=0 SCL=1 (Wire.begin(0,1)); GPIO0/GPIO1 board pins. Guest writes
// 2025-06-15 12:34:50 DOW1 (Sunday->model 7) register-by-register with
// the seconds register written LAST (H2/P4 cell quirk), then reads back
// the regfile + temperature regs 0x11/0x12: exact tokens asserted are
// DS3231_SET:2025/6/15 12:34:<50..59> DOW7, DS_T1:23 DS_T2:128 (23.5C).
test.describe('esp32sim I2C/SPI exact (C5)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'I2CSPI'); });

  test('openhw-esp32c5 I2C DS3231 exact readback (Wire/I2C0, pins 0/1)', async ({ page }) => {
    test.skip(!on('c5i2c'), 'I2CSPI_ONLY filter');
    const code = [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x68);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(30);}',
      'void setup(){ Serial.begin(115200); Wire.begin(0,1); delay(150);',
      ' Wire.beginTransmission(0x68); Serial.print("C5_I2C:"); Serial.println(Wire.endTransmission());',
      ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
      ' delay(60);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
      ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2);',
      ' Serial.print("DS_T1:"); Serial.println(Wire.read()); Serial.print("DS_T2:"); Serial.println(Wire.read());',
      ' Serial.println("DS3231_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-ds3231', attrs: { address: '0x68', temperature: '23.5' }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO0', to: 'sen1:SDA' }, { from: 'board1:GPIO1', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code,
    }, { forMs: 120000, selectTelemetry: ['sen1'], serialNeedle: 'DS3231_DONE' });
    const serial = String(verdict.serial || '');
    console.log('I2CSPI_C5_DS3231', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-500) }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('C5_I2C:0');
    const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
    expect(m, serial.slice(-400)).toBeTruthy();
    expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
    expect(Number(m[4])).toBe(12);
    expect(Number(m[5])).toBe(34);
    expect(Number(m[6])).toBeGreaterThanOrEqual(50);
    expect(Number(m[6])).toBeLessThanOrEqual(59);
    expect(Number(m[7])).toBe(7);
    expect(Number(/DS_T1:(\d+)/.exec(serial)?.[1])).toBe(23);
    expect(Number(/DS_T2:(\d+)/.exec(serial)?.[1])).toBe(128);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('I2CSPI_C5_I2C_FQBN', JSON.stringify({ fqbn: probe?.fqbn }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32c5');
    await stopPage(page);
  });

  // --- C5 SPI master exact: MCP3008 bridge slave (sweepd3 Cell 3 mirror) -
  // Pins per variant: SCK10/MISO9/MOSI8/SS6. CH2=1.65V on VREF=3.3V ->
  // round(1.65/3.3*1023)=512, twice (guest tokens + host state code=512).
  // Kept in-file as the current-pin (3887ce52) re-proof companion to the
  // sweepd3 cell; run with I2CSPI_ONLY=c5spi.
  test('openhw-esp32c5 SPI MCP3008 exact SAR readback (CH2=512)', async ({ page }) => {
    test.skip(!on('c5spi'), 'I2CSPI_ONLY filter');
    const code = [
      '#include <SPI.h>',
      'int rd3008(){ digitalWrite(6,LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(6,HIGH); delay(80); return (b2<<2)|(b3>>6); }',
      'void setup(){ Serial.begin(115200); Serial.println("MCP_RDY"); pinMode(6,OUTPUT); digitalWrite(6,HIGH);',
      ' SPI.begin(10,9,8,6); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);',
      ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b);',
      ' Serial.println("MCP_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 },
        { id: 'slv1', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch2: '1.65' }, x: 430, y: 150 },
      ],
      wires: [
        { from: 'board1:GPIO8', to: 'slv1:DIN' },
        { from: 'board1:GPIO10', to: 'slv1:CLK' },
        { from: 'board1:GPIO9', to: 'slv1:DOUT' },
        { from: 'board1:GPIO6', to: 'slv1:CS' },
        { from: 'board1:3V3', to: 'slv1:VDD' },
        { from: 'board1:3V3', to: 'slv1:VREF' },
        { from: 'board1:GND.1', to: 'slv1:GND' },
      ],
      code,
    }, { forMs: 120000, selectTelemetry: ['slv1'], serialNeedle: 'MCP_DONE', telemetryMode: 'detail' });
    const serial = String(verdict.serial || '');
    console.log('I2CSPI_C5_MCP3008', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-400), state: stateOf(verdict, 'slv1') }));
    expect(verdict.pass).toBe(true);
    expect(Number(/MCP3008_1:(\d+)/.exec(serial)?.[1])).toBe(512);
    expect(Number(/MCP3008:(\d+)/.exec(serial)?.[1])).toBe(512);
    const st = stateOf(verdict, 'slv1');
    expect(Number(st.channel)).toBe(2);
    expect(Number(st.code)).toBe(512);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('I2CSPI_C5_SPI_FQBN', JSON.stringify({ fqbn: probe?.fqbn }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32c5');
    await stopPage(page);
  });
});
