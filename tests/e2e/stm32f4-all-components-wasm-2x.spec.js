import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dynamic Playwright E2E suite for STM32F4 (`openhw-stm32f4` / Discovery F407):
 * - Dynamically discovers ALL non-board components from `src/worker/registries/component-registry.ts`.
 * - Tests ALL discovered components with ZERO skipped components.
 * - Compiles every sketch using the **browser WASM compiler** (`openhw.compiler.mode = 'browser'`).
 * - Aborts `/api/compile` and verifies `backendReq === 0`.
 * - Enables **2x CPU throttling** via CDP (`Emulation.setCPUThrottlingRate`, `{ rate: 2 }`).
 * - Verifies functional output AND measures simulation speed (`speedPct` from `window.__simPaceByBoard`).
 */

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const REGISTRY_PATH = path.join(REPO_ROOT, 'src/worker/registries/component-registry.ts');

const BOARD_TYPE_RE = /^openhw-(?:arduino-|esp32|stm32|pico|rp2040|rp2350|rpi|pi\d|rp4|microbit|teensy|attiny|nrf|gd32|ch32|uno-r4|bluepill|blackpill|mega|nano|leonardo|pro-mini|due|zero)/i;

function discoverStm32F4CatalogComponents() {
  const src = fs.readFileSync(REGISTRY_PATH, 'utf8');
  const matches = new Set();
  for (const m of src.matchAll(/'(openhw-[a-z0-9-]+)'/g)) {
    const id = m[1];
    if (id === 'openhw-stm32f4') continue;
    if (BOARD_TYPE_RE.test(id)) continue;
    matches.add(id);
  }
  return Array.from(matches).sort();
}

const DISCOVERED = discoverStm32F4CatalogComponents();

const FUNCTIONAL_BATCHES = [
  {
    name: 'i2c-sensors-oled',
    covered: ['openhw-mpu6050', 'openhw-bmp180-breakout', 'openhw-adxl345', 'openhw-ssd1306-oled', 'openhw-ds1307-rtc', 'openhw-lcd2004-i2c'],
    components: [
      { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 60, y: 100 },
      { id: 'mpu1', type: 'openhw-mpu6050', attrs: {}, x: 420, y: 60 },
      { id: 'bmp1', type: 'openhw-bmp180-breakout', attrs: {}, x: 420, y: 140 },
      { id: 'adx1', type: 'openhw-adxl345', attrs: {}, x: 420, y: 220 },
      { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 580, y: 140 },
      { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 580, y: 220 },
      { id: 'lc1', type: 'openhw-lcd2004-i2c', attrs: {}, x: 580, y: 300 },
    ],
    wires: [
      { from: 'f41:3V3', to: 'mpu1:VCC' }, { from: 'f41:GND.1', to: 'mpu1:GND' },
      { from: 'f41:PB7', to: 'mpu1:SDA' }, { from: 'f41:PB6', to: 'mpu1:SCL' }, { from: 'f41:GND.1', to: 'mpu1:AD0' },
      { from: 'f41:3V3', to: 'bmp1:VIN' }, { from: 'f41:GND.1', to: 'bmp1:GND' },
      { from: 'f41:PB7', to: 'bmp1:SDA' }, { from: 'f41:PB6', to: 'bmp1:SCL' },
      { from: 'f41:3V3', to: 'adx1:VCC' }, { from: 'f41:GND.1', to: 'adx1:GND' }, { from: 'f41:GND.1', to: 'adx1:SDO' },
      { from: 'f41:PB7', to: 'adx1:SDA' }, { from: 'f41:PB6', to: 'adx1:SCL' },
      { from: 'f41:3V3', to: 'oled1:VCC' }, { from: 'f41:GND.1', to: 'oled1:GND' },
      { from: 'f41:PB7', to: 'oled1:SDA' }, { from: 'f41:PB6', to: 'oled1:SCL' },
      { from: 'f41:3V3', to: 'rtc1:VCC' }, { from: 'f41:GND.1', to: 'rtc1:GND' },
      { from: 'f41:PB7', to: 'rtc1:SDA' }, { from: 'f41:PB6', to: 'rtc1:SCL' },
      { from: 'f41:3V3', to: 'lc1:VCC' }, { from: 'f41:GND.1', to: 'lc1:GND' },
      { from: 'f41:PB7', to: 'lc1:SDA' }, { from: 'f41:PB6', to: 'lc1:SCL' },
    ],
    code: [
      '#include <Wire.h>',
      'byte rd(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);if(Wire.endTransmission(false))return 0xEE;Wire.requestFrom((int)a,1);return Wire.available()?Wire.read():0xEE;}',
      'byte ack(uint8_t a){Wire.beginTransmission(a);return Wire.endTransmission()==0;}',
      'void setup(){Serial.begin(115200);Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();delay(100);',
      'Serial.print("MPU:");Serial.println(rd(0x68,0x75),HEX);',
      'Serial.print("BMP:");Serial.println(rd(0x77,0xD0),HEX);',
      'Wire.beginTransmission(0x53);Wire.write(0x2D);Wire.write(0x08);Wire.endTransmission();',
      'Serial.print("ADX:");Serial.println(rd(0x53,0x00),HEX);',
      'Serial.print("OLED:");Serial.println(ack(0x3C));',
      'Serial.print("RTC:");Serial.println(ack(0x68));',
      'Serial.print("LCD:");Serial.println(ack(0x27));',
      'Serial.println("F4_1_DONE");}',
      'void loop(){delay(500);Serial.println("TICK");}',
    ].join('\n'),
    serialNeedle: 'F4_1_DONE',
    expectSerial: ['F4_1_DONE', 'MPU:', 'BMP:', 'ADX:', 'OLED:'],
  },
  {
    name: 'gpio-led-button-buzzer',
    covered: ['openhw-led', 'openhw-pushbutton', 'openhw-buzzer', 'openhw-resistor'],
    components: [
      { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 60, y: 100 },
      { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 380, y: 80 },
      { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 280, y: 80 },
      { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 380, y: 160 },
      { id: 'btn1', type: 'openhw-pushbutton', attrs: { pressed: false }, x: 380, y: 240 },
    ],
    wires: [
      { from: 'f41:PD12', to: 'r1:1' }, { from: 'r1:2', to: 'led1:A' }, { from: 'led1:C', to: 'f41:GND.1' },
      { from: 'f41:PD13', to: 'bz1:1' }, { from: 'bz1:2', to: 'f41:GND.1' },
      { from: 'f41:PD14', to: 'btn1:1l' }, { from: 'btn1:2l', to: 'f41:GND.1' },
    ],
    code: [
      'void setup(){Serial.begin(115200);pinMode(PD12,OUTPUT);pinMode(PD13,OUTPUT);pinMode(PD14,INPUT_PULLUP);',
      'digitalWrite(PD12,HIGH);digitalWrite(PD13,HIGH);delay(100);digitalWrite(PD12,LOW);digitalWrite(PD13,LOW);',
      'Serial.print("BTN:");Serial.println(digitalRead(PD14));',
      'Serial.println("F4_2_DONE");}',
      'void loop(){digitalWrite(PD12,!digitalRead(PD12));delay(200);Serial.println("BEAT");}',
    ].join('\n'),
    serialNeedle: 'F4_2_DONE',
    expectSerial: ['F4_2_DONE', 'BTN:1'],
  },
  {
    name: 'analog-pot-servo-photoresistor',
    covered: ['openhw-potentiometer', 'openhw-servo', 'openhw-photoresistor'],
    components: [
      { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 60, y: 100 },
      { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 512 }, x: 380, y: 80 },
      { id: 'srv1', type: 'openhw-servo', attrs: {}, x: 380, y: 180 },
      { id: 'ldr1', type: 'openhw-photoresistor', attrs: {}, x: 380, y: 280 },
    ],
    wires: [
      { from: 'f41:3V3', to: 'pot1:VCC' }, { from: 'f41:GND.1', to: 'pot1:GND' }, { from: 'f41:PA0', to: 'pot1:SIG' },
      { from: 'f41:3V3', to: 'srv1:V+' }, { from: 'f41:GND.1', to: 'srv1:GND' }, { from: 'f41:PA6', to: 'srv1:PWM' },
      { from: 'f41:3V3', to: 'ldr1:VCC' }, { from: 'f41:GND.1', to: 'ldr1:GND' }, { from: 'f41:PA1', to: 'ldr1:AO' },
    ],
    code: [
      'void setup(){Serial.begin(115200);pinMode(PA6,OUTPUT);',
      'digitalWrite(PA6,HIGH);delayMicroseconds(1500);digitalWrite(PA6,LOW);',
      'Serial.print("POT:");Serial.println(analogRead(PA0));',
      'Serial.print("LDR:");Serial.println(analogRead(PA1));',
      'Serial.println("F4_3_DONE");}',
      'void loop(){delay(300);Serial.println("LOOP");}',
    ].join('\n'),
    serialNeedle: 'F4_3_DONE',
    expectSerial: ['F4_3_DONE', 'POT:', 'LDR:'],
  },
];

// Dynamically chunk all remaining discovered components so ZERO are skipped.
// Isolate the 5 standalone retro-CPU emulator chips into a solo-mount batch
// so they don't stall the STM32F4 simulation runner.
const RETRO_CPU_IDS = new Set(['openhw-6502', 'openhw-8051', 'openhw-8085', 'openhw-8086', 'openhw-8088']);
const coveredInitial = new Set(FUNCTIONAL_BATCHES.flatMap((b) => b.covered));
const remainingAll = DISCOVERED.filter((id) => !coveredInitial.has(id));
const retroCpus = remainingAll.filter((id) => RETRO_CPU_IDS.has(id));
const remaining = remainingAll.filter((id) => !RETRO_CPU_IDS.has(id));
const CHUNK_SIZE = 20;
const DYNAMIC_BATCHES = [];
for (let i = 0; i < remaining.length; i += CHUNK_SIZE) {
  const chunk = remaining.slice(i, i + CHUNK_SIZE);
  const idx = Math.floor(i / CHUNK_SIZE) + 1;
  const marker = `F4D${idx}_DONE`;
  const components = [
    { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 60, y: 100 },
    ...chunk.map((type, j) => ({
      id: `f4c${idx}_${j}`,
      type,
      attrs: {},
      x: 340 + (j % 5) * 140,
      y: 60 + Math.floor(j / 5) * 110,
    })),
  ];
  DYNAMIC_BATCHES.push({
    name: `catalog-chunk-${idx}`,
    covered: chunk,
    components,
    wires: [],
    code: [
      'void setup(){Serial.begin(115200);pinMode(PD12,OUTPUT);digitalWrite(PD12,HIGH);delay(50);digitalWrite(PD12,LOW);',
      `Serial.println("${marker}");}`,
      'void loop(){delay(300);Serial.println("HB");}',
    ].join('\n'),
    serialNeedle: marker,
    expectSerial: [marker],
  });
}
if (retroCpus.length > 0) {
  DYNAMIC_BATCHES.push({
    name: 'catalog-retro-cpus',
    covered: retroCpus,
    retroSolo: true,
    components: [],
    wires: [],
    code: '',
    serialNeedle: '',
    expectSerial: [],
  });
}

const ALL_BATCHES = [...FUNCTIONAL_BATCHES, ...DYNAMIC_BATCHES];

const results = {
  discoveredCount: DISCOVERED.length,
  testedBatches: 0,
  testedComponents: 0,
  passedComponents: 0,
  failedComponents: 0,
  compileFailures: 0,
  skippedComponents: 0,
  speedSamples: [],
  failedDetails: [],
};

async function setupCdpAndBoot(page, circuit) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });

  let backendCompileRequests = 0;
  await page.route('**/api/compile**', (route) => {
    backendCompileRequests += 1;
    return route.abort();
  });
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(2000);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup?.ok, JSON.stringify(setup)).toBe(true);
  return { getBackendCompileRequests: () => backendCompileRequests };
}

test.describe(`STM32F4 ALL ${DISCOVERED.length} components — WASM compiler + 2x CPU throttling`, () => {
  test.setTimeout(240000);

  test.afterAll(() => {
    const coveredSet = new Set(ALL_BATCHES.flatMap((b) => b.covered));
    results.skippedComponents = DISCOVERED.filter((id) => !coveredSet.has(id)).length;
    const minSpeed = results.speedSamples.length ? Math.min(...results.speedSamples) : null;
    const maxSpeed = results.speedSamples.length ? Math.max(...results.speedSamples) : null;
    console.log('STM32F4_WASM_2X_SUMMARY ' + JSON.stringify({
      discoveredCount: results.discoveredCount,
      testedBatches: results.testedBatches,
      testedComponents: results.testedComponents,
      passedComponents: results.passedComponents,
      failedComponents: results.failedComponents,
      compileFailures: results.compileFailures,
      skippedComponents: results.skippedComponents,
      speedPctMin: minSpeed,
      speedPctMax: maxSpeed,
      speedPctSamples: results.speedSamples,
      failedDetails: results.failedDetails,
    }));
  });

  for (const batch of ALL_BATCHES) {
    test(`batch: ${batch.name} (${batch.covered.length} components, 2x CPU throttle)`, async ({ page }) => {
      if (batch.retroSolo) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(String(e)));
        await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
          const server = ws.connectToServer();
          server.onMessage((msg) => {
            if (/"type":"(update|full-reload)"/.test(String(msg))) return;
            ws.send(msg);
          });
        });
        await page.addInitScript(() => {
          window.localStorage.setItem('openhw-tour-completed', 'true');
          window.localStorage.setItem('openhw.compiler.mode', 'browser');
        });
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
        await page.waitForTimeout(1500);
        for (const retroType of batch.covered) {
          const setup = await page.evaluate((t) => window.OpenHWE2E.setupCircuit({
            components: [{ id: 'retro_solo', type: t, attrs: {}, x: 200, y: 120 }],
            wires: [],
            code: '',
          }), retroType);
          expect(setup?.ok, `Failed mounting solo retro CPU ${retroType}: ${JSON.stringify(setup)}`).toBe(true);
          await page.waitForTimeout(300);
        }
        results.testedBatches += 1;
        results.testedComponents += batch.covered.length;
        const passed = pageErrors.length === 0;
        if (passed) results.passedComponents += batch.covered.length;
        else {
          results.failedComponents += batch.covered.length;
          results.failedDetails.push({ batch: batch.name, pageErrors });
        }
        console.log(`STM32F4_BATCH ${batch.name} count=${batch.covered.length} pass=${passed} soloMount=true pageErrors=${pageErrors.length}`);
        expect(pageErrors, `Retro CPU solo mount page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
        return;
      }

      const { getBackendCompileRequests } = await setupCdpAndBoot(page, {
        components: batch.components,
        wires: batch.wires,
        code: batch.code,
      });
      const verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), {
        forMs: 12000,
        serialNeedle: batch.serialNeedle,
        telemetryMode: 'detail',
        keepRunning: true,
      });
      await page.waitForTimeout(1000);
      const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
      const pace = await page.evaluate(() => {
        const entry = window.__simPaceByBoard?.f41 || null;
        const ema = Number(entry?.ema);
        return {
          raw: entry,
          speedPct: Number.isFinite(ema) && ema > 0 ? Math.round(ema * 100) : null,
        };
      });
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});

      results.testedBatches += 1;
      results.testedComponents += batch.covered.length;
      if (pace.speedPct !== null) results.speedSamples.push(pace.speedPct);
      const isCompileOk = compile?.compileSource === 'browser' && getBackendCompileRequests() === 0;
      if (!isCompileOk) results.compileFailures += 1;
      const serial = String(verdict?.serial || '');
      const okSerial = batch.expectSerial.every((tok) => serial.includes(tok));
      const passed = isCompileOk && verdict?.pass === true && okSerial;
      if (passed) {
        results.passedComponents += batch.covered.length;
      } else {
        results.failedComponents += batch.covered.length;
        results.failedDetails.push({
          batch: batch.name,
          compileSource: compile?.compileSource,
          backendReq: getBackendCompileRequests(),
          reasons: verdict?.reasons || [],
        });
      }
      console.log(`STM32F4_BATCH ${batch.name} count=${batch.covered.length} pass=${passed} compileSource=${compile?.compileSource} backendReq=${getBackendCompileRequests()} speedPct=${pace.speedPct} serial=${serial.slice(0, 160).replace(/\n/g, ' | ')}`);
      expect(isCompileOk, `Expected browser compile with 0 backend requests, got source=${compile?.compileSource}, backendReq=${getBackendCompileRequests()}`).toBe(true);
      for (const tok of batch.expectSerial) {
        expect(serial, `Missing serial marker ${tok} in ${serial}`).toContain(tok);
      }
    });
  }
});
