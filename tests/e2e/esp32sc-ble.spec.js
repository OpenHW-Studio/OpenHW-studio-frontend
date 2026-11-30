import { test, expect } from '@playwright/test';

// esp32sc frontend BLE (C3) with HOST TRUTH from esp32sim's built-in virtual
// controller. The board boots a fixed 2 MiB C3 BLE-server image and a 624-byte
// symbol-only ELF that locates the guest's VHCI hooks. The runner connects its
// virtual peer to the guest once the guest advertises and logs the emulator's
// own [ble] lines; the test asserts those lines, not a guest serial needle.
const FW = '/firmware/esp32sc-c3-ble-flash.bin';
const ELF = '/firmware/esp32sc-c3-ble-symbols.elf';

const circuit = (attrs) => ({
  components: [{ id: 'board1', type: 'openhw-esp32c3', attrs, x: 100, y: 100 }],
  wires: [],
  code: '// fixed C3 BLE-server firmware (FIXEDBIN)',
});

test.describe('esp32sc C3 BLE (virtual controller, host truth)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SC_BLE_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('SC_BLE_WORKER:', t.slice(0, 500));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  async function run(page, cfg, needle) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
        const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
        expect(setup.ok).toBe(true);
        const verdict = await page.evaluate((n) => window.OpenHWE2E.run({
          forMs: 25000, serialNeedle: n, telemetryMode: 'detail',
        }), needle);
        console.log('SC_BLE_VERDICT:', JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
          serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-500),
        }));
        expect(verdict.ok).toBe(true);
        expect(verdict.pass).toBe(true);
        expect(verdict.reasons || []).toEqual([]);
        return verdict;
      } catch (e) {
        const msg = String(e?.message || e);
        if (/Execution context was destroyed|navigation|Target closed/i.test(msg) && attempt < 2) {
          await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForTimeout(5000);
          continue;
        }
        throw e;
      }
    }
    throw new Error('BLE circuit run did not complete');
  }

  function hostTruth() {
    const line = workerLines.find((l) => l.includes('BLE host truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  test('guest advertises and the host peer connects (GATT server visible)', async ({ page }) => {
    const verdict = await run(page, circuit({
      firmware: FW, ble: 1, bleElfUrl: ELF, bleConnect: 'connect',
    }), 'Characteristic defined!');
    expect(String(verdict.serial)).toContain('Starting BLE work!');
    expect(String(verdict.serial)).toContain('Characteristic defined!');
    const truth = hostTruth();
    console.log('SC_BLE_HOST:', JSON.stringify(truth));
    expect(truth).not.toBeNull();
    expect(truth.elfRc).toBe(0);
    expect(truth.connect).toBe('connect');
    expect(truth.connectRc).toBe(0);
    const lines = (truth.lines || []).map(String).join('\n');
    expect(lines).toContain(' advertising ');
    expect(lines).toContain('connected handle=0x0001 guest=peripheral');
  });

  test('BLE stays off by default (same firmware, no ELF fetch or connect)', async ({ page }) => {
    const verdict = await run(page, circuit({ firmware: FW }), 'Starting BLE work!');
    expect(String(verdict.serial)).toContain('Starting BLE work!');
    expect(workerLines.join('\n')).not.toContain('BLE host truth');
    expect(workerLines.join('\n')).not.toContain('connected handle=');
  });
});
