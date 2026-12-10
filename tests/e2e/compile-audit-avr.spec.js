import { test, expect } from '@playwright/test';

/**
 * AVR-family in-browser (WASM) compiler audit — browser mode only.
 *
 * Modelled on tests/e2e/compile-browser.spec.js (Uno ModbusMaster ZIP cell,
 * Uno Servo packed cell, Pico LiquidCrystal I2C archMismatch-warning cell):
 * browser mode via localStorage 'openhw.compiler.mode'='browser', the
 * backend /api/compile is blocked+counted (expect 0), and every cell asserts
 * __openhwLastCompileResult.compileSource === 'browser' plus a real serial
 * needle from the flashed firmware.
 *
 * Board coverage (BROWSER_COMPILE_FQBNS in src/compile/browserSupport.js:12-16
 * lists all four AVR FQBNs, but only three are reachable from a board type):
 *   openhw-arduino-uno   -> arduino:avr:uno                       (packed+ZIP)
 *   openhw-arduino-nano  -> arduino:avr:nano:cpu=atmega328old     (packed)
 *   openhw-arduino-mega  -> arduino:avr:mega:cpu=atmega2560       (packed+ZIP)
 *   Leonardo             -> arduino:avr:leonardo is in BROWSER_COMPILE_FQBNS
 *                           but has NO board component / BOARD_FQBN entry
 *                           (simulatorConstants.js:48-51; hardwareUtils.js
 *                           normalizeBoardKind has no 'leonardo' token and
 *                           falls through to arduino_uno), so no UI cell can
 *                           target it. Noted here instead of faked.
 *
 * Library facts verified live before writing (backend /api/lib-index +
 * /compile-assets/manifests/libraries/<slug>.json packed rows):
 *   - 'LiquidCrystal I2C' 1.1.2: NOT packed for any AVR slug -> ZIP path
 *     (/api/lib-zip?name=LiquidCrystal%20I2C -> 200, flat layout, arch=avr).
 *   - 'DHT sensor library' 1.4.7: packed for uno/nano/mega/leonardo;
 *     lib-index depends=['Adafruit Unified Sensor'] (also packed on AVR).
 *   - 'OneWire' 2.3.8 + 'DallasTemperature' 4.0.6: both packed for AVR;
 *     lib-index depends=[] for DallasTemperature (real library needs
 *     OneWire) — both are listed explicitly below (two-library case).
 *   - 'SD' 1.3.0: packed for AVR and has the src/ subfolder layout
 *     (SD/src/SD.h) verified in its backend ZIP -> covers item 5.
 *
 * Addendum cells (appended for UPDATE-2) — selection verified live against
 * the Uno packed manifest (80 packed rows) + backend /api/lib-index:
 *   - MFRC522 1.4.12: NOT packed on Uno; backend ZIP layout
 *     `MFRC522/src/MFRC522.{h,cpp}` -> ZIP + src/ subfolder coverage.
 *   - RF24 1.6.2: NOT packed on Uno; backend ZIP ships .c TUs
 *     (RF24/utility/RPi/bcm2835.c etc.) — probe of the ZIP .c compile path.
 *   - 'Adafruit GFX Library' ONLY in librariesTxt (sketch also includes
 *     Adafruit_SSD1306.h): GFX library.properties depends=Adafruit BusIO;
 *     GFX+BusIO are packed on Uno — probes transitive depends= resolution
 *     in-browser (BusIO must auto-resolve; only GFX is listed).
 *   - LiquidCrystal 1.0.7 (parallel, packed): distinct from the I2C ZIP
 *     library — 4-wire constructor, no Wire.h.
 *   - EEPROM 2.0 (packed core library row on Uno) + SoftwareSerial
 *     (built-in core, no librariesTxt row): core-library smokes.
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run a circuit with fast-fail: poll `__openhwLastCompileResult` + console
 * while the run is in flight. A dead browser compile (fallback line /
 * compileSource!=='browser') is detected within ~2s of appearing (well
 * inside the 20s budget) and the wait is abandoned via stop(); a booted
 * browser artifact gets at most 60s for the serial verdict.
 */
async function runWithFastFail(page, circuit, runArgs, consoleLines, mode = 'browser') {
  const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit(args), circuit);
  expect(setup.ok, `setupCircuit failed: ${JSON.stringify(setup)}`).toBe(true);
  let runError = null;
  const runPromise = page.evaluate((args) => window.OpenHWE2E.run(args), runArgs)
    .catch((err) => { runError = String(err?.message || err); return null; });
  const t0 = Date.now();
  let state = 'compiling';
  for (;;) {
    const [result, elapsed] = await Promise.all([
      page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null),
      Promise.resolve(Date.now() - t0),
    ]);
    const dead = mode === 'browser' && (consoleLines.some((l) => l.includes('in-browser unavailable'))
      || (result && result.compileSource && result.compileSource !== 'browser'));
    if (result?.compileSource === 'browser' || (mode === 'backend' && result?.compileSource === 'backend')) { state = 'booted'; break; }
    if (dead) { state = 'dead-compile'; break; }
    if (elapsed > 90000) { state = 'compile-timeout'; break; }
    // If the run already settled (fast firmware exit), stop polling.
    const settled = await Promise.race([runPromise.then(() => true), sleep(0).then(() => false)]);
    if (settled) { state = 'settled'; break; }
    await sleep(1500);
  }
  let verdict = null;
  if (state === 'booted' || state === 'settled') {
    verdict = await Promise.race([runPromise, sleep(60000).then(() => null)]);
    if (!verdict) { await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {}); verdict = await runPromise; }
  } else {
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    verdict = await Promise.race([runPromise, sleep(10000).then(() => null)]);
  }
  return { verdict, runError, state };
}

/**
 * One audit cell. Always logs a single-line verdict JSON (AUDIT_AVR_CELL:)
 * so failures can be harvested from the list reporter output verbatim.
 * BACKEND-CONTROL RULE: a runtime/browser failure triggers an identical
 * backend-mode rerun (mode='backend', /api/compile NOT blocked);
 * controlPass+fail=browser-only INVESTIGATE, both fail=pre-existing.
 */
const avrCounters = { backendCompileRequests: 0 };

async function auditCell(page, context, { label, boardId, boardType, code, librariesTxt, needle, forMs = 15000, control = false }) {
  test.setTimeout(420000);
  const mode = control ? 'backend' : 'browser';
  const cellStart = Date.now();
  avrCounters.backendCompileRequests = 0;
  const consoleLines = collectConsole(page);
  let libZipRequests = 0;
  if (!control) {
    // Mutable flag: the backend-control rerun (same page/context) flips this
    // off so its /api/compile is no longer aborted by this route.
    globalThis.__avrBlockApiCompile = true;
    await context.route('**/api/compile**', (route) => {
      if (!globalThis.__avrBlockApiCompile) return route.continue();
      avrCounters.backendCompileRequests += 1;
      return route.abort();
    });
  }
  page.on('request', (request) => {
    if (request.url().includes('/api/compile')) avrCounters.backendCompileRequests += 1;
    if (request.url().includes('/api/lib-zip')) libZipRequests += 1;
  });
  await page.addInitScript((m) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', m);
  }, mode);
  await gotoSimulator(page);

  const circuit = {
    components: [{ id: boardId, type: boardType, attrs: {}, x: 100, y: 100 }],
    wires: [],
    code,
    librariesTxt,
  };
  const { verdict, runError, state } = await runWithFastFail(page, circuit, {
    forMs,
    serialNeedle: needle,
    telemetryMode: 'detail',
  }, consoleLines, mode).catch(async (err) => {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    return runWithFastFail(page, circuit, { forMs, serialNeedle: needle, telemetryMode: 'detail' }, consoleLines, mode);
  });
  const result = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  const elapsedMs = Date.now() - cellStart;
  // Note: browserCompile.steps drops argv/stderr (browserCompile.js:173-184);
  // the failing step's argv is rebuilt from diagnostics/stdout + console tail.
  const steps = (result?.browserCompile?.steps || []).map((s) => ({
    name: s.name || s.id || s.phase || null,
    tool: s.tool || null,
    status: s.status || s.ok || null,
    exit: s.exit ?? null,
    fatal: s.fatal ?? null,
    cached: s.cached ?? null,
    ms: s.ms ?? null,
  }));
  const zipSteps = steps.filter((s) => /zip|refer|skip/i.test(JSON.stringify(s)));
  const tuSteps = steps.filter((s) => /clang/i.test(String(s.tool || '')) || /zip/i.test(String(s.name || '')));
  const failHighlights = result?.diagnostics?.highlights || [];
  const row = {
    label, mode, boardType,
    librariesTxt: (librariesTxt || '').trim().split(/\n/).filter(Boolean),
    state, runError,
    pass: verdict?.pass ?? null,
    reasons: verdict?.reasons ?? null,
    errors: verdict?.errors ?? null,
    compileSource: result?.compileSource,
    compilerFallback: result?.compilerFallback,
    artifactType: result?.artifactType,
    backendCompileRequests: avrCounters.backendCompileRequests,
    libZipRequests,
    stepNames: steps.map((s) => s.name),
    tuSteps,
    failStep: (() => { const f = steps.find((s) => s.fatal) || null; return f ? { name: f.name, tool: f.tool, exit: f.exit } : null; })(),
    stdoutTail: String(result?.stdout || '').slice(-4000),
    diagnostics: result?.diagnostics || null,
    failHighlights,
    zipSteps,
    elapsedMs,
    serialTail: String(verdict?.serial || '').slice(-300),
    consoleTail: consoleLines.slice(-10),
  };
  console.log(`AUDIT_AVR_CELL${control ? '_CONTROL' : ''}:`, JSON.stringify(row));

  const browserOk = verdict?.ok === true;
  const passOk = verdict?.pass === true
    && (verdict?.serial || '').includes(needle);
  if (!control) {
    const compileOk = result?.compileSource === 'browser'
      && result?.compilerFallback == null
      && avrCounters.backendCompileRequests === 0;
    if (!(browserOk && passOk && compileOk)) {
      // Backend control: identical circuit, backend compiler, unblocked.
      globalThis.__avrBlockApiCompile = false;
      try {
        await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      } catch { /* already stopped */ }
      const ctrlLabel = `${label} [backend-control]`;
      // Fresh page: stop()/worker teardown on the shared page can destroy
      // the evaluate context mid-control (observed twice).
      const ctrlPage = await context.newPage();
      const ctrl = await auditCell(ctrlPage, context, {
        label: ctrlLabel, boardId, boardType, code, librariesTxt, needle, forMs, control: true,
      }).catch((err) => ({ failed: true, error: String(err?.message || err) }));
      await ctrlPage.close().catch(() => {});
      console.log('AUDIT_AVR_CLASSIFY:', JSON.stringify({
        label,
        browserPass: passOk && compileOk,
        backendControlPass: ctrl?.pass === true,
        classification: ctrl?.pass === true ? 'BROWSER-ONLY INVESTIGATE' : 'PRE-EXISTING (both fail)',
        controlError: ctrl?.failed ? ctrl.error : undefined,
      }));
    }
  } else {
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    return { pass: passOk, result, libZipRequests, elapsedMs };
  }
  expect(browserOk, `${label}: verdict.ok ${JSON.stringify(verdict?.reasons)}`).toBe(true);
  expect(passOk, `${label}: ${JSON.stringify(verdict?.reasons)}`).toBe(true);
  expect((verdict?.serial || '')).toContain(needle);
  expect(result, `${label}: no __openhwLastCompileResult`).not.toBeNull();
  expect(result.compileSource, `${label}: compileSource`).toBe('browser');
  expect(result.compilerFallback, `${label}: fallback`).toBeNull();
  expect(avrCounters.backendCompileRequests, `${label}: /api/compile must be 0`).toBe(0);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  return { result, libZipRequests, elapsedMs };
}

const LCD_CODE = (needle) => [
  '#include <Wire.h>',
  '#include <LiquidCrystal_I2C.h>',
  'LiquidCrystal_I2C lcd(0x27, 16, 2);',
  'void setup(){',
  '  Serial.begin(9600);',
  '  lcd.init();',
  '  lcd.backlight();',
  '  lcd.setCursor(0,0);',
  '  lcd.print("hi");',
  `  Serial.println("${needle}");`,
  '}',
  'void loop(){ delay(400); }',
].join('\n');

test.describe('AVR browser-compile audit', () => {
  test.setTimeout(300000);

  test('Uno x LiquidCrystal I2C (ZIP, arch=avr)', async ({ page, context }) => {
    const { libZipRequests } = await auditCell(page, context, {
      label: 'uno-liquidcrystal-i2c-zip',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: LCD_CODE('AVR_UNO_LCD_OK'),
      librariesTxt: 'LiquidCrystal I2C\n',
      needle: 'AVR_UNO_LCD_OK',
      forMs: 15000,
    });
    expect(libZipRequests).toBeGreaterThan(0);
  });

  test('Mega x LiquidCrystal I2C (ZIP, arch=avr)', async ({ page, context }) => {
    const { libZipRequests } = await auditCell(page, context, {
      label: 'mega-liquidcrystal-i2c-zip',
      boardId: 'mega1',
      boardType: 'openhw-arduino-mega',
      code: LCD_CODE('AVR_MEGA_LCD_OK'),
      librariesTxt: 'LiquidCrystal I2C\n',
      needle: 'AVR_MEGA_LCD_OK',
      forMs: 15000,
    });
    expect(libZipRequests).toBeGreaterThan(0);
  });

  test('Nano x DHT sensor library (packed, readHumidity)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'nano-dht22-packed',
      boardId: 'nano1',
      boardType: 'openhw-arduino-nano',
      code: [
        '#include <DHT.h>',
        '#define DHTTYPE DHT22',
        'DHT dht(2, DHTTYPE);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  dht.begin();',
        '  float h = dht.readHumidity();',
        '  Serial.print("AVR_NANO_DHT22 humidity=");',
        '  Serial.println(h);',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'DHT sensor library\n',
      needle: 'AVR_NANO_DHT22',
      forMs: 12000,
    });
  });

  test('Uno x OneWire + DallasTemperature (packed, two-library)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'uno-onewire-dallas-packed',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'OneWire oneWire(2);',
        'DallasTemperature sensors(&oneWire);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  sensors.begin();',
        '  Serial.print("AVR_UNO_DS18B20 devices=");',
        '  Serial.println(sensors.getDeviceCount());',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'OneWire\nDallasTemperature\n',
      needle: 'AVR_UNO_DS18B20',
      forMs: 12000,
    });
  });

  test('Uno x SD (packed, src/ layout)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'uno-sd-packed-src',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <SPI.h>',
        '#include <SD.h>',
        'void setup(){',
        '  Serial.begin(9600);',
        '  bool ok = SD.begin(10);',
        '  Serial.print("AVR_UNO_SD begin=");',
        '  Serial.println(ok ? 1 : 0);',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'SD\n',
      needle: 'AVR_UNO_SD',
      forMs: 15000,
    });
  });

  test('Uno x MFRC522 (ZIP, src/ layout)', async ({ page, context }) => {
    const { libZipRequests } = await auditCell(page, context, {
      label: 'uno-mfrc522-zip-src',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <SPI.h>',
        '#include <MFRC522.h>',
        'MFRC522 rfid(10, 9);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  SPI.begin();',
        '  rfid.PCD_Init();',
        '  Serial.println("AVR_UNO_MFRC522_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'MFRC522\n',
      needle: 'AVR_UNO_MFRC522_OK',
      forMs: 15000,
    });
    expect(libZipRequests).toBeGreaterThan(0);
  });

  test('Uno x RF24 (ZIP, .c TUs)', async ({ page, context }) => {
    const { libZipRequests } = await auditCell(page, context, {
      label: 'uno-rf24-zip-c',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <SPI.h>',
        '#include <RF24.h>',
        'RF24 radio(9, 10);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  radio.begin();',
        '  Serial.println("AVR_UNO_RF24_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'RF24\n',
      needle: 'AVR_UNO_RF24_OK',
      forMs: 20000,
    });
    expect(libZipRequests).toBeGreaterThan(0);
  });

  test('Uno x Adafruit GFX only (packed, transitive depends=)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'uno-gfx-transitive',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <Wire.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_SSD1306.h>',
        'Adafruit_SSD1306 d(128, 64, &Wire, -1);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  if(!d.begin(SSD1306_SWITCHCAPVCC, 0x3C)){ Serial.println("AVR_UNO_GFX_BEGINFAIL"); }',
        '  d.clearDisplay();',
        '  d.setTextSize(2);',
        '  d.setTextColor(SSD1306_WHITE);',
        '  d.setCursor(0, 0);',
        '  d.println("Hello!");',
        '  d.display();',
        '  Serial.println("AVR_UNO_GFX_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\n',
      needle: 'AVR_UNO_GFX_OK',
      forMs: 20000,
    });
  });

  test('Uno x LiquidCrystal parallel (packed)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'uno-liquidcrystal-parallel-packed',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <LiquidCrystal.h>',
        'LiquidCrystal lcd(12, 11, 5, 4, 3, 2);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  lcd.begin(16, 2);',
        '  lcd.print("hi");',
        '  Serial.println("AVR_UNO_LCDALL_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'LiquidCrystal\n',
      needle: 'AVR_UNO_LCDALL_OK',
      forMs: 12000,
    });
  });

  test('Uno x EEPROM built-in core smoke (packed)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'uno-eeprom-core',
      boardId: 'uno1',
      boardType: 'openhw-arduino-uno',
      code: [
        '#include <EEPROM.h>',
        'void setup(){',
        '  Serial.begin(9600);',
        '  EEPROM.write(0, 0xA5);',
        '  Serial.print("AVR_UNO_EEPROM read=");',
        '  Serial.println(EEPROM.read(0));',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'EEPROM\n',
      needle: 'AVR_UNO_EEPROM',
      forMs: 10000,
    });
  });

  test('Mega x SoftwareSerial built-in core smoke (no librariesTxt)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'mega-softwareserial-core',
      boardId: 'mega1',
      boardType: 'openhw-arduino-mega',
      code: [
        '#include <SoftwareSerial.h>',
        'SoftwareSerial sw(10, 11);',
        'void setup(){',
        '  Serial.begin(9600);',
        '  sw.begin(9600);',
        '  Serial.println("AVR_MEGA_SOFTSERIAL_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: '',
      needle: 'AVR_MEGA_SOFTSERIAL_OK',
      forMs: 10000,
    });
  });

  test('Mega x Servo (packed control)', async ({ page, context }) => {
    await auditCell(page, context, {
      label: 'mega-servo-packed',
      boardId: 'mega1',
      boardType: 'openhw-arduino-mega',
      code: [
        '#include <Servo.h>',
        'Servo s;',
        'void setup(){',
        '  Serial.begin(9600);',
        '  s.attach(9);',
        '  s.write(90);',
        '  Serial.println("AVR_MEGA_SERVO_OK");',
        '}',
        'void loop(){ delay(400); }',
      ].join('\n'),
      librariesTxt: 'Servo\n',
      needle: 'AVR_MEGA_SERVO_OK',
      forMs: 12000,
    });
  });
});
