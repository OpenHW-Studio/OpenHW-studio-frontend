import { test, expect } from '@playwright/test';

/**
 * Compiler selector + in-browser WASM compiler.
 *
 * The compiler choice lives in the F1 menu and is read by the single
 * `simulatorService.compileCode` seam:
 *   - backend (default): POST /api/compile, unchanged.
 *   - browser: the hash-pinned clang/ld.lld WASM toolchain runs in a dedicated
 *     module WORKER (never on the main thread), and only falls back to the
 *     backend when it cannot produce an honest artifact.
 *
 * Cells assert routing through the public UI (`window.OpenHWE2E`), the
 * `window.__openhwLastCompileResult` side-channel written by the compile path,
 * real serial output from the flashed firmware, and (browser cell) the
 * compile-worker itself.
 */

const UNO_SKETCH = 'void setup(){Serial.begin(9600);Serial.println("CBW_ALIVE");}\nvoid loop(){Serial.println("CBW_TICK");delay(400);}\n';
const UNO_ASSET_FALLBACK_SKETCH = 'void setup(){Serial.begin(9600);Serial.println("CBW_ASSET_FALLBACK");}\nvoid loop(){Serial.println("CBW_ASSET_TICK");delay(400);}\n';
// Pico 2 W (rp2040:rp2040:rpipico2w) gained a browser core pack and passes
// in-browser compile (hello + WiFi, Dec 2026 deep sweep); its cell below is
// compile-only because the pico2-family browser UF2 runtime zero-serial
// class-C issue (shared with the already-gated rpipico2, backend boots)
// is a separate, documented runtime gap — never a compile fallback.
// Serial1 is the UART the pico runner captures.
const PICO2W_SKETCH = 'void setup(){Serial1.begin(115200);delay(500);Serial1.println("CBW_FALLBACK");}\nvoid loop(){Serial1.println("CBW_FALLBACK_TICK");delay(500);}\n';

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

async function openF1(page) {
  await page.keyboard.press('F1');
  await expect(page.getByTestId('compiler-mode-backend')).toBeVisible({ timeout: 10000 });
}

/**
 * Set up a circuit and run it. A dev-server full reload (HMR) can destroy the
 * evaluate context mid-run; recover once by waiting for the remounted e2e
 * hook and replaying the cell, instead of reporting a compile failure.
 */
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

test.describe('compiler selector + in-browser compiler', () => {
  test.setTimeout(120000);

  test('F1 selects the compiler and the choice survives a reload', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await gotoSimulator(page);

    // Default is the backend compiler, both on screen and in storage.
    await openF1(page);
    await expect(page.getByTestId('compiler-mode-backend')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('compiler-mode-browser')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('compiler-mode-note')).toContainText('server (default)');

    // Selecting the in-browser compiler closes the menu and persists.
    await page.getByTestId('compiler-mode-browser').click();
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('openhw.compiler.mode')))
      .toBe('browser');

    await openF1(page);
    await expect(page.getByTestId('compiler-mode-browser')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('compiler-mode-note')).toContainText('WASM toolchain');

    // A reload must read the persisted preference, not the default.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await openF1(page);
    await expect(page.getByTestId('compiler-mode-browser')).toHaveAttribute('aria-pressed', 'true');

    // And back to backend, persisted too (leaves the default in place).
    await page.getByTestId('compiler-mode-backend').click();
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('openhw.compiler.mode')))
      .toBe('backend');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await openF1(page);
    await expect(page.getByTestId('compiler-mode-backend')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
  });

  test('browser mode compiles Uno in a worker with /api/compile unreachable', async ({ page, context }) => {
    test.setTimeout(240000);
    const consoleLines = collectConsole(page);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const workerUrls = [];
    page.on('worker', (worker) => workerUrls.push(worker.url()));
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: UNO_SKETCH,
    }, {
      forMs: 6000,
      serialNeedle: 'CBW_ALIVE',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass) console.log('UNO_CBW_FAIL:', JSON.stringify({ compileSource: result?.compileSource, fallback: result?.compilerFallback, backendCompileRequests, consoleTail: consoleLines.slice(-10) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial || '').toContain('CBW_TICK');
    expect(result).not.toBeNull();
    expect(result.compileSource).toBe('browser');
    expect(result.compilerFallback).toBeNull();
    expect(result.artifactType).toBe('hex');
    expect(backendCompileRequests).toBe(0);

    // The toolchain runs off the main thread: a module worker owns the
    // compile. Its URL is Vite's worker_file transform of compile-worker.js.
    const compileWorkers = workerUrls.filter((u) => u.includes('compile-worker'));
    expect(compileWorkers.length, `workers: ${JSON.stringify(workerUrls)}`).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('browser mode compiles Pico 2 W in-browser (compile-only; pico2 runtime zero-serial KNOWN)', async ({ page }) => {
    test.setTimeout(360000);
    let backendCompileRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/compile')) backendCompileRequests += 1;
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    // Compile + flash path only: runCircuit is used to drive the compile,
    // but the pico2-family browser UF2 currently produces no serial
    // (KNOWN class-C, backend UF2 boots — see header). Asserting the
    // needle here would fake a runtime pass; assert the compile instead.
    await runCircuit(page, {
      components: [{ id: 'p2w1', type: 'openhw-pico-2-w', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: PICO2W_SKETCH,
    }, {
      forMs: 16000,
      serialNeedle: 'CBW_FALLBACK',
      telemetryMode: 'detail',
    });

    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(result).not.toBeNull();
    expect(result.success).toBe(true);
    expect(result.compileSource).toBe('browser');
    expect(result.compilerFallback).toBeNull();
    expect(result.fqbn).toBe('rp2040:rp2040:rpipico2w');
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('compiler-asset failure falls back to the backend, never a stale artifact', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/compile-assets/**', (route) => route.abort());
    page.on('request', (request) => {
      if (request.url().includes('/api/compile')) backendCompileRequests += 1;
    });
    const consoleLines = collectConsole(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: UNO_ASSET_FALLBACK_SKETCH,
    }, {
      forMs: 6000,
      serialNeedle: 'CBW_ASSET_FALLBACK',
      telemetryMode: 'detail',
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial || '').toContain('CBW_ASSET_TICK');

    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(result).not.toBeNull();
    expect(result.compileSource).toBe('backend');
    expect(result.compilerFallback?.code).toBe('E_BROWSER_ASSET');
    expect(backendCompileRequests).toBeGreaterThan(0);
    expect(consoleLines.some((line) => line.includes('in-browser unavailable') && line.includes('E_BROWSER_ASSET'))).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('browser mode compiles Uno with packed library (Servo) + auto Wire', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Servo.h>',
      '#include <Wire.h>',
      'Servo s;',
      'void setup(){',
      '  Serial.begin(9600);',
      '  Wire.begin();',
      '  s.attach(9);',
      '  s.write(90);',
      '  Serial.println("UNO_SERVO_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Servo\n',
    }, {
      forMs: 8000,
      serialNeedle: 'UNO_SERVO_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('browser mode compiles Pico with packed library (Servo)', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Servo.h>',
      'Servo s;',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  s.attach(2);',
      '  s.write(45);',
      '  delay(300);',
      '  Serial1.println("PICO_SERVO_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'pico1', type: 'openhw-pico', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Servo\n',
    }, {
      forMs: 12000,
      serialNeedle: 'PICO_SERVO_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.artifactType).toBe('uf2');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('browser mode compiles STM32 Bluepill with packed library (Servo)', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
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
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('unpacked library unavailable as ZIP falls back to backend compiler', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    await context.route('**/api/lib-zip**', (route) => route.abort());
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
      '#include <MFRC522.h>',
      'MFRC522 rfid(10, 9);',
      'void setup(){',
      '  Serial.begin(9600);',
      '  Serial.println("BACKEND_LIB_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'MFRC522\n',
    }, {
      forMs: 8000,
      serialNeedle: 'BACKEND_LIB_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('backend');
    expect(result?.compilerFallback?.code).toBe('E_BROWSER_UNSUPPORTED_LIBRARY');
    expect(backendCompileRequests).toBeGreaterThan(0);
    expect(consoleLines.some((line) => line.includes('E_BROWSER_UNSUPPORTED_LIBRARY'))).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('unpacked library (ModbusMaster) is fetched as ZIP from backend and compiled in-browser', async ({ page, context }) => {
    test.setTimeout(240000);
    let backendCompileRequests = 0;
    let libZipRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    page.on('request', (request) => {
      if (request.url().includes('/api/lib-zip')) libZipRequests += 1;
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <ModbusMaster.h>',
      'ModbusMaster node;',
      'void setup(){',
      '  Serial.begin(9600);',
      '  node.begin(1, Serial);',
      '  Serial.println("MODBUS_BROWSER_ZIP_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'ModbusMaster\n',
    }, {
      forMs: 10000,
      serialNeedle: 'MODBUS_BROWSER_ZIP_OK',
      telemetryMode: 'detail',
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);

    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('avr-only-arch ZIP library (LiquidCrystal I2C) compiles in-browser for Pico with a warning, not a refusal', async ({ page, context }) => {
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
      '  Serial1.begin(115200);',
      '  delay(800);',
      '  Serial1.println("LCD_I2C_BROWSER_OK");',
      '  lcd.init();',
      '  lcd.backlight();',
      '  lcd.print("hi");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [{ id: 'pico1', type: 'openhw-pico', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'LiquidCrystal I2C\n',
    }, {
      forMs: 15000,
      serialNeedle: 'LCD_I2C_BROWSER_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    if (!verdict.pass || result?.compileSource !== 'browser') {
      console.log('LCD_I2C_BROWSER_FAIL:', JSON.stringify({
        compileSource: result?.compileSource,
        fallback: result?.compilerFallback,
        backendCompileRequests,
        consoleTail: consoleLines.slice(-8),
      }));
    }
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.artifactType).toBe('uf2');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('browser mode compiles ESP32 (openhw-esp32sc) with SSD1306 OLED', async ({ page, context }) => {
    test.setTimeout(300000);
    const consoleLines = collectConsole(page);
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    const workerUrls = [];
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    const code = [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      'Adafruit_SSD1306 d(128,64,&Wire,-1);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("SC_OLED_BEGIN_FAIL");for(;;);}',
      '  d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0);',
      '  d.println("Hello!"); d.display();',
      '  Serial.println("SC_OLED_BROWSER_OK");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');

    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:21', to: 'oled1:SDA' },
        { from: 'board1:22', to: 'oled1:SCL' },
        { from: 'board1:3V3', to: 'oled1:VCC' },
        { from: 'board1:GND.1', to: 'oled1:GND' },
      ],
      code,
      librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n',
    }, {
      forMs: 60000,
      selectTelemetry: ['oled1'],
      serialNeedle: 'SC_OLED_BROWSER_OK',
      telemetryMode: 'detail',
    });

    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    const oled = (verdict.telemetry || []).find((t) => String(t.id) === 'oled1');
    const vramLitBytes = Array.from(oled?.details?.state?.vram || []).filter((b) => b).length;
    console.log('ESP32_OLED_BROWSER:', JSON.stringify({
      compileSource: result?.compileSource,
      fallback: result?.compilerFallback,
      backendCompileRequests,
      vramLitBytes,
      displayOn: oled?.details?.custom?.displayOn,
      i2cRxBytes: oled?.details?.state?.i2cRxBytes,
      serial: String(verdict.serial || '').slice(-300),
      errors: verdict.errors,
      consoleTail: consoleLines.slice(-15),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
    expect(vramLitBytes).toBeGreaterThan(20);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
