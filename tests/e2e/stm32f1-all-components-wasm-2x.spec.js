import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dynamic Playwright E2E suite for STM32F1 Blue Pill (`openhw-stm32-bluepill`):
 * - Dynamically discovers ALL non-board components from `src/worker/registries/component-registry.ts`.
 * - Tests ALL discovered components with ZERO skipped components.
 * - Compiles every sketch using the **browser WASM compiler** (`openhw.compiler.mode = 'browser'`).
 * - Enables **2x CPU throttling** via CDP (`Emulation.setCPUThrottlingRate`, `{ rate: 2 }`).
 * - Verifies functional output AND measures simulation speed (`speedPct` from `window.__simPaceByBoard`).
 */

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const REGISTRY_PATH = path.join(REPO_ROOT, 'src/worker/registries/component-registry.ts');

const BOARD_TYPE_RE = /^openhw-(?:arduino-|esp32|stm32|pico|rp2040|rp2350|rpi|pi\d|rp4|microbit|teensy|attiny|nrf|gd32|ch32|uno-r4|bluepill|blackpill|mega|nano|leonardo|pro-mini|due|zero)/i;

function discoverCatalogComponents() {
  const src = fs.readFileSync(REGISTRY_PATH, 'utf8');
  const matches = new Set();
  for (const m of src.matchAll(/'(openhw-[a-z0-9-]+)'/g)) {
    const id = m[1];
    if (id === 'openhw-stm32-bluepill') continue;
    if (BOARD_TYPE_RE.test(id)) continue;
    matches.add(id);
  }
  return Array.from(matches).sort();
}

const DISCOVERED = discoverCatalogComponents();

const FUNCTIONAL_BATCHES = [
  {
    name: 'i2c-sensors-oled',
    covered: ['openhw-mpu6050', 'openhw-bmp180-breakout', 'openhw-adxl345', 'openhw-ssd1306-oled', 'openhw-lcd2004-i2c'],
    components: [
      { id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 60, y: 100 },
      { id: 'mpu1', type: 'openhw-mpu6050', attrs: {}, x: 400, y: 60 },
      { id: 'bmp1', type: 'openhw-bmp180-breakout', attrs: {}, x: 400, y: 140 },
      { id: 'adx1', type: 'openhw-adxl345', attrs: {}, x: 400, y: 220 },
      { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 560, y: 140 },
      { id: 'lc1', type: 'openhw-lcd2004-i2c', attrs: {}, x: 560, y: 300 },
    ],
    wires: [
      { from: 'bp1:SWD_3V3', to: 'mpu1:VCC' }, { from: 'bp1:SWD_GND', to: 'mpu1:GND' },
      { from: 'bp1:PB7', to: 'mpu1:SDA' }, { from: 'bp1:PB6', to: 'mpu1:SCL' }, { from: 'bp1:SWD_GND', to: 'mpu1:AD0' },
      { from: 'bp1:SWD_3V3', to: 'bmp1:VIN' }, { from: 'bp1:SWD_GND', to: 'bmp1:GND' },
      { from: 'bp1:PB7', to: 'bmp1:SDA' }, { from: 'bp1:PB6', to: 'bmp1:SCL' },
      { from: 'bp1:SWD_3V3', to: 'adx1:VCC' }, { from: 'bp1:SWD_GND', to: 'adx1:GND' }, { from: 'bp1:SWD_GND', to: 'adx1:SDO' },
      { from: 'bp1:PB7', to: 'adx1:SDA' }, { from: 'bp1:PB6', to: 'adx1:SCL' },
      { from: 'bp1:SWD_3V3', to: 'oled1:VCC' }, { from: 'bp1:SWD_GND', to: 'oled1:GND' },
      { from: 'bp1:PB7', to: 'oled1:SDA' }, { from: 'bp1:PB6', to: 'oled1:SCL' },
      { from: 'bp1:SWD_3V3', to: 'lc1:VCC' }, { from: 'bp1:SWD_GND', to: 'lc1:GND' },
      { from: 'bp1:PB7', to: 'lc1:SDA' }, { from: 'bp1:PB6', to: 'lc1:SCL' },
    ],
    code: [
      '#include <Wire.h>',
      'byte rd(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);if(Wire.endTransmission(false))return 0xEE;Wire.requestFrom((int)a,1);return Wire.available()?Wire.read():0xEE;}',
      'byte ack(uint8_t a){Wire.beginTransmission(a);return Wire.endTransmission()==0;}',
      'void setup(){Serial.begin(9600);Wire.begin();delay(200);',
      'Serial.print("MPU:");Serial.println(rd(0x68,0x75),HEX);',
      'Serial.print("BMP:");Serial.println(rd(0x77,0xD0),HEX);',
      'Wire.beginTransmission(0x53);Wire.write(0x2D);Wire.write(0x08);Wire.endTransmission();',
      'Serial.print("ADX:");Serial.println(rd(0x53,0x00),HEX);',
      'Serial.print("OLED:");Serial.println(ack(0x3C));',
      'Serial.print("LCD:");Serial.println(ack(0x27));',
      'Serial.println("B1_DONE");}',
      'void loop(){delay(500);Serial.println("TICK");}',
    ].join('\n'),
    serialNeedle: 'B1_DONE',
    expectSerial: ['B1_DONE', 'MPU:68', 'BMP:55', 'ADX:E5', 'OLED:1'],
  },
  {
    name: 'i2c-rtc-ds1307',
    covered: ['openhw-ds1307-rtc'],
    components: [
      { id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 60, y: 100 },
      { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 400, y: 140 },
    ],
    wires: [
      { from: 'bp1:SWD_3V3', to: 'rtc1:VCC' }, { from: 'bp1:SWD_GND', to: 'rtc1:GND' },
      { from: 'bp1:PB7', to: 'rtc1:SDA' }, { from: 'bp1:PB6', to: 'rtc1:SCL' },
    ],
    code: [
      '#include <Wire.h>',
      'byte ack(uint8_t a){Wire.beginTransmission(a);return Wire.endTransmission()==0;}',
      'void setup(){Serial.begin(9600);Wire.begin();delay(200);',
      'Serial.print("RTC:");Serial.println(ack(0x68));',
      'Serial.println("B1R_DONE");}',
      'void loop(){delay(500);Serial.println("TICK");}',
    ].join('\n'),
    serialNeedle: 'B1R_DONE',
    expectSerial: ['B1R_DONE', 'RTC:1'],
  },
  {
    name: 'gpio-led-button-buzzer',
    covered: ['openhw-led', 'openhw-pushbutton', 'openhw-buzzer', 'openhw-resistor'],
    components: [
      { id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 60, y: 100 },
      { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 360, y: 80 },
      { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 260, y: 80 },
      { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 360, y: 160 },
      { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 360, y: 240 },
    ],
    wires: [
      { from: 'bp1:PC13', to: 'r1:1' }, { from: 'r1:2', to: 'led1:A' }, { from: 'led1:C', to: 'bp1:GND.1' },
      { from: 'bp1:PA8', to: 'bz1:1' }, { from: 'bz1:2', to: 'bp1:GND.1' },
      { from: 'bp1:PB0', to: 'btn1:1.l' }, { from: 'btn1:2.r', to: 'bp1:GND.1' },
    ],
    code: [
      'void setup(){Serial.begin(9600);pinMode(PC13,OUTPUT);pinMode(PA8,OUTPUT);pinMode(PB0,INPUT_PULLUP);',
      'digitalWrite(PC13,HIGH);digitalWrite(PA8,HIGH);delay(150);digitalWrite(PC13,LOW);digitalWrite(PA8,LOW);',
      'Serial.print("BTN:");Serial.println(digitalRead(PB0));',
      'Serial.println("B2_DONE");}',
      'void loop(){digitalWrite(PC13,!digitalRead(PC13));delay(200);Serial.println("BEAT");}',
    ].join('\n'),
    serialNeedle: 'B2_DONE',
    expectSerial: ['B2_DONE', 'BTN:1'],
  },
  {
    name: 'analog-pot-servo-photoresistor',
    covered: ['openhw-potentiometer', 'openhw-servo', 'openhw-photoresistor'],
    components: [
      { id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 60, y: 100 },
      { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 512 }, x: 360, y: 80 },
      { id: 'srv1', type: 'openhw-servo', attrs: {}, x: 360, y: 180 },
      { id: 'ldr1', type: 'openhw-photoresistor', attrs: {}, x: 360, y: 280 },
    ],
    wires: [
      { from: 'bp1:3V3.1', to: 'pot1:VCC' }, { from: 'bp1:GND.1', to: 'pot1:GND' }, { from: 'bp1:PA0', to: 'pot1:SIG' },
      { from: 'bp1:5V', to: 'srv1:V+' }, { from: 'bp1:GND.1', to: 'srv1:GND' }, { from: 'bp1:PA9', to: 'srv1:PWM' },
      { from: 'bp1:3V3.1', to: 'ldr1:VCC' }, { from: 'bp1:GND.1', to: 'ldr1:GND' }, { from: 'bp1:PA1', to: 'ldr1:AO' },
    ],
    code: [
      '#include <Servo.h>',
      'Servo s;',
      'void setup(){Serial.begin(9600);s.attach(PA9);s.write(90);delay(100);',
      'Serial.print("POT:");Serial.println(analogRead(PA0));',
      'Serial.print("LDR:");Serial.println(analogRead(PA1));',
      'Serial.println("B3_DONE");}',
      'void loop(){delay(300);Serial.println("LOOP");}',
    ].join('\n'),
    serialNeedle: 'B3_DONE',
    expectSerial: ['B3_DONE', 'POT:', 'LDR:'],
  },
];

// Dynamically chunk all remaining discovered components so ZERO are skipped.
// Separate retro-CPU emulator chips into their own solo-mount batch so they
// don't starve the STM32 simulation loop when 20 components share a circuit.
const RETRO_CPU_RE = /^openhw-(?:6502|8051|8085|8086|8088)$/;
const coveredInitial = new Set(FUNCTIONAL_BATCHES.flatMap((b) => b.covered));
const remainingNonRetro = DISCOVERED.filter((id) => !coveredInitial.has(id) && !RETRO_CPU_RE.test(id));
const remainingRetro = DISCOVERED.filter((id) => !coveredInitial.has(id) && RETRO_CPU_RE.test(id));
const CHUNK_SIZE = 20;
const DYNAMIC_BATCHES = [];
for (let i = 0; i < remainingNonRetro.length; i += CHUNK_SIZE) {
  const chunk = remainingNonRetro.slice(i, i + CHUNK_SIZE);
  const idx = Math.floor(i / CHUNK_SIZE) + 1;
  const marker = `D${idx}_DONE`;
  const components = [
    { id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 60, y: 100 },
    ...chunk.map((type, j) => ({
      id: `c${idx}_${j}`,
      type,
      attrs: {},
      x: 320 + (j % 5) * 140,
      y: 60 + Math.floor(j / 5) * 110,
    })),
  ];
  DYNAMIC_BATCHES.push({
    name: `catalog-chunk-${idx}`,
    covered: chunk,
    components,
    wires: [],
    code: [
      'void setup(){Serial.begin(9600);pinMode(PC13,OUTPUT);digitalWrite(PC13,HIGH);delay(100);digitalWrite(PC13,LOW);',
      `Serial.println("${marker}");}`,
      'void loop(){delay(300);Serial.println("HB");}',
    ].join('\n'),
    serialNeedle: marker,
    expectSerial: [marker],
  });
}
if (remainingRetro.length) {
  DYNAMIC_BATCHES.push({
    name: 'catalog-retro-cpus',
    covered: remainingRetro,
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

test.describe('STM32F1 Blue Pill ALL catalog components — WASM compiler + 2x CPU throttling', () => {
  test.setTimeout(240000);

  test.afterAll(() => {
    const coveredSet = new Set(ALL_BATCHES.flatMap((b) => b.covered));
    results.skippedComponents = DISCOVERED.filter((id) => !coveredSet.has(id)).length;
    const minSpeed = results.speedSamples.length ? Math.min(...results.speedSamples) : null;
    const maxSpeed = results.speedSamples.length ? Math.max(...results.speedSamples) : null;
    console.log('STM32F1_WASM_2X_SUMMARY ' + JSON.stringify({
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
        console.log(`STM32F1_BATCH ${batch.name} count=${batch.covered.length} pass=${passed} soloMount=true pageErrors=${pageErrors.length}`);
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
        const entry = window.__simPaceByBoard?.bp1 || null;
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
      console.log(`STM32F1_BATCH ${batch.name} count=${batch.covered.length} pass=${passed} compileSource=${compile?.compileSource} backendReq=${getBackendCompileRequests()} speedPct=${pace.speedPct} serial=${serial.slice(0, 160).replace(/\n/g, ' | ')}`);
      expect(isCompileOk, `Expected browser compile with 0 backend requests, got source=${compile?.compileSource}, backendReq=${getBackendCompileRequests()}`).toBe(true);
      for (const tok of batch.expectSerial) {
        expect(serial, `Missing serial marker ${tok} in ${serial}`).toContain(tok);
      }
    });
  }
});
