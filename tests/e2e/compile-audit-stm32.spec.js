import { test, expect } from '@playwright/test';

/**
 * STM32-family browser-compile AUDIT (test/audit lane — no source edits).
 *
 * Browser mode is opt-in via localStorage 'openhw.compiler.mode'='browser'.
 * Browser-supported STM32 FQBNs (src/compile/browserSupport.js:21-22):
 *   - STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8      (reachable:
 *     openhw-stm32-bluepill -> BOARD_FQBN.stm32f1, simulatorConstants.js:75)
 *   - STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE    (NOT reachable
 *     from any UI board type: openhw-stm32f411 maps to BLACKPILL_F411CE and
 *     openhw-stm32f4 maps to DISCO_F407VG, simulatorConstants.js:87-92 — so
 *     the F411 cell below asserts the honest backend fallback instead).
 *
 * STM32 serial transport: `Serial` at 115200 (mirrors the existing Bluepill
 * Servo cell in compile-browser.spec.js:316-358; the stm32f1 runner captures
 * USART1 TX globally). NOT Serial1 (that is the Pico transport).
 *
 * Library facts verified 2026-12-08 against
 *   GET localhost:5000/api/lib-index
 *   GET /compile-assets/manifests/libraries/stm32-genf1-bluepill-f103c8.json
 *   GET /compile-assets/manifests/libraries/stm32-nucleo64-nucleo-f411re.json
 *   GET localhost:5000/api/lib-zip?name=...
 * - Servo / DHT sensor library / Adafruit ILI9341 (+ GFX, BusIO) are PACKED
 *   rows for both STM32 FQBNs.
 * - LiquidCrystal I2C is absent from the STM32 manifests (not packed), so it
 *   must arrive as a backend ZIP (architectures=avr -> library-zip warn path,
 *   library-zip.js:381-389). Its ZIP keeps LiquidCrystal_I2C.h at the archive
 *   root; note stmBuild (full-worker.js:1338-1355) only adds the ZIP root as
 *   an include dir, unlike planBuild/espBuild which add every header subdir.
 * - RF24 is not in the STM32 manifests; ILI9341 (packed, hardware SPI) covers
 *   the SPI cell instead.
 *
 * Every browser cell blocks **\/api/compile** and asserts
 * compileSource==='browser' + the serial needle. On failure the cell logs
 * compileSource/compilerFallback/backend counts/console tail before asserting.
 */

async function gotoSimulator(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

function collectConsole(page) {
  const lines = [];
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'warning' || type === 'warn' || type === 'error') lines.push(msg.text());
  });
  return lines;
}

async function runCircuit(page, circuit, runArgs) {
  const attempt = async () => {
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit(args), circuit);
    expect(setup.ok).toBe(true);
    return page.evaluate((args) => window.OpenHWE2E.run(args), runArgs);
  };
  try {
    return await attempt();
  } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    return attempt();
  }
}

// Capture the compile worker's raw result messages (full steps incl. failed
// link argv/stderr). The __openhwLastCompileResult side-channel drops steps
// on browser failure (genericBoardCompile.js:175-183 writes only fqbn/
// compileSource/compilerFallback), and compileClient.js:129-135 reduces the
// worker error to message+stderr text only.
function installWorkerCapture(page) {
  return page.addInitScript(() => {
    window.__stm32WorkerResults = [];
    const OrigWorker = window.Worker;
    window.Worker = function (...args) {
      const w = new OrigWorker(...args);
      const prev = w.onmessage;
      w.addEventListener('message', (event) => {
        try {
          const d = event.data || {};
          if (d.type === 'result') {
            window.__stm32WorkerResults.push({
              ok: d.ok,
              mode: d.mode,
              fqbn: d.fqbn || d.target,
              error: d.error || null,
              steps: (d.steps || []).map((s) => ({
                name: s.name, tool: s.tool, exit: s.exit, trapped: s.trapped,
                stderr: String(s.stderr || s.thrown || '').slice(0, 6000),
                argv: (s.argv || []).join(' '),
              })),
            });
          }
        } catch { /* capture must never break the compile */ }
      });
      if (prev) w.addEventListener('message', prev);
      return w;
    };
  });
}

function logFailure(tag, { verdict, result, backendCompileRequests, libZipRequests, consoleLines }) {
  const allSteps = result?.browserCompile?.steps || result?.steps || [];
  const failureStep = [...allSteps].reverse().find((s) => s.exit !== 0 || s.trapped);
  const lastStep = allSteps[allSteps.length - 1];
  const linkStep = [...allSteps].reverse().find((s) => s.tool === 'ld.lld' || /link/.test(String(s.name || '')));
  const argv = (linkStep?.argv || []).join(' ');
  const objects = [...argv.matchAll(/\S+\.a\b|\S+\.o\b/g)].map((m) => m[0]);
  console.log(`${tag}_FAIL:`, JSON.stringify({
    compileSource: result?.compileSource,
    fallback: result?.compilerFallback,
    artifactType: result?.artifactType,
    backendCompileRequests,
    libZipRequests,
    verdictOk: verdict?.ok,
    verdictPass: verdict?.pass,
    verdictReasons: verdict?.reasons,
    verdictErrors: verdict?.errors,
    serialTail: String(verdict?.serial || '').slice(-400),
    consoleTail: consoleLines.slice(-12),
    browserStepCount: allSteps.length,
    failedStep: failureStep ? { name: failureStep.name, tool: failureStep.tool, exit: failureStep.exit, stderr: String(failureStep.stderr || '').slice(0, 4000) } : null,
    linkStep: linkStep ? { name: linkStep.name, tool: linkStep.tool, exit: linkStep.exit, stderr: String(linkStep.stderr || '').slice(0, 4000) } : null,
    linkArgvLength: linkStep ? (linkStep.argv || []).length : 0,
    linkObjects: objects,
    lastStep: lastStep ? { name: lastStep.name, tool: lastStep.tool, exit: lastStep.exit } : null,
    resultKeys: result ? Object.keys(result) : [],
  }));
}

test.describe('STM32 browser-compile audit', () => {
  test.setTimeout(240000);

  test('1. Bluepill + Servo (packed, control)', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Servo.h>',
      'Servo s;',
      'void setup(){',
      '  Serial.begin(115200);',
      '  s.attach(PA0);',
      '  s.write(90);',
      '  Serial.println("STM32_SERVO_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Servo\n',
    }, {
      forMs: 12000,
      serialNeedle: 'STM32_SERVO_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_SERVO', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('2. Bluepill + LiquidCrystal I2C (ZIP, architectures=avr warn path)', async ({ page, context }) => {
    test.setTimeout(360000);
    let backendCompileRequests = 0;
    let libZipRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    page.on('request', (request) => {
      if (request.url().includes('/api/lib-zip')) libZipRequests += 1;
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Wire.h>',
      '#include <LiquidCrystal_I2C.h>',
      'LiquidCrystal_I2C lcd(0x27, 16, 2);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_LCD_I2C_OK");',
      '  lcd.init();',
      '  lcd.backlight();',
      '  lcd.print("hi");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'LiquidCrystal I2C\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_LCD_I2C_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_LCD_I2C', { verdict, result, backendCompileRequests, libZipRequests, consoleLines });
    } else {
      console.log('STM32_LCD_I2C_OK_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        backendCompileRequests,
        libZipRequests,
        archMismatchWarnings: consoleLines.filter((l) => l.includes('ARCH_MISMATCH') || l.includes('architectures=') || l.includes('attempting compile anyway')),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('3. Bluepill + DHT22 (packed DHT sensor library)', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <DHT.h>',
      'DHT dht(PA1, DHT22);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  dht.begin();',
      '  Serial.println("STM32_DHT_OK");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'DHT sensor library\nAdafruit Unified Sensor\n',
    }, {
      forMs: 12000,
      serialNeedle: 'STM32_DHT_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_DHT', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('4. Bluepill + Adafruit ILI9341 (packed, hardware SPI)', async ({ page, context }) => {
    test.setTimeout(300000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await installWorkerCapture(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <SPI.h>',
      '#include <Adafruit_ILI9341.h>',
      'Adafruit_ILI9341 tft(PA4, PA1);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_ILI9341_OK");',
      '  SPI.begin();',
      '  tft.begin();',
      '  Serial.println("STM32_ILI9341_BEGIN_DONE");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Adafruit ILI9341\nAdafruit GFX Library\nAdafruit BusIO\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_ILI9341_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_ILI9341', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
      const workerResults = await page.evaluate(() => window.__stm32WorkerResults || []).catch(() => []);
      console.log('STM32_ILI9341_WORKER:', JSON.stringify(workerResults).slice(0, 30000));
    } else {
      const workerResults = await page.evaluate(() => window.__stm32WorkerResults || []).catch(() => []);
      const stepNames = (workerResults[0]?.steps || []).map((s) => s.name);
      console.log('STM32_ILI9341_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        beginDone: String(verdict.serial || '').includes('STM32_ILI9341_BEGIN_DONE'),
        serialTail: String(verdict.serial || '').slice(-200),
        stepNames,
        skippedStep: stepNames.find((n) => /skipped/.test(n)) || null,
        zipTusCompiled: stepNames.filter((n) => /zip /.test(n)),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('5. Bluepill + Wire built-in core library (no external lib)', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Wire.h>',
      'void setup(){',
      '  Serial.begin(115200);',
      '  Wire.begin();',
      '  Wire.setClock(100000);',
      '  delay(500);',
      '  Serial.println("STM32_WIRE_OK");',
      '}',
      'void loop(){ Serial.println("STM32_WIRE_TICK"); delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: '',
    }, {
      forMs: 10000,
      serialNeedle: 'STM32_WIRE_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_WIRE', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial || '').toContain('STM32_WIRE_TICK');
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // --- Extension cells (UPDATE-2): verify landed stmBuild fixes + new paths.
  // 7: ZIP with src/ layout (MFRC522 is installable-not-packed on Bluepill,
  //    arrives via backend ZIP with src/*.h/*.cpp) — exercises the new
  //    subdir-aware ZIP includes (fix 2) and ZIP-TU link ordering (fix 1).
  test('7. Bluepill + MFRC522 (ZIP, src/ layout)', async ({ page, context }) => {
    test.setTimeout(360000);
    let backendCompileRequests = 0;
    let libZipRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    page.on('request', (request) => {
      if (request.url().includes('/api/lib-zip')) libZipRequests += 1;
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <SPI.h>',
      '#include <MFRC522.h>',
      'MFRC522 mfrc522(PA4, PA1);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_MFRC522_OK");',
      '  SPI.begin();',
      '  mfrc522.PCD_Init();',
      '  Serial.println("STM32_MFRC522_INIT_DONE");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'MFRC522\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_MFRC522_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_MFRC522', { verdict, result, backendCompileRequests, libZipRequests, consoleLines });
    } else {
      console.log('STM32_MFRC522_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        backendCompileRequests,
        libZipRequests,
        initDone: String(verdict.serial || '').includes('STM32_MFRC522_INIT_DONE'),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // 8: .c-file library. Adafruit NeoPixel is PACKED on Bluepill; its source
  //    ships .c TUs (esp.c, esp8266.c, ...) alongside the .cpp. The packed
  //    path links prebuilt objects, so this mainly proves the packed .c-lib
  //    row resolves and links on STM32. (No non-packed .c-primary library in
  //    /api/lib-index exists for a clean ZIP .c cell; U8g2 is packed too.)
  test('8. Bluepill + Adafruit NeoPixel (packed, .c TUs in source)', async ({ page, context }) => {
    test.setTimeout(300000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Adafruit_NeoPixel.h>',
      'Adafruit_NeoPixel pixels(4, PA0, NEO_GRB + NEO_KHZ800);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_NEOPIXEL_OK");',
      '  pixels.begin();',
      '  pixels.setPixelColor(0, pixels.Color(10, 20, 30));',
      '  pixels.show();',
      '  Serial.println("STM32_NEOPIXEL_SHOW_DONE");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Adafruit NeoPixel\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_NEOPIXEL_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_NEOPIXEL', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    } else {
      console.log('STM32_NEOPIXEL_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        showDone: String(verdict.serial || '').includes('STM32_NEOPIXEL_SHOW_DONE'),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // 8b: BACKEND CONTROL for cell 8. Identical NeoPixel sketch in backend mode
  // (openhw.compiler.mode='backend', /api/compile NOT blocked). Runtime fail
  // here too => pre-existing (not browser-only); passes => browser-only.
  test('8b. Bluepill + Adafruit NeoPixel BACKEND CONTROL (same sketch)', async ({ page }) => {
    test.setTimeout(360000);
    let backendCompileRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/compile')) backendCompileRequests += 1;
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Adafruit_NeoPixel.h>',
      'Adafruit_NeoPixel pixels(4, PA0, NEO_KHZ800);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_NEOPIXEL_OK");',
      '  pixels.begin();',
      '  pixels.setPixelColor(0, pixels.Color(10, 20, 30));',
      '  pixels.show();',
      '  Serial.println("STM32_NEOPIXEL_SHOW_DONE");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Adafruit NeoPixel\n',
    }, {
      forMs: 30000,
      serialNeedle: 'STM32_NEOPIXEL_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('STM32_NEOPIXEL_BACKEND_CONTROL:', JSON.stringify({
      compileSource: result?.compileSource,
      fallback: result?.compilerFallback,
      backendCompileRequests,
      verdictPass: verdict?.pass,
      verdictReasons: verdict?.reasons,
      serialTail: String(verdict?.serial || '').slice(-300),
      showDone: String(verdict?.serial || '').includes('STM32_NEOPIXEL_SHOW_DONE'),
      consoleTail: consoleLines.slice(-8),
    }));
    expect(verdict.ok).toBe(true);
    expect(result?.compileSource).toBe('backend');
    expect(backendCompileRequests).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // 9: OneWire + DallasTemperature (both PACKED on Bluepill). OneWire is the
  //    flattened `util/` subdir class the coordinator fix targets; this also
  //    exercises restoreFlattenedHeaderAliases inside stmBuild.
  test('9. Bluepill + OneWire/DallasTemperature (packed, flattened-subdir class)', async ({ page, context }) => {
    test.setTimeout(300000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <OneWire.h>',
      '#include <DallasTemperature.h>',
      'OneWire oneWire(PA1);',
      'DallasTemperature sensors(&oneWire);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32_DS18B20_OK");',
      '  sensors.begin();',
      '  Serial.println("STM32_DS18B20_BEGIN_DONE");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'OneWire\nDallasTemperature\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_DS18B20_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_DS18B20', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    } else {
      console.log('STM32_DS18B20_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        beginDone: String(verdict.serial || '').includes('STM32_DS18B20_BEGIN_DONE'),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // 10: Adafruit BusIO packed alone (I2CDevice construct-only, no hardware
  //     transaction: a stack-constructed device + print of its address).
  test('10. Bluepill + Adafruit BusIO (packed alone, I2CDevice)', async ({ page, context }) => {
    test.setTimeout(300000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Wire.h>',
      '#include <Adafruit_I2CDevice.h>',
      'void setup(){',
      '  Serial.begin(115200);',
      '  Wire.begin();',
      '  delay(500);',
      '  Adafruit_I2CDevice dev(0x3C);',
      '  Serial.println("STM32_BUSIO_OK");',
      '  Serial.print("STM32_BUSIO_ADDR=");',
      '  Serial.println(dev.address());',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Adafruit BusIO\n',
    }, {
      forMs: 15000,
      serialNeedle: 'STM32_BUSIO_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      logFailure('STM32_BUSIO', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    } else {
      console.log('STM32_BUSIO_ROW:', JSON.stringify({
        compileSource: result?.compileSource,
        addrPrinted: String(verdict.serial || '').includes('STM32_BUSIO_ADDR=60'),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // NUCLEO_F411RE is browser-supported (browserSupport.js:22) and packed
  // (stm32-nucleo64-nucleo-f411re manifest: Servo/DHT/ILI9341 packed), but no
  // UI board type maps to it: openhw-stm32f411 -> BLACKPILL_F411CE
  // (simulatorConstants.js:90). This cell proves the F411 UI board therefore
  // takes the named backend fallback in browser mode instead of compiling
  // in-browser. /api/compile is intentionally NOT blocked here.
  test('6. STM32F411 UI board has no browser FQBN -> named backend fallback', async ({ page }) => {
    test.setTimeout(360000);
    let backendCompileRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/compile')) backendCompileRequests += 1;
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("STM32F411_FALLBACK_OK");',
      '}',
      'void loop(){ Serial.println("STM32F411_FALLBACK_TICK"); delay(500); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'stmf4', type: 'openhw-stm32f411', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: '',
    }, {
      forMs: 25000,
      serialNeedle: 'STM32F411_FALLBACK_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'backend') {
      logFailure('STM32F411_FALLBACK', { verdict, result, backendCompileRequests, libZipRequests: 0, consoleLines });
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial || '').toContain('STM32F411_FALLBACK_TICK');
    expect(result?.compileSource).toBe('backend');
    expect(result?.compilerFallback?.code).toBe('E_BROWSER_UNSUPPORTED_FQBN');
    expect(String(result?.compilerFallback?.reason || '')).toContain('BLACKPILL_F411CE');
    expect(backendCompileRequests).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
