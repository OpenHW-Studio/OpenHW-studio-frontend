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
  page.on('console', (msg) => {
    const t = msg.text();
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

test.describe('STM32F1 isolated cells 2', () => {
  test.setTimeout(360000);

  test('J1 NRF24 solo STATUS primed (rerun)', async ({ page }) => {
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
        'void setup() { Serial.begin(9600); Serial.println("J1_READY"); SPI.begin(); pinMode(PB13, OUTPUT); pinMode(PB8, OUTPUT); digitalWrite(PB13, HIGH); digitalWrite(PB8, LOW); }',
        'void loop() { Serial.print("NRF:"); Serial.println(nrfst(), HEX); delay(500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J1', { forMs: 12000, selectTelemetry: ['nrf1'], serialNeedle: 'NRF:', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('NRF:E');
  });

  test('J2 PCA9685 solo ack scan corrected power', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'pca1', type: 'openhw-pca9685', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'pca1:VCC_IN' }, { from: `bp1:${GND}`, to: 'pca1:GND_IN' },
        { from: 'bp1:PB7', to: 'pca1:SDA' }, { from: 'bp1:PB6', to: 'pca1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        'void setup() { Serial.begin(9600); Serial.println("J2_READY"); Wire.begin(); delay(300);',
        'for (uint8_t a = 0x40; a <= 0x4F; a++) { Wire.beginTransmission(a); byte e = Wire.endTransmission(); Serial.print("ACK"); Serial.print(a, HEX); Serial.print(":"); Serial.println(e == 0 ? 1 : 0); } }',
        'void loop() { delay(3000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J2', { forMs: 10000, selectTelemetry: ['pca1'], serialNeedle: 'J2_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toMatch(/ACK40:1/);
  });

  test('J3 ILI9341 raw manual RAMWR', async ({ page }) => {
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
        'void cmd(uint8_t c) { digitalWrite(PB13, LOW); digitalWrite(PB12, LOW); SPI.transfer(c); digitalWrite(PB12, HIGH); }',
        'void dat(uint8_t d) { digitalWrite(PB13, HIGH); digitalWrite(PB12, LOW); SPI.transfer(d); digitalWrite(PB12, HIGH); }',
        'void setup() { Serial.begin(9600); Serial.println("J3_READY"); SPI.begin(); pinMode(PB12, OUTPUT); pinMode(PB13, OUTPUT); pinMode(PB14, OUTPUT); digitalWrite(PB14, LOW); delay(10); digitalWrite(PB14, HIGH); delay(10);',
        'cmd(0x01); delay(10); cmd(0x11); delay(10); cmd(0x29); cmd(0x3A); dat(0x55);',
        'cmd(0x2A); dat(0); dat(0); dat(0); dat(19); cmd(0x2B); dat(0); dat(0); dat(0); dat(9);',
        'cmd(0x2C); digitalWrite(PB13, HIGH); digitalWrite(PB12, LOW); for (int i = 0; i < 100; i++) { SPI.transfer(0xF8); SPI.transfer(0x00); } digitalWrite(PB12, HIGH);',
        'Serial.println("J3_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J3', { forMs: 14000, selectTelemetry: ['tft1'], serialNeedle: 'J3_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('J3_DONE');
    const live = (verdict.liveOop || {}).tft1 || {};
    console.log('J3 tft live:', JSON.stringify(live).slice(0, 700));
    expect(Number(custom(telem(verdict, 'tft1')).vramFillPercentage ?? NaN)).toBeGreaterThan(0);
  });

  test('J4 TM1637 solo bitbang', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'tm1', type: 'openhw-tm1637-7segment', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA0', to: 'tm1:CLK' }, { from: 'bp1:PA1', to: 'tm1:DIO' }, { from: `bp1:${V3}`, to: 'tm1:VCC' }, { from: `bp1:${GND}`, to: 'tm1:GND' },
      ],
      code: [
        'void bb(uint8_t b) { for (uint8_t i = 0; i < 8; i++) { digitalWrite(PA0, LOW); digitalWrite(PA1, (b >> i) & 1); delayMicroseconds(100); digitalWrite(PA0, HIGH); delayMicroseconds(100); } digitalWrite(PA0, LOW); pinMode(PA1, INPUT); digitalWrite(PA0, HIGH); delayMicroseconds(100); pinMode(PA1, OUTPUT); digitalWrite(PA0, LOW); }',
        'void tmstart() { digitalWrite(PA0, HIGH); digitalWrite(PA1, HIGH); delayMicroseconds(100); digitalWrite(PA1, LOW); delayMicroseconds(100); }',
        'void tmstop() { digitalWrite(PA0, LOW); digitalWrite(PA1, LOW); delayMicroseconds(100); digitalWrite(PA0, HIGH); delayMicroseconds(100); digitalWrite(PA1, HIGH); delayMicroseconds(100); }',
        'void setup() { Serial.begin(9600); Serial.println("J4_READY"); pinMode(PA0, OUTPUT); pinMode(PA1, OUTPUT); tmstart(); bb(0x40); tmstop(); tmstart(); bb(0xC0); bb(0x3F); bb(0x06); bb(0x5B); bb(0x4F); tmstop(); tmstart(); bb(0x8F); tmstop(); Serial.println("J4_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J4', { forMs: 12000, selectTelemetry: ['tm1'], serialNeedle: 'J4_READY', telemetryMode: 'detail' });
    expect(((verdict.liveOop || {}).tm1 || {}).digits).toEqual([0x3f, 0x06, 0x5b, 0x4f]);
  });

  test('J5 Nokia5110 solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'nk1', type: 'openhw-nokia-5110', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA7', to: 'nk1:DN' }, { from: 'bp1:PA5', to: 'nk1:SCLK' }, { from: 'bp1:PA10', to: 'nk1:SCE' },
        { from: 'bp1:PA11', to: 'nk1:DC' }, { from: 'bp1:PA12', to: 'nk1:RST' }, { from: `bp1:${V3}`, to: 'nk1:VCC' }, { from: `bp1:${GND}`, to: 'nk1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'void nkcmd(uint8_t c) { digitalWrite(PA11, LOW); digitalWrite(PA10, LOW); SPI.transfer(c); digitalWrite(PA10, HIGH); }',
        'void setup() { Serial.begin(9600); Serial.println("J5_READY"); SPI.begin(); pinMode(PA10, OUTPUT); pinMode(PA11, OUTPUT); pinMode(PA12, OUTPUT); digitalWrite(PA12, LOW); delay(10); digitalWrite(PA12, HIGH); nkcmd(0x21); nkcmd(0xB8); nkcmd(0x04); nkcmd(0x14); nkcmd(0x20); nkcmd(0x0C); digitalWrite(PA11, HIGH); digitalWrite(PA10, LOW); for (int i = 0; i < 504; i++) SPI.transfer(0xFF); digitalWrite(PA10, HIGH); Serial.println("J5_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J5', { forMs: 12000, selectTelemetry: ['nk1'], serialNeedle: 'J5_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('J5_DONE');
    expect(/[^0]/.test(String(telem(verdict, 'nk1')?.details?.state?.fbStr || ''))).toBe(true);
  });

  test('J6 ePaper solo raw', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ep1', type: 'openhw-ePaperDisplay', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA7', to: 'ep1:DIN' }, { from: 'bp1:PA5', to: 'ep1:CLK' }, { from: 'bp1:PA15', to: 'ep1:CS' },
        { from: 'bp1:PB3', to: 'ep1:DC' }, { from: 'bp1:PB4', to: 'ep1:RST' }, { from: `bp1:${V3}`, to: 'ep1:VCC' }, { from: `bp1:${GND}`, to: 'ep1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'void wcmd(uint8_t c) { digitalWrite(PB3, LOW); digitalWrite(PA15, LOW); SPI.transfer(c); digitalWrite(PA15, HIGH); }',
        'void wdat(uint8_t d) { digitalWrite(PB3, HIGH); digitalWrite(PA15, LOW); SPI.transfer(d); digitalWrite(PA15, HIGH); }',
        'void setup() { Serial.begin(9600); Serial.println("J6_READY"); SPI.begin(); pinMode(PA15, OUTPUT); pinMode(PB3, OUTPUT); pinMode(PB4, OUTPUT); digitalWrite(PB4, LOW); delay(10); digitalWrite(PB4, HIGH); wcmd(0x24); for (int i = 0; i < 64; i++) wdat(0x00); Serial.println("J6_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J6', { forMs: 12000, selectTelemetry: ['ep1'], serialNeedle: 'J6_READY', telemetryMode: 'detail' });
    expect(Number(custom(telem(verdict, 'ep1')).ramPointer || 0)).toBeGreaterThanOrEqual(64);
  });

  test('J7 MAX98357 solo loop frames', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'max1', type: 'openhw-max98357', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB14', to: 'max1:BCLK' }, { from: 'bp1:PB15', to: 'max1:LRC' }, { from: 'bp1:PA8', to: 'max1:DIN' },
        { from: `bp1:${V3}`, to: 'max1:VIN' }, { from: `bp1:${GND}`, to: 'max1:GND' }, { from: 'max1:OUT+', to: 'bp1:PA0' },
      ],
      code: [
        'void frame(uint16_t s) { digitalWrite(PB15, LOW); for (int i = 15; i >= 0; i--) { digitalWrite(PA8, (s >> i) & 1); delayMicroseconds(200); digitalWrite(PB14, HIGH); delayMicroseconds(200); digitalWrite(PB14, LOW); } digitalWrite(PB15, HIGH); delayMicroseconds(200); }',
        'void setup() { Serial.begin(9600); Serial.println("J7_READY"); analogReadResolution(10); pinMode(PB14, OUTPUT); pinMode(PB15, OUTPUT); pinMode(PA8, OUTPUT); }',
        'void loop() { frame(0x8000); delay(300); Serial.print("MAXLO:"); Serial.println(analogRead(PA0)); frame(0x7FFF); delay(300); Serial.print("MAXHI:"); Serial.println(analogRead(PA0)); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J7', { forMs: 16000, selectTelemetry: ['max1'], serialNeedle: 'J7_READY', telemetryMode: 'detail' });
    const s = verdict.serial || '';
    const hi = [...s.matchAll(/MAXHI:(\d+)/g)].map((m) => Number(m[1]));
    console.log('J7 hi vals:', JSON.stringify(hi));
    expect(hi.some((v) => v > 600)).toBe(true);
  });

  test('J8 NeoPixel matrix solo browser', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB8', to: 'neo1:DIN' }, { from: `bp1:${V3}`, to: 'neo1:VCC' }, { from: `bp1:${GND}`, to: 'neo1:GND' },
      ],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        'Adafruit_NeoPixel p(8, PB8, NEO_GRB + NEO_KHZ800);',
        'void setup() { Serial.begin(9600); Serial.println("J8_READY"); p.begin(); p.setPixelColor(0, p.Color(255, 0, 0)); p.setPixelColor(1, p.Color(0, 255, 0)); p.show(); Serial.println("J8_SHOWN"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel\n',
    });
    const { verdict } = await runAndReport(page, 'J8', { forMs: 16000, selectTelemetry: ['neo1'], serialNeedle: 'J8_READY', telemetryMode: 'detail' });
    expect(Number(custom(telem(verdict, 'neo1')).activePixels || 0)).toBeGreaterThanOrEqual(2);
  });

  test('J9 NeoPixel solo BACKEND control', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB8', to: 'neo1:DIN' }, { from: `bp1:${V3}`, to: 'neo1:VCC' }, { from: `bp1:${GND}`, to: 'neo1:GND' },
      ],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        'Adafruit_NeoPixel p(8, PB8, NEO_GRB + NEO_KHZ800);',
        'void setup() { Serial.begin(9600); Serial.println("J9_READY"); p.begin(); p.setPixelColor(0, p.Color(255, 0, 0)); p.setPixelColor(1, p.Color(0, 255, 0)); p.show(); Serial.println("J9_SHOWN"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel\n',
    }, { block: false, mode: 'backend' });
    const { verdict, compile } = await runAndReport(page, 'J9', { forMs: 20000, selectTelemetry: ['neo1'], serialNeedle: 'J9_READY', telemetryMode: 'detail' });
    console.log('J9 compile:', JSON.stringify(compile?.compileSource), 'backendReq:', backendCompileRequests);
    expect(Number(custom(telem(verdict, 'neo1')).activePixels || 0)).toBeGreaterThanOrEqual(2);
  });

  test('J10 SD backend control', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA7', to: 'sd1:MOSI' }, { from: 'bp1:PA6', to: 'sd1:MISO' }, { from: 'bp1:PA5', to: 'sd1:SCK' },
        { from: 'bp1:PB12', to: 'sd1:CS' }, { from: `bp1:${V3}`, to: 'sd1:VCC' }, { from: `bp1:${GND}`, to: 'sd1:GND' },
      ],
      code: '#include <SPI.h>\n#include <SD.h>\nvoid setup(){Serial.begin(9600);Serial.println("J10_READY");if(!SD.begin(PB12)){Serial.println("SD_FAIL");return;}File f=SD.open("t.txt",FILE_WRITE);Serial.print("FOPEN_W:");Serial.println(!!f);if(!f){Serial.println("SD_FAIL");return;}f.println("sdhi");f.close();File r=SD.open("t.txt");Serial.print("FOPEN_R:");Serial.println(!!r);while(r.available())Serial.write(r.read());r.close();Serial.println("SD_DONE");}\nvoid loop(){Serial.println("SD_TICK");delay(2000);}\n',
      librariesTxt: 'SD\n',
    }, { block: false, mode: 'backend' });
    const { verdict, compile } = await runAndReport(page, 'J10', { forMs: 20000, selectTelemetry: ['sd1'], serialNeedle: 'J10_READY', telemetryMode: 'detail' });
    console.log('J10 compile:', JSON.stringify(compile?.compileSource), 'backendReq:', backendCompileRequests);
    expect(verdict.serial || '').toContain('SD_DONE');
  });

  test('J11 L293D solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'l29', type: 'openhw-l293d', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'l29:VCC1' }, { from: `bp1:${V3}`, to: 'l29:VCC2' }, { from: `bp1:${GND}`, to: 'l29:GND1' }, { from: `bp1:${GND}`, to: 'l29:GND2' },
        { from: `bp1:${GND}`, to: 'l29:GND3' }, { from: `bp1:${GND}`, to: 'l29:GND4' },
        { from: 'bp1:PA2', to: 'l29:EN1,2' }, { from: 'bp1:PB12', to: 'l29:IN1' }, { from: `bp1:${GND}`, to: 'l29:IN2' },
        { from: 'l29:OUT1', to: 'bp1:PA7' }, { from: 'l29:OUT2', to: 'bp1:PA6' },
        { from: `bp1:${V3}`, to: 'l29:EN3,4' }, { from: `bp1:${GND}`, to: 'l29:IN3' }, { from: `bp1:${GND}`, to: 'l29:IN4' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J11_READY"); analogReadResolution(10); pinMode(PA2, OUTPUT); pinMode(PB12, OUTPUT); digitalWrite(PA2, HIGH); digitalWrite(PB12, HIGH); delay(500); pinMode(PA7, INPUT); pinMode(PA6, INPUT);',
        'Serial.print("OUT1A:"); Serial.println(analogRead(PA7)); Serial.print("OUT2A:"); Serial.println(analogRead(PA6));',
        'digitalWrite(PB12, LOW); delay(500); Serial.print("OUT1B:"); Serial.println(analogRead(PA7)); Serial.println("J11_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J11', { forMs: 12000, selectTelemetry: ['l29'], serialNeedle: 'J11_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toMatch(/OUT1A:([9]\d\d|1023)/);
  });

  test('J12 LED chains + shield + analyzer solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 60 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 520, y: 60 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 60 },
        { id: 'd1', type: 'openhw-diode', attrs: {}, x: 560, y: 90 },
        { id: 'npn1', type: 'openhw-npn-transistor', attrs: {}, x: 520, y: 160 },
        { id: 'led2', type: 'openhw-led', attrs: { color: 'green' }, x: 600, y: 160 },
        { id: 'rb1', type: 'openhw-resistor', attrs: { value: '1000' }, x: 480, y: 160 },
        { id: 'r3', type: 'openhw-resistor', attrs: { value: '220' }, x: 560, y: 190 },
        { id: 'la1', type: 'openhw-logic-analyzer', attrs: {}, x: 700, y: 120 },
        { id: 'mon1', type: 'openhw-simulation-monitor', attrs: {}, x: 820, y: 200 },
      ],
      wires: [
        { from: 'bp1:PA4', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'd1:A' }, { from: 'd1:C', to: `bp1:${GND}` },
        { from: 'bp1:PA5', to: 'rb1:p1' }, { from: 'rb1:p2', to: 'npn1:B' }, { from: `bp1:${V3}`, to: 'npn1:C' },
        { from: 'npn1:E', to: 'r3:p1' }, { from: 'r3:p2', to: 'led2:A' }, { from: 'led2:K', to: `bp1:${GND}` },
        { from: 'bp1:PA4', to: 'la1:D0' }, { from: 'bp1:PA5', to: 'la1:D1' }, { from: `bp1:${GND}`, to: 'la1:GND' },
        { from: `bp1:${V3}`, to: 'mon1:VCC' }, { from: `bp1:${GND}`, to: 'mon1:GND' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J12_READY"); pinMode(PA4, OUTPUT); pinMode(PA5, OUTPUT); digitalWrite(PA4, HIGH); digitalWrite(PA5, HIGH); delay(2000); Serial.println("J12_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J12', { forMs: 12000, selectTelemetry: ['led1', 'led2', 'la1', 'mon1'], serialNeedle: 'J12_READY', telemetryMode: 'detail' });
    console.log('J12 led1 live:', JSON.stringify((verdict.liveOop || {}).led1), 'led2:', JSON.stringify((verdict.liveOop || {}).led2), 'la1:', JSON.stringify((verdict.liveOop || {}).la1));
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led2?.illuminated).toBe(true);
  });

  test('J13 74HC165 wide pulses', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sr165', type: 'openhw-74hc165', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'sr165:vcc' }, { from: `bp1:${GND}`, to: 'sr165:gnd' }, { from: `bp1:${GND}`, to: 'sr165:ce' },
        { from: `bp1:${V3}`, to: 'sr165:d7' }, { from: `bp1:${GND}`, to: 'sr165:d0' },
        { from: 'sr165:q7', to: 'bp1:PA5' }, { from: 'bp1:PA3', to: 'sr165:cp' }, { from: 'bp1:PA4', to: 'sr165:pl' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J13_READY"); pinMode(PA3, OUTPUT); pinMode(PA4, OUTPUT); pinMode(PA5, INPUT); delay(300);',
        'digitalWrite(PA4, LOW); delay(10); digitalWrite(PA4, HIGH); delay(10); Serial.print("Q7FIRST:"); Serial.println(digitalRead(PA5));',
        'for (int i = 0; i < 8; i++) { digitalWrite(PA3, HIGH); delay(10); Serial.print("QBIT:"); Serial.print(digitalRead(PA5)); digitalWrite(PA3, LOW); delay(10); } Serial.println(); Serial.println("J13_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J13', { forMs: 10000, selectTelemetry: ['sr165'], serialNeedle: 'J13_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toContain('Q7FIRST:1');
  });

  test('J14 RGB LED on PA8 PWM', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rgb1', type: 'openhw-rgb-led', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA8', to: 'rgb1:R' }, { from: `bp1:${GND}`, to: 'rgb1:COM' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J14_READY"); analogWrite(PA8, 255); delay(1000); Serial.println("J14_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J14', { forMs: 10000, selectTelemetry: ['rgb1'], serialNeedle: 'J14_READY', telemetryMode: 'detail' });
    expect(Number(((verdict.liveOop || {}).rgb1 || {}).r ?? -1)).toBe(255);
  });

  test('J15 SHT31 repeated-start variant', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sht1', type: 'openhw-sht31', attrs: { temperature: '24.5', humidity: '48.0', address: '0x44' }, x: 400, y: 120 },
      ],
      wires: I2C_W('sht1', 'VCC', 'GND'),
      code: [
        '#include <Wire.h>',
        'void setup() { Serial.begin(9600); Serial.println("J15_READY"); Wire.begin(); delay(300); }',
        'void loop() { Wire.beginTransmission(0x44); Wire.write(0x2C); Wire.write(0x06); Wire.endTransmission(false); delay(300); Wire.requestFrom(0x44, 6); Serial.print("SHT:"); for (int i = 0; i < 6; i++) { Serial.print(Wire.read(), HEX); Serial.print(","); } Serial.println(); delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J15', { forMs: 12000, selectTelemetry: ['sht1'], serialNeedle: 'J15_READY', telemetryMode: 'detail' });
    expect(verdict.serial || '').toMatch(/SHT:65,AB,B5,7A,E1,A4/);
  });

  test('J16 HX711 wide SCK', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: '2.5' }, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'hx1:VCC' }, { from: `bp1:${GND}`, to: 'hx1:GND' }, { from: 'hx1:DT', to: 'bp1:PB0' }, { from: 'hx1:SCK', to: 'bp1:PB1' },
      ],
      code: [
        'long rdHX() { unsigned long t0 = millis(); while (digitalRead(PB0) == HIGH) { if (millis() - t0 > 5000) return -1; } long v = 0; for (int i = 0; i < 24; i++) { digitalWrite(PB1, HIGH); delayMicroseconds(100); v = (v << 1) | digitalRead(PB0); digitalWrite(PB1, LOW); delayMicroseconds(100); } digitalWrite(PB1, HIGH); delayMicroseconds(100); digitalWrite(PB1, LOW); return v; }',
        'void setup() { Serial.begin(9600); Serial.println("J16_READY"); pinMode(PB1, OUTPUT); pinMode(PB0, INPUT); delay(1000); }',
        'void loop() { Serial.print("HX:"); Serial.println(rdHX()); delay(2000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J16', { forMs: 18000, selectTelemetry: ['hx1'], serialNeedle: 'J16_READY', telemetryMode: 'detail' });
    const vals = [...(verdict.serial || '').matchAll(/HX:(-?\d+)/g)].map((m) => Number(m[1]));
    console.log('J16 vals:', JSON.stringify(vals));
    expect(vals.some((v) => v > 1000)).toBe(true);
  });

  test('J17 HC-SR04 wide TRIG', async ({ page }) => {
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
        'void setup() { Serial.begin(9600); Serial.println("J17_READY"); pinMode(PA2, OUTPUT); pinMode(PA3, INPUT); }',
        'void loop() { digitalWrite(PA2, LOW); delayMicroseconds(10); digitalWrite(PA2, HIGH); delayMicroseconds(100); digitalWrite(PA2, LOW); unsigned long e = pulseIn(PA3, HIGH); Serial.print("ECHO_US:"); Serial.println(e); delay(1500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J17', { forMs: 18000, selectTelemetry: ['sr1'], serialNeedle: 'J17_READY', telemetryMode: 'detail' });
    const es = [...(verdict.serial || '').matchAll(/ECHO_US:(\d+)/g)].map((m) => Number(m[1]));
    console.log('J17 echos:', JSON.stringify(es));
    expect(es.some((e) => e > 1000 && e < 20000)).toBe(true);
  });

  test('J18 DS18B20 solo retry-search loop', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 120 },
        { id: 'rp1', type: 'openhw-resistor', attrs: { value: '4700' }, x: 300, y: 300 },
      ],
      wires: [
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
        { from: `bp1:${V3}`, to: 'rp1:p1' }, { from: 'rp1:p2', to: 'ds1:DQ' },
      ],
      code: [
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'OneWire ow(PA1); DallasTemperature sensors(&ow);',
        'void setup() { Serial.begin(9600); Serial.println("J18_READY"); sensors.begin(); }',
        'void loop() { sensors.requestTemperatures(); Serial.print("DST:"); Serial.print(sensors.getTempCByIndex(0)); Serial.print(" N:"); Serial.println(sensors.getDeviceCount()); delay(2000); }',
      ].join('\n'),
      librariesTxt: 'OneWire\nDallasTemperature\n',
    });
    const { verdict } = await runAndReport(page, 'J18', { forMs: 20000, selectTelemetry: ['ds1'], serialNeedle: 'DST:', telemetryMode: 'detail' });
    const t = Number(/DST:(-?[0-9.]+)/.exec(verdict.serial || '')?.[1] ?? NaN);
    expect(t).toBeGreaterThan(15); expect(t).toBeLessThan(35);
  });

  test('J19 Servo solo TIM PWM angle', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'sv1', type: 'openhw-servo', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA0', to: 'sv1:PWM' }, { from: `bp1:${V3}`, to: 'sv1:V+' }, { from: `bp1:${GND}`, to: 'sv1:GND' },
      ],
      code: [
        '#include <Servo.h>',
        'Servo s;',
        'void setup() { Serial.begin(9600); Serial.println("J19_READY"); s.attach(PA0); s.write(90); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
      librariesTxt: 'Servo\n',
    });
    const { verdict } = await runAndReport(page, 'J19', { forMs: 14000, selectTelemetry: ['sv1'], serialNeedle: 'J19_READY', telemetryMode: 'detail' });
    const live = (verdict.liveOop || {}).sv1 || {};
    console.log('J19 servo live:', JSON.stringify(live).slice(0, 600));
    expect(Number(live.angle ?? NaN)).toBeGreaterThan(60);
    expect(Number(live.angle ?? NaN)).toBeLessThan(120);
  });

  test('J20 Buzzer tone solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA8', to: 'bz1:SIG' }, { from: `bp1:${GND}`, to: 'bz1:GND' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J20_READY"); tone(PA8, 440); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J20', { forMs: 12000, selectTelemetry: ['bz1'], serialNeedle: 'J20_READY', telemetryMode: 'detail' });
    const live = (verdict.liveOop || {}).bz1 || {};
    console.log('J20 buzzer live:', JSON.stringify(live).slice(0, 500), 'custom:', JSON.stringify(custom(telem(verdict, 'bz1'))).slice(0, 300));
    expect(Number(live.frequency ?? custom(telem(verdict, 'bz1')).frequency ?? 0)).toBeGreaterThan(100);
  });

  test('J21 Rotary encoder quadrature edges', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rot1', type: 'openhw-rotary-encoder', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA11', to: 'rot1:CLK' }, { from: 'bp1:PA12', to: 'rot1:DT' }, { from: 'bp1:PA15', to: 'rot1:SW' },
        { from: `bp1:${V3}`, to: 'rot1:VCC' }, { from: `bp1:${GND}`, to: 'rot1:GND' },
      ],
      code: [
        'int lastClk = -1; int edges = 0;',
        'void setup() { Serial.begin(9600); Serial.println("J21_READY"); pinMode(PA11, INPUT); pinMode(PA12, INPUT); pinMode(PA15, INPUT); }',
        'void loop() { int c = digitalRead(PA11); if (lastClk >= 0 && c != lastClk) { edges++; Serial.print("CLKEDGE:"); Serial.println(edges); } lastClk = c; delay(30); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J21', {
      forMs: 14000, selectTelemetry: ['rot1'], serialNeedle: 'J21_READY', telemetryMode: 'detail',
      events: [
        { compId: 'rot1', afterMs: 3000, event: 'rotate-cw' },
        { compId: 'rot1', afterMs: 4000, event: 'rotate-cw' },
        { compId: 'rot1', afterMs: 5000, event: 'rotate-ccw' },
      ],
    });
    const n = Number(/CLKEDGE:(\d+)/.exec(verdict.serial || '')?.[1] ?? 0);
    console.log('J21 clk edges:', n, 'rot live:', JSON.stringify((verdict.liveOop || {}).rot1).slice(0, 400));
    expect(n).toBeGreaterThanOrEqual(2);
  });

  test('J22 Charger + battery power path', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'chg1', type: 'openhw-charger', attrs: {}, x: 400, y: 120 },
        { id: 'bat1', type: 'openhw-battery', attrs: {}, x: 400, y: 240 },
      ],
      wires: [
        { from: 'bp1:5V', to: 'chg1:IN+' }, { from: `bp1:${GND}`, to: 'chg1:IN-' },
        { from: 'chg1:BAT+', to: 'bat1:VCC' }, { from: 'chg1:BAT-', to: 'bat1:GND' },
        { from: 'bat1:VCC', to: 'bp1:PA0' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J22_READY"); analogReadResolution(10); delay(1500); Serial.print("BATPA0:"); Serial.println(analogRead(PA0)); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J22', { forMs: 10000, selectTelemetry: ['chg1', 'bat1'], serialNeedle: 'J22_READY', telemetryMode: 'detail' });
    console.log('J22 chg custom:', JSON.stringify(custom(telem(verdict, 'chg1'))).slice(0, 300), 'bat live:', JSON.stringify((verdict.liveOop || {}).bat1).slice(0, 300));
    expect(Number(/BATPA0:(\d+)/.exec(verdict.serial || '')?.[1] ?? 0)).toBeGreaterThan(800);
  });

  test('J23 Raindrop pad analog', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rp1', type: 'openhw-raindrop-pad', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: 'rp1:AOUT', to: 'bp1:PA0' }, { from: 'rp1:GND', to: `bp1:${GND}` },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J23_READY"); analogReadResolution(10); delay(500); Serial.print("PAD:"); Serial.println(analogRead(PA0)); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J23', { forMs: 10000, selectTelemetry: ['rp1'], serialNeedle: 'J23_READY', telemetryMode: 'detail' });
    const v = Number(/PAD:(\d+)/.exec(verdict.serial || '')?.[1] ?? NaN);
    console.log('J23 pad live:', JSON.stringify((verdict.liveOop || {}).rp1).slice(0, 400));
    expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1023);
  });

  test('J24 TB6612FNG solo DC drive', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'tb1', type: 'openhw-tb6612fng', attrs: {}, x: 400, y: 120 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'tb1:VM' }, { from: `bp1:${V3}`, to: 'tb1:VCC' }, { from: `bp1:${GND}`, to: 'tb1:GND' },
        { from: 'bp1:PB10', to: 'tb1:STBY' }, { from: 'bp1:PB11', to: 'tb1:PWMA' }, { from: 'bp1:PB12', to: 'tb1:AIN1' },
        { from: `bp1:${GND}`, to: 'tb1:AIN2' }, { from: 'tb1:AO1', to: 'bp1:PA1' }, { from: 'tb1:AO2', to: 'bp1:PA2' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J24_READY"); analogReadResolution(10); pinMode(PB10, OUTPUT); pinMode(PB11, OUTPUT); pinMode(PB12, OUTPUT); digitalWrite(PB10, HIGH); analogWrite(PB11, 255); digitalWrite(PB12, HIGH); delay(1500); pinMode(PA1, INPUT); pinMode(PA2, INPUT); Serial.print("AO1:"); Serial.println(analogRead(PA1)); Serial.print("AO2:"); Serial.println(analogRead(PA2)); Serial.println("J24_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J24', { forMs: 12000, selectTelemetry: ['tb1'], serialNeedle: 'J24_READY', telemetryMode: 'detail' });
    console.log('J24 tb live:', JSON.stringify((verdict.liveOop || {}).tb1).slice(0, 600));
    expect(Number(/AO1:(\d+)/.exec(verdict.serial || '')?.[1] ?? 0)).toBeGreaterThan(800);
  });

  test('J25 L298N motor-driver + DC motor solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'md1', type: 'openhw-motor-driver', attrs: {}, x: 400, y: 120 },
        { id: 'mot1', type: 'openhw-motor', attrs: {}, x: 560, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'md1:ENA' }, { from: 'bp1:PB13', to: 'md1:IN1' }, { from: 'bp1:PB14', to: 'md1:IN2' },
        { from: 'bp1:PB15', to: 'md1:IN3' }, { from: 'bp1:PA8', to: 'md1:IN4' }, { from: 'bp1:PA9', to: 'md1:ENB' },
        { from: 'bp1:5V', to: 'md1:12V' }, { from: `bp1:${GND}`, to: 'md1:GND' }, { from: `bp1:${V3}`, to: 'md1:5V' },
        { from: 'md1:OUT1', to: 'mot1:1' }, { from: 'md1:OUT2', to: 'mot1:2' }, { from: 'md1:OUT1', to: 'bp1:PA0' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J25_READY"); analogReadResolution(10); pinMode(PB12, OUTPUT); pinMode(PB13, OUTPUT); pinMode(PB14, OUTPUT); digitalWrite(PB12, HIGH); digitalWrite(PB13, HIGH); digitalWrite(PB14, LOW); delay(1500); pinMode(PA0, INPUT); Serial.print("OUT1:"); Serial.println(analogRead(PA0)); Serial.println("J25_DONE"); }',
        'void loop() { delay(1000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J25', { forMs: 12000, selectTelemetry: ['md1', 'mot1'], serialNeedle: 'J25_READY', telemetryMode: 'detail' });
    console.log('J25 md live:', JSON.stringify((verdict.liveOop || {}).md1).slice(0, 500), 'mot:', JSON.stringify((verdict.liveOop || {}).mot1).slice(0, 300));
    expect(Number(/OUT1:(\d+)/.exec(verdict.serial || '')?.[1] ?? 0)).toBeGreaterThan(400);
  });

  test('J26 DS18B20 raw OneWire search', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 120 },
        { id: 'rp1', type: 'openhw-resistor', attrs: { value: '4700' }, x: 300, y: 300 },
      ],
      wires: [
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
        { from: `bp1:${V3}`, to: 'rp1:p1' }, { from: 'rp1:p2', to: 'ds1:DQ' },
      ],
      code: [
        '#include <OneWire.h>',
        'OneWire ow(PA1); uint8_t addr[8];',
        'void setup() { Serial.begin(9600); Serial.println("J26_READY"); }',
        'void loop() {',
        'uint8_t rst = ow.reset(); Serial.print("RESETPRESENT:"); Serial.println(rst);',
        'ow.reset_search(); int found = ow.search(addr); Serial.print("FOUND:"); Serial.println(found);',
        'if (found) { Serial.print("ADDR0:"); Serial.println(addr[0], HEX);',
        'ow.reset(); ow.select(addr); ow.write(0x44, 1); delay(1000);',
        'ow.reset(); ow.select(addr); ow.write(0xBE); byte b[9]; for (int i = 0; i < 9; i++) b[i] = ow.read();',
        'int raw = (b[1] << 8) | b[0]; Serial.print("TEMP:"); Serial.println(raw / 16.0, 2); }',
        'delay(2000); }',
      ].join('\n'),
      librariesTxt: 'OneWire\n',
    });
    const { verdict } = await runAndReport(page, 'J26', { forMs: 20000, selectTelemetry: ['ds1'], serialNeedle: 'J26_READY', telemetryMode: 'detail' });
    console.log('J26 ow:', JSON.stringify((verdict.liveOop || {}).ds1).slice(0, 500));
    expect(verdict.serial || '').toContain('FOUND:1');
    expect(verdict.serial || '').toContain('TEMP:25.00');
  });

  test('J27 DS18B20 guest DQ timeline diag', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 120 },
        { id: 'rp1', type: 'openhw-resistor', attrs: { value: '4700' }, x: 300, y: 300 },
      ],
      wires: [
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
        { from: `bp1:${V3}`, to: 'rp1:p1' }, { from: 'rp1:p2', to: 'ds1:DQ' },
      ],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J27_READY"); }',
        'void loop() {',
        'pinMode(PA1, OUTPUT); digitalWrite(PA1, LOW); delayMicroseconds(480); pinMode(PA1, INPUT_PULLUP);',
        'Serial.print("TL:"); for (int i = 0; i < 40; i++) { Serial.print(digitalRead(PA1) ? 1 : 0); delayMicroseconds(10); } Serial.println();',
        'delay(2000); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J27', { forMs: 14000, selectTelemetry: ['ds1'], serialNeedle: 'TL:', telemetryMode: 'detail' });
    console.log('J27 ow:', JSON.stringify((verdict.liveOop || {}).ds1).slice(0, 500));
    expect(verdict.serial || '').toMatch(/TL:1[01]*0{5,}1/);
  });

  test('J28 PA1 toggle hook diag', async ({ page }) => {
    await boot(page, {
      components: [{ id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 }],
      wires: [],
      code: [
        'void setup() { Serial.begin(9600); Serial.println("J28_READY"); pinMode(PA1, OUTPUT); }',
        'void loop() { digitalWrite(PA1, HIGH); delay(500); digitalWrite(PA1, LOW); delay(500); }',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'J28', { forMs: 8000, selectTelemetry: [], serialNeedle: 'J28_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
  });

  test('J29 DS18B20 skip-ROM scratchpad read', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 120 },
        { id: 'rp1', type: 'openhw-resistor', attrs: { value: '4700' }, x: 300, y: 300 },
      ],
      wires: [
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
        { from: `bp1:${V3}`, to: 'rp1:p1' }, { from: 'rp1:p2', to: 'ds1:DQ' },
      ],
      code: [
        '#include <OneWire.h>',
        'OneWire ow(PA1);',
        'void setup() { Serial.begin(9600); Serial.println("J29_READY"); }',
        'void loop() {',
        'uint8_t rst = ow.reset(); Serial.print("RST:"); Serial.println(rst);',
        'ow.write(0xCC); ow.write(0x44, 1); delay(1000);',
        'ow.reset(); ow.write(0xCC); ow.write(0xBE);',
        'Serial.print("SCRATCH:"); for (int i = 0; i < 9; i++) { Serial.print(ow.read(), HEX); Serial.print(","); } Serial.println();',
        'delay(2000); }',
      ].join('\n'),
      librariesTxt: 'OneWire\n',
    });
    const { verdict } = await runAndReport(page, 'J29', { forMs: 24000, selectTelemetry: ['ds1'], serialNeedle: 'SCRATCH:', telemetryMode: 'detail' });
    console.log('J29 ow:', JSON.stringify((verdict.liveOop || {}).ds1).slice(0, 500));
    // 25.00C scratchpad: raw 400 = 0x0190 -> 90,01,4B,46,7F,FF,0C,10,CRC 33
    expect(verdict.serial || '').toMatch(/SCRATCH:90,1,4B,46,7F,FF,C,10,33/i);
  });
});
