import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP-Mosaico board registration (FE lane, 2026-12-16). ESP-Mosaico is
// the ESP32-S31 board PRESET (engine BoardInputs::mosaico_gd25q128:
// GD25Q128E 16 MiB flash + 16 MiB in-package PSRAM, engine board arg
// 'mosaico'). Before this lane it existed ONLY as an opt-in attr
// (s31Board:'mosaico' on openhw-esp32s31; esp32sc-runner loadFirmware) —
// boards-registry had no mosaico row (grep = 0). This spec proves the
// new registered board type:
//
//   openhw-esp32mosaico  (family esp32mosaico -> chip esp32s31 @320 MHz,
//                          preset applied BY TYPE, no s31Board attr)
//
// Registration sites (mirroring the esp32s31/esp32c61 precedents):
// boards-registry row (family esp32mosaico BEFORE the esp32s31 row;
// 'mosaico' also added to the generic esp32 row exclude list), runner
// loadFirmware preset branch keyed on the board type, hardwareUtils
// kind + FQBN unsupported sentinel, simulatorConstants baud/display
// tables, componentVisibilityConfig entry. Distinct family string (not
// a duplicate 'esp32s31' row) because registry-coverage.test.mjs forbids
// duplicate family keys; the esp32_cam precedent gives same-silicon
// presets their own family. Chip routing was already in place:
// execute.ts routes any 'esp32' type to Esp32ScRunner and resolveChip
// maps 'mosaico' -> esp32s31.
//
// Fixture: public/firmware/esp32s31-camcap2-fixture.bin
// sha256 e3fca7969859ee64e303b8b958c87734e2c1d327cbbedd2c460541601a1bc0f1
// (301088 bytes) — the SAME bin as the fixtures7 camcap2 cell, which
// proves the mosaico preset via attrs {s31Board:'mosaico'} on
// openhw-esp32s31. Here the board is openhw-esp32mosaico and the attrs
// carry ONLY {firmware} — preset-by-type is the thing under test. If
// the preset is not applied by default the guest panics in its PSRAM
// probe before app_main (fixtures7 native negative control), so the
// CAM_BUF_PSRAM ext_ram=1 / 16384K pool lines are the preset proof; the
// runner boot log line (presetBoard=/presetFlashMb=/presetPsramMb=,
// added with this lane) pinpoints the FE wiring directly.
//
// PINNED_WASM_SHA256 is parsed LIVE from esp32sim-chips.spec.js
// (verified at prep: bb8199dd0d06... = repin-28 era; on-disk wasm
// sha256 matches). The camcap2 FRAME asserts need engine 97fe875a
// (repin-25+); the fixtures7 denylist gate below keeps that honest on
// older pins. Asserts are the fixtures7 camcap2 asserts verbatim
// (native boot lines; cksum EXACT, never loosened).
//
// CELL MAP (MOSAICO_ONLY=probe|construct|camcap2):
//   probe — boards-registry family resolution in-page (mosaico ->
//     esp32mosaico/esp32sim/esp32sc-runner; openhw-esp32s31 and legacy
//     openhw-esp32 controls unchanged), served wasm sha == PINNED,
//     esp32sim_new_bridge('mosaico',16,16) constructs @320 MHz,
//     served fixture sha == e3fca796….
//   construct — board alone, type openhw-esp32mosaico, attrs
//     {firmware: esp32s31-hello-flash.bin} ONLY (no s31Board): runner
//     construct via the page circuit API (same FIXEDBIN hello shape as
//     the chips-spec esp32s31 cell, image padded to the 16 MiB preset
//     flash); ROM banner + Hello world needle + boot-log preset fields
//     (presetBoard=mosaico presetFlashMb=16 presetPsramMb=16, chip
//     esp32s31) prove chip + preset wiring. A no-firmware board-alone
//     variant was tried first (2026-12-16) and failed honestly: with
//     no firmware attr the page takes the backend-compile path, the
//     FQBN unsupported sentinel rejects it, and no worker ever starts
//     (verdict reasons serial-missing/no-serial, no boot log) — that
//     is correct FIXEDBIN-only behavior, not a routing defect, so the
//     construct cell uses the FIXEDBIN hello like every S31 cell.
//   camcap2 — FIXEDBIN camcap2 fixture on the new type, attrs
//     {firmware} ONLY (NO s31Board): 16384K PSRAM pool,
//     CAM_BUF_PSRAM ext_ram=1 ok=1, CAM_START err=0x0,
//     CAM_FRAME count=1 recv_size=153600 cksum=588180c5 new_trans=2,
//     CAMCAP2_DONE + boot-log preset fields.
//
// LIVE RUN 2026-12-16 (FE md 36dc511b + this lane, pin bb8199dd
// repin-28 era, fresh build 27s, own dev/preview :5593 strictPort,
// served wasm sha verified bb8199dd over HTTP + in-page):
//   probe PASS — MOSAICO_FAMILY mosaico:{family:esp32mosaico,
//     engine:esp32sim, runner:runners/esp32sc-runner.ts,
//     railVoltage:3.3, firmware:[fixed-bin]}, bareS31/control +
//     legacy controls unchanged; BRIDGE_PROBE digest==PINNED,
//     new_bridge('mosaico',16,16) non-null cpuHz=320000000,
//     fixture e3fca796…/301088B.
//   construct PASS (2.2m) — boot rc=0 chip esp32s31,
//     presetBoard=mosaico presetFlashMb=16 presetPsramMb=16 with
//     firmware-attr-only circuit (no s31Board); Hello world! needle.
//   camcap2 PASS (2.2m) — same preset boot line; verbatim
//     CAM_FRAME count=1 recv_size=153600 cksum=588180c5
//     new_trans=2 (x2 console mirror), CAMCAP2_DONE. Guest ran on
//     openhw-esp32mosaico with attrs {firmware} ONLY — preset-by-type
//     proven end to end (16384K PSRAM pool + ext_ram=1 asserts in
//     cell). RSS camcap2 run sum 1316004 kB (all-lane chromium sum).
//   REGRESSION fixtures7 camcap2 (attr path on openhw-esp32s31,
//     S31F7_ONLY=camcap2) PASS (2.3m) same frame cksum 588180c5 —
//     runner preset branch change is backward compatible.
//   Gates: launches only after 2 consecutive MemAvailable
//     >=4096MiB + PSI-full-avg10 <=2 readings (wait-loop script;
//     one early manual launch at 2334904/2522576kB violated the RAM
//     leg — PSI passed, cell died on HMR context-destroyed, no PASS
//     claimed from it; the HMR retry above is the chips pattern).
//     Load1 at launches reported honestly (2.6–10.9, sibling storm).
//
// Env: MOSAICO_ONLY=probe|construct|camcap2

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

// Same pre-97fe875a denylist as esp32sim-s31-fixtures7.spec.js: pins
// whose DVP synthetic source (engine 97fe875a, repin-25) is absent
// cannot complete the camcap2 frame. The gate clears automatically
// when the main lane bumps PINNED in esp32sim-chips.spec.js.
const CAMCAP2_DENYLIST_PREFIXES = [
  '3887ce52', '34d06c9c', 'e31297db', '2096f870', 'b2bf0d9f',
  'fa57dfae', '5bf4cf95', 'e8f0efc5',
];
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
const CAMCAP2_PIN_BLOCKED = CAMCAP2_DENYLIST_PREFIXES.includes(PIN_PREFIX8);
const CAMCAP2_BLOCKED_REASON =
  `BLOCKED-pin: PINNED ${PIN_PREFIX8 || '(unparsed)'} predates engine 97fe875a `
  + '(HP_SYS CAM clock routing + synthetic DVP source) — repin-25 mirror '
  + 'required; see esp32sim-s31-fixtures7.spec.js gate';

const FIXTURE_URL = '/firmware/esp32s31-camcap2-fixture.bin';
const FIXTURE_SHA256 = 'e3fca7969859ee64e303b8b958c87734e2c1d327cbbedd2c460541601a1bc0f1';
const FIXTURE_BYTES = 301088;

const ONLY = process.env.MOSAICO_ONLY || '';
const onlyOk = (g) => !ONLY || ONLY === g;

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

async function setupPage(page, workerLines) {
  page.on('pageerror', (e) => console.log('MOSAICO_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('MOSAICO_WORKER:', t.slice(0, 600));
    }
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runFixture(page, circuit, needle, runOpts = {}) {
  // Dev-server HMR can reload the page mid-run (execution context
  // destroyed at the run() evaluate) — the esp32sim-chips.spec.js
  // runCircuit retry pattern: navigate back, re-setup, re-run once.
  // Asserts are unchanged; the retry is a full fresh circuit run.
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: a.needle, telemetryMode: 'detail', ...a.opts,
      }), { needle, opts: runOpts });
      const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      return { verdict, serial: snapSerial + String(verdict.serial || '') };
    } catch (e) {
      const msg = String(e?.message || e);
      if (/Execution context was destroyed|navigation|Target closed/i.test(msg) && attempt < 1) {
        console.log('MOSAICO_RETRY after HMR', attempt, msg.slice(0, 160));
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
        await page.waitForTimeout(3000);
        lastError = e;
        continue;
      }
      throw e;
    }
  }
  throw lastError;
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

// Runner boot-log preset fields (loadFirmware boardArg/flashMb/psramMb
// after preset selection). parsedBootPreset returns null when no boot
// line was captured — the asserts then fail with the captured lines
// logged, pinpointing runner wiring vs registry routing.
function parsedBootPreset(workerLines) {
  const line = workerLines.find((l) => l.includes('[Esp32ScRunner] boot rc='));
  if (!line) return null;
  const m = /presetBoard=(\S+) presetFlashMb=(\d+) presetPsramMb=(\d+)/.exec(line);
  if (!m) return { raw: line };
  return { boardArg: m[1], flashMb: Number(m[2]), psramMb: Number(m[3]), raw: line };
}

// In-page direct-wasm probe (chips/c61-core shape): served sha ==
// PINNED (live-parsed), esp32sim_new_bridge('mosaico', 16, 16)
// constructs @320 MHz, served fixture digest matches.
async function probeBridge(page) {
  const probe = await page.evaluate(async (expectedSha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const emu = Number(withText('mosaico', (p, n) => w.esp32sim_new_bridge(p, n, 16, 16))) || 0;
    const cpuHz = emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0;
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    const fixtureBytes = new Uint8Array(
      await (await fetch('/firmware/esp32s31-camcap2-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
  }, PINNED_WASM_SHA256);
  console.log('MOSAICO_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk).toBe(true);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(320000000);
  expect(probe.fixtureDigest).toBe(FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(FIXTURE_BYTES);
  return probe;
}

test.describe('ESP-Mosaico board registration (openhw-esp32mosaico -> esp32s31 chip, preset by type)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('probe: family resolution (mosaico row, s31/legacy controls) + served sha == PINNED + mosaico bridge @320MHz', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'MOSAICO_ONLY filter');
    console.log('MOSAICO_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, camcap2PinBlocked: CAMCAP2_PIN_BLOCKED,
    }));
    const r = await page.evaluate(async () => {
      const br = await import('/src/worker/boards-registry.ts');
      const fam = (t) => {
        const f = br.matchBoardFamily(t);
        return {
          family: f.family, engine: f.engine, runner: f.runner,
          railVoltage: f.railVoltage, firmware: f.firmware,
        };
      };
      return {
        mosaico: fam('openhw-esp32mosaico'),
        bareS31: fam('openhw-esp32s31'),
        legacy: fam('openhw-esp32'),
      };
    });
    console.log('MOSAICO_FAMILY', JSON.stringify(r));
    // New board: own family, esp32sim engine on the esp32sc runner.
    // (Chip esp32s31 is proven by the bridge/construct cells below —
    // family != chip for same-silicon presets, cf. esp32_cam.)
    expect(r.mosaico).toEqual({
      family: 'esp32mosaico', engine: 'esp32sim',
      runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3,
      firmware: ['fixed-bin'],
    });
    // Controls unchanged: bare S31 row still wins its own type (not
    // swallowed by the mosaico row), legacy shell still generic esp32
    // (the 'mosaico' exclude entry did not break it).
    expect(r.bareS31.family).toBe('esp32s31');
    expect(r.bareS31.engine).toBe('esp32sim');
    expect(r.legacy.family).toBe('esp32');
    expect(r.legacy.engine).toBe('esp32sim');
    await probeBridge(page);
  });

  test('construct: board alone (firmware attr only, no s31Board) boots hello with presetBoard=mosaico 16/16 in runner boot log', async ({ page }) => {
    test.skip(!onlyOk('construct'), 'MOSAICO_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32mosaico', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-hello-flash.bin' },
      }],
      wires: [],
      code: '// fixed S31 hello firmware (FIXEDBIN)',
    }, 'Hello world!');
    dumpSerial('mosaico-construct-serial.txt', serial);
    const preset = parsedBootPreset(workerLines);
    console.log('MOSAICO_CONSTRUCT_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, preset,
      bootLines: workerLines.filter((l) => l.includes('boot rc=')).slice(0, 3),
      tail: serial.slice(-600),
    }));
    console.log('MOSAICO_CONSTRUCT_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-ROM:esp32s31-20251218');
    expect(serial).toContain('Hello world!');
    // Preset-by-type proof at the runner level: chip esp32s31 with the
    // mosaico engine board at 16 MiB flash / 16 MiB PSRAM, with NO
    // s31Board attr on the circuit (firmware attr only).
    expect(preset, `runner boot line with preset fields missing; lines: ${JSON.stringify(workerLines.filter((l) => l.includes('Esp32ScRunner')).slice(-5))}`).not.toBeNull();
    expect(preset.boardArg).toBe('mosaico');
    expect(preset.flashMb).toBe(16);
    expect(preset.psramMb).toBe(16);
    await stopPage(page);
  });

  test('camcap2: FIXEDBIN fixture on openhw-esp32mosaico (firmware attr ONLY, no s31Board) -> PSRAM pool + CAM_FRAME cksum=588180c5', async ({ page }) => {
    test.skip(!onlyOk('camcap2'), 'MOSAICO_ONLY filter');
    test.skip(CAMCAP2_PIN_BLOCKED, CAMCAP2_BLOCKED_REASON);
    await probeBridge(page);
    // THE test of this lane: type openhw-esp32mosaico + attrs
    // {firmware} ONLY. No s31Board:'mosaico' — board registration
    // (registry row -> runner preset-by-type branch) must apply the
    // preset. Without it the guest panics in its PSRAM probe before
    // app_main (fixtures7 native negative control).
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32mosaico', x: 100, y: 100,
        attrs: { firmware: FIXTURE_URL },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'CAMCAP2_DONE');
    dumpSerial('mosaico-camcap2-serial.txt', serial);
    const preset = parsedBootPreset(workerLines);
    console.log('MOSAICO_CAMCAP2_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, preset,
      tail: serial.slice(-1200),
    }));
    const rssKb = chromiumVmRssKb();
    console.log('MOSAICO_CAMCAP2_RSS_KB', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Runner-level preset proof (fixtures7 asserts below are the
    // guest-level proof; this line pinpoints FE wiring directly).
    expect(preset, `runner boot line with preset fields missing; lines: ${JSON.stringify(workerLines.filter((l) => l.includes('Esp32ScRunner')).slice(-5))}`).not.toBeNull();
    expect(preset.boardArg).toBe('mosaico');
    expect(preset.flashMb).toBe(16);
    expect(preset.psramMb).toBe(16);
    // Guest asserts verbatim from esp32sim-s31-fixtures7.spec.js
    // camcap2 (native boot; mosaico preset PSRAM size/RW are the
    // asserts). Capture-window adaptation identical to fixtures7:
    // assert the 16384K pool line in the tail window.
    expect(serial).toContain('Adding pool of 16384K of PSRAM memory to heap allocator');
    expect(serial).toContain('CAM_DVP_INIT err=0x0');
    expect(serial).toMatch(/CAM_NEW err=0x0 handle=0x[0-9a-f]+/);
    expect(serial).toMatch(/CAM_BUF_PSRAM ptr=0x[0-9a-f]+ ext_ram=1 ok=1/);
    expect(serial).toContain('CAM_BUF ok');
    expect(serial).toContain('CAM_CBS err=0x0');
    expect(serial).toContain('CAM_ENABLE err=0x0');
    expect(serial).toContain('CAM_START err=0x0 new_trans=1');
    // Frame completes via on_trans_finished semaphore + engine
    // synthetic DVP source (97fe875a, repin-25+). cksum asserted
    // EXACT (fixtures7 native verbatim) — a mismatch is captured
    // verbatim here and reported, never loosened.
    const frameLines = serial.split('\n').filter((l) => l.includes('CAM_FRAME') || l.includes('CAM_RECV'));
    console.log('MOSAICO_CAMCAP2_FRAME_LINES', JSON.stringify(frameLines));
    const frameM = /CAM_FRAME count=(\d+) recv_size=153600 cksum=588180c5 new_trans=2/.exec(serial);
    expect(frameM).not.toBeNull();
    expect(Number(frameM[1])).toBeGreaterThanOrEqual(1);
    expect(serial).toContain('CAM_STOP err=0x0');
    expect(serial).toContain('CAMCAP_DONE');
    expect(serial).toContain('CAMCAP2_DONE');
    expect(rssKb).toBeLessThanOrEqual(2097152);
    await stopPage(page);
  });
});
