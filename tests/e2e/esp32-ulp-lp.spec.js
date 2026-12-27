import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// Classic ULP FSM + S3/C6 RISC-V LP cells (sweep-system lane).
//
// Classic ULP FSM: live on pin b06d3b65 (repin-2). The RDY_FOR_WAKEUP
// engine fix (esp32sim md 7deff392) is in this pin; it was not in
// f09555bf (verified: 7deff392 not an ancestor of pin base 56536022),
// where the probe guest deadlocked after one slice (esp32sim
// docs/evidence/ulp-s31-probe/README.md §A: guest self-loads, runs
// once, awake WAKE dropped, SLP_TIMER_EN cleared forever). Guest is
// the stock IDF v5.5.4 ulp_adc merged flash image (FIXEDBIN, see
// public/firmware/esp32-ulp-adc-flash-NOTICE.txt for provenance/sha).
// Asserts follow the thread-boot pattern: run() needle over the full
// stream, exact lines from the snapshot tail (verdict.serial is a
// capped prefix window), full dump to .tmp-vitest/logs/.
//
// S3/C6 RISC-V LP (ulp_riscv / lp_core): still assess-only per probe
// §A3 — engine guest-self-load shape matches IDF, no build attempted
// in the probe lane, no guest binary in-tree. Arduino-ESP32 has no ULP
// API reachable from a sketch compile here, so no agent-authored
// sketch can substitute — that is why this stays a skip, not a stub.

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('ULP_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

test.describe('esp32 ULP/LP', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('classic ULP FSM wakes HP from deep sleep (IDF ulp_adc FIXEDBIN)', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
      components: [{
        id: 'board1', type: 'openhw-esp32sc', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32-ulp-adc-flash.bin' },
      }],
      wires: [],
      code: '// fixed IDF ulp_adc firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 240000, serialNeedle: 'Deep sleep wakeup', telemetryMode: 'detail',
    }));
    console.log('ULP_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(0, 400),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    dumpSerial('ulp-serial.txt', `${tail}\n${String(verdict.serial || '')}`);
    console.log('ULP_TAIL', tail.slice(-800));
    // snapshot tail is a trailing window: first-boot lines live in the
    // verdict.serial prefix — assert over the combined stream, and
    // require >=2 wake cycles in the tail itself (the guest re-enters
    // deep sleep after each ULP wake, so one wake is not enough).
    const all = `${String(verdict.serial || '')}\n${tail}`;
    expect(all).toContain('Not ULP wakeup');
    expect(tail).toContain('Entering deep sleep');
    expect(tail).toContain('Deep sleep wakeup');
    expect([...tail.matchAll(/Deep sleep wakeup/g)].length).toBeGreaterThanOrEqual(2);
    expect(tail).toMatch(/ULP did \d+ measurements since last reset/);
    expect(tail).toContain('Thresholds:');
    expect(tail).toContain('low=1500');
    expect(tail).toContain('was below threshold');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test.skip('S3/C6 RISC-V LP core hello (BLOCKED: assess-only per ulp-s31-probe §A3, no guest binary in-tree)', async () => {
    expect(true).toBe(true);
  });
});
