import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Browser speed re-measure at repin-30 (pin 696796cd, engine md
// 2d571062+ + Sized has_inline_mem fix; repin-29 was 3dd85acb /
// e963d90) — separate spec file by lane choice (2026-12-16).
// Method copied from the throttle-profile lane's browser phase
// (engine docs/evidence/perf-throttle-2026-12-16/README.md,
// "Browser FE results", pre-repin-29 baselines on pin bb8199dd
// post cap-fix 45d055ee): achieved emu-rate = ΔsimMs/ΔwallMs from
// the runner's __simPaceByBoard telemetry (simMs = cycles/cpuHz,
// workerStateIngest.js) over steady >=10s windows after a
// JIT-settle wait (simMs >= 12000). Dialog speed set through the
// real UI (F1 -> Simulation Speed -> preset; parity-clock spec
// pattern). x2 reps per speed, median (= mean of 2) reported.
// RSS = chromiumdev_profile VmRSS sum (parity-clock helper;
// unreliable under parallel lanes, ±50% caveat).
//
// Workloads (same basis as baseline where fixtures exist):
//   esp32s31  FIXEDBIN /firmware/esp32s31-hello-flash.bin
//   esp32p4   FIXEDBIN /firmware/esp32p4-hello-flash.bin
//   esp32     backend-compiled delay-loop sketch (no classic-hello
//             FIXEDBIN exists in-tree; baseline basis was likewise
//             a compiled sketch — labelled here, not hidden).
//
// Pre-repin-29 baselines (bb8199dd, load1 6.2-15.9):
//   S31 0.534@1x / 0.439@2x, P4 0.406@1x / 0.388@2x,
//   classic 0.942-1.000@1x / 1.329-1.387@2x.
// Repin-29 news vs bb8199dd: S31 JIT gate fix (65bbeebe), EX133
// deferral + tick fixes (native-side, in wasm), chunk512. Budget
// scaling (45d055ee) was already in the baseline pin.
// Repin-30 results (696796cd, load1 1.85-3.15, 2026-12-16):
//   S31 0.9999@1x / 1.264@2x PASS; P4 0.9952@1x / 1.247@2x PASS
//   (served wasm sha verified == PINNED_WASM_SHA256). Engine now
//   carries region-entry realtime batching + S31 inline-mem JIT.
// Criterion reported per cell: achieved@2x >= 1.0 (lane bar) —
// logged as BROWSERSPEED_VERDICT; test asserts only finiteness/
// sanity so a loaded box does not flake the measurement itself
// (esp32-speed.spec.js convention). loadavg logged per run;
// rates under load1 > 12 are marked load-bound in the report.
//
// Env: BROWSERSPEED_ONLY=s31|p4|esp32 (comma list; unset = all).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const ONLY = (process.env.BROWSERSPEED_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (key) => !ONLY.length || ONLY.includes(key);

const CLASSIC_CODE = [
  '#include <Arduino.h>',
  'void setup(){ Serial.begin(115200); Serial.println("SPDREADY"); }',
  'void loop(){ Serial.print("TICK"); Serial.println((unsigned long)millis()); delay(1000); }',
].join('\n') + '\n';

const CELLS = [
  { key: 's31', type: 'openhw-esp32s31', firmware: '/firmware/esp32s31-hello-flash.bin', code: '// fixed S31 hello firmware (FIXEDBIN)', needle: 'Hello world!' },
  { key: 'p4', type: 'openhw-esp32p4', firmware: '/firmware/esp32p4-hello-flash.bin', code: '// fixed P4 hello firmware (FIXEDBIN)', needle: 'Hello world!' },
  { key: 'esp32', type: 'openhw-esp32', firmware: null, code: CLASSIC_CODE, needle: 'SPDREADY' },
].filter((c) => onlyOk(c.key));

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

function loadavg() {
  try { return readFileSync('/proc/loadavg', 'utf8').trim().split(/\s+/).slice(0, 3).join(' '); }
  catch { return 'n/a'; }
}

async function paceSample(page) {
  return page.evaluate(() => {
    const store = window.__simPaceByBoard || {};
    const entries = Object.entries(store)
      .map(([id, e]) => ({ id, ...e }))
      .filter((e) => Number.isFinite(Number(e.simMs)) && Number.isFinite(Number(e.wallMs)))
      .sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
    return entries[0] || null;
  });
}

async function measureWindow(page, secs) {
  const a = await paceSample(page);
  if (!a) return null;
  await page.waitForTimeout(secs * 1000);
  const b = await paceSample(page);
  if (!b) return null;
  const dWall = Number(b.wallMs) - Number(a.wallMs);
  const dSim = Number(b.simMs) - Number(a.simMs);
  if (!(dWall > 0) || !(dSim >= 0)) return null;
  return dSim / dWall;
}

async function setDialogSpeed(page, label) {
  await page.keyboard.press('F1');
  await page.waitForTimeout(800);
  await page.getByText(/Simulation Speed/).first().click({ timeout: 5000 });
  await page.waitForTimeout(800);
  await page.getByText(label, { exact: true }).click({ timeout: 5000 });
  await page.waitForTimeout(500);
  // Backdrop click closes the dialog; Escape would STOP the sim
  // (useSimulatorShortcuts Escape chain -> handleStop).
  await page.locator('.sim-dialog-backdrop').click({ position: { x: 6, y: 6 }, timeout: 5000 });
}

async function waitSettled(page, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await paceSample(page);
    if (s && Number(s.simMs) >= 12000) return s;
    await page.waitForTimeout(700);
  }
  throw new Error('pace settle timeout: simMs < 12000 after boot');
}

const median2 = (a, b) => (a + b) / 2;

test.describe('esp32sim browser speed re-measure @1x/@2x (repin-30, __simPaceByBoard Δsim/Δwall)', () => {
  test.setTimeout(720000);

  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (e) => console.log('BROWSERSPEED_PAGEERROR:', String(e.message || e).slice(0, 300)));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(2000);
  });

  for (const cell of CELLS) {
    test(`achieved emu-rate ${cell.key} @1x/@2x (x2 reps, >=10s windows)`, async ({ page }) => {
      console.log(`BROWSERSPEED_CELL ${cell.key} pinned=${PINNED_WASM_SHA256.slice(0, 8)} loadavg=${loadavg()}`);
      // Served-bridge/fixture sha sanity (baseline lane verified
      // served == disk; keep it — a stale preview must not measure).
      const served = await page.evaluate(async (fw) => {
        const dig = async (url) => {
          const res = await fetch(url);
          if (!res.ok) return `http${res.status}`;
          const bytes = new Uint8Array(await res.arrayBuffer());
          const d = await crypto.subtle.digest('SHA-256', bytes);
          return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
        };
        return { wasm: await dig('/wasm/esp32sim-bridge.wasm'), fw: fw ? await dig(fw) : null };
      }, cell.firmware);
      console.log('BROWSERSPEED_SERVED', cell.key, JSON.stringify(served));
      expect(served.wasm).toBe(PINNED_WASM_SHA256);

      const attrs = { macAddress: '24:6F:28:15:00:04' };
      if (cell.firmware) attrs.firmware = cell.firmware;
      const setup = await page.evaluate(({ type, attrs, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs, x: 100, y: 100 }],
        wires: [],
        code,
      }), { type: cell.type, attrs, code: cell.code });
      expect(setup.ok).toBe(true);
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 360000, serialNeedle: null, telemetryMode: 'detail',
      }));
      runP.catch(() => {});

      await waitSettled(page);
      const loadAtStart = loadavg();
      const r1a = await measureWindow(page, 10);
      const r1b = await measureWindow(page, 10);
      const load1x = loadavg();

      await setDialogSpeed(page, '2x');
      await page.waitForTimeout(1500);
      const r2a = await measureWindow(page, 10);
      const r2b = await measureWindow(page, 10);
      const load2x = loadavg();

      const rssKb = chromiumVmRssKb();
      const m1 = (r1a != null && r1b != null) ? median2(r1a, r1b) : null;
      const m2 = (r2a != null && r2b != null) ? median2(r2a, r2b) : null;
      console.log(`BROWSERSPEED_RESULT ${cell.key} @1x reps=${JSON.stringify([r1a, r1b])} median=${m1} loadavg=${load1x}`);
      console.log(`BROWSERSPEED_RESULT ${cell.key} @2x reps=${JSON.stringify([r2a, r2b])} median=${m2} loadavg=${load2x}`);
      console.log(`BROWSERSPEED_VERDICT ${cell.key} achieved@2x=${m2} bar>=1.0: ${m2 != null && m2 >= 1.0 ? 'PASS' : 'FAIL'} loadAtStart=${loadAtStart} rssKb=${rssKb}`);

      expect(m1, `${cell.key} @1x median finite`).toBeGreaterThan(0.05);
      expect(m2, `${cell.key} @2x median finite`).toBeGreaterThan(0.05);
      expect(Number.isFinite(m1)).toBe(true);
      expect(Number.isFinite(m2)).toBe(true);

      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }
});
