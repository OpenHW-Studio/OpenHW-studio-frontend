import { test, expect } from '@playwright/test';

/**
 * PICO FAMILY browser-compile AUDIT (resume copy; fast-fail applied).
 * Modelled on tests/e2e/compile-browser.spec.js helpers.
 * Fast-fail rule: once the compile has SETTLED, a non-browser compileSource
 * or a fallback console line aborts the needle wait within ~20s (poll 500ms,
 * stop() called). The long forMs waits apply ONLY when a real browser
 * artifact booted (compileSource==='browser' observed). A compile that has
 * not settled yet is never aborted for silence alone (slow!=dead).
 * Backend-control cells run ONLY on runtime failure (AUDIT_BCTL=1 gate):
 *   A browser-compile FAIL (backend = control evidence)
 *   B compile PASS + runtime FAIL + backend runtime PASS (browser-only runtime bug)
 *   C compile PASS + runtime FAIL + backend runtime FAIL (common/engine bug)
 *   D compile PASS + runtime PASS (no control needed)
 *
 * Each cell logs one line: AUDIT_PICO_RESULT {json}
 * Classification in the log: browserPass / backendFallback / fail
 * Browser cells block the /api/compile route to prove no backend fallback;
 * the Pico2W + backend-control cells deliberately allow it.
 *
 * CONNECTIVITY addendum (cells 10-18): compile result and runtime needle are
 * recorded SEPARATELY. Compile pass = __openhwLastCompileResult.compileSource
 * ==='browser' + uf2 with /api/compile blocked. Runtime pass = serial needle.
 * Proven sketches are copied from pico-wifi-gateway / -ap-serve / -lan /
 * pico-http-gateway / pico-wifi-dns. BLE/USB-HID have no proven Arduino-sketch
 * cell on Pico (existing cells flash prebuilt .uf2 firmware), so cells 16/17
 * use minimal sketches against the core's published headers.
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

const FAIL_FAST_GRACE_MS = 3000; // see ~20s post-compile poll budget in auditCell
let lastRunMeta = { fastFailed: false, compileMs: null };

async function runCircuit(page, circuit, runArgs, extraBoards = null, opts = {}) {
  const attempt = async () => {
    lastRunMeta = { fastFailed: false, compileMs: null };
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit(args), circuit);
    expect(setup.ok).toBe(true);
    if (extraBoards?.second) {
      const setup2 = await page.evaluate((args) => window.OpenHWE2E.setupCircuitBoards({ extra: { [args.id]: args.code } }), { id: extraBoards.second.id, code: extraBoards.second.code });
      expect(setup2.ok).toBe(true);
    }
    const t0 = Date.now();
    const runPromise = page.evaluate((args) => window.OpenHWE2E.run(args), runArgs);
    let settled = false;
    runPromise.then(() => { settled = true; }).catch(() => { settled = true; });
    if (opts.fastFail) {
      // Fast-fail (resume rule): abort the needle wait ONLY on a settled
      // dead compile — fallback console line seen, or
      // __openhwLastCompileResult.compileSource settled to !=='browser'.
      // Silence alone never aborts (a slow cold compile must finish; the
      // outer deadline below mirrors the pre-existing behaviour). When a
      // real browser artifact is observed, the full forMs needle wait runs.
      const deadline = t0 + FAIL_FAST_GRACE_MS + (runArgs.forMs || 0);
      let sawBrowserArtifact = false;
      for (;;) {
        if (settled) break;
        if (Date.now() > deadline) break;
        let dead = opts.hasCompileFailure ? opts.hasCompileFailure() : false;
        if (!dead && !sawBrowserArtifact) {
          try {
            const src = await page.evaluate(() => window.__openhwLastCompileResult?.compileSource || null);
            if (src === 'browser') sawBrowserArtifact = true;
            else if (src !== null) dead = true; // settled, not browser
          } catch { /* context busy/destroyed: keep polling */ }
        }
        if (dead) {
          lastRunMeta = { fastFailed: true, compileMs: Date.now() - t0, sawBrowserArtifact };
          try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* stop is best-effort */ }
          break;
        }
        await page.waitForTimeout(500);
      }
    }
    let verdict;
    if (lastRunMeta.fastFailed) {
      // stop() does not settle a no-artifact run(): it sits out the full
      // forMs needle poll (measured 90s+ tail). Race a 3s grace, then
      // synthesize the FAIL verdict — the compile failure is already proven.
      runPromise.catch(() => {});
      verdict = await Promise.race([
        runPromise.catch((err) => ({
          ok: false, pass: false, reasons: [`run aborted: ${String(err?.message || err).slice(0, 300)}`], serial: '', errors: [String(err?.message || err)],
        })),
        new Promise((res) => setTimeout(() => res(null), 3000)),
      ]);
      if (!verdict) verdict = { ok: true, pass: false, reasons: ['fast-failed: dead browser compile (see fallbackLines)'], serial: '', errors: [] };
    } else {
      verdict = await runPromise.catch((err) => ({
        ok: false, pass: false, reasons: [`run aborted: ${String(err?.message || err).slice(0, 300)}`], serial: '', errors: [String(err?.message || err)],
      }));
    }
    lastRunMeta.compileMs = lastRunMeta.compileMs ?? (Date.now() - t0);
    return verdict;
  };
  try {
    const verdict = await attempt();
    // A vite dep-optimization reload mid-run destroys the evaluate context;
    // runPromise.catch converts that to a verdict, so the catch-retry below
    // never fires. Detect it in the verdict reasons and retry ONCE.
    if (/Execution context was destroyed|navigat/i.test(String(verdict?.reasons?.join(' ') || ''))) {
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      lastRunMeta = { fastFailed: false, compileMs: null };
      return attempt();
    }
    return verdict;
  } catch (err) {
    // Single HMR recovery here; auditCell must NOT retry at cell level.
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    return attempt();
  }
}

function summarizeResult(result) {
  if (!result) return null;
  return {
    fqbn: result.fqbn || null,
    compileSource: result.compileSource || null,
    compilerFallback: result.compilerFallback || null,
    artifactType: result.artifactType || null,
    browserSteps: result.browserCompile?.steps || null,
    diagnostics: result.diagnostics || null,
    stdoutTail: result.stdout ? String(result.stdout).slice(-800) : null,
  };
}

async function auditCell({ page, context, label, boardType, boardId, code, librariesTxt, needle, mode, blockCompile, expectKind, forMs = 12000, extraBoards = null, roomCode = null, timeoutMs = null, backendOnRuntimeFail = false }) {
  const cellT0 = Date.now();
  test.setTimeout(timeoutMs ?? (expectKind === 'fallback' ? 360000 : 300000));
  const consoleLines = collectConsole(page);
  const hasCompileFailure = () => mode === 'browser' && consoleLines.some((l) => l.includes('in-browser unavailable') || l.includes('E_BROWSER') || l.includes('clang exited') || l.includes('fatal error'));
  let backendCompileRequests = 0;
  let libZipRequests = 0;
  page.on('request', (request) => {
    const u = request.url();
    if (!blockCompile && u.includes('/api/compile')) backendCompileRequests += 1;
    if (u.includes('/api/lib-zip')) libZipRequests += 1;
  });
  if (blockCompile) {
    await context.route('**/api/compile**', (route) => route.abort());
  }
  await page.addInitScript((args) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', args.mode);
    if (args.roomCode) window.localStorage.setItem('NETWORK_ROOM_CODE', args.roomCode);
  }, { mode, roomCode });
  await gotoSimulator(page);

  let verdict = null;
  let runError = null;
  try {
    const components = [{ id: boardId, type: boardType, attrs: extraBoards?.attrs || {}, x: 100, y: 100 }];
    if (extraBoards?.second) components.push({ id: extraBoards.second.id, type: extraBoards.second.type, attrs: {}, x: 500, y: 100 });
    verdict = await runCircuit(page, {
      components,
      wires: [],
      code,
      librariesTxt,
    }, {
      forMs,
      serialNeedle: needle,
      telemetryMode: 'detail',
    }, extraBoards, { fastFail: mode === 'browser' && expectKind !== 'fallback', hasCompileFailure });
  } catch (err) {
    runError = String(err?.message || err).slice(0, 1200);
  }

  let result = null;
  let payload = null;
  try { result = await page.evaluate(() => window.__openhwLastCompileResult || null); } catch { /* context gone */ }
  try { payload = await page.evaluate(() => window.__openhwLastCompilePayload || null); } catch { /* context gone */ }
  try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* already stopped */ }

  const fallbackLines = consoleLines.filter((l) => l.includes('in-browser unavailable') || l.includes('[library-zip]') || l.includes('E_BROWSER') || l.includes('clang exited') || l.includes('fatal error'));
  const classification = result?.compileSource === 'browser' && verdict?.pass
    ? 'PASS_BROWSER'
    : result?.compileSource === 'backend' && verdict?.pass
      ? 'PASS_BACKEND_FALLBACK'
      : 'FAIL';
  const audit = {
    label,
    boardType,
    mode,
    expectKind,
    classification,
    verdictOk: verdict?.ok ?? null,
    verdictPass: verdict?.pass ?? null,
    verdictReasons: verdict?.reasons ?? null,
    serialTail: String(verdict?.serial || '').slice(-300),
    runError,
    result: summarizeResult(result),
    payloadFqbn: payload?.fqbn || null,
    payloadLibrariesTxt: payload?.libraries_txt || null,
    elapsedMs: Date.now() - cellT0,
    fastFailed: lastRunMeta.fastFailed,
    compilePhaseMs: lastRunMeta.compileMs,
    backendCompileRequests,
    libZipRequests,
    fallbackLines: fallbackLines.slice(-6),
    consoleTail: consoleLines.slice(-12),
  };
  console.log(`AUDIT_PICO_RESULT ${JSON.stringify(audit)}`);

  // Soft assertions: audit must still report every cell.
  expect.soft(audit.verdictOk, `${label} verdict.ok`).toBe(true);
  if (expectKind === 'browser') {
    expect.soft(audit.verdictPass, `${label} verdict.pass`).toBe(true);
    expect.soft(result?.compileSource, `${label} compileSource`).toBe('browser');
    expect.soft(result?.compilerFallback ?? null, `${label} compilerFallback`).toBeNull();
    if (blockCompile) expect.soft(backendCompileRequests, `${label} backendCompileRequests`).toBe(0);
  } else if (expectKind === 'fallback') {
    expect.soft(audit.verdictPass, `${label} verdict.pass`).toBe(true);
    expect.soft(result?.compileSource, `${label} compileSource`).toBe('backend');
    expect.soft(result?.compilerFallback?.code, `${label} fallback.code`).toBe('E_BROWSER_UNSUPPORTED_FQBN');
  } else if (expectKind === 'backend') {
    expect.soft(audit.verdictPass, `${label} verdict.pass`).toBe(true);
    expect.soft(result?.compileSource, `${label} compileSource`).toBe('backend');
  } else if (expectKind === 'compile-only') {
    // Connectivity cells: KEY question is the in-browser compile. Runtime
    // needle is recorded in the AUDIT_PICO_RESULT log but not asserted.
    expect.soft(result?.compileSource, `${label} compileSource`).toBe('browser');
    expect.soft(result?.compilerFallback ?? null, `${label} compilerFallback`).toBeNull();
    expect.soft(result?.artifactType, `${label} artifactType`).toBe('uf2');
    if (blockCompile) expect.soft(backendCompileRequests, `${label} backendCompileRequests`).toBe(0);
  }
  audit.compileResult = result?.compileSource === 'browser' && result?.artifactType === 'uf2' ? 'PASS' : 'FAIL';
  audit.runtimeResult = verdict?.pass ? 'PASS' : 'FAIL';
  audit.elapsedMs = Date.now() - cellT0;
  console.log(`AUDIT_PICO_CONN ${JSON.stringify({ label, compile: audit.compileResult, runtime: audit.runtimeResult, compileSource: result?.compileSource || null, fallback: result?.compilerFallback || null, reasons: verdict?.reasons || null, serialTail: audit.serialTail, elapsedMs: audit.elapsedMs, fastFailed: audit.fastFailed, compilePhaseMs: audit.compilePhaseMs })}`);

  // Coordinator rule: backend rerun ONLY when this browser cell runtime-FAILED
  // (incl. compile-fail: backend is control evidence). Never for PASS cells.
  // NOTE: page already installed browser mode + /api/compile block via init
  // script/route; a true backend rerun needs a fresh page — deferred to the
  // dedicated *-backendctl cells (cells 20-25) + cell 8/15, run only for
  // runtime-failed cells. Flagged here for the consolidated table:
  audit.backendControlNeeded = backendOnRuntimeFail && audit.runtimeResult === 'FAIL';
  // A/B/C/D: D and A decidable from the browser cell alone; B vs C needs the
  // backend-control cell (run only on runtime FAIL, AUDIT_BCTL=1).
  audit.abcd = audit.compileResult === 'FAIL' ? 'A'
    : audit.runtimeResult === 'PASS' ? 'D' : 'B-or-C';
  console.log(`AUDIT_PICO_CLASS ${JSON.stringify({ label, class: audit.abcd, compile: audit.compileResult, runtime: audit.runtimeResult, backendControlNeeded: audit.backendControlNeeded })}`);
  if (audit.backendControlNeeded) console.log(`AUDIT_PICO_BCTL_NEEDED ${JSON.stringify({ label, compile: audit.compileResult, runtime: audit.runtimeResult })}`);
  return audit;
}

const bctl = process.env.AUDIT_BCTL === '1' ? test : test.skip; // backend controls ONLY on runtime failure

const SERVO_CODE = (needle) => [
  '#include <Servo.h>',
  'Servo s;',
  'void setup(){',
  '  Serial1.begin(115200);',
  '  s.attach(2);',
  '  s.write(45);',
  '  delay(300);',
  `  Serial1.println("${needle}");`,
  '}',
  'void loop(){ delay(400); }',
].join('\n');

const LCD_CODE = [
  '#include <Wire.h>',
  '#include <LiquidCrystal_I2C.h>',
  'LiquidCrystal_I2C lcd(0x27, 16, 2);',
  'void setup(){',
  '  Serial1.begin(115200);',
  '  delay(800);',
  '  Serial1.println("AUDIT_LCD_I2C_OK");',
  '  lcd.init();',
  '  lcd.backlight();',
  '  lcd.print("hi");',
  '}',
  'void loop(){ delay(400); }',
].join('\n');

test.describe('PICO FAMILY browser-compile audit', () => {
  test('1 LCD I2C ZIP pico (named PASS-expect, layers fix confirm)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico+LiquidCrystalI2C-zip', boardType: 'openhw-pico', boardId: 'pico1',
      code: LCD_CODE, librariesTxt: 'LiquidCrystal I2C\n', needle: 'AUDIT_LCD_I2C_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser', forMs: 15000,
    });
  });

  test('2 Servo packed pico (control)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico+Servo-packed', boardType: 'openhw-pico', boardId: 'pico1',
      code: SERVO_CODE('AUDIT_PICO_SERVO_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICO_SERVO_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  test('3 DHT packed pico', async ({ page, context }) => {
    const code = [
      '#include <DHT.h>',
      'DHT dht(2, DHT22);',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  dht.begin();',
      '  delay(300);',
      '  Serial1.println("AUDIT_PICO_DHT_OK");',
      '  Serial1.print("hum="); Serial1.println(dht.readHumidity());',
      '}',
      'void loop(){ delay(1000); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+DHT-packed', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'DHT sensor library\n', needle: 'AUDIT_PICO_DHT_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  test('4 SSD1306 packed pico', async ({ page, context }) => {
    const code = [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      'Adafruit_SSD1306 d(128,64,&Wire,-1);',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial1.println("AUDIT_OLED_BEGIN_FAIL");}',
      '  d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0);',
      '  d.println("Hello!"); d.display();',
      '  Serial1.println("AUDIT_PICO_OLED_OK");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+SSD1306-packed', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n', needle: 'AUDIT_PICO_OLED_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser', forMs: 20000,
    });
  });

  test('5 Servo packed pico-w (rpipicow)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico-w+Servo-packed', boardType: 'openhw-pico-w', boardId: 'picow1',
      code: SERVO_CODE('AUDIT_PICOW_SERVO_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICOW_SERVO_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  test('6 Servo packed pico-2 (rpipico2)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico-2+Servo-packed', boardType: 'openhw-pico-2', boardId: 'pico21',
      code: SERVO_CODE('AUDIT_PICO2_SERVO_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICO2_SERVO_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  test('7 Servo pico-2-w named fallback (rpipico2w unsupported)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico-2-w+Servo-fallback', boardType: 'openhw-pico-2-w', boardId: 'pico2w1',
      code: SERVO_CODE('AUDIT_PICO2W_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICO2W_OK',
      mode: 'browser', blockCompile: false, expectKind: 'fallback', forMs: 16000,
    });
  });

  bctl('8 LCD I2C pico BACKEND control', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico+LiquidCrystalI2C-backend-control', boardType: 'openhw-pico', boardId: 'pico1',
      code: LCD_CODE, librariesTxt: 'LiquidCrystal I2C\n', needle: 'AUDIT_LCD_I2C_OK',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 15000,
    });
  });

  test('9 ILI9341 packed pico (time permitting)', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_ILI9341.h>',
      'Adafruit_ILI9341 tft(8, 9);',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  tft.begin();',
      '  tft.fillScreen(0x0000);',
      '  Serial1.println("AUDIT_PICO_ILI9341_OK");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+ILI9341-packed', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\n', needle: 'AUDIT_PICO_ILI9341_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser', forMs: 20000,
    });
  });

  // ---- CONNECTIVITY addendum (compile result is primary; runtime secondary) ----
  // Proven sketch shapes copied from pico-wifi-gateway / pico-wifi-ap-serve /
  // pico-wifi-lan / pico-http-gateway / pico-wifi-dns (Serial1 output).

  test('10 WiFi station join + DHCP pico-w (from pico-wifi-gateway)', async ({ page, context }) => {
    // Canonical proven sketch, needle renamed to the audit marker.
    const code = '#include <WiFi.h>\nvoid setup(){Serial1.begin(115200);delay(1000);Serial1.println("AUDIT_WIFI_START");int n=WiFi.scanNetworks();Serial1.print("SCAN n=");Serial1.println(n);WiFi.begin("Pico-emuNet","testpassword");delay(8000);Serial1.print("STATUS=");Serial1.println(WiFi.status());Serial1.print("IP=");Serial1.println(WiFi.localIP());Serial1.println("AUDIT_WIFI_DONE");}\nvoid loop(){delay(5000);}\n';
    await auditCell({
      page, context, label: 'pico-w+WiFi-station', boardType: 'openhw-pico-w', boardId: 'pico1',
      code, librariesTxt: 'WiFi\n', needle: 'AUDIT_WIFI_DONE',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 60000, backendOnRuntimeFail: true, timeoutMs: 420000,
    });
  });

  test('11 WiFi SoftAP serve 2-board pico-w (from pico-wifi-ap-serve)', async ({ page, context }) => {
    const apCode = [
      '#include <WiFi.h>',
      'WiFiServer server(41010);',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_AP_START");',
      '  WiFi.beginAP("OpenHW-AP-SERVE");',
      '  delay(3000);',
      '  Serial1.print("AUDIT_AP_IP:"); Serial1.println(WiFi.softAPIP());',
      '  server.begin();',
      '  Serial1.println("AUDIT_AP_LISTEN");',
      '}',
      'void loop() {',
      '  WiFiClient client = server.available();',
      '  if (client && client.connected()) {',
      '    String line = client.readStringUntil(10);',
      '    line.trim();',
      '    Serial1.print("AUDIT_AP_RX:"); Serial1.println(line);',
      '    client.print("AP-ECHO:" + line + "\\n");',
      '    client.flush();',
      '    Serial1.println("AUDIT_AP_ECHOED");',
      '    delay(500);',
      '    client.stop();',
      '  }',
      '  delay(150);',
      '}',
    ].join('\n');
    const staCode = [
      '#include <WiFi.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_STA_START");',
      '  WiFi.begin("OpenHW-AP-SERVE");',
      '  delay(12000);',
      '  Serial1.print("AUDIT_STA_STATUS="); Serial1.println(WiFi.status());',
      '  IPAddress ap(192, 168, 4, 1);',
      '  WiFiClient client;',
      '  int ok = 0;',
      '  for (int i = 0; i < 20 && !ok; i++) {',
      '    if (client.connect(ap, 41010)) ok = 1;',
      '    else delay(1000);',
      '  }',
      '  Serial1.print("AUDIT_STA_CONN="); Serial1.println(ok);',
      '  if (ok) {',
      '    client.print("HELLO-AP-SERVE\\n");',
      '    client.flush();',
      '    unsigned long t0 = millis();',
      '    String reply = "";',
      '    while (millis() - t0 < 20000 && reply.length() == 0) {',
      '      while (client.available()) reply += (char)client.read();',
      '      delay(100);',
      '    }',
      '    reply.trim();',
      '    Serial1.print("AUDIT_STA_RX:"); Serial1.println(reply);',
      '    if (reply == "AP-ECHO:HELLO-AP-SERVE") Serial1.println("AUDIT_AP_DONE");',
      '    client.stop();',
      '  }',
      '}',
      'void loop() { delay(5000); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+WiFi-SoftAP-2board', boardType: 'openhw-pico-w', boardId: 'sap1',
      code: apCode, librariesTxt: 'WiFi\n', needle: 'AUDIT_AP_DONE',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 90000, backendOnRuntimeFail: true, timeoutMs: 720000,
      roomCode: 'auditap1',
      extraBoards: { second: { id: 'scl1', type: 'openhw-pico-w', code: staCode } },
    });
  });

  test('12 WiFi two-board LAN TCP pico-w (from pico-wifi-lan)', async ({ page, context }) => {
    const serverCode = [
      '#include <WiFi.h>',
      'WiFiServer server(41000);',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_SRV_START");',
      '  WiFi.config(IPAddress(192, 168, 4, 20), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));',
      '  WiFi.begin("Pico-emuNet", "testpassword");',
      '  delay(5000);',
      '  Serial1.print("AUDIT_SRV_STATUS="); Serial1.println(WiFi.status());',
      '  server.begin();',
      '  Serial1.println("AUDIT_SRV_LISTEN");',
      '}',
      'void loop() {',
      '  WiFiClient client = server.available();',
      '  if (client && client.connected()) {',
      '    String line = client.readStringUntil(10);',
      '    line.trim();',
      '    Serial1.print("AUDIT_SRV_RX:"); Serial1.println(line);',
      '    client.print("ECHO:" + line + "\\n");',
      '    Serial1.println("AUDIT_SRV_ECHOED");',
      '    delay(500);',
      '    client.stop();',
      '  }',
      '  delay(200);',
      '}',
    ].join('\n');
    const clientCode = [
      '#include <WiFi.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_CLI_START");',
      '  WiFi.config(IPAddress(192, 168, 4, 21), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));',
      '  WiFi.begin("Pico-emuNet", "testpassword");',
      '  delay(8000);',
      '  Serial1.print("AUDIT_CLI_STATUS="); Serial1.println(WiFi.status());',
      '  WiFi.setDNS(IPAddress(192, 168, 4, 1));',
      '  Serial1.println("AUDIT_CLI_DNS_SET");',
      '  WiFiClient client;',
      '  int ok = 0;',
      '  for (int i = 0; i < 20 && !ok; i++) {',
      '    if (client.connect(IPAddress(192, 168, 4, 20), 41000)) ok = 1;',
      '    else delay(1000);',
      '  }',
      '  Serial1.print("AUDIT_CLI_CONN:"); Serial1.println(ok);',
      '  if (ok) {',
      '    client.print("HELLO-LAN\\n");',
      '    unsigned long t0 = millis();',
      '    String reply = "";',
      '    while (millis() - t0 < 15000 && reply.length() == 0) {',
      '      while (client.available()) reply += (char)client.read();',
      '      delay(100);',
      '    }',
      '    reply.trim();',
      '    Serial1.print("AUDIT_CLI_RX:"); Serial1.println(reply);',
      '    if (reply == "ECHO:HELLO-LAN") Serial1.println("AUDIT_LAN_DONE");',
      '    client.stop();',
      '  }',
      '}',
      'void loop() { delay(5000); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+WiFi-LAN-2board', boardType: 'openhw-pico-w', boardId: 'ap1',
      code: serverCode, librariesTxt: 'WiFi\n', needle: 'AUDIT_LAN_DONE',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 90000, backendOnRuntimeFail: true, timeoutMs: 720000,
      roomCode: 'auditlan1',
      extraBoards: { second: { id: 'st1', type: 'openhw-pico-w', code: clientCode } },
    });
  });

  test('13 HTTP GET gateway NAT pico-w (from pico-http-gateway)', async ({ page, context }) => {
    const code = [
      '#include <WiFi.h>',
      '#include <HTTPClient.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_HTTP_START");',
      '  WiFi.begin("Pico-emuNet", "testpassword");',
      '  delay(8000);',
      '  Serial1.print("AUDIT_HTTP_STATUS="); Serial1.println(WiFi.status());',
      '  Serial1.print("AUDIT_HTTP_IP="); Serial1.println(WiFi.localIP());',
      '  HTTPClient http;',
      '  http.begin("http://10.150.211.85:8092/");',
      '  int code = http.GET();',
      '  Serial1.print("AUDIT_HTTP_CODE:"); Serial1.println(code);',
      '  if (code == 200) {',
      '    String body = http.getString();',
      '    body.trim();',
      '    Serial1.print("AUDIT_HTTP_BODY:"); Serial1.println(body);',
      '    if (body == "hello-openhw") Serial1.println("AUDIT_HTTP_DONE");',
      '  }',
      '  Serial1.println("AUDIT_HTTP_ATTEMPT_DONE");',
      '  http.end();',
      '}',
      'void loop() { delay(5000); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+HTTP-NAT', boardType: 'openhw-pico-w', boardId: 'http1',
      code, librariesTxt: 'WiFi\nHTTPClient\n', needle: 'AUDIT_HTTP_ATTEMPT_DONE',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 90000, backendOnRuntimeFail: true, timeoutMs: 540000,
    });
  });

  test('14 DNS resolve pico-w (from pico-wifi-dns setDNS variant)', async ({ page, context }) => {
    const code = [
      '#include <WiFi.h>',
      '#include <pico/cyw43_arch.h>',
      '#include <lwip/dns.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(1000);',
      '  Serial1.println("AUDIT_DNS_START");',
      '  WiFi.begin("Pico-emuNet", "testpassword");',
      '  delay(8000);',
      '  Serial1.print("AUDIT_DNS_LINK="); Serial1.println(WiFi.status());',
      '  Serial1.print("AUDIT_DNS_IP="); Serial1.println(WiFi.localIP());',
      '  WiFi.setDNS(IPAddress(192, 168, 4, 1));',
      '  IPAddress ip;',
      '  int rc = 0;',
      '  for (int i = 0; i < 3 && !rc; i++) {',
      '    rc = WiFi.hostByName("example.com", ip);',
      '    if (!rc) { Serial1.print("AUDIT_DNS_RETRY:"); Serial1.println(i); delay(2000); }',
      '  }',
      '  Serial1.print("AUDIT_DNS_RC="); Serial1.println(rc);',
      '  Serial1.print("AUDIT_DNS_RESOLVED="); Serial1.println(ip);',
      '  Serial1.println("AUDIT_DNS_DONE");',
      '}',
      'void loop() { delay(5000); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+DNS', boardType: 'openhw-pico-w', boardId: 'pico1',
      code, librariesTxt: 'WiFi\n', needle: 'AUDIT_DNS_DONE',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 60000, backendOnRuntimeFail: true, timeoutMs: 480000,
      roomCode: 'auditdns1',
    });
  });

  bctl('15 WiFi station join backend-mode control pico-w (identical to cell 10)', async ({ page, context }) => {
    // IDENTICAL board+sketch+librariesTxt as cell 10 (incl. scanNetworks) in
    // backend mode: A/B/C classification control for the coordinator rule.
    const code = '#include <WiFi.h>\nvoid setup(){Serial1.begin(115200);delay(1000);Serial1.println("AUDIT_WIFI_START");int n=WiFi.scanNetworks();Serial1.print("SCAN n=");Serial1.println(n);WiFi.begin("Pico-emuNet","testpassword");delay(8000);Serial1.print("STATUS=");Serial1.println(WiFi.status());Serial1.print("IP=");Serial1.println(WiFi.localIP());Serial1.println("AUDIT_WIFI_DONE");}\nvoid loop(){delay(5000);}\n';
    await auditCell({
      page, context, label: 'pico-w+WiFi-station-backendctl', boardType: 'openhw-pico-w', boardId: 'pico1',
      code, librariesTxt: 'WiFi\n', needle: 'AUDIT_WIFI_DONE',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 60000, timeoutMs: 420000,
    });
  });

  test('16 BLE ArduinoBLE peripheral pico-w (minimal, core BTstack)', async ({ page, context }) => {
    // No proven Arduino-sketch Pico BLE cell exists (pico-ble*.spec.js flash
    // prebuilt .uf2). Minimal ArduinoBLE peripheral against the core's
    // published headers; compile is the question, runtime needs no central.
    const code = [
      '#include <ArduinoBLE.h>',
      'BLEService svc("180D");',
      'BLEStringCharacteristic chr("2A37", BLERead | BLENotify, 20);',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  Serial1.println("AUDIT_BLE_START");',
      '  if (!BLE.begin()) { Serial1.println("AUDIT_BLE_BEGIN_FAIL"); }',
      '  BLE.setLocalName("AUDIT-BLE");',
      '  BLE.setAdvertisedService(svc);',
      '  svc.addCharacteristic(chr);',
      '  BLE.addService(svc);',
      '  chr.writeValue("AUDIT-BLE-OK");',
      '  BLE.advertise();',
      '  Serial1.println("AUDIT_BLE_ADVERTISING");',
      '}',
      'void loop() {',
      '  BLEDevice central = BLE.central();',
      '  if (central) { Serial1.println("AUDIT_BLE_CONNECTED"); }',
      '  delay(200);',
      '}',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+BLE-ArduinoBLE', boardType: 'openhw-pico-w', boardId: 'b1',
      code, librariesTxt: 'ArduinoBLE\n', needle: 'AUDIT_BLE_ADVERTISING',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 30000, backendOnRuntimeFail: true, timeoutMs: 420000,
    });
  });

  test('17 USB HID Keyboard pico (minimal, core Keyboard lib)', async ({ page, context }) => {
    // No proven Pico USB-HID Arduino cell (pico-usb.spec.js is CDC echo with
    // usbCdc attr). Minimal core Keyboard.h report + Serial1 marker.
    const code = [
      '#include <Keyboard.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  Serial1.println("AUDIT_USB_START");',
      '  Keyboard.begin();',
      '  Keyboard.print("AUDIT_USB_HID_OK");',
      '  Keyboard.releaseAll();',
      '  Serial1.println("AUDIT_USB_HID_SENT");',
      '}',
      'void loop() { delay(500); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+USB-HID-Keyboard', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Keyboard\n', needle: 'AUDIT_USB_HID_SENT',
      mode: 'browser', blockCompile: true, expectKind: 'compile-only', forMs: 20000, backendOnRuntimeFail: true, timeoutMs: 360000,
    });
  });

  test('18 Servo+Wire combo pico (packed Servo + Wire)', async ({ page, context }) => {
    const code = [
      '#include <Servo.h>',
      '#include <Wire.h>',
      'Servo s;',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  Wire.begin();',
      '  s.attach(2);',
      '  s.write(90);',
      '  Serial1.println("AUDIT_COMBO_SERVO_WIRE_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+Servo+Wire', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Servo\nWire\n', needle: 'AUDIT_COMBO_SERVO_WIRE_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  test('19 SPI+SD-lite pico (SPI.begin marker)', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <SD.h>',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  SPI.begin();',
      '  Serial1.println("AUDIT_SPI_SDBEGIN_OK");',
      '  if (SD.begin(5)) { Serial1.println("AUDIT_SD_OK"); } else { Serial1.println("AUDIT_SD_NOCARD"); }',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+SPI+SD', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'SPI\nSD\n', needle: 'AUDIT_SPI_SDBEGIN_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser',
    });
  });

  // ---- CLASS-C DEEP-DIVE (pico-2 Servo) ----
  // Cell 6: browser UF2 compiles, zero serial; identical backend sketch PASSes.
  // Variant: Serial (USB CDC name before the frontend Serial1 rewrite) instead
  // of Serial1 — does the port name change first-byte behaviour on rpipico2?
  // (Salvaged from the lane/compile-speed worktree before its removal; the
  // lane-local :5175 base-URL hack was not ported.)
  test('26 pico-2 Servo Serial-variant (class-C deep-dive)', async ({ page, context }) => {
    const code = [
      '#include <Servo.h>',
      'Servo s;',
      'void setup(){',
      '  Serial.begin(115200);',
      '  s.attach(2);',
      '  s.write(45);',
      '  delay(300);',
      '  Serial.println("AUDIT_PICO2_SERVO_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-2+Servo-Serial-variant', boardType: 'openhw-pico-2', boardId: 'pico21',
      code, librariesTxt: 'Servo\n', needle: 'AUDIT_PICO2_SERVO_OK',
      mode: 'browser', blockCompile: true, expectKind: 'browser', forMs: 12000, timeoutMs: 300000,
    });
  });

  // ---- BACKEND CONTROLS (coordinator A/B/C/D rule; identical sketches) ----
  // Browser-compile failures (A): backend is control evidence.
  // Browser-compile PASS + runtime FAIL (B/C): backend decides same-vs-different.

  bctl('20 pico-2 Servo BACKEND control (identical to cell 6)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico-2+Servo-backendctl', boardType: 'openhw-pico-2', boardId: 'pico21',
      code: SERVO_CODE('AUDIT_PICO2_SERVO_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICO2_SERVO_OK',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 12000, timeoutMs: 360000,
    });
  });

  bctl('21 pico-w Servo BACKEND control (identical to cell 5)', async ({ page, context }) => {
    await auditCell({
      page, context, label: 'pico-w+Servo-backendctl', boardType: 'openhw-pico-w', boardId: 'picow1',
      code: SERVO_CODE('AUDIT_PICOW_SERVO_OK'), librariesTxt: 'Servo\n', needle: 'AUDIT_PICOW_SERVO_OK',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 12000, timeoutMs: 360000,
    });
  });

  bctl('22 ILI9341 BACKEND control (identical to cell 9)', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_ILI9341.h>',
      'Adafruit_ILI9341 tft(8, 9);',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  tft.begin();',
      '  tft.fillScreen(0x0000);',
      '  Serial1.println("AUDIT_PICO_ILI9341_OK");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+ILI9341-backendctl', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\n', needle: 'AUDIT_PICO_ILI9341_OK',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 20000, timeoutMs: 360000,
    });
  });

  bctl('23 SPI+SD BACKEND control (identical to cell 19)', async ({ page, context }) => {
    const code = [
      '#include <SPI.h>',
      '#include <SD.h>',
      'void setup(){',
      '  Serial1.begin(115200);',
      '  SPI.begin();',
      '  Serial1.println("AUDIT_SPI_SDBEGIN_OK");',
      '  if (SD.begin(5)) { Serial1.println("AUDIT_SD_OK"); } else { Serial1.println("AUDIT_SD_NOCARD"); }',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+SPI+SD-backendctl', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'SPI\nSD\n', needle: 'AUDIT_SPI_SDBEGIN_OK',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 12000, timeoutMs: 360000,
    });
  });

  bctl('24 BLE BACKEND control (identical to cell 16)', async ({ page, context }) => {
    const code = [
      '#include <ArduinoBLE.h>',
      'BLEService svc("180D");',
      'BLEStringCharacteristic chr("2A37", BLERead | BLENotify, 20);',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  Serial1.println("AUDIT_BLE_START");',
      '  if (!BLE.begin()) { Serial1.println("AUDIT_BLE_BEGIN_FAIL"); }',
      '  BLE.setLocalName("AUDIT-BLE");',
      '  BLE.setAdvertisedService(svc);',
      '  svc.addCharacteristic(chr);',
      '  BLE.addService(svc);',
      '  chr.writeValue("AUDIT-BLE-OK");',
      '  BLE.advertise();',
      '  Serial1.println("AUDIT_BLE_ADVERTISING");',
      '}',
      'void loop() {',
      '  BLEDevice central = BLE.central();',
      '  if (central) { Serial1.println("AUDIT_BLE_CONNECTED"); }',
      '  delay(200);',
      '}',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico-w+BLE-backendctl', boardType: 'openhw-pico-w', boardId: 'b1',
      code, librariesTxt: 'ArduinoBLE\n', needle: 'AUDIT_BLE_ADVERTISING',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 30000, timeoutMs: 360000,
    });
  });

  bctl('25 USB HID BACKEND control (identical to cell 17)', async ({ page, context }) => {
    const code = [
      '#include <Keyboard.h>',
      'void setup() {',
      '  Serial1.begin(115200);',
      '  delay(300);',
      '  Serial1.println("AUDIT_USB_START");',
      '  Keyboard.begin();',
      '  Keyboard.print("AUDIT_USB_HID_OK");',
      '  Keyboard.releaseAll();',
      '  Serial1.println("AUDIT_USB_HID_SENT");',
      '}',
      'void loop() { delay(500); }',
    ].join('\n');
    await auditCell({
      page, context, label: 'pico+USB-HID-backendctl', boardType: 'openhw-pico', boardId: 'pico1',
      code, librariesTxt: 'Keyboard\n', needle: 'AUDIT_USB_HID_SENT',
      mode: 'backend', blockCompile: false, expectKind: 'backend', forMs: 20000, timeoutMs: 360000,
    });
  });
});
