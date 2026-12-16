import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 ADC continuous (DIGI/DMA) FIXEDBIN fixture cell (FE lane).
// Fixture: public/firmware/esp32c61-adccont-fixture.bin
// sha256 f170d19560144a0ebfd3bb2eb433dd5140532e68ff5355be76db4c8dbbd7621c
// (276256 B merged image, bootloader@0x0/ptable@0x8000/app@0x10000;
// FE f121f4e1, see esp32c61-adccont-NOTICE.txt). Engine evidence:
// docs/evidence/c61-adccont-fixture/README.md (esp32sim tree) — its
// "FE cell recipe" section is followed exactly; guest:
// tools/c61-adccont/main/main.c (ADC1_CH0/GPIO1, DB_12, 1-pattern
// 20 kHz TYPE1-request, 256-byte conv frames). Native proof seeded
// --adc-raw 1=1234: C61_ADC_DIGI_STATS samples=64 valid=64 min=1234
// max=1234 sum=78976 eof=1 + C61_ADC_DONE, 0 exceptions; unseeded
// floating pad: raw=0 / STATS sum=0 (same framing).
//
// PIN: PINNED_WASM_SHA256 parsed live from esp32sim-chips.spec.js
// (c61-core convention; ccdb5f69344f… repin-27 at authoring). Never
// hardcoded here — a repin bump clears/updates with no edit.
//
// STIMULUS MECHANISM (mirrors the proven S31 fixtures#4 ADC cell,
// esp32sim-s31-fixtures4.spec.js): wired openhw-potentiometer
// SIG->GPIO1, 3V3->pot:1, GND->pot:2; the runner's driveEsp32Adc
// (esp32sc-runner.ts) solves the pin-net voltage per tick and pumps
// esp32sim_bridge_adc_set(emu, 1, round(volts/3.3*4095)) — GPIO1 is
// admitted by adcGpio (C61 adcPins [1,3,4,5] in CHIP_CONFIG, engine
// adc_set_raw accept set {1,3,4,5}). GPIO1 is non-strap on C61, so
// the pot cannot disturb the reset strap word. A bridge probe runs
// first in every cell (served sha == live PINNED, esp32c61 constructs
// @160MHz, adc_set(1,1234) rc=0 / over-range rc=1, served fixture
// sha == f170d195…) so a seam failure pinpoints before the guest.
//
// TIERS (C61ADC_ONLY=probe|cont|pot), per the README recipe — no
// invented tiers, no loosened token asserts:
//  - probe: bridge seam only (no guest boot), as above.
//  - cont (deterministic tier): pot value 69.866 -> SIG
//    3.3*(1-0.69866) ~= 0.9944 V -> runner raw round(0.9944/3.3*4095)
//    = 1234, the exact count the native boot seeded. Asserts the
//    native lines verbatim: ONESHOT raw=1234 x3, CONT_READ i=0
//    err=0x0 bytes=256, DIGI_PARSE n=64, DIGI_SAMPLE j=0/j=3 raw=1234,
//    DIGI_STATS samples=64 valid=64 min=1234 max=1234 sum=78976 eof=1,
//    CONT_STOP/DEINIT err=0x0, C61_ADC_DONE, no err=0x107 anywhere.
//  - pot (pot invariant tier, README "optional" bullet): pot value
//    50 (mid-rail wiper, a DIFFERENT stimulus from the cont tier).
//    Asserts only the recipe invariants parsed from the actual
//    lines: bytes=256, n=64, valid=64, eof=1, unit=0 chan=0,
//    min==max==first DIGI raw, sum==64*raw, raw inside the proven
//    mid-rail band 800..3200. raw=1234 is NOT asserted from this
//    uncalibrated-for-1234 pot (README: "Do not assert raw=1234 from
//    an uncalibrated pot").
//
// LIVE RUN (2026-12-16, FE md f121f4e1, pin ccdb5f69… repin-27 live-
// parsed, fresh dist build, own preview :5556 strictPort with served
// wasm/fixture shas verified == ccdb5f69…/f170d195…, serial
// --workers=1 per filter, LIBGL_ALWAYS_SOFTWARE=1; gates: build
// MemAvailable poll 4859/7807 MiB PSI full 0.00 load1 15.81/11.11,
// pre-run readings 7273/6712 MiB PSI 0.05/0.01 load1 15.41/14.74 —
// load above the <=12 guidance under parallel-lane load, launched
// on the >=4096MiB x2 + PSI pass per the corrected memory rule):
//   probe PASS (13.7s; adc_set(1,1234)=0, 4096->1, fixture 276256 B).
//   cont PASS (2.4m; pot 69.866 -> ONESHOT raw=1234 x3, CONT_READ
//     bytes=256, DIGI_PARSE n=64, SAMPLE j=0/j=3 raw=1234,
//     DIGI_STATS samples=64 valid=64 min=1234 max=1234 sum=78976
//     eof=1, STOP/DEINIT err=0x0, C61_ADC_DONE, no err=0x107).
//   pot PASS (2.4m; pot 50 -> raw=2048 mid-rail, DIGI_STATS
//     samples=64 valid=64 min=2048 max=2048 sum=131072 eof=1 —
//     invariants hold at a second stimulus, sum=64*2048).
//
// Env: C61ADC_ONLY=probe|cont|pot

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const FIXTURE_URL = '/firmware/esp32c61-adccont-fixture.bin';
const FIXTURE_SHA256 = 'f170d19560144a0ebfd3bb2eb433dd5140532e68ff5355be76db4c8dbbd7621c';
const FIXTURE_BYTES = 276256;

const ONLY = process.env.C61ADC_ONLY || '';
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

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61ADC_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      console.log('C61ADC_CONSOLE:', t.slice(0, 600));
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

async function runFixture(page, circuit, needle, { selectTelemetry } = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
    forMs: 120000, serialNeedle: needle, telemetryMode: 'detail',
    ...(selectTelemetry ? { selectTelemetry } : {}),
  });
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

// In-page bridge probe of the served pinned wasm (S31 ADC cell shape +
// c61-core live-pin parse): served sha == PINNED (live from chips
// spec), esp32sim_new_bridge('esp32c61') constructs @160MHz,
// esp32sim_bridge_adc_set(emu,1,1234) rc=0, over-range 4096 rc=1, and
// the served fixture digest matches FE f121f4e1.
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
    const buf = new TextEncoder().encode('esp32c61');
    const p = w.esp32sim_alloc(buf.length);
    let emu = 0;
    try {
      mem().set(buf, p);
      emu = Number(w.esp32sim_new_bridge(p, buf.length, 4, 0)) || 0;
    } finally { w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(
      await (await fetch('/firmware/esp32c61-adccont-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      hasAdcSet: typeof w.esp32sim_bridge_adc_set === 'function',
      bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      set1raw1234: null, set1raw4096: null,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && out.hasAdcSet) {
      out.set1raw1234 = Number(w.esp32sim_bridge_adc_set(emu, 1, 1234));
      out.set1raw4096 = Number(w.esp32sim_bridge_adc_set(emu, 1, 4096));
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('C61ADC_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk).toBe(true);
  expect(probe.hasAdcSet).toBe(true);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(160000000);
  expect(probe.set1raw1234).toBe(0);
  expect(probe.set1raw4096).toBe(1);
  expect(probe.fixtureDigest).toBe(FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(FIXTURE_BYTES);
  return probe;
}

// Pot circuit (README recipe / S31 cell shape): SIG->GPIO1 (ADC1_CH0,
// non-strap), 3V3->pot:1, GND.1->pot:2. GND.1 is the proven C61 board
// ground pin name (esp32sim-c61-core.spec.js i2c/spi cells).
function potCircuit(potValue) {
  return {
    components: [
      {
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: { firmware: FIXTURE_URL },
      },
      { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: potValue }, x: 430, y: 120 },
    ],
    wires: [
      { from: 'board1:GPIO1', to: 'pot1:SIG' },
      { from: 'board1:3V3', to: 'pot1:1' },
      { from: 'board1:GND.1', to: 'pot1:2' },
    ],
    code: '// fixed IDF firmware (FIXEDBIN esp32c61 ADC continuous fixture) + pot on GPIO1',
  };
}

test.describe('esp32sim C61 ADC continuous (DIGI/DMA) FIXEDBIN fixture', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: served sha == PINNED (live), esp32c61 bridge @160MHz, adc_set(1,1234) rc=0, fixture sha f170d195', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'C61ADC_ONLY filter');
    console.log('C61ADC_PIN', JSON.stringify({ pinned: PINNED_WASM_SHA256 }));
    await probeBridge(page);
  });

  test('cont deterministic: pot 69.866 -> raw=1234 exact DIGI STATS (valid=64 min=max=1234 sum=78976 eof=1)', async ({ page }) => {
    test.skip(!onlyOk('cont'), 'C61ADC_ONLY filter');
    await probeBridge(page);
    const { verdict, serial } = await runFixture(
      page, potCircuit(69.866), 'C61_ADC_DONE', { selectTelemetry: ['pot1'] });
    dumpSerial('c61adccont-cont-serial.txt', serial);
    const adcLines = serial.split('\n').filter((l) => l.includes('C61_ADC'));
    console.log('C61ADC_CONT_LINES', JSON.stringify(adcLines));
    console.log('C61ADC_CONT_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1500),
    }));
    console.log('C61ADC_CONT_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native seeded boot verbatim (--adc-raw 1=1234; README recipe):
    expect(serial).toContain('C61_ADC_BOOT');
    expect(serial).toContain('C61_ADC_ONESHOT_UNIT err=0x0');
    expect(serial).toContain('C61_ADC_ONESHOT_CHAN err=0x0');
    for (let i = 0; i < 3; i++) {
      expect(serial).toContain(`C61_ADC_ONESHOT i=${i} err=0x0 raw=1234`);
    }
    expect(serial).toContain('C61_ADC_ONESHOT_DEL err=0x0');
    expect(serial).toContain('C61_ADC_CONT_NEW err=0x0');
    expect(serial).toContain('C61_ADC_CONT_CFG err=0x0');
    expect(serial).toContain('C61_ADC_CONT_START err=0x0');
    expect(serial).toContain('C61_ADC_CONT_READ i=0 err=0x0 bytes=256');
    expect(serial).toContain('C61_ADC_DIGI_PARSE err=0x0 n=64');
    expect(serial).toContain('C61_ADC_DIGI_SAMPLE j=0 unit=0 chan=0 raw=1234 valid=1');
    expect(serial).toContain('C61_ADC_DIGI_SAMPLE j=3 unit=0 chan=0 raw=1234 valid=1');
    expect(serial).toContain('C61_ADC_DIGI_STATS samples=64 valid=64 min=1234 max=1234 sum=78976 eof=1');
    expect(serial).toContain('C61_ADC_CONT_STOP err=0x0');
    expect(serial).toContain('C61_ADC_CONT_DEINIT err=0x0');
    expect(serial).not.toContain('err=0x107');
    expect(serial).toContain('C61_ADC_DONE');
    await stopPage(page);
  });

  test('pot invariant: pot 50 mid-rail -> DIGI invariants (bytes=256 n=64 valid=64 eof=1 min==max==raw sum=64*raw, band 800..3200)', async ({ page }) => {
    test.skip(!onlyOk('pot'), 'C61ADC_ONLY filter');
    await probeBridge(page);
    const { verdict, serial } = await runFixture(
      page, potCircuit(50), 'C61_ADC_DONE', { selectTelemetry: ['pot1'] });
    dumpSerial('c61adccont-pot-serial.txt', serial);
    const adcLines = serial.split('\n').filter((l) => l.includes('C61_ADC'));
    console.log('C61ADC_POT_LINES', JSON.stringify(adcLines));
    console.log('C61ADC_POT_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1500),
    }));
    console.log('C61ADC_POT_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // README invariant tier (parsed from the actual lines; raw=1234
    // is NOT asserted from this pot — see header):
    expect(serial).toContain('C61_ADC_CONT_READ i=0 err=0x0 bytes=256');
    expect(serial).toContain('C61_ADC_DIGI_PARSE err=0x0 n=64');
    const sample0 = /C61_ADC_DIGI_SAMPLE j=0 unit=(\d+) chan=(\d+) raw=(\d+) valid=(\d+)/.exec(serial);
    expect(sample0, `DIGI_SAMPLE j=0 line missing; tail: ${serial.slice(-500)}`).toBeTruthy();
    const stats = /C61_ADC_DIGI_STATS samples=(\d+) valid=(\d+) min=(\d+) max=(\d+) sum=(\d+) eof=(\d+)/.exec(serial);
    expect(stats, `DIGI_STATS line missing; tail: ${serial.slice(-500)}`).toBeTruthy();
    const raw0 = Number(sample0[3]);
    expect(Number(sample0[1])).toBe(0); // unit=0
    expect(Number(sample0[2])).toBe(0); // chan=0
    expect(sample0[4]).toBe('1'); // valid=1
    expect(Number(stats[1])).toBe(64); // samples
    expect(Number(stats[2])).toBe(64); // valid
    expect(Number(stats[3])).toBe(raw0); // min == first raw
    expect(Number(stats[4])).toBe(raw0); // max == first raw
    expect(Number(stats[5])).toBe(64 * raw0); // sum == 64*raw
    expect(Number(stats[6])).toBe(1); // eof=1 (first-frame proof by design)
    expect(raw0).toBeGreaterThanOrEqual(800);
    expect(raw0).toBeLessThanOrEqual(3200);
    console.log('C61ADC_POT_RAW', JSON.stringify({ raw0, sum: Number(stats[5]) }));
    expect(serial).toContain('C61_ADC_CONT_STOP err=0x0');
    expect(serial).toContain('C61_ADC_CONT_DEINIT err=0x0');
    expect(serial).not.toContain('err=0x107');
    expect(serial).toContain('C61_ADC_DONE');
    await stopPage(page);
  });
});
