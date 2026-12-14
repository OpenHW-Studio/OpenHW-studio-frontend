import { test, expect } from '@playwright/test';

/**
 * AUDIT lane: ZIP-library edge cases + error surfacing, Uno browser compiler.
 *
 * Modeled on compile-browser.spec.js ModbusMaster ZIP cell: browser mode
 * (localStorage openhw.compiler.mode=browser), /api/compile blocked,
 * assert compileSource='browser' + serial needle via OpenHWE2E.
 * Each cell logs a one-line AUDIT_* JSON verdict so failures carry the exact
 * fallback code / console tail even when the assertion then fails.
 *
 * ROUND 2 — genuinely ZIP-fed cells. Round 1 used AccelStepper / NeoPixel /
 * SD / Adafruit GFX, which the Uno manifest marks PACKED (80/100 rows
 * packed), so browserCompile.js never fetched a ZIP for them
 * (libZipRequests=0). The Uno library manifest (arduino-avr-uno) has only
 * 20 non-packed rows; of those the AVR-viable ZIPs are:
 *   MFRC522 (src/ layout), LiquidCrystal I2C (space), TimerThree (config/),
 *   Adafruit Motor Shield V2 (utility/), Adafruit PN532 (depends=BusIO).
 * Packed libraries still reach the ZIP path when pinned to a version that
 * is NOT packed (resolvePackedLibraries skips the pack, browserCompile
 * fetches the backend ZIP): NeoPixel@1.15.4 (packed is 1.15.5).
 *
 * Probes:
 *  P1 src/ subfolder        — MFRC522: sources under src/ (native ZIP)
 *  P2 .c sources            — Adafruit NeoPixel@1.15.4 (pinned off-pack →
 *                              ZIP; esp/esp8266/k210/psoc6 .c platform-
 *                              guarded on AVR)
 *  P3 subdir/subpath headers— Adafruit Motor Shield V2 Library (native
 *                              ZIP): main header does
 *                              #include "utility/Adafruit_MS_PWMServoDriver.h";
 *                              utility/ .cpp TU also compiled.
 *                              (+ P3b packed SD kept as evidence, NOT a
 *                              ZIP cell: round-1 failure
 *                              /include/SD/SD.h:20 'utility/SdFat.h' not found.)
 *  P4 transitive depends=   — Adafruit PN532 Library ONLY in library.txt
 *                              (depends=Adafruit BusIO; PN532.h includes
 *                              <Adafruit_I2CDevice.h> + <Adafruit_SPIDevice.h>)
 *  P5 space in name         — LiquidCrystal I2C on Uno (arch=avr matches)
 *  P6 error surfacing       — sketch includes a nonexistent header.
 */

async function gotoSimulator(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

function collectConsole(page) {
  const lines = [];
  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text().replace(/\s+/g, ' ').slice(0, 600);
    if (['warning', 'warn', 'error'].includes(type) || /\[Compile\]|library-zip|BackendCompile/i.test(text)) {
      lines.push(`[${type}] ${text}`);
    }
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

/** Shared PASS-cell body: block backend compile, run, assert browser source. */
async function runZipProbe(page, context, { label, code, librariesTxt, needle, forMs = 10000, timeout = 300000, consoleLines, expectZip = true }) {
  const t0 = Date.now();
  test.setTimeout(timeout);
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

  const verdict = await runCircuit(page, {
    components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
    wires: [],
    code,
    librariesTxt,
  }, {
    forMs,
    serialNeedle: needle,
    telemetryMode: 'detail',
  });
  const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`AUDIT_${label}:`, JSON.stringify({
    elapsedMs: Date.now() - t0,
    pass: verdict?.pass,
    ok: verdict?.ok,
    reasons: verdict?.reasons,
    errors: verdict?.errors,
    serialTail: String(verdict?.serial || '').slice(-200),
    compileSource: result?.compileSource,
    compilerFallback: result?.compilerFallback,
    artifactType: result?.artifactType,
    resultKeys: result ? Object.keys(result) : null,
    hasBrowserCompile: !!(result && 'browserCompile' in result),
    browserSteps: (result?.browserCompile?.steps || []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, fatal: s.fatal })),
    skipSteps: (result?.browserCompile?.steps || []).filter((s) => /skipped/i.test(s.name || '')).map((s) => s.name),
    backendCompileRequests,
    libZipRequests,
    consoleTail: consoleLines.slice(-15),
  }));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  expect(result?.compileSource).toBe('browser');
  expect(result?.compilerFallback).toBeNull();
  if (expectZip) expect(libZipRequests).toBeGreaterThan(0);
  expect(backendCompileRequests).toBe(0);
  await page.evaluate(() => window.OpenHWE2E.stop());
}

test.describe('compile-audit: ZIP library edge cases (Uno, browser)', () => {
  test('P1 src/ subfolder layout: MFRC522 (native ZIP) compiles in-browser', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P1_SRC_MFRC522',
      librariesTxt: 'MFRC522\n',
      needle: 'ZIP_P1_SRC_OK',
      code: [
        '#include <SPI.h>',
        '#include <MFRC522.h>',
        'MFRC522 mfrc522(10, 9);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  SPI.begin();',
        '  mfrc522.PCD_Init();',
        '  Serial.println("ZIP_P1_SRC_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P2 .c sources: Adafruit NeoPixel@1.15.4 (off-pack pin → ZIP .c TUs)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P2_C_NEOPIXEL_PINNED',
      librariesTxt: 'Adafruit NeoPixel@1.15.4\n',
      needle: 'ZIP_P2_C_OK',
      code: [
        '#include <Adafruit_NeoPixel.h>',
        'Adafruit_NeoPixel strip(8, 6, NEO_GRB + NEO_KHZ800);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  strip.begin();',
        '  strip.setPixelColor(0, strip.Color(255, 0, 0));',
        '  strip.show();',
        '  Serial.println("ZIP_P2_C_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P3 subdir headers: Adafruit Motor Shield V2 Library (utility/ subpath include)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P3_SUBDIR_MOTORSHIELD',
      // NOTE: requested name must equal the ZIP's library.properties name
      // ('Adafruit Motor Shield V2 Library'); requesting the shorter
      // 'Adafruit Motor Shield V2' fetches the ZIP but then fails
      // E_BROWSER_UNSUPPORTED_LIBRARY (name-mismatch bug, round 2).
      librariesTxt: 'Adafruit Motor Shield V2 Library\n',
      needle: 'ZIP_P3_SUBDIR_OK',
      code: [
        '#include <Adafruit_MotorShield.h>',
        '#include <Wire.h>',
        'Adafruit_MotorShield AFMS = Adafruit_MotorShield();',
        'Adafruit_DCMotor *motor = AFMS.getMotor(1);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  Wire.begin();',
        '  AFMS.begin();',
        '  motor->setSpeed(100);',
        '  motor->run(FORWARD);',
        '  Serial.println("ZIP_P3_SUBDIR_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P4 transitive depends=: Adafruit PN532 only (needs Adafruit BusIO)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P4_DEPENDS_PN532',
      // ZIP name is 'Adafruit PN532' (depends=Adafruit BusIO); requesting
      // 'Adafruit PN532 Library' fetches but fails name-match (round 2).
      librariesTxt: 'Adafruit PN532\n',
      needle: 'ZIP_P4_DEPENDS_OK',
      timeout: 360000,
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_PN532.h>',
        'Adafruit_PN532 nfc(10, &SPI);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  // Marker BEFORE nfc.begin(): isolates compile/depends evidence from',
        '  // SPI-bus runtime behaviour with no PN532 wired (round-5 serial was',
        '  // 0xFF garbage after begin()).',
        '  Serial.println("ZIP_P4_DEPENDS_OK");',
        '  nfc.begin();',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P5 space in library name: LiquidCrystal I2C on Uno compiles in-browser', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P5_SPACENAME_LCD',
      librariesTxt: 'LiquidCrystal I2C\n',
      needle: 'ZIP_P5_SPACE_OK',
      code: [
        '#include <Wire.h>',
        '#include <LiquidCrystal_I2C.h>',
        'LiquidCrystal_I2C lcd(0x27, 16, 2);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  Serial.println("ZIP_P5_SPACE_OK");',
        '  lcd.init();',
        '  lcd.backlight();',
        '  lcd.print("hi");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P3b packed SD subdir failure (evidence cell, packed path NOT ZIP)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    await runZipProbe(page, context, {
      label: 'P3B_PACKED_SD',
      librariesTxt: 'SD\n',
      needle: 'ZIP_P3B_PACKED_SD_OK',
      expectZip: false,
      code: [
        '#include <SD.h>',
        'void setup(){',
        '  Serial.begin(9600);',
        '  Serial.println("ZIP_P3B_PACKED_SD_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      consoleLines,
    });
  });

  test('P6 error surfacing: nonexistent header in browser mode (backend blocked)', async ({ page, context }) => {
    test.setTimeout(300000);
    const t0 = Date.now();
    const consoleLines = collectConsole(page);
    const progressEvents = [];
    let pageErrors = [];
    let backendCompileRequests = 0;
    await context.route('**/api/compile**', (route) => {
      backendCompileRequests += 1;
      return route.abort();
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
      window.__auditProgress = [];
      window.addEventListener('openhw:compiler-fallback', (e) => {
        window.__auditProgress.push({ kind: 'compiler-fallback-event', detail: e.detail || null });
      });
    });
    page.on('pageerror', (err) => pageErrors.push(String(err?.message || err).slice(0, 300)));
    await gotoSimulator(page);

    const code = [
      '#include <DefinitelyMissingHeaderXYZ123.h>',
      'void setup(){',
      '  Serial.begin(9600);',
      '  Serial.println("ERRSURF_NEVER");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');

    let verdict = null;
    let thrown = null;
    try {
      verdict = await runCircuit(page, {
        components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
      }, {
        forMs: 6000,
        serialNeedle: 'ERRSURF_NEVER',
        telemetryMode: 'detail',
      });
    } catch (err) {
      thrown = String(err?.message || err);
    }

    const result = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    const payloadInfo = await page.evaluate(() => (window.__openhwLastCompilePayload
      ? { fqbn: window.__openhwLastCompilePayload.fqbn, librariesTxt: window.__openhwLastCompilePayload.libraries_txt }
      : null)).catch(() => null);
    const domLines = await page.evaluate(() => {
      const text = document.body?.innerText || '';
      return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l
        && /error|fatal|DefinitelyMissing|in-browser|failed|compile/i.test(l)).slice(-40);
    }).catch(() => []);

    const fallbackEvents = await page.evaluate(() => window.__auditProgress || []).catch(() => []);
    const toastInfo = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[class*="toast" i], [role="alert"], [data-testid*="compile" i], [class*="compile-status" i]')];
      return els.slice(0, 8).map((el) => ({ text: (el.innerText || el.textContent || '').trim().slice(0, 400), aria: el.getAttribute('aria-label') }));
    }).catch(() => []);
    // Any in-page console panel text (simulator log drawer) — what a user sees.
    const panelLines = await page.evaluate(() => {
      const text = document.body?.innerText || '';
      return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l
        && /in-browser|fatal|DefinitelyMissing|clang exited|Network Error|failed/i.test(l)).slice(-25);
    }).catch(() => []);

    console.log('AUDIT_P6_ERROR_SURFACING:', JSON.stringify({
      elapsedMs: Date.now() - t0,
      thrown,
      verdictOk: verdict?.ok ?? null,
      verdictPass: verdict?.pass ?? null,
      reasons: verdict?.reasons ?? null,
      errors: verdict?.errors ?? null,
      serialTail: String(verdict?.serial || '').slice(-200),
      lastCompileResult: result,
      resultKeys: result ? Object.keys(result) : null,
      hasBrowserCompileInSideChannel: !!(result && 'browserCompile' in result),
      payloadInfo,
      backendCompileRequests,
      fallbackEvents,
      toastInfo,
      pageErrors,
      panelLines,
      consoleTail: consoleLines.slice(-30),
      domErrorLines: domLines,
    }));

    // The audit assertion is the failure shape itself: no browser artifact,
    // fallback to the (blocked) backend was attempted, needle never printed.
    expect(verdict?.pass !== true, `thrown=${thrown}`).toBe(true);
    expect(result?.compileSource).not.toBe('browser');
    expect(backendCompileRequests).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  });

  // ── Backend controls (user directive): identical board+sketch in backend
  // mode, /api/compile NOT blocked. same-fail-both = sketch/env issue;
  // browser-only-fail = real ZIP-path bug. ──────────────────────────────────

  test('C1 backend control: MFRC522 sketch (P1 shape) on Uno', async ({ page, context }) => {
    test.setTimeout(180000);
    const consoleLines = collectConsole(page);
    const t0 = Date.now();
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await gotoSimulator(page);
    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: [
        '#include <SPI.h>',
        '#include <MFRC522.h>',
        'MFRC522 mfrc522(10, 9);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  SPI.begin();',
        '  mfrc522.PCD_Init();',
        '  Serial.println("ZIP_P1_SRC_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'MFRC522\n',
    }, { forMs: 8000, serialNeedle: 'ZIP_P1_SRC_OK', telemetryMode: 'detail' });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_C1_BACKEND_MFRC522:', JSON.stringify({
      elapsedMs: Date.now() - t0, pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      consoleTail: consoleLines.slice(-10),
    }));
    expect(verdict.ok).toBe(true);
    expect(result?.compileSource).toBe('backend');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('C2 backend control: NeoPixel@1.15.4 sketch (P2 shape) on Uno', async ({ page, context }) => {
    test.setTimeout(180000);
    const consoleLines = collectConsole(page);
    const t0 = Date.now();
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await gotoSimulator(page);
    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        'Adafruit_NeoPixel strip(8, 6, NEO_GRB + NEO_KHZ800);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  strip.begin();',
        '  strip.setPixelColor(0, strip.Color(255, 0, 0));',
        '  strip.show();',
        '  Serial.println("ZIP_P2_C_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel@1.15.4\n',
    }, { forMs: 8000, serialNeedle: 'ZIP_P2_C_OK', telemetryMode: 'detail' });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_C2_BACKEND_NEOPXL:', JSON.stringify({
      elapsedMs: Date.now() - t0, pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      consoleTail: consoleLines.slice(-10),
    }));
    expect(verdict.ok).toBe(true);
    expect(result?.compileSource).toBe('backend');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('C3 backend control: MotorShield sketch (P3 shape) on Uno', async ({ page, context }) => {
    test.setTimeout(180000);
    const consoleLines = collectConsole(page);
    const t0 = Date.now();
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await gotoSimulator(page);
    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: [
        '#include <Adafruit_MotorShield.h>',
        '#include <Wire.h>',
        'Adafruit_MotorShield AFMS = Adafruit_MotorShield();',
        'Adafruit_DCMotor *motor = AFMS.getMotor(1);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  Wire.begin();',
        '  AFMS.begin();',
        '  motor->setSpeed(100);',
        '  motor->run(FORWARD);',
        '  Serial.println("ZIP_P3_SUBDIR_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'Adafruit Motor Shield V2 Library\n',
    }, { forMs: 8000, serialNeedle: 'ZIP_P3_SUBDIR_OK', telemetryMode: 'detail' });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_C3_BACKEND_MOTOR:', JSON.stringify({
      elapsedMs: Date.now() - t0, pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      consoleTail: consoleLines.slice(-10),
    }));
    expect(verdict.ok).toBe(true);
    expect(result?.compileSource).toBe('backend');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('C4 backend control: PN532 sketch (P4 shape, marker-first) on Uno', async ({ page, context }) => {
    test.setTimeout(180000);
    const consoleLines = collectConsole(page);
    const t0 = Date.now();
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await gotoSimulator(page);
    const verdict = await runCircuit(page, {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_PN532.h>',
        'Adafruit_PN532 nfc(10, &SPI);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  Serial.println("ZIP_P4_DEPENDS_OK");',
        '  nfc.begin();',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'Adafruit PN532\n',
    }, { forMs: 8000, serialNeedle: 'ZIP_P4_DEPENDS_OK', telemetryMode: 'detail' });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_C4_BACKEND_PN532:', JSON.stringify({
      elapsedMs: Date.now() - t0, pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      consoleTail: consoleLines.slice(-10),
    }));
    expect(verdict.ok).toBe(true);
    expect(result?.compileSource).toBe('backend');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // ── STM32 (Bluepill) extension — coordinator's stmBuild ZIP fixes ─────────
  // stmBuild now: skips the in-loop fatal link when ZIP TUs exist (single
  // +ZIP link after), mounts subdir-aware zipIncludes, dedupes {{OBJS}}.
  // Serial @115200 (STM32 audit finding); marker printed BEFORE any lib
  // init call so an unwired bus cannot stall the needle.

  test('S1 LiquidCrystal I2C ZIP on Bluepill (link-order fix)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    test.setTimeout(360000);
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
      '#include <Wire.h>',
      '#include <LiquidCrystal_I2C.h>',
      'LiquidCrystal_I2C lcd(0x27, 16, 2);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(500);',
      '  Serial.println("STM32_ZIP_S1_LCD_OK");',
      '  lcd.init();',
      '  lcd.backlight();',
      '  lcd.print("hi");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'blue1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'LiquidCrystal I2C\n',
    }, {
      forMs: 12000,
      serialNeedle: 'STM32_ZIP_S1_LCD_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_S1_BLUEPILL_LCD:', JSON.stringify({
      pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons, errors: verdict?.errors,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      artifactType: result?.artifactType, backendCompileRequests, libZipRequests,
      consoleTail: consoleLines.slice(-15),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('S2 src/-layout ZIP on Bluepill (ModbusMaster)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    test.setTimeout(360000);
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
      '  Serial.begin(115200);',
      '  delay(500);',
      '  node.begin(1, Serial);',
      '  Serial.println("STM32_ZIP_S2_SRC_OK");',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'blue1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'ModbusMaster\n',
    }, {
      forMs: 12000,
      serialNeedle: 'STM32_ZIP_S2_SRC_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_S2_BLUEPILL_SRC:', JSON.stringify({
      pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons, errors: verdict?.errors,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      artifactType: result?.artifactType, backendCompileRequests, libZipRequests,
      consoleTail: consoleLines.slice(-15),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('S3 nested-subdir ZIP headers on Bluepill (Motor Shield utility/)', async ({ page, context }) => {
    const consoleLines = collectConsole(page);
    test.setTimeout(360000);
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
      '#include <Adafruit_MotorShield.h>',
      '#include <utility/Adafruit_MS_PWMServoDriver.h>',
      '#include <Wire.h>',
      'Adafruit_MotorShield AFMS = Adafruit_MotorShield();',
      'Adafruit_DCMotor *motor = AFMS.getMotor(1);',
      'void setup(){',
      '  Serial.begin(115200);',
      '  delay(500);',
      '  Serial.println("STM32_ZIP_S3_SUBDIR_OK");',
      '  Wire.begin();',
      '  AFMS.begin();',
      '  motor->setSpeed(100);',
      '  motor->run(FORWARD);',
      '}',
      'void loop(){ delay(400); }',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'blue1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
      librariesTxt: 'Adafruit Motor Shield V2 Library\n',
    }, {
      forMs: 12000,
      serialNeedle: 'STM32_ZIP_S3_SUBDIR_OK',
      telemetryMode: 'detail',
    });
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log('AUDIT_S3_BLUEPILL_SUBDIR:', JSON.stringify({
      pass: verdict?.pass, ok: verdict?.ok, reasons: verdict?.reasons, errors: verdict?.errors,
      serialTail: String(verdict?.serial || '').slice(-200),
      compileSource: result?.compileSource, compilerFallback: result?.compilerFallback,
      artifactType: result?.artifactType, backendCompileRequests, libZipRequests,
      consoleTail: consoleLines.slice(-15),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(result?.compileSource).toBe('browser');
    expect(result?.compilerFallback).toBeNull();
    expect(libZipRequests).toBeGreaterThan(0);
    expect(backendCompileRequests).toBe(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
