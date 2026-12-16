import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-S31 PARLIO TX FIXEDBIN cell (fixtures#6 bin, engine
// docs/evidence/s31-fixtures6/README.md post-fix boot).
//
// Fixture: public/firmware/esp32s31-parlio-fixture.bin
// sha256 6e0a4167572065e41a11916621fe96a1cd564380dbeefd20dfcae205b92b3cf9
// (merged; app 668626cd…9b75) per esp32s31-fixtures6-NOTICE.txt,
// committed FE 412e9d55. TX-only guest mirroring the C6 cell in
// esp32sim-parlio.spec.js (8-bit bus GPIO4..11, clk GPIO12, valid
// GPIO13, 1 MHz, payload {0xA5,0x3C,0xFF,0x00} = 32 bits), with the
// S31 fixture's PARLIO6_* vocabulary on top. Board alone: TX proof
// is guest-internal (driver calls + completion callback); no
// analyser/display component is claimed.
//
// PIN GATE (auto-clears on the repin-23 mirror): PINNED_WASM_SHA256
// is parsed live from esp32sim-chips.spec.js (c61-boot shape) —
// never hardcoded here. While its prefix is in the denylist below
// (pre-PARLIO-staging pins), the TX cell skips BLOCKED-pin naming
// the engine fix 61a30737 (agent/s31-parlio-gdma: PARLIO TX
// AXI-GDMA staging, trigger 3). Pre-fix pins spin in
// parlio_tx_unit_transmit at PARLIO6_ENABLE (TX_READY never set,
// native WDT). The main lane's repin-23 mirror bumps the chips
// consts, which clears this gate with no edit to this spec.
// The probe cell is live-runnable on any pin (it only asserts
// served sha == PINNED, bridge construction, fixture sha, exports).
//
// Asserts are the guest's exact post-fix native lines (engine
// s31-parlio-boot-post.stdout.txt, 0 exceptions):
//   PARLIO_START / PARLIO6_BOOT
//   PARLIO_NEW:0 / PARLIO6_NEW err=0x0 / PARLIO6_CB_REG err=0x0
//   PARLIO_EN:0 / PARLIO6_ENABLE err=0x0
//   PARLIO_TX:0 / PARLIO6_TX err=0x0 bytes=4 bits=32 data=a53cff00
//   PARLIO6_TX_OK
//   PARLIO_WAIT:0 / PARLIO6_WAIT err=0x0 cb=1
//   PARLIO6_DISABLE err=0x0 / PARLIO6_DEL err=0x0
//   PARLIO_DONE / PARLIO6_DONE
//
// LIVE PASS 2026-12-15 (pin b63954adce84e5567828b5f97c0126ceae97545b2a37aa9b47d1889690963a12
// = repin-23, FE md a1bc40ff mirror of engine 61a30737; own preview
// :5589 strictPort, served wasm sha verified b63954ad over HTTP,
// fresh rm -rf dist build green in 1m23s with dist wasm sha
// verified + version.json reverted, software-GL env (mesa lvp ICD
// + 50_mesa verified), TMPDIR=<wt>/.tmp-vitest, serial
// S31PARLIO_ONLY=probe then =tx --workers=1; gates: build
// MemAvailable 7047/7284 MiB load1 9.15/8.74 PSI-full-avg10 0.00;
// browser launches MemAvailable 4726–5731 MiB across four readings
// (tx launch 5107 MiB) PSI-full-avg10 0.00, but load1 plateaued
// 25–27 under a parallel STM32 sweep — single-cell ≥3 GiB rule
// applied, probe passed clean in the same conditions):
//   Gate auto-cleared: probe log pinBlockedForTx=false,
//        digest b63954ad shaOk=true, bridge non-null
//        cpuHz=320000000, all 9 exports present, fixtureDigest
//        6e0a4167…b92b3cf9 (285648 bytes).
//   PASS probe (12.4s; tx skipped by S31PARLIO_ONLY filter).
//   PASS tx (2.3m wall under load; verdict ok=true pass=true
//        reasons=[], boot rc=0 chip=esp32s31, RSS 132252 kB):
//        PARLIO_START, PARLIO6_BOOT, PARLIO_NEW:0,
//        PARLIO6_NEW err=0x0, PARLIO6_CB_REG err=0x0, PARLIO_EN:0,
//        PARLIO6_ENABLE err=0x0, PARLIO_TX:0,
//        PARLIO6_TX err=0x0 bytes=4 bits=32 data=a53cff00,
//        PARLIO6_TX_OK, PARLIO_WAIT:0,
//        PARLIO6_WAIT err=0x0 cb=1, PARLIO6_DISABLE err=0x0,
//        PARLIO6_DEL err=0x0, PARLIO_DONE, PARLIO6_DONE
//        (serial captured snapshot+verdict, so each line logs
//        twice in S31PARLIO_LINES — one boot, concatenated twice).
//        No pre-fix stall at PARLIO6_ENABLE.
//
// Env: S31PARLIO_ONLY=probe|tx

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

// Pre-PARLIO-staging pins (prefix8): TX staging fix is engine
// 61a30737, lands in FE via the repin-23 mirror.
const BLOCKED_PIN_PREFIXES = [
  '3887ce52', '34d06c9c', 'e31297db', '2096f870',
  'b2bf0d9f', 'fa57dfae', '5bf4cf95',
];
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
const PIN_BLOCKED = BLOCKED_PIN_PREFIXES.includes(PIN_PREFIX8);
const BLOCKED_REASON = `BLOCKED-pin: PINNED ${PIN_PREFIX8 || '(unparsed)'} predates engine PARLIO AXI-GDMA fix 61a30737 — repin-23 mirror required (main lane bumps PINNED_WASM_SHA256 in esp32sim-chips.spec.js, which clears this gate)`;

const FIXTURE_SHA256_PREFIX = '6e0a4167';

const ONLY = process.env.S31PARLIO_ONLY || '';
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
  page.on('pageerror', (e) => console.log('S31PARLIO_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('S31PARLIO_WORKER:', t.slice(0, 600));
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

async function runFixture(page, circuit, needle) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((n) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: n, telemetryMode: 'detail',
  }), needle);
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

// In-page bridge probe of the served pinned wasm (fixtures6 shape):
// sha256 == PINNED (parsed live from esp32sim-chips.spec.js),
// esp32sim_new_bridge('esp32s31') constructs @320 MHz, core bridge
// exports present, and the served PARLIO fixture digest matches
// the NOTICE sha (6e0a4167… prefix).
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
    const exportNames = [
      'esp32sim_alloc', 'esp32sim_free', 'esp32sim_new_bridge',
      'esp32sim_cpu_hz', 'esp32sim_load', 'esp32sim_boot',
      'esp32sim_run', 'esp32sim_out_take', 'esp32sim_delete',
    ];
    const exportsPresent = {};
    for (const n of exportNames) exportsPresent[n] = typeof w[n] === 'function';
    const buf = new TextEncoder().encode('esp32s31');
    const p = typeof w.esp32sim_alloc === 'function' ? w.esp32sim_alloc(buf.length) : 0;
    let emu = 0;
    try {
      if (p && typeof w.esp32sim_new_bridge === 'function') {
        mem().set(buf, p);
        emu = Number(w.esp32sim_new_bridge(p, buf.length, 2, 0)) || 0;
      }
    } finally { if (p) w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(
      await (await fetch('/firmware/esp32s31-parlio-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz: emu && typeof w.esp32sim_cpu_hz === 'function' ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      exportsPresent,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('S31PARLIO_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk).toBe(true);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(320000000);
  for (const [name, present] of Object.entries(probe.exportsPresent)) {
    expect(present, `bridge export ${name} missing`).toBe(true);
  }
  expect(probe.fixtureDigest.startsWith(FIXTURE_SHA256_PREFIX),
    `PARLIO fixture sha ${probe.fixtureDigest} != NOTICE ${FIXTURE_SHA256_PREFIX}…`).toBe(true);
  return probe;
}

test.describe('ESP32-S31 PARLIO TX FIXEDBIN (fixtures#6 bin, pin-gated on repin-23/61a30737)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('probe: served sha == PINNED (live from chips spec), esp32s31 bridge @320MHz, fixture sha + exports', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'S31PARLIO_ONLY filter');
    console.log('S31PARLIO_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, pinBlockedForTx: PIN_BLOCKED,
    }));
    await probeBridge(page);
  });

  test('PARLIO S31 TX: 4B/32bit a53cff00 completes (PARLIO6_* sequence, board alone)', async ({ page }) => {
    test.skip(!onlyOk('tx'), 'S31PARLIO_ONLY filter');
    test.skip(PIN_BLOCKED, BLOCKED_REASON);
    await probeBridge(page);

    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-parlio-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'PARLIO6_DONE');
    dumpSerial('s31parlio-serial.txt', serial);
    const parlioLines = serial.split('\n').filter((l) => l.includes('PARLIO'));
    console.log('S31PARLIO_LINES', JSON.stringify(parlioLines));
    console.log('S31PARLIO_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    console.log('S31PARLIO_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Post-fix native boot verbatim (both vocabularies).
    expect(serial).toContain('PARLIO_START');
    expect(serial).toContain('PARLIO6_BOOT');
    expect(serial).toContain('PARLIO_NEW:0');
    expect(serial).toContain('PARLIO6_NEW err=0x0');
    expect(serial).toContain('PARLIO6_CB_REG err=0x0');
    expect(serial).toContain('PARLIO_EN:0');
    expect(serial).toContain('PARLIO6_ENABLE err=0x0');
    expect(serial).toContain('PARLIO_TX:0');
    expect(serial).toContain('PARLIO6_TX err=0x0 bytes=4 bits=32 data=a53cff00');
    expect(serial).toContain('PARLIO6_TX_OK');
    expect(serial).toContain('PARLIO_WAIT:0');
    expect(serial).toContain('PARLIO6_WAIT err=0x0 cb=1');
    expect(serial).toContain('PARLIO6_DISABLE err=0x0');
    expect(serial).toContain('PARLIO6_DEL err=0x0');
    expect(serial).toContain('PARLIO_DONE');
    expect(serial).toContain('PARLIO6_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
