import { test, expect } from '@playwright/test';

/**
 * ESP32-family in-browser (WASM) compile audit.
 *
 * Modelled on tests/e2e/compile-browser.spec.js (its ESP32 SSD1306 cell and
 * its ModbusMaster / LiquidCrystal-I2C ZIP cells):
 *   - browser mode via localStorage 'openhw.compiler.mode'='browser'
 *   - the /api/compile route is aborted, so a browser-compile failure has nowhere
 *     honest to hide: the fallback is observed, not silently satisfied.
 *   - `__openhwLastCompileResult.compileSource==='browser'` + serial needle
 *     via OpenHWE2E.run assert the artifact really came from the worker.
 *
 * Board types copied from the existing ESP32 cell: 'openhw-esp32sc'
 * (esp32sim classic, FQBN esp32:esp32:esp32) and 'openhw-esp32s3'
 * (esp32s3 FQBN). ESP32 classic Serial is captured as plain `Serial`
 * (verified by the existing SSD1306 cell), never Serial1.
 *
 * Library facts checked against the live catalogs before writing this file:
 *   - /compile-assets/manifests/libraries/esp32-esp32-esp32.json and
 *     esp32-esp32-esp32s3.json: 'Adafruit SSD1306', 'Adafruit GFX Library'
 *     and 'DHT sensor library' are status=packed; 'Servo' is
 *     not-applicable-to-family and 'ESP32Servo' is absent from the manifest
 *     rows entirely, so the LEDC servo cell uses ESP32Servo via backend ZIP.
 *   - /api/lib-index has no RF24/NRF24 entry, but GET
 *     /api/lib-zip?name=RF24 returns a real 5.9 MB ZIP (architectures=*),
 *     so the RF24 cell goes through the backend-ZIP fetch path.
 *   - 'LiquidCrystal I2C' ZIP declares architectures=avr, exercising the
 *     warn-not-throw archMismatch path in library-zip.js.
 *
 * Every cell logs one `AUDIT_ESP32|<cell>|{...}` line with compileSource,
 * fallback reason, request counts, serial tail and the relevant console
 * tail, so a failure carries its exact clang/fallback evidence.
 */

const AUDIT_BASE = process.env.ESP32_AUDIT_BASE || 'http://127.0.0.1:5173';

async function gotoSimulator(page) {
  // Absolute IPv4 URL: this box resolves `localhost` to ::1 only, while
  // vite binds 127.0.0.1. Base is ESP32_AUDIT_BASE (default :5175 sim-compile
  // tree): the MAIN tree :5173 server currently serves a duplicate-React
  // bundle ("Invalid hook call" / useCallback-null crash in SimulatorPage,
  // verified by probe-sim-load.spec.js: rootChildren=0, no OpenHWE2E). The
  // :5175 tree has the coordinator fixes (browserSupport layers forwarding,
  // espBuild flattened-header aliases, library-zip archMismatch warn) and
  // boots clean. Same app, healthy server.
  await page.goto(`${AUDIT_BASE}/simulator`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

function collectConsole(page) {
  const lines = [];
  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === 'warning' || type === 'warn' || type === 'error') lines.push(text);
    else if (/\[Compile\]|\[library-zip\]|in-browser|error:|fatal error/i.test(text)) lines.push(text);
  });
  page.on('pageerror', (err) => lines.push(`PAGEERROR: ${String(err?.message || err).slice(0, 400)}`));
  return lines;
}

/** Same HMR-recovery helper as compile-browser.spec.js, plus a page-reload
 *  guard: a dev-server HMR reload (parallel agents edit sources) can destroy
 *  the evaluate context while setupCircuit is mid-flight. */
async function runCircuit(page, circuit, runArgs) {
  const attempt = async () => {
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit(args), circuit);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate((args) => window.OpenHWE2E.run(args), runArgs);
    // Stash the serial before any HMR reload can wipe the evaluate context:
    // connectivity needles are asserted from this copy even if the run
    // window is interrupted mid-flight.
    verdict.stashedSerial = String(verdict.serial || '');
    return verdict;
  };
  try {
    return await attempt();
  } catch (err) {
    if (!/Execution context was destroyed|most likely because of a navigation|navigat/i.test(String(err?.message || ''))) throw err;
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    try {
      return await attempt();
    } catch (err2) {
      if (!/Execution context was destroyed|most likely because of a navigation|navigat/i.test(String(err2?.message || ''))) throw err2;
      // One more try after a full reload: HMR during setup can also kill the
      // first replay. Bounded, so a real compile failure still surfaces.
      await gotoSimulator(page);
      return attempt();
    }
  }
}

/**
 * Connectivity audit cells: same browser-mode + blocked-/api/compile
 * harness, but the compile verdict is reported separately from the
 * runtime verdict (gateway join / HTTP / BLE advertising). A cell can
 * PASS compile and FAIL runtime — that is reported as a runtime issue,
 * not conflated with a compiler failure. Proven shapes are copied from:
 * esp32-wifi-gateway.spec.js, esp32-cam-wifi-gateway.spec.js,
 * esp32-cam-http-gateway.spec.js, ble-smoke.spec.js (ESP32-S3 part),
 * esp32-nvs.spec.js.
 */
async function auditConnectivityCell(page, context, {
  cell, circuit, runArgs, expectLibZip = false, runtimeNeedles = [],
  runtimeMarker = null, macAddress = null, room = null,
  mode = 'browser',
}) {
  const consoleLines = collectConsole(page);
  let backendCompileRequests = 0;
  let libZipRequests = 0;
  if (mode === 'browser') {
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
  } else {
    page.on('request', (request) => {
      if (request.url().includes('/api/compile')) backendCompileRequests += 1;
    });
  }
  page.on('request', (request) => {
    if (request.url().includes('/api/lib-zip')) libZipRequests += 1;
  });
  await page.addInitScript(({ roomCode, compilerMode }) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', compilerMode);
    if (roomCode) window.localStorage.setItem('NETWORK_ROOM_CODE', roomCode);
    window.__openhwFallbackEvents = [];
    window.addEventListener('openhw:compiler-fallback', (e) => {
      window.__openhwFallbackEvents.push(e.detail || {});
    });
  }, { roomCode: room, compilerMode: mode });
  await gotoSimulator(page);

  // Time discipline: runCircuit parks in OpenHWE2E.run for the whole forMs
  // window, so a compile failure must fail FAST before the long wait. We
  // poll the compile side-channel + fallback events while the run is in
  // flight (the run promise itself keeps going in the page); a fallback
  // line or a non-browser result settles the cell as compile-fail and we
  // stop the simulation instead of burning the needle window.
  const t0 = Date.now();
  const runPromise = runCircuit(page, circuit, runArgs).catch((e) => ({ threw: String(e?.message || e) }));
  let result = null;
  let fallbacks = [];
  let compileFailedFast = false;
  // Browser mode: fast-fail within 20s (a fallback line or non-browser
  // result settles it). Backend-control mode: backend compiles are slow
  // (10–20s+), so poll up to 90s for the backend result to settle, then
  // wait for the REAL run verdict (bounded by the sketch's forMs) instead
  // of stopping early — stopping early produced verdict.ok=undefined and
  // invalidated the control (serial empty, needles missed spuriously).
  const wantSource = mode === 'backend' ? 'backend' : 'browser';
  const deadline = t0 + (mode === 'backend' ? 90000 : 20000);
  while (Date.now() < deadline) {
    const snap = await page.evaluate(() => ({
      result: window.__openhwLastCompileResult || null,
      fallbacks: window.__openhwFallbackEvents || [],
    })).catch(() => null);
    if (snap) {
      result = snap.result;
      fallbacks = snap.fallbacks;
      if (mode === 'browser' && (fallbacks.length || (result && result.compileSource !== 'browser'))) {
        compileFailedFast = true;
        break;
      }
      if (result?.compileSource === wantSource) break;
    }
    await page.waitForTimeout(1000);
  }
  const elapsedMs = Date.now() - t0;
  let verdict;
  if (compileFailedFast) {
    verdict = await Promise.race([
      runPromise,
      page.waitForTimeout(5000).then(() => null),
    ]);
    if (!verdict) {
      await page.evaluate(() => window.OpenHWE2E?.stop?.()).catch(() => {});
      verdict = await Promise.race([
        runPromise,
        page.waitForTimeout(20000).then(() => ({ settledEarly: true })),
      ]);
    }
  } else if (mode === 'backend') {
    // Real runtime verdict: wait for the run promise (forMs-bounded).
    verdict = await Promise.race([
      runPromise,
      page.waitForTimeout(300000).then(() => null),
    ]);
    if (!verdict) {
      await page.evaluate(() => window.OpenHWE2E?.stop?.()).catch(() => {});
      verdict = await Promise.race([
        runPromise,
        page.waitForTimeout(20000).then(() => ({ settledEarly: true })),
      ]);
    }
  } else {
    // Browser compile settled OK: give the guest its real run window
    // (forMs-bounded) so a runtime marker can actually arrive — stopping
    // at 15s invalidated the BLE runtime verdict in round 1, and 90s was
    // still short for WiFi join+DHCP in round 2 (serial empty at stop).
    const runWindowMs = Math.min(300000, Math.max(90000, Number(runArgs.forMs || 0) + 60000));
    verdict = await Promise.race([
      runPromise,
      page.waitForTimeout(runWindowMs).then(() => null),
    ]);
    if (!verdict) {
      await page.evaluate(() => window.OpenHWE2E?.stop?.()).catch(() => {});
      verdict = await Promise.race([
        runPromise,
        page.waitForTimeout(20000).then(() => ({ settledEarly: true })),
      ]);
    }
  }
  if (!result) {
    result = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    fallbacks = await page.evaluate(() => window.__openhwFallbackEvents || []).catch(() => []);
  }
  // Artifact size/hash evidence (confirmation round): the side-channel now
  // forwards browserCompile.steps; capture step names/bytes + any artifact
  // size fields so browser-vs-backend BLE images can be compared. Also
  // stamp first-serial timing from the verdict serial lines if present.
  const artifactEvidence = await page.evaluate(() => {
    const r = window.__openhwLastCompileResult || {};
    const steps = (r.browserCompile?.steps || []).map((s) => ({
      name: s.name || null, tool: s.tool || null, exit: s.exit ?? null, bytes: s.bytes ?? null,
    }));
    return {
      totalMs: r.totalMs ?? null,
      artifactSize: r.artifactSize ?? r.artifactBytes ?? r.size ?? r.binSize ?? null,
      artifactSha256: r.artifactSha256 ?? r.sha256 ?? r.hash ?? null,
      packs: r.browserCompile?.packs || null,
      family: r.browserCompile?.family || null,
      board: r.browserCompile?.board || null,
      stepCount: steps.length,
      steps,
      browserError: r.browserError || r.compilerFallback || null,
    };
  }).catch(() => null);
  const firstSerialAtMs = Array.isArray(verdict.serialLines) && verdict.serialLines.length
    ? (verdict.serialLines[0]?.atMs ?? verdict.serialLines[0]?.t ?? verdict.serialLines[0]?.ms ?? null)
    : null;
  const stashed = verdict.stashedSerial || '';
  const serial = String(verdict.serial || stashed || '');
  const runtimeOk = !runtimeMarker || serial.includes(runtimeMarker);
  const needleOk = runtimeNeedles.every((n) => serial.includes(n));
  const compileOk = result?.compileSource === 'browser' && !result?.compilerFallback;

  console.log(`AUDIT_ESP32_CONN|${cell}|${JSON.stringify({
    mode,
    elapsedMs,
    compileFailedFast,
    fqbn: result?.fqbn || null,
    compileSource: result?.compileSource || null,
    compilerFallback: result?.compilerFallback || null,
    fallbackEvents: fallbacks,
    artifactType: result?.artifactType || null,
    backendCompileRequests,
    libZipRequests,
    compileOk,
    runtimeOk,
    needleOk,
    runtimeNeedlesMissed: runtimeNeedles.filter((n) => !serial.includes(n)),
    verdictOk: verdict.ok,
    verdictPass: verdict.pass,
    verdictReasons: verdict.reasons,
    verdictErrors: verdict.errors,
    verdictThrew: verdict.threw || null,
    artifactEvidence,
    firstSerialAtMs,
    serialHead: serial.slice(0, 400),
    serialTail: serial.slice(-600),
    stashedSerialTail: stashed.slice(-300),
    consoleTail: consoleLines.slice(-12),
  })}`);

  // Compile verdict is the audit's primary claim. A fast compile failure
  // (fallback observed within the 20s poll) fails here immediately — the
  // backend-control re-run classifies it, per coordinator rule.
  expect(verdict.ok).toBe(true);
  expect(result, 'compile result side-channel must be set').not.toBeNull();
  if (mode === 'backend') {
    // Backend-control cell: identical board+sketch through /api/compile.
    expect(result.compileSource).toBe('backend');
    expect(backendCompileRequests).toBeGreaterThan(0);
  } else {
    expect(result.compileSource).toBe('browser');
    expect(result.compilerFallback).toBeNull();
    expect(backendCompileRequests).toBe(0);
  }
  if (expectLibZip) expect(libZipRequests, 'backend ZIP must be fetched').toBeGreaterThan(0);
  // Runtime verdict: serial needle evidence, reported separately above.
  expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  expect(runtimeOk, `runtime marker ${runtimeMarker} missing from serial`).toBe(true);
  expect(needleOk, `runtime needles missing: ${runtimeNeedles.filter((n) => !serial.includes(n)).join(', ')}`).toBe(true);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
}

/**
 * Shared cell body: browser mode, /api/compile blocked, one log line of
 * evidence, then the same assertions the browser cells in
 * compile-browser.spec.js make.
 */
async function auditCell(page, context, { cell, circuit, runArgs, expectLibZip = false, expectOledLit = false }) {
  const consoleLines = collectConsole(page);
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
    window.__openhwFallbackEvents = [];
    window.addEventListener('openhw:compiler-fallback', (e) => {
      window.__openhwFallbackEvents.push(e.detail || {});
    });
  });
  await gotoSimulator(page);

  const verdict = await runCircuit(page, circuit, runArgs);
  const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
  const fallbacks = await page.evaluate(() => window.__openhwFallbackEvents || []).catch(() => []);
  const oled = (verdict.telemetry || []).find((t) => String(t.id) === 'oled1');
  const vramLitBytes = Array.from(oled?.details?.state?.vram || []).filter((b) => b).length;

  console.log(`AUDIT_ESP32|${cell}|${JSON.stringify({
    fqbn: result?.fqbn || null,
    compileSource: result?.compileSource || null,
    compilerFallback: result?.compilerFallback || null,
    fallbackEvents: fallbacks,
    artifactType: result?.artifactType || null,
    backendCompileRequests,
    libZipRequests,
    verdictOk: verdict.ok,
    verdictPass: verdict.pass,
    verdictReasons: verdict.reasons,
    verdictErrors: verdict.errors,
    serialTail: String(verdict.serial || '').slice(-300),
    vramLitBytes,
    consoleTail: consoleLines.slice(-12),
  })}`);

  expect(verdict.ok).toBe(true);
  expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  expect(result, 'compile result side-channel must be set').not.toBeNull();
  expect(result.compileSource).toBe('browser');
  expect(result.compilerFallback).toBeNull();
  expect(backendCompileRequests).toBe(0);
  if (expectLibZip) expect(libZipRequests, 'backend ZIP must be fetched').toBeGreaterThan(0);
  if (expectOledLit) expect(vramLitBytes).toBeGreaterThan(20);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
}

const OLED_WIRES_CLASSIC = [
  { from: 'board1:21', to: 'oled1:SDA' },
  { from: 'board1:22', to: 'oled1:SCL' },
  { from: 'board1:3V3', to: 'oled1:VCC' },
  { from: 'board1:GND.1', to: 'oled1:GND' },
];

function oledCode(marker) {
  return [
    '#include <Wire.h>',
    '#include <Adafruit_GFX.h>',
    '#include <Adafruit_SSD1306.h>',
    'Adafruit_SSD1306 d(128,64,&Wire,-1);',
    'void setup(){',
    '  Serial.begin(115200);',
    '  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("OLED_BEGIN_FAIL");for(;;);}',
    '  d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0);',
    '  d.println("Hello!"); d.display();',
    `  Serial.println("${marker}");`,
    '}',
    'void loop(){delay(1000);}',
  ].join('\n');
}

test.describe('ESP32 browser-compile audit', () => {
  test.setTimeout(420000);

  // Control: the existing ESP32 SSD1306 cell, copied (openhw-esp32sc).
  test('esp32sc x SSD1306 OLED packed (control)', async ({ page, context }) => {
    await auditCell(page, context, {
      cell: 'esp32sc-ssd1306-packed',
      circuit: {
        components: [
          { id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
          { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 120 },
        ],
        wires: OLED_WIRES_CLASSIC,
        code: oledCode('SC_OLED_BROWSER_OK'),
        librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n',
      },
      runArgs: {
        forMs: 60000,
        selectTelemetry: ['oled1'],
        serialNeedle: 'SC_OLED_BROWSER_OK',
        telemetryMode: 'detail',
      },
      expectOledLit: true,
    });
  });

  // architectures=avr ZIP on ESP32: warn-not-throw path.
  test('esp32sc x LiquidCrystal I2C via backend ZIP (arch=avr warn path)', async ({ page, context }) => {
    const code = [
      '#include <Wire.h>',
      '#include <LiquidCrystal_I2C.h>',
      'LiquidCrystal_I2C lcd(0x27, 16, 2);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(800);',
      '  Serial.println("ESP32_LCD_ZIP_OK");',
      '  lcd.init();',
      '  lcd.backlight();',
      '  lcd.print("hi");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    await auditCell(page, context, {
      cell: 'esp32sc-liquidcrystal-i2c-zip',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
        librariesTxt: 'LiquidCrystal I2C\n',
      },
      runArgs: {
        forMs: 30000,
        serialNeedle: 'ESP32_LCD_ZIP_OK',
        telemetryMode: 'detail',
      },
      expectLibZip: true,
    });
  });

  // RF24: absent from /api/lib-index, present via /api/lib-zip (arch=*).
  // Marker is printed before radio.begin(): there is no nRF24 module wired,
  // and this cell audits the compile of the ZIP translation units.
  test('esp32sc x RF24 via backend ZIP', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <RF24.h>',
      'RF24 radio(5, 17);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(300);',
      '  Serial.println("ESP32_RF24_ZIP_OK");',
      '  if (radio.begin()) { Serial.println("RF24_BEGIN_OK"); }',
      '  else { Serial.println("RF24_BEGIN_FAIL"); }',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');
    await auditCell(page, context, {
      cell: 'esp32sc-rf24-zip',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
        librariesTxt: 'RF24\n',
      },
      runArgs: {
        forMs: 30000,
        serialNeedle: 'ESP32_RF24_ZIP_OK',
        telemetryMode: 'detail',
      },
      expectLibZip: true,
    });
  });

  // Packed DHT (status=packed @1.4.7 for esp32-classic and esp32s3).
  // esp32sim has no one-wire bridge (boards-registry esp32sc limit), so no
  // DHT22 component is wired and no reading is asserted: compile + boot
  // marker is the audit, exactly like the ZIP cells above.
  test('esp32sc x DHT sensor library packed', async ({ page, context }) => {
    const code = [
      '#include <DHT.h>',
      '#define DHTPIN 15',
      '#define DHTTYPE DHT22',
      'DHT dht(DHTPIN, DHTTYPE);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  dht.begin();',
      '  Serial.println("ESP32_DHT_OK");',
      '}',
      'void loop(){',
      '  float h = dht.readHumidity();',
      '  float t = dht.readTemperature();',
      '  Serial.print("DHT h="); Serial.print(h);',
      '  Serial.print(" t="); Serial.println(t);',
      '  delay(1000);',
      '}',
    ].join('\n');
    await auditCell(page, context, {
      cell: 'esp32sc-dht-packed',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
        librariesTxt: 'DHT sensor library\n',
      },
      runArgs: {
        forMs: 20000,
        serialNeedle: 'ESP32_DHT_OK',
        telemetryMode: 'detail',
      },
    });
  });

  // 'Servo' is not-applicable-to-family in the esp32 manifests and
  // 'ESP32Servo' (the LEDC servo library, architectures=esp32) is not a
  // packed row, so the LEDC servo cell goes via backend ZIP.
  test('esp32sc x ESP32Servo (LEDC) via backend ZIP', async ({ page, context }) => {
    const code = [
      '#include <ESP32Servo.h>',
      'Servo servo1;',
      'void setup(){',
      '  Serial.begin(115200);',
      '  servo1.setPeriodHertz(50);',
      '  servo1.attach(13, 500, 2400);',
      '  servo1.write(90);',
      '  delay(300);',
      '  Serial.println("ESP32_SERVO_ZIP_OK");',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');
    await auditCell(page, context, {
      cell: 'esp32sc-esp32servo-zip',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
        librariesTxt: 'ESP32Servo\n',
      },
      runArgs: {
        forMs: 30000,
        serialNeedle: 'ESP32_SERVO_ZIP_OK',
        telemetryMode: 'detail',
      },
      expectLibZip: true,
    });
  });

  // Second board variant: openhw-esp32s3 (FQBN esp32:esp32:esp32s3).
  // Wired to GPIO8/GPIO9 (present on the S3 pin map; the classic 21/22
  // pins do not both exist there and the S3 Wire defaults are 8/9).
  test('esp32s3 x SSD1306 OLED packed', async ({ page, context }) => {
    await auditCell(page, context, {
      cell: 'esp32s3-ssd1306-packed',
      circuit: {
        components: [
          { id: 'board1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 },
          { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 120 },
        ],
        wires: [
          { from: 'board1:8', to: 'oled1:SDA' },
          { from: 'board1:9', to: 'oled1:SCL' },
          { from: 'board1:3V3', to: 'oled1:VCC' },
          { from: 'board1:GND.1', to: 'oled1:GND' },
        ],
        code: oledCode('ESP32S3_OLED_OK'),
        librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n',
      },
      runArgs: {
        forMs: 60000,
        selectTelemetry: ['oled1'],
        serialNeedle: 'ESP32S3_OLED_OK',
        telemetryMode: 'detail',
      },
      expectOledLit: true,
    });
  });
});

test.describe('ESP32 connectivity browser-compile audit', () => {
  test.setTimeout(600000);

  // Sketch shapes copied from the proven backend-mode cells; only the
  // compiler routing differs (browser mode + /api/compile blocked).
  const WIFI_SKETCH = [
    '#include <WiFi.h>',
    'void setup(){',
    '  Serial.begin(115200); delay(1000);',
    '  Serial.println("ESP-WIFI-START");',
    '  WiFi.mode(WIFI_STA); WiFi.disconnect(); delay(200);',
    '  int n = WiFi.scanNetworks();',
    '  Serial.print("SCAN n="); Serial.println(n);',
    '  WiFi.begin("ESP-GUEST"); delay(8000);',
    '  Serial.print("STATUS="); Serial.println(WiFi.status());',
    '  Serial.print("IP="); Serial.println(WiFi.localIP());',
    '  Serial.println("ESP-WIFI-DONE");',
    '}',
    'void loop(){ delay(5000); }',
  ].join('\n');

  const CAM_WIFI_SKETCH = [
    '#include <WiFi.h>',
    'void setup(){',
    '  Serial.begin(115200); delay(1000);',
    '  Serial.println("ESPCAM-START");',
    '  WiFi.begin("ESP-GUEST"); delay(8000);',
    '  Serial.print("STATUS="); Serial.println(WiFi.status());',
    '  Serial.print("IP="); Serial.println(WiFi.localIP());',
    '  Serial.println("ESPCAM-DONE");',
    '  Serial.println("SCAN-BEGIN");',
    '  int n = WiFi.scanNetworks();',
    '  Serial.print("SCAN n="); Serial.println(n);',
    '  Serial.println("SCAN-END");',
    '}',
    'void loop(){ delay(5000); }',
  ].join('\n');

  const CAM_HTTP_SKETCH = [
    '#include <WiFi.h>',
    '#include <HTTPClient.h>',
    'void setup() {',
    '  Serial.begin(115200); delay(1000);',
    '  Serial.println("ESPCAMHTTP-START");',
    '  WiFi.begin("ESP-GUEST"); delay(8000);',
    '  Serial.print("STATUS="); Serial.println(WiFi.status());',
    '  Serial.print("IP="); Serial.println(WiFi.localIP());',
    '  HTTPClient http; http.setTimeout(20000);',
    '  http.begin("http://10.150.211.85:8092/");',
    '  int code = http.GET();',
    '  Serial.print("HTTP-CODE:"); Serial.println(code);',
    '  if (code == 200) {',
    '    String body = http.getString(); body.trim();',
    '    Serial.print("HTTP-BODY:"); Serial.println(body);',
    '    if (body == "hello-openhw") Serial.println("HTTP-DONE");',
    '  }',
    '  http.end();',
    '  Serial.println("SCAN-BEGIN");',
    '  int n = WiFi.scanNetworks();',
    '  Serial.print("SCAN n="); Serial.println(n);',
    '  Serial.println("SCAN-END");',
    '}',
    'void loop() { delay(5000); }',
  ].join('\n');

  const BLE_S3_SKETCH = [
    '#include <BLEDevice.h>',
    '#include <BLEServer.h>',
    '#include <BLEUtils.h>',
    '#include <BLE2902.h>',
    '#define SERVICE_UUID        "181A"',
    '#define CHARACTERISTIC_UUID "2A6E"',
    'BLECharacteristic *pCharacteristic;',
    'bool deviceConnected = false;',
    'class MyServerCallbacks : public BLEServerCallbacks {',
    '  void onConnect(BLEServer* pServer) { deviceConnected = true; }',
    '  void onDisconnect(BLEServer* pServer) { deviceConnected = false; BLEDevice::startAdvertising(); }',
    '};',
    'void setup() {',
    '  Serial.begin(115200);',
    '  BLEDevice::init("ESP32S3_BLE");',
    '  BLEServer *pServer = BLEDevice::createServer();',
    '  pServer->setCallbacks(new MyServerCallbacks());',
    '  BLEService *pService = pServer->createService(SERVICE_UUID);',
    '  pCharacteristic = pService->createCharacteristic(',
    '    CHARACTERISTIC_UUID,',
    '    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY',
    '  );',
    '  pCharacteristic->addDescriptor(new BLE2902());',
    '  pService->start();',
    '  BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();',
    '  pAdvertising->addServiceUUID(SERVICE_UUID);',
    '  pAdvertising->setScanResponse(true);',
    '  BLEDevice::startAdvertising();',
    '  Serial.println("Advertising as ESP32S3_BLE...");',
    '}',
    'void loop() { delay(1000); }',
  ].join('\n');

  const USBHID_S3_SKETCH = [
    '#include "USB.h"',
    '#include "USBHIDKeyboard.h"',
    'USBHIDKeyboard Keyboard;',
    'void setup() {',
    '  Serial.begin(115200); delay(500);',
    '  USB.begin();',
    '  Keyboard.begin();',
    '  Serial.println("USBHID_READY");',
    '  Keyboard.print("hi");',
    '  Serial.println("USBHID_SENT");',
    '}',
    'void loop() { delay(1000); }',
  ].join('\n');

  const NVS_SKETCH = [
    '#include <Preferences.h>',
    'void setup(){',
    '  Serial.begin(115200); delay(300);',
    '  Serial.println("NVS_READY");',
    '  Preferences p; p.begin("cell", false);',
    '  p.putUInt("magic", 0xCAFE1234);',
    '  uint32_t v = p.getUInt("magic", 0);',
    '  p.end();',
    '  Serial.print("ESP_NVS:"); Serial.println(v, HEX);',
    '}',
    'void loop(){ delay(2000); }',
  ].join('\n');

  test('openhw-esp32 WiFi STA join + DHCP (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32-wifi-gateway',
      circuit: {
        components: [
          { id: 'esp1', type: 'openhw-esp32', attrs: { macAddress: '24:6F:28:00:00:31' }, x: 100, y: 100 },
        ],
        wires: [],
        code: WIFI_SKETCH,
        librariesTxt: 'WiFi\n',
      },
      runArgs: {
        forMs: 120000,
        serialNeedle: 'ESP-WIFI-DONE',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'ESP-WIFI-DONE',
      runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'],
      room: 'auditwifi1',
    });
  });

  test('openhw-esp32-cam WiFi DHCP (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32cam-wifi-gateway',
      circuit: {
        components: [
          { id: 'cam1', type: 'openhw-esp32-cam', attrs: {}, x: 100, y: 100 },
        ],
        wires: [],
        code: CAM_WIFI_SKETCH,
        librariesTxt: 'WiFi\n',
      },
      runArgs: {
        forMs: 180000,
        serialNeedle: 'ESPCAM-DONE',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'ESPCAM-DONE',
      runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'],
      room: 'covcam',
    });
  });

  test('openhw-esp32-cam HTTP GET via gateway NAT (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32cam-http-gateway',
      circuit: {
        components: [
          { id: 'cam_http', type: 'openhw-esp32-cam', attrs: { macAddress: '24:6F:28:00:00:11' }, x: 100, y: 100 },
        ],
        wires: [],
        code: CAM_HTTP_SKETCH,
        librariesTxt: 'WiFi\n',
      },
      runArgs: {
        forMs: 240000,
        serialNeedle: 'HTTP-CODE:',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'HTTP-CODE:',
      runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'],
      room: 'camhttp1',
    });
  });

  test('openhw-esp32s3 BLE advertising GATT server (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32s3-ble-advertising',
      circuit: {
        components: [
          { id: 's3_1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 },
        ],
        wires: [],
        code: BLE_S3_SKETCH,
      },
      runArgs: {
        forMs: 60000,
        serialNeedle: 'Advertising as ESP32S3_BLE...',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'Advertising as ESP32S3_BLE...',
      runtimeNeedles: [],
    });
  });

  test('openhw-esp32s3 USB HID keyboard (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32s3-usbhid-keyboard',
      circuit: {
        components: [
          { id: 'board1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 },
        ],
        wires: [],
        code: USBHID_S3_SKETCH,
      },
      runArgs: {
        forMs: 60000,
        serialNeedle: 'USBHID_SENT',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'USBHID_SENT',
      runtimeNeedles: ['USBHID_READY'],
    });
  });

  test('openhw-esp32 Preferences/NVS roundtrip (browser compile)', async ({ page, context }) => {
    await auditConnectivityCell(page, context, {
      cell: 'esp32-nvs-preferences',
      circuit: {
        components: [
          { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        ],
        wires: [],
        code: NVS_SKETCH,
      },
      runArgs: {
        forMs: 60000,
        serialNeedle: 'ESP_NVS:',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'ESP_NVS:CAFE1234',
      runtimeNeedles: ['NVS_READY', 'ESP_NVS:CAFE1234'],
    });
  });

  // ---- Backend controls: identical board+sketch, backend compiler ----
  // Coordinator rule: any browser compile/runtime failure gets an identical
  // backend-mode re-run. Classification:
  //   backend PASS  => browser-only failure (INVESTIGATE: browser pack gap)
  //   backend FAIL  => pre-existing (same failure both compilers)
  const BACKEND_CONTROLS = [
    {
      name: 'openhw-esp32 WiFi STA (BACKEND control)',
      cell: 'esp32-wifi-gateway-backend-control',
      circuit: {
        components: [{ id: 'esp1', type: 'openhw-esp32', attrs: { macAddress: '24:6F:28:00:00:31' }, x: 100, y: 100 }],
        wires: [], code: WIFI_SKETCH, librariesTxt: 'WiFi\n',
      },
      runArgs: { forMs: 120000, serialNeedle: 'ESP-WIFI-DONE', telemetryMode: 'detail' },
      runtimeMarker: 'ESP-WIFI-DONE', runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'], room: 'auditwifi1',
    },
    {
      name: 'openhw-esp32-cam WiFi DHCP (BACKEND control)',
      cell: 'esp32cam-wifi-gateway-backend-control',
      circuit: {
        components: [{ id: 'cam1', type: 'openhw-esp32-cam', attrs: {}, x: 100, y: 100 }],
        wires: [], code: CAM_WIFI_SKETCH, librariesTxt: 'WiFi\n',
      },
      runArgs: { forMs: 180000, serialNeedle: 'ESPCAM-DONE', telemetryMode: 'detail' },
      runtimeMarker: 'ESPCAM-DONE', runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'], room: 'covcam',
    },
    {
      name: 'openhw-esp32-cam HTTP GET (BACKEND control)',
      cell: 'esp32cam-http-gateway-backend-control',
      circuit: {
        components: [{ id: 'cam_http', type: 'openhw-esp32-cam', attrs: { macAddress: '24:6F:28:00:00:11' }, x: 100, y: 100 }],
        wires: [], code: CAM_HTTP_SKETCH, librariesTxt: 'WiFi\n',
      },
      runArgs: { forMs: 240000, serialNeedle: 'HTTP-CODE:', telemetryMode: 'detail' },
      runtimeMarker: 'HTTP-CODE:', runtimeNeedles: ['STATUS=3', 'IP=192.168.4.'], room: 'camhttp1',
    },
    {
      name: 'openhw-esp32s3 BLE advertising (BACKEND control)',
      cell: 'esp32s3-ble-advertising-backend-control',
      circuit: {
        components: [{ id: 's3_1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 }],
        wires: [], code: BLE_S3_SKETCH,
      },
      runArgs: { forMs: 60000, serialNeedle: 'Advertising as ESP32S3_BLE...', telemetryMode: 'detail' },
      runtimeMarker: 'Advertising as ESP32S3_BLE...', runtimeNeedles: [],
    },
    {
      name: 'openhw-esp32s3 USB HID (BACKEND control)',
      cell: 'esp32s3-usbhid-keyboard-backend-control',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 }],
        wires: [], code: USBHID_S3_SKETCH,
      },
      runArgs: { forMs: 60000, serialNeedle: 'USBHID_SENT', telemetryMode: 'detail' },
      runtimeMarker: 'USBHID_SENT', runtimeNeedles: ['USBHID_READY'],
    },
    {
      name: 'openhw-esp32 Preferences/NVS (BACKEND control)',
      cell: 'esp32-nvs-preferences-backend-control',
      circuit: {
        components: [{ id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 }],
        wires: [], code: NVS_SKETCH,
      },
      runArgs: { forMs: 60000, serialNeedle: 'ESP_NVS:', telemetryMode: 'detail' },
      runtimeMarker: 'ESP_NVS:CAFE1234', runtimeNeedles: ['NVS_READY', 'ESP_NVS:CAFE1234'],
    },
  ];

  for (const ctl of BACKEND_CONTROLS) {
    test(ctl.name, async ({ page, context }) => {
      await auditConnectivityCell(page, context, { ...ctl, mode: 'backend' });
    });
  }

  // RF24 ZIP backend control (core cell above: browser compile FAIL,
  // clang on examples_linux TU). Identical sketch/libsTxt via backend.
  test('openhw-esp32sc RF24 ZIP (BACKEND control)', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <RF24.h>',
      'RF24 radio(5, 17);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(300);',
      '  Serial.println("ESP32_RF24_ZIP_OK");',
      '  if (radio.begin()) { Serial.println("RF24_BEGIN_OK"); }',
      '  else { Serial.println("RF24_BEGIN_FAIL"); }',
      '}',
      'void loop(){ delay(500); }',
    ].join('\n');
    await auditConnectivityCell(page, context, {
      cell: 'esp32sc-rf24-zip-backend-control',
      mode: 'backend',
      circuit: {
        components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
        librariesTxt: 'RF24\n',
      },
      runArgs: {
        forMs: 60000,
        serialNeedle: 'ESP32_RF24_ZIP_OK',
        telemetryMode: 'detail',
      },
      runtimeMarker: 'ESP32_RF24_ZIP_OK',
      runtimeNeedles: [],
      // No expectLibZip: backend mode resolves RF24 server-side.
    });
  });
});
