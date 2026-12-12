import { test, expect } from '@playwright/test';

// Isolated STM32F1 cells for sweep failures (solo device per circuit).
let backendCompileRequests = 0;
let lastCircuit = null;

async function boot(page, circuit, { block = true, mode = 'browser' } = {}) {
  lastCircuit = circuit;
  backendCompileRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/compile')) backendCompileRequests += 1;
  });
  await page.addInitScript((m) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', m);
  }, mode);
  await page.addInitScript(() => {
    window.__f1WorkerResults = [];
    const OrigWorker = window.Worker;
    window.Worker = function (...args) {
      const w = new OrigWorker(...args);
      w.addEventListener('message', (event) => {
        try {
          const d = event.data || {};
          if (d.type === 'result') {
            window.__f1WorkerResults.push({
              ok: d.ok, mode: d.mode, error: d.error || null,
              steps: (d.steps || []).map((s) => ({
                name: s.name, tool: s.tool, exit: s.exit,
                stderr: String(s.stderr || s.thrown || '').slice(0, 2500),
              })),
            });
          }
        } catch { /* ignore */ }
      });
      return w;
    };
  });
  if (block) await page.route('**/api/compile**', (route) => route.abort());
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(3500);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
}

async function runAndReport(page, name, runArgs) {
  let verdict;
  try {
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || !lastCircuit) throw err;
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3500);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), lastCircuit);
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`ISO_RESULT ${name} pass=${verdict.pass} compileSource=${compile?.compileSource} fallback=${compile?.compilerFallback?.code || ''} backendReq=${backendCompileRequests} reasons=${JSON.stringify(verdict.reasons || [])}`);
  console.log(`ISO_SERIAL ${name}: ${(verdict.serial || '').slice(0, 1500).replace(/\n/g, ' | ')}`);
  console.log(`ISO_LIVE ${name}: ${JSON.stringify(verdict.liveOop || {}).slice(0, 1500)}`);
  console.log(`ISO_TELEM ${name}: ${JSON.stringify(verdict.telemetry || []).slice(0, 2000)}`);
  console.log(`ISO_COMPILE ${name}: ${JSON.stringify(compile || null).slice(0, 2500)}`);
  try {
    const wr = await page.evaluate(() => window.__f1WorkerResults || []).catch(() => []);
    if (wr.length) console.log(`ISO_WORKER ${name}: ${JSON.stringify(wr).slice(0, 4000)}`);
  } catch {}
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1200);
  return { verdict, compile };
}

const telem = (v, id) => (v.telemetry || []).find((t) => t.id === id);
const custom = (t) => t?.details?.custom || t?.details?.metrics?.custom || {};
const BP = 'openhw-stm32-bluepill';
const V3 = '3V3.1';
const GND = 'GND.1';
const I2C_W = (id, vcc, gnd) => [
  { from: `bp1:${V3}`, to: `${id}:${vcc}` }, { from: `bp1:${GND}`, to: `${id}:${gnd}` },
  { from: 'bp1:PB7', to: `${id}:SDA` }, { from: 'bp1:PB6', to: `${id}:SCL` },
];

test.describe('STM32F1 isolated cells', () => {
  test.setTimeout(360000);

  test('I1 MAX30102 solo ID loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'max1', type: 'max30102', attrs: {}, x: 400, y: 120 },
      ],
      wires: I2C_W('max1', 'VIN', 'GND'),
      code: [
        '#include <Wire.h>',
        'byte rd(uint8_t a, uint8_t r) { Wire.beginTransmission(a); Wire.write(r); byte e = Wire.endTransmission(false); if (e) return 0xEE; Wire.requestFrom(a, (uint8_t)1); return Wire.available() ? Wire.read() : 0xEE; }',
        'void setup() { Serial.begin(9600); Serial.println("I1_READY"); Wire.begin(); delay(300);',
        'for (int k = 0; k < 10; k++) { Serial.print("MAXID:"); Serial.println(rd(0x57, 0xFF), HEX); delay(200); }',
        'Serial.print("MAXREV:"); Serial.println(rd(0x57, 0xFE), HEX); }',
        'void loop() { delay(3000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I1', { forMs: 12000, selectTelemetry: ['max1'], serialNeedle: 'I1_READY', telemetryMode: 'detail' });
    const ids = [...(verdict.serial || '').matchAll(/MAXID:([0-9A-Fa-f]+)/g)].map((m) => m[1]);
    console.log('I1 ids:', JSON.stringify(ids));
    expect(ids).toContain('15');
  });

  test('I2 ADS1115 solo conversion loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ads1', type: 'openhw-ads1115', attrs: { ain0: '1.65', gain: '2', address: '0x48' }, x: 400, y: 120 },
      ],
      wires: I2C_W('ads1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'int rd16(uint8_t a, uint8_t r) { Wire.beginTransmission(a); Wire.write(r); if (Wire.endTransmission(false)) return -1; Wire.requestFrom(a, (uint8_t)2); int hi = Wire.read(); int lo = Wire.read(); return (hi << 8) | lo; }',
        'void setup() { Serial.begin(9600); Serial.println("I2_READY"); Wire.begin(); delay(300);',
        'Serial.print("CFG0:"); Serial.println(rd16(0x48, 0x01), HEX);',
        'Wire.beginTransmission(0x48); Wire.write(0x01); Wire.write(0xC4); Wire.write(0x83); Wire.endTransmission();',
        'Serial.print("CFG1:"); Serial.println(rd16(0x48, 0x01), HEX); }',
        'void loop() { Serial.print("ADS:"); Serial.println(rd16(0x48, 0x00)); delay(500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I2', { forMs: 12000, selectTelemetry: ['ads1'], serialNeedle: 'ADS:', telemetryMode: 'detail' });
    const vals = [...(verdict.serial || '').matchAll(/ADS:(-?\d+)/g)].map((m) => Number(m[1]));
    console.log('I2 vals:', JSON.stringify(vals));
    expect(vals.some((v) => v > 26000 && v < 26800)).toBe(true);
  });

  test('I3 SHT31 solo measure loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sht1', type: 'openhw-sht31', attrs: { temperature: '24.5', humidity: '48.0', address: '0x44' }, x: 400, y: 120 },
      ],
      wires: I2C_W('sht1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'void setup() { Serial.begin(9600); Serial.println("I3_READY"); Wire.begin(); delay(300); }',
        'void loop() { Wire.beginTransmission(0x44); Wire.write(0x2C); Wire.write(0x06); Wire.endTransmission(); delay(300);',
        'Wire.requestFrom(0x44, 6); Serial.print("SHT:"); for (int i = 0; i < 6; i++) { Serial.print(Wire.read(), HEX); Serial.print(","); } Serial.println(); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I3', { forMs: 12000, selectTelemetry: ['sht1'], serialNeedle: 'SHT:', telemetryMode: 'detail' });
    console.log('I3 rawframes:', JSON.stringify([...(verdict.serial || '').matchAll(/SHT:[^\n]*/g)].map((m) => m[0])));
    // Model frame for 24.5C/48%: tRaw=26027=0x65AB crc 0xB5,
    // hRaw=31457=0x7AE1 crc 0xA4 (verified against sht1 telemetry
    // lastReadData [101,171,181,122,225,164]).
    expect(verdict.serial || '').toMatch(/SHT:65,AB,B5,7A,E1,A4/);
  });

  test('I4 DS3231 solo sec write+tick', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds3231', attrs: { address: '0x68', epoch: '1767225600' }, x: 400, y: 120 },
      ],
      wires: I2C_W('ds1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'byte rd(uint8_t r) { Wire.beginTransmission(0x68); Wire.write(r); Wire.endTransmission(false); Wire.requestFrom(0x68, 1); return Wire.read(); }',
        'void setup() { Serial.begin(9600); Serial.println("I4_READY"); Wire.begin(); delay(300);',
        'Wire.beginTransmission(0x68); Wire.write(0x00); Wire.write(0x30); Wire.endTransmission(); delay(200);',
        'Serial.print("SEC0:"); Serial.println(rd(0x00), HEX); }',
        'void loop() { Serial.print("SEC:"); Serial.println(rd(0x00), HEX); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I4', { forMs: 12000, selectTelemetry: ['ds1'], serialNeedle: 'SEC:', telemetryMode: 'detail' });
    const secs = [...(verdict.serial || '').matchAll(/SEC:([0-9A-Fa-f]+)/g)].map((m) => m[1]);
    console.log('I4 secs:', JSON.stringify(secs));
    expect(secs).toContain('30');
  });

  test('I5 MCP23017 solo OLAT loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'mcp1', type: 'openhw-mcp23017', attrs: { address: '0x21' }, x: 400, y: 120 },
      ],
      wires: I2C_W('mcp1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'byte rd(uint8_t r) { Wire.beginTransmission(0x21); Wire.write(r); Wire.endTransmission(false); Wire.requestFrom(0x21, 1); return Wire.read(); }',
        'void setup() { Serial.begin(9600); Serial.println("I5_READY"); Wire.begin(); delay(300);',
        'Wire.beginTransmission(0x21); Wire.write(0x00); Wire.write(0x00); Wire.endTransmission();',
        'Wire.beginTransmission(0x21); Wire.write(0x14); Wire.write(0xA5); Wire.endTransmission();',
        'Serial.print("IODIR:"); Serial.println(rd(0x00), HEX); Serial.print("OLAT:"); Serial.println(rd(0x14), HEX); }',
        'void loop() { Serial.print("GPIO:"); Serial.println(rd(0x12), HEX); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I5', { forMs: 10000, selectTelemetry: ['mcp1'], serialNeedle: 'GPIO:', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('GPIO:A5');
  });

  test('I6 PCF8574 solo write/read loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'pcf1', type: 'openhw-pcf8574', attrs: { address: '0x20' }, x: 400, y: 120 },
      ],
      wires: I2C_W('pcf1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'void setup() { Serial.begin(9600); Serial.println("I6_READY"); Wire.begin(); delay(300); }',
        'void loop() { Wire.beginTransmission(0x20); Wire.write(0xF0); Wire.endTransmission(); Wire.requestFrom(0x20, 1); Serial.print("PCF:"); Serial.println(Wire.read(), HEX); delay(800); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I6', { forMs: 10000, selectTelemetry: ['pcf1'], serialNeedle: 'PCF:', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('PCF:F0');
  });

  test('I7 NRF24 solo STATUS primed', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'nrf1', type: 'openhw-nrf24l01', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA5', to: 'nrf1:SCK' }, { from: 'bp1:PA7', to: 'nrf1:MOSI' }, { from: 'bp1:PA6', to: 'nrf1:MISO' },
        { from: 'bp1:PB13', to: 'nrf1:CSN' }, { from: 'bp1:PB8', to: 'nrf1:CE' }, { from: `bp1:${V3}`, to: 'nrf1:VCC' }, { from: `bp1:${GND}`, to: 'nrf1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'byte nrfst() { digitalWrite(PB13, LOW); byte s = SPI.transfer(0x07); SPI.transfer(0x00); digitalWrite(PB13, HIGH); return s; }',
        'void setup() { Serial.begin(9600); Serial.println("I7_READY"); SPI.begin(); pinMode(PB13, OUTPUT); pinMode(PB8, OUTPUT); digitalWrite(PB13, HIGH); digitalWrite(PB8, LOW); }',
        'void loop() { Serial.print("NRF:"); Serial.println(nrfst(), HEX); delay(500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I7', { forMs: 12000, selectTelemetry: ['nrf1'], serialNeedle: 'NRF:', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('NRF:E');
  });

  test('I8 CC1101 solo MARC primed', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'cc1', type: 'openhw-cc1101', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA5', to: 'cc1:SCK' }, { from: 'bp1:PA7', to: 'cc1:MOSI' }, { from: 'bp1:PA6', to: 'cc1:MISO' },
        { from: 'bp1:PB14', to: 'cc1:CSN' }, { from: `bp1:${V3}`, to: 'cc1:VCC' }, { from: `bp1:${GND}`, to: 'cc1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'byte ccmarc() { digitalWrite(PB14, LOW); SPI.transfer(0xB5); byte m = SPI.transfer(0x00); digitalWrite(PB14, HIGH); return m; }',
        'void setup() { Serial.begin(9600); Serial.println("I8_READY"); SPI.begin(); pinMode(PB14, OUTPUT); digitalWrite(PB14, HIGH); }',
        'void loop() { Serial.print("CC:"); Serial.println(ccmarc(), HEX); delay(500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I8', { forMs: 12000, selectTelemetry: ['cc1'], serialNeedle: 'CC:', telemetryMode: 'detail' });
    const vals = [...(verdict.serial || '').matchAll(/CC:([0-9A-Fa-f]+)/g)].map((m) => parseInt(m[1], 16));
    console.log('I8 vals:', JSON.stringify(vals));
    expect(vals.some((v) => v < 0x20)).toBe(true);
  });

  test('I9 ILI9341 solo fill', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'tft1', type: 'openhw-ili9341', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'tft1:CS' }, { from: 'bp1:PB13', to: 'tft1:DC' }, { from: 'bp1:PB14', to: 'tft1:RESET' },
        { from: 'bp1:PA7', to: 'tft1:MOSI' }, { from: 'bp1:PA5', to: 'tft1:SCK' }, { from: `bp1:${V3}`, to: 'tft1:LED' },
        { from: `bp1:${V3}`, to: 'tft1:VCC' }, { from: `bp1:${GND}`, to: 'tft1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_ILI9341.h>',
        'Adafruit_ILI9341 tft(PB12, PB13, PB14);',
        'void setup() { Serial.begin(9600); Serial.println("I9_READY"); SPI.begin(); tft.begin(); tft.fillScreen(ILI9341_RED); Serial.println("I9_FILLED"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\nAdafruit BusIO\n',
    });
    const { verdict } = await runAndReport(page, 'I9', { forMs: 16000, selectTelemetry: ['tft1'], serialNeedle: 'I9_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('I9_FILLED');
    expect(Number(custom(telem(verdict, 'tft1')).vramFillPercentage ?? 0)).toBeGreaterThan(50);
  });

  test('I10 ILI9341-touch solo fill', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'tft2', type: 'openhw-ili9341-touch', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB15', to: 'tft2:CS' }, { from: 'bp1:PA8', to: 'tft2:DC' }, { from: 'bp1:PA9', to: 'tft2:RESET' },
        { from: 'bp1:PA7', to: 'tft2:MOSI' }, { from: 'bp1:PA5', to: 'tft2:SCK' }, { from: `bp1:${V3}`, to: 'tft2:LED' },
        { from: `bp1:${V3}`, to: 'tft2:VCC' }, { from: `bp1:${GND}`, to: 'tft2:GND' },
      ],
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_ILI9341.h>',
        'Adafruit_ILI9341 tft(PB15, PA8, PA9);',
        'void setup() { Serial.begin(9600); Serial.println("I10_READY"); SPI.begin(); tft.begin(); tft.fillScreen(ILI9341_GREEN); Serial.println("I10_FILLED"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\nAdafruit BusIO\n',
    });
    const { verdict } = await runAndReport(page, 'I10', { forMs: 16000, selectTelemetry: ['tft2'], serialNeedle: 'I10_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('I10_FILLED');
    expect(Number(custom(telem(verdict, 'tft2')).vramFillPercentage ?? 0)).toBeGreaterThan(50);
  });

  test('I11 ST7735 solo raw', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'st1', type: 'openhw-st7735', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB5', to: 'st1:CS' }, { from: 'bp1:PB6', to: 'st1:DC' }, { from: 'bp1:PB7', to: 'st1:RESET' },
        { from: 'bp1:PA7', to: 'st1:MOSI' }, { from: 'bp1:PA5', to: 'st1:SCK' }, { from: `bp1:${V3}`, to: 'st1:LED' },
        { from: `bp1:${V3}`, to: 'st1:VCC' }, { from: `bp1:${GND}`, to: 'st1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'void stcmd(uint8_t c) { digitalWrite(PB5, LOW); digitalWrite(PB6, LOW); SPI.transfer(c); digitalWrite(PB5, HIGH); }',
        'void setup() { Serial.begin(9600); Serial.println("I11_READY"); SPI.begin(); pinMode(PB5, OUTPUT); pinMode(PB6, OUTPUT); pinMode(PB7, OUTPUT); digitalWrite(PB7, LOW); delay(10); digitalWrite(PB7, HIGH); stcmd(0x11); delay(10);',
        'digitalWrite(PB5, LOW); digitalWrite(PB6, LOW); SPI.transfer(0x2A); digitalWrite(PB6, HIGH); SPI.transfer(0); SPI.transfer(0); SPI.transfer(0); SPI.transfer(19); digitalWrite(PB5, HIGH);',
        'digitalWrite(PB5, LOW); digitalWrite(PB6, LOW); SPI.transfer(0x2B); digitalWrite(PB6, HIGH); SPI.transfer(0); SPI.transfer(0); SPI.transfer(0); SPI.transfer(9); digitalWrite(PB5, HIGH);',
        'digitalWrite(PB5, LOW); digitalWrite(PB6, LOW); SPI.transfer(0x2C); digitalWrite(PB6, HIGH); for (int i = 0; i < 100; i++) { SPI.transfer(0xF8); SPI.transfer(0x00); } digitalWrite(PB5, HIGH); stcmd(0x29); Serial.println("I11_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I11', { forMs: 14000, selectTelemetry: ['st1'], serialNeedle: 'I11_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('I11_DONE');
    const live = (verdict.liveOop || {}).st1 || {};
    console.log('I11 st live:', JSON.stringify(live).slice(0, 600));
    expect(Number(live.spiRxBytes ?? live.written ?? 0)).toBeGreaterThan(100);
  });

  test('I12 PCA9685 solo ack scan', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'pca1', type: 'openhw-pca9685', attrs: {}, x: 400, y: 120 },
      ],
      wires: I2C_W('pca1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'void setup() { Serial.begin(9600); Serial.println("I12_READY"); Wire.begin(); delay(300);',
        'for (uint8_t a = 0x40; a <= 0x4F; a++) { Wire.beginTransmission(a); byte e = Wire.endTransmission(); Serial.print("ACK"); Serial.print(a, HEX); Serial.print(":"); Serial.println(e == 0 ? 1 : 0); }',
        'Wire.beginTransmission(0x40); Wire.write(0x00); Wire.write(0x00); Serial.print("MODE1W:"); Serial.println(Wire.endTransmission() == 0 ? 1 : 0); }',
        'void loop() { delay(3000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I12', { forMs: 10000, selectTelemetry: ['pca1'], serialNeedle: 'I12_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toMatch(/ACK40:1/);
  });

  test('I13 DS18B20 solo raw search', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
      ],
      code: [
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'OneWire ow(PA1); DallasTemperature sensors(&ow);',
        'void setup() { Serial.begin(9600); Serial.println("I13_READY"); sensors.begin(); Serial.print("DEVICES:"); Serial.println(sensors.getDeviceCount()); }',
        'void loop() { sensors.requestTemperatures(); Serial.print("DST:"); Serial.println(sensors.getTempCByIndex(0)); delay(2000); }',
      ].join('\n'),
      librariesTxt: 'OneWire\nDallasTemperature\n',
    });
    const { verdict } = await runAndReport(page, 'I13', { forMs: 20000, selectTelemetry: ['ds1'], serialNeedle: 'DST:', telemetryMode: 'detail' });
    const t = Number(/DST:(-?[0-9.]+)/.exec(verdict.serial || '')?.[1] ?? NaN);
    expect(t).toBeGreaterThan(15); expect(t).toBeLessThan(35);
  });

  test('I14 HC-SR04 solo loop', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sr1', type: 'openhw-hc-sr04', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA2', to: 'sr1:TRIG' }, { from: 'bp1:PA3', to: 'sr1:ECHO' }, { from: `bp1:${V3}`, to: 'sr1:VCC' }, { from: `bp1:${GND}`, to: 'sr1:GND' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("I14_READY"); pinMode(PA2, OUTPUT); pinMode(PA3, INPUT); }',
        'void loop() { digitalWrite(PA2, LOW); delayMicroseconds(2); digitalWrite(PA2, HIGH); delayMicroseconds(10); digitalWrite(PA2, LOW); unsigned long e = pulseIn(PA3, HIGH); Serial.print("ECHO_US:"); Serial.print(e); Serial.print(" POLLHI:"); int hi = 0; for (int i = 0; i < 200; i++) { if (digitalRead(PA3)) hi++; delayMicroseconds(50); } Serial.println(hi); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I14', {
      forMs: 34000, selectTelemetry: ['sr1'], serialNeedle: 'ECHO_US:', telemetryMode: 'detail',
      events: [
        { compId: 'sr1', afterMs: 8000, event: { type: 'SET_ATTR', key: 'distance', value: '50' } },
        { compId: 'sr1', afterMs: 18000, event: { type: 'SET_ATTR', key: 'distance', value: '150' } },
        { compId: 'sr1', afterMs: 27000, event: { type: 'SET_ATTR', key: 'distance', value: '250' } },
      ],
    });
    const es = [...(verdict.serial || '').matchAll(/ECHO_US:(\d+)/g)].map((m) => Number(m[1]));
    console.log('I14 echos:', JSON.stringify(es));
    // 100cm default -> ~5800us; staged 50/150/250cm -> ~2900/8700/14500us.
    expect(es.some((e) => e > 4500 && e < 7200)).toBe(true);
    expect(es.some((e) => e > 2000 && e < 4200)).toBe(true);
    expect(es.some((e) => e > 6500 && e < 11000)).toBe(true);
    expect(es.some((e) => e > 11000 && e < 18000)).toBe(true);
  });

  test('I14b micros sanity + manual poll measure vs pulseIn', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sr1', type: 'openhw-hc-sr04', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA2', to: 'sr1:TRIG' }, { from: 'bp1:PA3', to: 'sr1:ECHO' }, { from: `bp1:${V3}`, to: 'sr1:VCC' }, { from: `bp1:${GND}`, to: 'sr1:GND' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("I14B_READY"); pinMode(PA2, OUTPUT); pinMode(PA3, INPUT); unsigned long a = micros(); delay(100); Serial.print("MICROS100:"); Serial.println(micros() - a); }',
        'void loop() {',
        'digitalWrite(PA2, LOW); delayMicroseconds(2); digitalWrite(PA2, HIGH); delayMicroseconds(10); digitalWrite(PA2, LOW);',
        'unsigned long t0 = micros(); while (digitalRead(PA3) == LOW) { if (micros() - t0 > 200000) break; } unsigned long t1 = micros(); while (digitalRead(PA3) == HIGH) { if (micros() - t1 > 200000) break; } unsigned long t2 = micros();',
        'Serial.print("MANUAL:"); Serial.print(t2 - t1); Serial.print(" WAIT:"); Serial.print(t1 - t0);',
        'digitalWrite(PA2, LOW); delayMicroseconds(2); digitalWrite(PA2, HIGH); delayMicroseconds(10); digitalWrite(PA2, LOW); unsigned long e = pulseIn(PA3, HIGH); Serial.print(" PULSEIN:"); Serial.println(e); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I14b', { forMs: 16000, selectTelemetry: ['sr1'], serialNeedle: 'MANUAL:', telemetryMode: 'detail' });
    const manuals = [...(verdict.serial || '').matchAll(/MANUAL:(\d+) WAIT:(\d+) PULSEIN:(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    console.log('I14b triples [manual,wait,pulsein]:', JSON.stringify(manuals));
    console.log('I14b micros100:', /MICROS100:(\d+)/.exec(verdict.serial || '')?.[1]);
    expect(manuals.some((t) => t[0] > 4000 && t[0] < 8000)).toBe(true);
  });

  test('I15 DFF solo edges', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'dff1', type: 'logic-d-flipflop', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB10', to: 'dff1:D' }, { from: 'bp1:PB11', to: 'dff1:CLK' }, { from: 'dff1:Q', to: 'bp1:PB12' }, { from: 'dff1:Qbar', to: 'bp1:PB13' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("I15_READY"); pinMode(PB10, OUTPUT); pinMode(PB11, OUTPUT); pinMode(PB12, INPUT); pinMode(PB13, INPUT);',
        'digitalWrite(PB10, HIGH); digitalWrite(PB11, LOW); delay(300); digitalWrite(PB11, HIGH); delay(300);',
        'Serial.print("Q1:"); Serial.print(digitalRead(PB12)); Serial.print(" QB1:"); Serial.println(digitalRead(PB13));',
        'digitalWrite(PB10, LOW); digitalWrite(PB11, LOW); delay(300); digitalWrite(PB11, HIGH); delay(300);',
        'Serial.print("Q0:"); Serial.print(digitalRead(PB12)); Serial.print(" QB0:"); Serial.println(digitalRead(PB13)); Serial.println("I15_DONE"); }',
        'void loop() { delay(3000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I15', { forMs: 12000, selectTelemetry: ['dff1'], serialNeedle: 'I15_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('Q1:1 QB1:0');
    expect(verdict.serial || '').toContain('Q0:0 QB0:1');
  });

  test('I16 HX711_5 solo loop', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: '2.5' }, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'hx1:VCC' }, { from: `bp1:${GND}`, to: 'hx1:GND' }, { from: 'hx1:DT', to: 'bp1:PB0' }, { from: 'hx1:SCK', to: 'bp1:PB1' },
      ],
      code: [
        'long rdHX() { unsigned long t0 = millis(); while (digitalRead(PB0) == HIGH) { if (millis() - t0 > 3000) return -1; } long v = 0; for (int i = 0; i < 24; i++) { digitalWrite(PB1, HIGH); delayMicroseconds(5); v = (v << 1) | digitalRead(PB0); digitalWrite(PB1, LOW); delayMicroseconds(5); } digitalWrite(PB1, HIGH); delayMicroseconds(5); digitalWrite(PB1, LOW); return v; }',
        'void setup() { Serial.begin(9600); Serial.println("I16_READY"); pinMode(PB1, OUTPUT); pinMode(PB0, INPUT); delay(800); Serial.print("DTIDLE:"); Serial.println(digitalRead(PB0)); }',
        'void loop() { Serial.print("HX:"); Serial.println(rdHX()); delay(1500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I16', { forMs: 16000, selectTelemetry: ['hx1'], serialNeedle: 'HX:', telemetryMode: 'detail' });
    const vals = [...(verdict.serial || '').matchAll(/HX:(-?\d+)/g)].map((m) => Number(m[1]));
    console.log('I16 vals:', JSON.stringify(vals));
    expect(vals.some((v) => v > 1000)).toBe(true);
  });

  test('I17 pushbutton INTERACT solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 400, y: 120 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 300 },
      ],
      wires: [
        { from: 'bp1:PA8', to: 'btn1:1l' }, { from: `bp1:${GND}`, to: 'btn1:2l' },
        { from: `bp1:${V3}`, to: 'r1:p1' }, { from: 'r1:p2', to: 'btn1:1l' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("I17_READY"); pinMode(PA8, INPUT); }',
        'void loop() { Serial.print("BTN:"); Serial.println(digitalRead(PA8)); delay(250); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'I17', {
      forMs: 14000, selectTelemetry: ['btn1'], serialNeedle: 'I17_READY', telemetryMode: 'detail',
      events: [
        { compId: 'btn1', afterMs: 3000, event: 'press' },
        { compId: 'btn1', afterMs: 9000, event: 'release' },
      ],
    });
    const s = verdict.serial || '';
    expect(s).toContain('BTN:1');
    expect(s).toContain('BTN:0');
  });
});
