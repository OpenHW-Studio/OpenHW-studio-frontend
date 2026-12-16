import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S31 FIXEDBIN stimulus fixtures #4 (engine
// docs/evidence/s31-fixtures4/README.md; IDF v6.1 guests, merged images
// bootloader@0x2000/ptable@0x8000/app@0x10000, flash 2 MiB). Copied here
// as FE-side assets with shas (see
// public/firmware/esp32s31-fixtures4-NOTICE.txt, FE commit 06937a05):
//   esp32s31-temp-fixture.bin 9bdc8b39ba905b8e0da72662774b88733dd07fe8e6f379e9f838d78c0672e891
//   esp32s31-adc-fixture.bin  d8d9d49c73b04f90669e63a562f75ce0785afbcdc5913b07489825678bebdc60
//
// Pin: 2096f8703b101e688aa669892abadff579c415b8c689d273cead740e3a7dd221
// (repin-19, engine 1b3540d8 incl 8b9622be S31 ADC drain fix; const
// below bumped by the repin commit — the earlier e31297db/repin-17
// comment was stale and is corrected here). Cells are FIXEDBIN loads,
// pin-agnostic across repins (a repin landing mid-lane does not change
// the guest images), except the ADC continuous asserts below, which
// require the repin-19+ drain.
//
// Recipes per the evidence README "FE-cell recipes" section. Asserts are
// the guests' own marker lines, verbatim vs the native boots — no
// loosening. Per-cell notes:
//  - Temp: seeded REAL via the FE host-temp seam. Board attr tempC=37.5
//    is pumped by the runner's driveEsp32Temp (esp32sc-runner.ts: board
//    attr -> millidegrees -> esp32sim_bridge_temp_set), which is generic
//    across chips (gated only on bridgeLive; the S31 bridge construct
//    succeeds on this pin, so no runner change was needed for the s31
//    family) and applied at construct before the ROM/firmware load.
//    Expected seeded lines (native harness boot, SocBus::temp_set(37500)):
//    raw=132 ready=1, milli=37375, INT_RAW=0x00000001. The unseeded
//    baseline (raw=0 ready=0 milli=-20520) is asserted ABSENT so a
//    silently-unpumped run fails loudly instead of passing on stubs.
//    IDF driver path returns err=0x102 (temperature_sensor_install:
//    "Out of testing range") seeded AND unseeded — asserted verbatim
//    as the documented state; the bare-register decode above is
//    authoritative, do NOT loosen to a driver-OK assert until the
//    engine range-selection lands (then update with native evidence).
//  - ADC: oneshot ONLY. Stimulus mirrors esp32sim-adc-cont.spec.js: a
//    wired openhw-potentiometer (SIG->GPIO42 = ADC1_CH0, 3V3->pot:1,
//    GND->pot:2); runner driveEsp32Adc pumps
//    esp32sim_bridge_adc_set(emu, 42, raw) per tick (S31 adcPins 42..57
//    in CHIP_CONFIG, so adcGpio admits GPIO42). Pot value 69.866 puts
//    SIG at 3.3*(1-0.69866) ~= 0.9944 V, i.e. runner raw
//    round(0.9944/3.3*4095) = 1234 — the exact count the native boot
//    seeded with --adc-raw 42=1234. A pinned-wasm bridge probe runs
//    first (adc_set(42,1234) rc=0, over-range rc=1, served sha = pin)
//    so a seam failure pinpoints before the guest cell.
//    CONTINUOUS: drain landed in repin-19 (engine 8b9622be: SCAN
//    pacing + TYPE2 unit<<21 packing + WT mask; native proof
//    docs/evidence/s31-fixtures4: ADC_CONT_READ err=0x0 bytes=256,
//    ADC_DIGI_STATS samples=64 valid=64 min=max=1234 sum=78976).
//    Browser-verified 2026-12-15 on pin 2096f870 (preview :5552,
//    S31F4_ONLY=adc, 2.2m): the same lines verbatim in-browser, plus
//    ADC_DIGI_PARSE err=0x0 n=64 and ADC_DIGI_SAMPLE j=0..3 unit=0
//    chan=0 raw=1234 valid=1, ADC_CONT_STOP/DEINIT err=0x0, and zero
//    err=0x107 anywhere in the full serial dump. Pre-repin-19 pins
//    time out (err=0x107 bytes=0 x8, no DIGI lines) and fail these
//    asserts loudly — do not loosen back to DONE-only without fresh
//    native evidence; never loosen the oneshot raw=1234.
//
// Env: S31F4_ONLY=temp|adc

const ONLY = process.env.S31F4_ONLY || '';
const onlyOk = (g) => !ONLY || ONLY === g;

const PINNED_WASM_SHA256 = '696796cd69a0bf609516efe0b588d7f7c87971a469942856533c39132780434d';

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
  page.on('pageerror', (e) => console.log('S31F4_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('S31F4_WORKER:', t.slice(0, 600));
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
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: a.needle, telemetryMode: 'detail', ...a.opts,
  }), { needle, opts: runOpts });
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

test.describe('ESP32-S31 FIXEDBIN fixtures #4 (temp/adc)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('Temperature S31: tempC=37.5 seeded TSENS bare decode raw=132 milli=37375', async ({ page }) => {
    test.skip(!onlyOk('temp'), 'S31F4_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-temp-fixture.bin', tempC: '37.5' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'TEMP_DONE');
    dumpSerial('s31fix4-temp-serial.txt', serial);
    console.log('S31F4_TEMP_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    console.log('S31F4_TEMP_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Seeded native boot verbatim (evidence s31-fixtures4, temp_set(37500)):
    // raw = round(58.02/0.4386) = 132, milli = (4386*132-205200)/10 = 37375.
    expect(serial).toContain('TEMP_BOOT');
    expect(serial).toMatch(/TEMP_RAW raw=132 ready=1 ctrl=0x[0-9a-f]+ polls=\d+/);
    expect(serial).toContain('TEMP_C milli=37375');
    expect(serial).toContain('TEMP_INT_RAW=0x00000001');
    // Unseeded baseline must be ABSENT: proves the FE temp pump seeded
    // the engine TSENS (a missing pump would leave raw=0 ready=0).
    expect(serial).not.toContain('TEMP_RAW raw=0 ready=0');
    expect(serial).not.toContain('TEMP_C milli=-20520');
    // IDF driver install fails 0x102 (range selection) seeded and
    // unseeded alike — bare decode above is authoritative (see header).
    expect(serial).toContain('TEMP_IDF_INSTALL err=0x102');
    expect(serial).toContain('TEMP_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ADC S31: oneshot raw=1234 + continuous DIGI frames (err=0x0 bytes=256, STATS valid=64) via pot GPIO42 pump (repin-19)', async ({ page }) => {
    test.skip(!onlyOk('adc'), 'S31F4_ONLY filter');
    // Bridge feature-detect FIRST (pinned wasm): served sha = pin,
    // esp32sim_new_bridge('esp32s31') non-null, adc_set(42,1234) rc=0,
    // over-range rc=1. Exact seam runner driveEsp32Adc pumps.
    const probe = await page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const buf = new TextEncoder().encode('esp32s31');
      const p = w.esp32sim_alloc(buf.length);
      let emu = 0;
      try {
        mem().set(buf, p);
        emu = Number(w.esp32sim_new_bridge(p, buf.length, 2, 0)) || 0;
      } finally { w.esp32sim_free(p, buf.length); }
      const out = {
        digest,
        hasAdcSet: typeof w.esp32sim_bridge_adc_set === 'function',
        bridge: emu || null,
        cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
        set42raw1234: null, set42raw4096: null,
      };
      if (emu && out.hasAdcSet) {
        out.set42raw1234 = Number(w.esp32sim_bridge_adc_set(emu, 42, 1234));
        out.set42raw4096 = Number(w.esp32sim_bridge_adc_set(emu, 42, 4096));
        try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
      }
      return out;
    });
    console.log('S31F4_ADC_BRIDGE_PROBE', JSON.stringify(probe));
    expect(probe.digest).toBe(PINNED_WASM_SHA256);
    expect(probe.hasAdcSet).toBe(true);
    expect(probe.bridge).toBeTruthy();
    expect(probe.cpuHz).toBe(320000000);
    expect(probe.set42raw1234).toBe(0);
    expect(probe.set42raw4096).toBe(1);

    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          attrs: { firmware: '/firmware/esp32s31-adc-fixture.bin' },
        },
        // value 69.866 -> SIG ~= 0.9944 V -> runner raw 1234 (see header).
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 69.866 }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO42', to: 'pot1:SIG' },
        { from: 'board1:3V3', to: 'pot1:1' },
        { from: 'board1:GND', to: 'pot1:2' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'ADC_DONE', { selectTelemetry: ['pot1'] });
    dumpSerial('s31fix4-adc-serial.txt', serial);
    console.log('S31F4_ADC_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    console.log('S31F4_ADC_RSS_KB', chromiumVmRssKb());
    // Continuous lines, logged verbatim (repin-19 drain fix, see
    // header): expected ADC_CONT_READ err=0x0 bytes=256, DIGI_PARSE
    // n=64, DIGI_SAMPLE raw=1234, DIGI_STATS valid=64 min=max=1234.
    const contLines = serial.split('\n').filter((l) => l.includes('ADC_CONT') || l.includes('ADC_DIGI'));
    console.log('S31F4_ADC_CONT_LINES', JSON.stringify(contLines));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Oneshot (native boot verbatim, --adc-raw 42=1234): the pot pump
    // must land exactly raw=1234 on all three reads.
    expect(serial).toContain('ADC_BOOT');
    expect(serial).toContain('ADC_ONESHOT_UNIT err=0x0');
    expect(serial).toContain('ADC_ONESHOT_CHAN err=0x0');
    for (let i = 0; i < 3; i++) {
      expect(serial).toContain(`ADC_ONESHOT i=${i} err=0x0 raw=1234`);
    }
    expect(serial).toContain('ADC_ONESHOT_DEL err=0x0');
    // Continuous stage (repin-19 drain fix, engine 8b9622be): frames
    // arrive — native proof and the 2026-12-15 browser run agree
    // verbatim (see header). Pre-repin-19 pins print err=0x107
    // bytes=0 x8 and no DIGI lines, so these fail loudly there.
    expect(serial).toContain('ADC_CONT_READ i=0 err=0x0 bytes=256');
    expect(serial).toContain('ADC_DIGI_PARSE err=0x0 n=64');
    expect(serial).toContain('ADC_DIGI_SAMPLE j=0 unit=0 chan=0 raw=1234 valid=1');
    expect(serial).toContain('ADC_DIGI_SAMPLE j=3 unit=0 chan=0 raw=1234 valid=1');
    expect(serial).toContain('ADC_DIGI_STATS samples=64 valid=64 min=1234 max=1234 sum=78976');
    expect(serial).toContain('ADC_CONT_STOP err=0x0');
    expect(serial).toContain('ADC_CONT_DEINIT err=0x0');
    expect(serial).not.toContain('err=0x107');
    expect(serial).toContain('ADC_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
