import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * TRACK 2 — full mode x board x library compile matrix (compile-only + spots).
 *
 * Every FQBN in BROWSER_COMPILE_FQBNS (src/compile/browserSupport.js, 14 boards)
 * x 2-3 representative packed libraries x {browser, backend} modes, plus
 * ESP32 core-library smokes (WiFi/Preferences/HTTPClient/FS/BLE) and one
 * OpenHWE2E runtime spot-check per family (avr/rp2040/stm32/esp32).
 *
 * Browser cells use the compileInBrowser direct-call pattern (modelled on
 * compile-tiers.spec.js / compile-matrix.spec.js): one page, sequential calls,
 * warm worker + TU cache — no UI needle waits per cell. Backend cells POST
 * /api/compile/async on :5000 from the test process and poll the job
 * (mirrors simulatorService.compileOnBackend, incl. sync fallback on 404/405).
 *
 * Assertions per cell: the artifact really came from the requested mode
 * (browser: compileSource==='browser'; backend: server job done with a hex/
 * buildId artifact — the raw backend payload carries no compileSource field,
 * recorded as-is). Browser failures are recorded with err.code, message and
 * err.browserCompile.steps (forwarded by compileClient on failure) — never
 * faked into a pass.
 *
 * KNOWN results (recorded, not re-derived; excluded from NEW-divergence
 * counting, still logged with their exact error):
 *   - ESP32 WiFi browser = NINA-pack shadow (no mode/WIFI_STA)     [esp32 WiFi]
 *   - Preferences browser = ESP8266-shim collision                 [esp32 Preferences]
 *   - rpipicow browser packs source-only (objectCount=0, undefined symbols)
 *   - pico-2 (rpipico2 ARM) class-C runtime: browser UF2 zero serial,
 *     backend PASS — compile cells still run; runtime spot uses rpipico.
 *   - STM32 NeoPixel runtime crash pre-existing (both modes) — NeoPixel is
 *     deliberately not a runtime spot here.
 *
 * Classification (per fqbn|lib, browser x backend compile):
 *   A both pass | B browser-only fail | C backend-only fail | D both fail
 *   B/C/D not matching a KNOWN entry = NEW divergence (summary test fails).
 * Runtime spots: backend rerun ONLY on runtime failure (identical circuit,
 * backend mode); browser-pass+backend-pass runtime = spot PASS, both fail =
 * pre-existing runtime, browser-only fail = NEW runtime divergence.
 *
 * Discipline: per-cell elapsedMs logged (MATRIX_CELL lines); cells past the
 * wall budget are skipped-with-reason (SKIP-BUDGET), never silently dropped;
 * runtime spots fast-fail within a 20s poll after a dead compile.
 * Run: TMPDIR=$PWD/.tmp-vitest npx playwright test tests/e2e/compile-matrix-modes.spec.js --workers=1 --reporter=list
 * Env: OPENHW_MATRIX_BUDGET_MS (default 25min), OPENHW_MATRIX_FILTER (substring
 * on fqbn|libKey, e.g. 'esp32c3' or 'wifi').
 */

// Playwright may re-evaluate this module per test (observed: module state
// does not survive across tests in one file), so results persist to a JSON
// file shared by all tests in this run. The health test (first) resets it;
// OPENHW_MATRIX_KEEP_RESULTS=1 preserves a previous run for inspection.
// Serial execution (--workers=1) is required — the file is single-writer.
const RESULTS_FILE = process.env.OPENHW_MATRIX_RESULTS
  || path.join(process.cwd(), '.tmp-vitest', 'compile-matrix-results.json');
let SUITE_START = Date.now();
const BUDGET_MS = Number(process.env.OPENHW_MATRIX_BUDGET_MS || 25 * 60 * 1000);
const FILTER = String(process.env.OPENHW_MATRIX_FILTER || '').toLowerCase();
const BACKEND_BASE = process.env.OPENHW_BACKEND_BASE || 'http://localhost:5000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const elapsedTotal = () => Date.now() - SUITE_START;

const RESULTS = new Map(); // `${fqbn}|${libKey}` -> {browser, backend}
const RUNTIME_RESULTS = [];

function loadPersisted() {
  try {
    const store = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'));
    if (store && typeof store === 'object') {
      SUITE_START = store.startedAt || SUITE_START;
      for (const [k, v] of Object.entries(store.results || {})) RESULTS.set(k, v);
      for (const r of store.runtime || []) RUNTIME_RESULTS.push(r);
      // Drop stale backend-control verdicts superseded by a passing browser run.
      const passedSpots = new Set(RUNTIME_RESULTS.filter((r) => r.mode === 'browser' && r.pass).map((r) => r.spot));
      for (let j = RUNTIME_RESULTS.length - 1; j >= 0; j -= 1) {
        if (RUNTIME_RESULTS[j].mode === 'backend-control' && passedSpots.has(RUNTIME_RESULTS[j].spot)) RUNTIME_RESULTS.splice(j, 1);
      }
    }
  } catch { /* first run */ }
}
function persistResults() {
  try {
    fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
    fs.writeFileSync(RESULTS_FILE, JSON.stringify({
      startedAt: SUITE_START,
      results: Object.fromEntries(RESULTS),
      runtime: RUNTIME_RESULTS,
    }));
  } catch { /* best-effort evidence */ }
}
function resetResults() {
  RESULTS.clear();
  RUNTIME_RESULTS.length = 0;
  SUITE_START = Date.now();
  persistResults();
}
function pushRuntime(row) {
  // Replace any prior entry for the same spot+mode (HMR-victim reruns).
  const i = RUNTIME_RESULTS.findIndex((r) => r.spot === row.spot && r.mode === row.mode);
  if (i >= 0) RUNTIME_RESULTS.splice(i, 1, row);
  else RUNTIME_RESULTS.push(row);
  // A passing browser rerun supersedes any stale backend-control verdict.
  if (row.mode === 'browser' && row.pass) {
    for (let j = RUNTIME_RESULTS.length - 1; j >= 0; j -= 1) {
      if (RUNTIME_RESULTS[j].spot === row.spot && RUNTIME_RESULTS[j].mode === 'backend-control') RUNTIME_RESULTS.splice(j, 1);
    }
  }
  persistResults();
}
loadPersisted();

function cellKey(fqbn, libKey) { return `${fqbn}|${libKey}`; }
function cellAllowed(fqbn, libKey) {
  if (!FILTER) return true;
  return cellKey(fqbn, libKey).toLowerCase().includes(FILTER);
}

// ---------------------------------------------------------------- boards ---
// servoPin/dhtPin are compile-only literals valid per family (STM32 uses the
// PA0/PA1 macros proven in compile-audit-stm32.spec.js).
const BOARDS = [
  { fqbn: 'arduino:avr:uno', family: 'avr', servoPin: '9', dhtPin: '2' },
  { fqbn: 'arduino:avr:nano:cpu=atmega328old', family: 'avr', servoPin: '9', dhtPin: '2' },
  { fqbn: 'arduino:avr:mega:cpu=atmega2560', family: 'avr', servoPin: '9', dhtPin: '2' },
  { fqbn: 'arduino:avr:leonardo', family: 'avr', servoPin: '9', dhtPin: '2' },
  { fqbn: 'rp2040:rp2040:rpipico', family: 'rp2040', servoPin: '2', dhtPin: '2' },
  { fqbn: 'rp2040:rp2040:rpipicow', family: 'rp2040', servoPin: '2', dhtPin: '2' },
  { fqbn: 'rp2040:rp2040:rpipico2', family: 'rp2040', servoPin: '2', dhtPin: '2' },
  { fqbn: 'rp2040:rp2040:rpipico2:arch=riscv', family: 'rp2040', servoPin: '2', dhtPin: '2' },
  { fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', family: 'stm32', servoPin: 'PA0', dhtPin: 'PA1' },
  { fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', family: 'stm32', servoPin: 'PA0', dhtPin: 'PA1' },
  { fqbn: 'esp32:esp32:esp32', family: 'esp32', dhtPin: '15' },
  { fqbn: 'esp32:esp32:esp32s3', family: 'esp32', dhtPin: '15' },
  { fqbn: 'esp32:esp32:esp32c3', family: 'esp32', dhtPin: '15' },
  { fqbn: 'esp32:esp32:esp32c6', family: 'esp32', dhtPin: '15' },
];

// ------------------------------------------------------------- cell shapes -
function servoCode(pin) {
  return [
    '#include <Servo.h>',
    'Servo s;',
    'void setup(){ s.attach(' + pin + '); s.write(90); }',
    'void loop(){ delay(400); }',
  ].join('\n');
}
function jsonCode() {
  return [
    '#include <ArduinoJson.h>',
    'void setup(){ JsonDocument doc; doc["ok"]=1; int n=doc["ok"].as<int>(); (void)n; }',
    'void loop(){ delay(400); }',
  ].join('\n');
}
function dhtCode(pin) {
  return [
    '#include <DHT.h>',
    '#define DHTTYPE DHT22',
    'DHT dht(' + pin + ', DHTTYPE);',
    'void setup(){ dht.begin(); float h=dht.readHumidity(); (void)h; }',
    'void loop(){ delay(400); }',
  ].join('\n');
}
function ssd1306Code() {
  return [
    '#include <Wire.h>',
    '#include <Adafruit_GFX.h>',
    '#include <Adafruit_SSD1306.h>',
    'Adafruit_SSD1306 d(128,64,&Wire,-1);',
    'void setup(){ Wire.begin(); d.begin(SSD1306_SWITCHCAPVCC,0x3C); d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0); d.println("hi"); d.display(); }',
    'void loop(){ delay(400); }',
  ].join('\n');
}

const LIB_DEFS = {
  servo: { label: 'Servo', librariesTxt: 'Servo\n', codeFor: (b) => servoCode(b.servoPin) },
  arduinojson: { label: 'ArduinoJson', librariesTxt: 'ArduinoJson\n', codeFor: () => jsonCode() },
  dht: { label: 'DHT sensor library', librariesTxt: 'DHT sensor library\n', codeFor: (b) => dhtCode(b.dhtPin) },
  ssd1306: { label: 'Adafruit SSD1306(+GFX)', librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n', codeFor: () => ssd1306Code() },
};

// ESP32 core-lib smokes. WiFi/Preferences recorded KNOWN for the browser mode
// (see header). HTTPClient/FS go through the backend-ZIP fetch path in
// compileInBrowser (unpacked rows); BLE uses no librariesTxt row (core pack).
const CORE_SMOKE_DEFS = {
  wifi: {
    label: 'WiFi(core)', librariesTxt: 'WiFi\n',
    code: [
      '#include <WiFi.h>',
      'void setup(){ WiFi.mode(WIFI_STA); WiFi.disconnect(); delay(100); WiFi.begin("MATRIX_SSID"); int n=WiFi.scanNetworks(); (void)n; }',
      'void loop(){ delay(500); }',
    ].join('\n'),
  },
  preferences: {
    label: 'Preferences(core)', librariesTxt: 'Preferences\n',
    code: [
      '#include <Preferences.h>',
      'void setup(){ Preferences p; p.begin("matrix",false); p.putUInt("m",0xCAFE); uint32_t v=p.getUInt("m",0); (void)v; p.end(); }',
      'void loop(){ delay(500); }',
    ].join('\n'),
  },
  httpclient: {
    label: 'HTTPClient(core)', librariesTxt: 'HTTPClient\n',
    code: [
      '#include <WiFi.h>',
      '#include <HTTPClient.h>',
      'void setup(){ WiFi.begin("MATRIX_SSID"); HTTPClient http; http.begin("http://192.168.1.1/"); int c=http.GET(); (void)c; http.end(); }',
      'void loop(){ delay(500); }',
    ].join('\n'),
  },
  fs: {
    label: 'FS(core)', librariesTxt: 'FS\n',
    code: [
      '#include <FS.h>',
      'void setup(){ fs::File f; (void)f; }',
      'void loop(){ delay(500); }',
    ].join('\n'),
  },
  ble: {
    label: 'BLE(core)', librariesTxt: '',
    code: [
      '#include <BLEDevice.h>',
      'void setup(){ BLEDevice::init("MATRIX_BLE"); BLEServer *srv=BLEDevice::createServer(); (void)srv; }',
      'void loop(){ delay(500); }',
    ].join('\n'),
  },
};
const CORE_SMOKE_BOARDS = ['esp32:esp32:esp32', 'esp32:esp32:esp32c3'];

/** All compile cells, round-robin by lib so a budget cut still covers every board. */
function buildCells() {
  const byLib = new Map();
  const add = (fqbn, libKey, def) => {
    if (!byLib.has(libKey)) byLib.set(libKey, []);
    byLib.get(libKey).push({ fqbn, libKey, label: def.label, librariesTxt: def.librariesTxt, code: def.codeFor ? def.codeFor(BOARDS.find((b) => b.fqbn === fqbn)) : def.code });
  };
  for (const b of BOARDS) {
    if (b.family === 'esp32') {
      add(b.fqbn, 'arduinojson', LIB_DEFS.arduinojson);
      add(b.fqbn, 'dht', LIB_DEFS.dht);
      add(b.fqbn, 'ssd1306', LIB_DEFS.ssd1306);
    } else {
      add(b.fqbn, 'servo', LIB_DEFS.servo);
      add(b.fqbn, 'arduinojson', LIB_DEFS.arduinojson);
      add(b.fqbn, 'dht', LIB_DEFS.dht);
    }
  }
  for (const fqbn of CORE_SMOKE_BOARDS) {
    for (const [libKey, def] of Object.entries(CORE_SMOKE_DEFS)) add(fqbn, libKey, def);
  }
  const cells = [];
  for (const list of byLib.values()) cells.push(...list);
  return cells.filter((c) => cellAllowed(c.fqbn, c.libKey));
}
const CELLS = buildCells();

function knownBrowserFail(fqbn, libKey) {
  if (fqbn === 'rp2040:rp2040:rpipicow') return 'KNOWN rpipicow packs source-only (objectCount=0, undefined symbols)';
  if (libKey === 'wifi' && fqbn.startsWith('esp32:')) return 'KNOWN ESP32 WiFi = NINA-pack shadow (no mode/WIFI_STA)';
  if (libKey === 'preferences' && fqbn.startsWith('esp32:')) return 'KNOWN Preferences = ESP8266-shim collision';
  return null;
}
function cellTimeoutMs(fqbn) {
  return /esp32|stm32|STMicroelectronics/i.test(fqbn) ? 150000 : 90000;
}
function slimSteps(steps) {
  return (steps || []).slice(0, 40).map((s) => ({
    name: s.name || null, tool: s.tool || null, exit: s.exit ?? null,
    fatal: s.fatal ?? null, ms: s.ms ?? null, cached: s.cached ?? null,
    stderr: String(s.stderr || s.stdout || '').slice(0, 600) || undefined,
  }));
}
function record(mode, cell, row) {
  const key = cellKey(cell.fqbn, cell.libKey);
  if (!RESULTS.has(key)) RESULTS.set(key, {});
  RESULTS.get(key)[mode] = row;
  persistResults();
  console.log(`MATRIX_CELL ${JSON.stringify({ mode, fqbn: cell.fqbn, lib: cell.libKey, ...row })}`);
}

// ---------------------------------------------------------------- helpers --
async function gotoSimulator(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

async function browserCompileCell(page, cell) {
  const t0 = Date.now();
  const timeoutMs = cellTimeoutMs(cell.fqbn);
  try {
    const out = await page.evaluate(async (item) => {
      const { compileInBrowser } = await import('/src/compile/browserCompile.js');
      try {
        const res = await compileInBrowser(
          { fqbn: item.fqbn, code: item.code, libraries_txt: item.librariesTxt },
          { timeoutMs: item.timeoutMs },
        );
        return {
          ok: true,
          compileSource: res?.compileSource || null,
          artifactType: res?.artifactType || null,
          totalMs: res?.totalMs ?? null,
          hasElf: !!res?.elf,
          steps: (res?.browserCompile?.steps || []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, ms: s.ms, fatal: s.fatal, cached: s.cached })),
        };
      } catch (err) {
        return {
          ok: false,
          code: err?.code || null,
          message: String(err?.message || err).slice(0, 1500),
          // Forwarded by compileClient.js on worker failure (browserCompile.steps):
          steps: (err?.browserCompile?.steps || []).map((s) => ({
            name: s.name, tool: s.tool, exit: s.exit, ms: s.ms, fatal: s.fatal,
            stderr: String(s.stderr || '').slice(0, 600), stdout: String(s.stdout || '').slice(0, 200),
          })),
          totalMs: err?.browserCompile?.totalMs ?? null,
          diagnostics: err?.diagnostics || null,
        };
      }
    }, { fqbn: cell.fqbn, code: cell.code, librariesTxt: cell.librariesTxt, timeoutMs });
    return { ...out, elapsedMs: Date.now() - t0, timeoutMs };
  } catch (err) {
    // Page/worker died mid-cell (HMR reload by a parallel agent, worker crash
    // on timeout). Caller reloads the page and retries once.
    return { ok: false, code: 'E_MATRIX_EVAL', message: String(err?.message || err).slice(0, 800), elapsedMs: Date.now() - t0, evalDied: true };
  }
}

async function backendCompileCell(cell) {
  const t0 = Date.now();
  const payload = { fqbn: cell.fqbn, code: cell.code, libraries_txt: cell.librariesTxt, artifacts: ['elf', 'hex', 'uf2', 'bin'] };
  const deadline = t0 + cellTimeoutMs(cell.fqbn);
  try {
    let jobId = null;
    const startRes = await fetch(`${BACKEND_BASE}/api/compile/async`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (startRes.status === 404 || startRes.status === 405) {
      const syncRes = await fetch(`${BACKEND_BASE}/api/compile`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await syncRes.json().catch(() => ({}));
      if (!syncRes.ok) return { ok: false, code: `HTTP_${syncRes.status}`, message: JSON.stringify(data).slice(0, 1200), elapsedMs: Date.now() - t0 };
      return { ok: !!(data.hex || data.buildId), compileSource: data.compileSource ?? 'backend(no-field-server-side)', artifactType: data.artifactType || null, cache: data.cache || null, elapsedMs: Date.now() - t0 };
    }
    const startData = await startRes.json().catch(() => ({}));
    jobId = startData.jobId || null;
    if (!jobId) return { ok: false, code: `HTTP_${startRes.status}`, message: JSON.stringify(startData).slice(0, 1200), elapsedMs: Date.now() - t0 };
    while (Date.now() < deadline) {
      await sleep(2000);
      const poll = await fetch(`${BACKEND_BASE}/api/compile/jobs/${encodeURIComponent(jobId)}`);
      const job = await poll.json().catch(() => ({}));
      if (job.status === 'done') {
        const r = job.result || {};
        return {
          ok: !!(r.hex || r.buildId),
          compileSource: r.compileSource ?? 'backend(no-field-server-side)',
          artifactType: r.artifactType || null,
          cache: r.cache || null,
          stdoutTail: String(r.stdout || '').slice(-800) || undefined,
          elapsedMs: Date.now() - t0,
        };
      }
      if (job.status === 'failed' || job.status === 'error') {
        const e = job.error || {};
        return { ok: false, code: e.code || `HTTP_${job.httpStatus || 400}`, message: String(e.error || e.message || JSON.stringify(e)).slice(0, 1500), elapsedMs: Date.now() - t0 };
      }
    }
    return { ok: false, code: 'E_MATRIX_BACKEND_TIMEOUT', message: `backend job ${jobId} not settled within ${cellTimeoutMs(cell.fqbn)}ms`, elapsedMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, code: 'E_MATRIX_FETCH', message: String(err?.message || err).slice(0, 800), elapsedMs: Date.now() - t0 };
  }
}

// ------------------------------------------------------- runtime spot-check -
async function runtimeSpot(page, context, spot) {
  test.setTimeout(300000);
  const mode = spot.mode;
  const consoleLines = [];
  page.on('console', (msg) => {
    if (['warning', 'warn', 'error'].includes(msg.type())) consoleLines.push(msg.text());
  });
  let backendCompileRequests = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/compile')) backendCompileRequests += 1;
  });
  if (mode === 'browser') {
    // Mutable flag: the backend-control rerun (same context) flips it so its
    // /api/compile is no longer aborted by this context-level route.
    globalThis.__matrixBlockApiCompile = true;
    await context.route('**/api/compile**', (route) => {
      if (!globalThis.__matrixBlockApiCompile) return route.continue();
      backendCompileRequests += 1;
      return route.abort();
    });
  }
  await page.addInitScript((m) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', m);
    window.__openhwFallbackEvents = [];
    window.addEventListener('openhw:compiler-fallback', (e) => { window.__openhwFallbackEvents.push(e.detail || {}); });
  }, mode);
  await gotoSimulator(page);
  const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit(args), spot.circuit);
  expect(setup.ok, `${spot.label} setupCircuit: ${JSON.stringify(setup)}`).toBe(true);

  const t0 = Date.now();
  let runError = null;
  const runPromise = page.evaluate((args) => window.OpenHWE2E.run(args), spot.runArgs)
    .catch((err) => { runError = String(err?.message || err); return null; });
  // Fast-fail poll: a dead browser compile (fallback event / non-browser
  // compileSource) settles the cell within the 20s budget; no needle wait.
  let state = 'compiling';
  let result = null;
  while (Date.now() - t0 < 20000) {
    const snap = await page.evaluate(() => ({
      result: window.__openhwLastCompileResult || null,
      fallbacks: window.__openhwFallbackEvents || [],
    })).catch(() => null);
    if (snap) {
      result = snap.result;
      if (mode === 'browser' && (snap.fallbacks.length || (result && result.compileSource && result.compileSource !== 'browser'))) { state = 'dead-compile'; break; }
      if (result?.compileSource === mode) { state = 'booted'; break; }
    }
    if (await Promise.race([runPromise.then(() => true), sleep(0).then(() => false)])) { state = 'settled'; break; }
    await sleep(1000);
  }
  let verdict = null;
  if (state === 'booted' || state === 'settled') {
    verdict = await Promise.race([runPromise, sleep(90000).then(() => null)]);
    if (!verdict) { await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {}); verdict = await Promise.race([runPromise, sleep(20000).then(() => null)]); }
  } else {
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    verdict = await Promise.race([runPromise, sleep(10000).then(() => null)]);
  }
  if (!result) result = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  const pass = verdict?.pass === true && String(verdict?.serial || '').includes(spot.needle);
  const row = {
    spot: spot.label, mode, state, runError,
    pass, needle: spot.needle,
    compileSource: result?.compileSource || null,
    compilerFallback: result?.compilerFallback || null,
    backendCompileRequests,
    elapsedMs: Date.now() - t0,
    reasons: verdict?.reasons || null,
    serialTail: String(verdict?.serial || '').slice(-400),
    consoleTail: consoleLines.slice(-8),
  };
  console.log(`MATRIX_RUNTIME ${JSON.stringify(row)}`);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  return { ...row, verdict, result };
}

const RUNTIME_SPOTS = [
  {
    label: 'avr-uno-servo', needle: 'MATRIX_AVR_UNO_SERVO_OK',
    circuit: {
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }], wires: [],
      code: ['#include <Servo.h>', 'Servo s;', 'void setup(){ Serial.begin(9600); s.attach(9); s.write(90); Serial.println("MATRIX_AVR_UNO_SERVO_OK"); }', 'void loop(){ delay(400); }'].join('\n'),
      librariesTxt: 'Servo\n',
    },
    runArgs: { forMs: 8000, serialNeedle: 'MATRIX_AVR_UNO_SERVO_OK', telemetryMode: 'detail' },
  },
  {
    label: 'rp2040-pico-servo', needle: 'MATRIX_PICO_SERVO_OK',
    circuit: {
      components: [{ id: 'pico1', type: 'openhw-pico', attrs: {}, x: 100, y: 100 }], wires: [],
      code: ['#include <Servo.h>', 'Servo s;', 'void setup(){ Serial1.begin(115200); s.attach(2); s.write(45); delay(300); Serial1.println("MATRIX_PICO_SERVO_OK"); }', 'void loop(){ delay(400); }'].join('\n'),
      librariesTxt: 'Servo\n',
    },
    runArgs: { forMs: 12000, serialNeedle: 'MATRIX_PICO_SERVO_OK', telemetryMode: 'detail' },
  },
  {
    label: 'stm32-bluepill-servo', needle: 'MATRIX_STM32_SERVO_OK',
    circuit: {
      components: [{ id: 'stm1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }], wires: [],
      code: ['#include <Servo.h>', 'Servo s;', 'void setup(){ Serial.begin(115200); s.attach(PA0); s.write(90); Serial.println("MATRIX_STM32_SERVO_OK"); }', 'void loop(){ delay(400); }'].join('\n'),
      librariesTxt: 'Servo\n',
    },
    runArgs: { forMs: 12000, serialNeedle: 'MATRIX_STM32_SERVO_OK', telemetryMode: 'detail' },
  },
  {
    label: 'esp32classic-dht', needle: 'MATRIX_ESP32_DHT_OK',
    circuit: {
      components: [{ id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }], wires: [],
      code: ['#include <DHT.h>', '#define DHTTYPE DHT22', 'DHT dht(15, DHTTYPE);', 'void setup(){ Serial.begin(115200); dht.begin(); Serial.println("MATRIX_ESP32_DHT_OK"); }', 'void loop(){ delay(1000); }'].join('\n'),
      librariesTxt: 'DHT sensor library\n',
    },
    runArgs: { forMs: 20000, serialNeedle: 'MATRIX_ESP32_DHT_OK', telemetryMode: 'detail' },
  },
];

// ------------------------------------------------------------------- tests --
test.describe('compile matrix modes (track 2)', () => {
  test.setTimeout(1500000);

  test('health: vite :5173 and backend :5000 reachable', async () => {
    if (!process.env.OPENHW_MATRIX_KEEP_RESULTS) resetResults();
    const checks = [];
    for (const url of ['http://localhost:5173/', `${BACKEND_BASE}/api/health`]) {
      try {
        const res = await fetch(url);
        checks.push({ url, status: res.status, ok: res.ok });
      } catch (err) {
        checks.push({ url, ok: false, error: String(err?.message || err) });
      }
    }
    console.log(`MATRIX_HEALTH ${JSON.stringify(checks)} elapsedMs=${elapsedTotal()}`);
    expect(checks.every((c) => c.ok), `health failed: ${JSON.stringify(checks)} (relaunch detached: vite npm run dev; backend :5000 is external, see AGENTS.md)`).toBe(true);
  });

  test('BROWSER matrix: all FQBN x packed libs + esp32 core smokes (compileInBrowser)', async ({ page, context }) => {
    test.setTimeout(1500000);
    await context.route('**/api/compile**', (route) => route.abort());
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);
    const browserBudgetMs = Math.floor(BUDGET_MS * 0.58);
    let skipped = 0;
    for (const cell of CELLS) {
      if (elapsedTotal() > browserBudgetMs) {
        skipped += 1;
        record('browser', cell, { ok: false, skipped: 'SKIP-BUDGET', reason: `suite wall ${elapsedTotal()}ms > browser budget ${browserBudgetMs}ms`, elapsedMs: 0 });
        continue;
      }
      let row = await browserCompileCell(page, cell);
      if (row.evalDied) {
        await gotoSimulator(page).catch(() => {});
        row = await browserCompileCell(page, cell);
      }
      const known = knownBrowserFail(cell.fqbn, cell.libKey);
      record('browser', cell, {
        ok: row.ok === true,
        compileSource: row.compileSource || null,
        artifactType: row.artifactType || null,
        totalMs: row.totalMs ?? null,
        hasElf: row.hasElf ?? null,
        code: row.code || null,
        message: row.message ? String(row.message).slice(0, 1200) : undefined,
        steps: slimSteps(row.steps),
        fatalStep: (() => { const f = (row.steps || []).find((s) => s.fatal || (s.exit != null && s.exit !== 0)); return f ? { name: f.name, tool: f.tool, exit: f.exit, stderr: String(f.stderr || '').slice(0, 600) } : null; })(),
        known,
        elapsedMs: row.elapsedMs,
      });
    }
    console.log(`MATRIX_BROWSER_DONE skipped=${skipped} elapsedMs=${elapsedTotal()}`);
    const unexpected = CELLS.filter((c) => {
      const r = RESULTS.get(cellKey(c.fqbn, c.libKey))?.browser;
      return r && !r.skipped && r.ok !== true && !knownBrowserFail(c.fqbn, c.libKey);
    });
    expect(unexpected.map((c) => `${c.fqbn}|${c.libKey}: ${RESULTS.get(cellKey(c.fqbn, c.libKey)).browser.message || RESULTS.get(cellKey(c.fqbn, c.libKey)).browser.code}`), 'unexpected browser-mode failures (detail in MATRIX_CELL lines)').toEqual([]);
  });

  test('BACKEND matrix: all FQBN x libs + esp32 core smokes (POST /api/compile/async)', async () => {
    test.setTimeout(1500000);
    const backendBudgetMs = Math.floor(BUDGET_MS * 0.86);
    let skipped = 0;
    for (const cell of CELLS) {
      if (elapsedTotal() > backendBudgetMs) {
        skipped += 1;
        record('backend', cell, { ok: false, skipped: 'SKIP-BUDGET', reason: `suite wall ${elapsedTotal()}ms > backend budget ${backendBudgetMs}ms`, elapsedMs: 0 });
        continue;
      }
      const row = await backendCompileCell(cell);
      record('backend', cell, { ...row, message: row.message ? String(row.message).slice(0, 1200) : undefined });
    }
    console.log(`MATRIX_BACKEND_DONE skipped=${skipped} elapsedMs=${elapsedTotal()}`);
    const failed = CELLS.filter((c) => {
      const r = RESULTS.get(cellKey(c.fqbn, c.libKey))?.backend;
      return r && !r.skipped && r.ok !== true;
    });
    expect(failed.map((c) => `${c.fqbn}|${c.libKey}: ${RESULTS.get(cellKey(c.fqbn, c.libKey)).backend.message || RESULTS.get(cellKey(c.fqbn, c.libKey)).backend.code}`), 'backend-mode failures (detail in MATRIX_CELL lines)').toEqual([]);
  });

  for (const spot of RUNTIME_SPOTS) {
    test(`runtime spot [browser]: ${spot.label}`, async ({ page, context, browser }) => {
      test.setTimeout(420000);
      if (elapsedTotal() > BUDGET_MS * 0.94) {
        pushRuntime({ spot: spot.label, mode: 'browser', pass: false, skipped: 'SKIP-BUDGET', elapsedMs: 0 });
        console.log(`MATRIX_RUNTIME ${JSON.stringify({ spot: spot.label, mode: 'browser', skipped: 'SKIP-BUDGET', elapsedMs: elapsedTotal() })}`);
        test.skip(true, 'suite wall budget exceeded');
        return;
      }
      let row = await runtimeSpot(page, context, { ...spot, mode: 'browser' });
      if (/Execution context was destroyed|navigat/i.test(String(row.runError || ''))) {
        // HMR reload victim (parallel agent edits): one fresh-page retry.
        console.log(`MATRIX_RUNTIME_RETRY ${JSON.stringify({ spot: spot.label, runError: row.runError })}`);
        const page2 = await context.newPage();
        row = await runtimeSpot(page2, context, { ...spot, mode: 'browser' });
        await page2.close().catch(() => {});
      }
      pushRuntime({ spot: spot.label, mode: 'browser', pass: row.pass, compileSource: row.compileSource, elapsedMs: row.elapsedMs });
      if (row.pass && row.compileSource === 'browser') return;
      if (row.state === 'dead-compile' || row.compileSource !== 'browser') {
        // Compile-level failure is already classified in the compile matrix;
        // the backend rerun rule applies to runtime failures only.
        console.log(`MATRIX_RUNTIME_CLASSIFY ${JSON.stringify({ spot: spot.label, class: 'COMPILE-FAIL (see compile matrix)', compileSource: row.compileSource, fallback: row.compilerFallback })}`);
        expect(row.compileSource, `${spot.label}: spot compileSource`).toBe('browser');
        return;
      }
      // Runtime failure with a good browser compile -> identical backend rerun
      // on a FRESH context (no shared /api/compile route, no browser-cache hit
      // masquerading as a backend artifact).
      const ctrlCtx = await browser.newContext();
      const ctrlPage = await ctrlCtx.newPage();
      const ctrl = await runtimeSpot(ctrlPage, ctrlCtx, { ...spot, mode: 'backend' }).catch((err) => ({ pass: false, error: String(err?.message || err) }));
      await ctrlCtx.close().catch(() => {});
      const cls = ctrl.pass ? 'BROWSER-ONLY RUNTIME INVESTIGATE' : 'PRE-EXISTING RUNTIME (both modes fail)';
      pushRuntime({ spot: spot.label, mode: 'backend-control', pass: ctrl.pass === true, class: cls });
      console.log(`MATRIX_RUNTIME_CLASSIFY ${JSON.stringify({ spot: spot.label, class: cls, browserPass: row.pass, backendControlPass: ctrl.pass === true, serialTail: row.serialTail, ctrlSerialTail: ctrl.serialTail })}`);
      expect(row.pass, `${spot.label}: runtime needle ${spot.needle} missing (browser serial: ${row.serialTail})`).toBe(true);
    });
  }

  test('summary: classification table + NEW divergence gate', async () => {
    const rows = [];
    const newDivergences = [];
    for (const cell of CELLS) {
      const r = RESULTS.get(cellKey(cell.fqbn, cell.libKey)) || {};
      const b = r.browser; const be = r.backend;
      let cls;
      if (!b || b.skipped || !be || be.skipped) cls = 'INCOMPLETE/SKIP';
      else if (b.ok && be.ok) cls = 'A';
      else if (!b.ok && be.ok) cls = knownBrowserFail(cell.fqbn, cell.libKey) ? `B-KNOWN (${knownBrowserFail(cell.fqbn, cell.libKey)})` : 'B-NEW';
      else if (b.ok && !be.ok) cls = 'C-NEW';
      else cls = 'D-NEW(both fail)';
      const row = {
        fqbn: cell.fqbn, lib: cell.libKey, class: cls,
        browser: b ? { ok: b.ok, code: b.code || null, elapsedMs: b.elapsedMs, msg: String(b.message || '').slice(0, 300) || undefined } : null,
        backend: be ? { ok: be.ok, code: be.code || null, elapsedMs: be.elapsedMs, msg: String(be.message || '').slice(0, 300) || undefined } : null,
      };
      rows.push(row);
      console.log(`MATRIX_TABLE ${JSON.stringify(row)}`);
      if (cls.endsWith('-NEW') || cls.startsWith('D-NEW')) newDivergences.push(row);
    }
    const runtimeNew = RUNTIME_RESULTS.filter((r) => r.class && r.class.startsWith('BROWSER-ONLY'));
    console.log(`MATRIX_SUMMARY ${JSON.stringify({ totalWallMs: elapsedTotal(), cells: rows.length, classes: rows.reduce((a, r) => ((a[r.class.split(' ')[0]] = (a[r.class.split(' ')[0]] || 0) + 1), a), {}), newDivergences: newDivergences.map((r) => `${r.fqbn}|${r.lib}|${r.class}`), runtimeNew: runtimeNew.map((r) => r.spot), runtime: RUNTIME_RESULTS })}`);
    expect(runtimeNew, `NEW runtime divergences: ${JSON.stringify(runtimeNew)}`).toEqual([]);
    expect(newDivergences, `NEW divergences (A/B/C/D): ${JSON.stringify(newDivergences)}`).toEqual([]);
  });
});
