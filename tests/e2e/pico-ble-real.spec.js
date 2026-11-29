import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import net from 'net';

// Pico W / Pico 2 W BLE with a REAL external controller (Bumble).
//
// The unified gateway's /api/ble-gateway proxies raw H4 between the browser
// runner's `_picoemu_bt_hci_*` bridge and a Bumble virtual controller on
// 127.0.0.1:9544. A SECOND Bumble controller on :9545 is linked to the first
// by bumble.apps.controllers' LocalLink, so an independent Bumble scanner
// can observe the guest's advertisements — external-controller truth, not a
// guest serial claim and not the in-process fake from pico-ble.spec.js.
//
// Start Bumble before this file:
//   python3 -m bumble.apps.controllers \
//       tcp-server:127.0.0.1:9544 tcp-server:127.0.0.1:9545
//
// Guest firmware: owner's curated ble_adv{,_pico2}.uf2 ("BARM" ADV payload).
const BUMBLE_SCANNER = new URL('./fixtures/bumble_scan.py', import.meta.url).pathname;
const BUMBLE_CWD = '/home/danish1075/Documents/rp2350/Pico-emu';
let bumble = null;

function listening(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

test.describe('Pico W BLE with real Bumble controller', () => {
  test.setTimeout(300000);

  // A fresh pair of virtual controllers per test: Bumble's controller keeps
  // HCI state (LE scan/adv enable) across WS reconnects, so reusing it makes
  // the second board's ADV_ENABLE answer COMMAND_DISALLOWED.
  test.beforeEach(async () => {
    try { bumble?.kill('SIGKILL'); } catch { /* ignore */ }
    bumble = spawn('python3', [
      '-m', 'bumble.apps.controllers',
      'tcp-server:127.0.0.1:9544', 'tcp-server:127.0.0.1:9545',
    ], { cwd: BUMBLE_CWD, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      if (await listening(9544) && await listening(9545)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!(await listening(9544)) || !(await listening(9545))) {
      test.skip(true, 'Bumble virtual controllers did not start on 127.0.0.1:9544/9545 (pip install bumble required)');
    }
  });

  test.afterEach(() => {
    try { bumble?.kill('SIGKILL'); } catch { /* ignore */ }
    bumble = null;
  });

  for (const board of [
    { key: 'picow', type: 'openhw-pico-w', firmware: '/firmware/ble_adv.uf2' },
    { key: 'pico2w', type: 'openhw-pico-2-w', firmware: '/firmware/ble_adv_pico2.uf2' },
  ]) {
    test(`${board.key} BLE advertises to an external Bumble scanner`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', `blereal-${Date.now()}`);
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(8000);

      // Independent external host: a Bumble scanner on the linked controller.
      let scanOut = '';
      const scanner = spawn('python3', [BUMBLE_SCANNER], { cwd: BUMBLE_CWD });
      scanner.stdout.on('data', (d) => { scanOut += d.toString(); });
      scanner.stderr.on('data', (d) => { scanOut += d.toString(); });
      await page.waitForTimeout(2500); // let the scanner attach before ADV enable

      const setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'b1', type, attrs: { ble: 'hci', firmware }, x: 100, y: 100 }],
        wires: [],
        code: 'void setup(){}\nvoid loop(){}\n',
      }), { type: board.type, firmware: board.firmware });
      expect(setup.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, serialNeedle: 'ARM BLE ADV-OK', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log(`BLEREAL ${board.key} verdict pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])}`);
      console.log(`BLEREAL ${board.key} guest=${JSON.stringify(String(verdict.serial || '').split('\n').filter(Boolean))}`);

      // Give the external scanner time to relay the last ADV report.
      await page.waitForTimeout(3500);
      scanner.kill('SIGTERM');
      console.log(`BLEREAL ${board.key} externalScanner=${JSON.stringify(scanOut.slice(-2500))}`);

      // Guest drove the real HCI path through the gateway to Bumble.
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('ARM BLE RESET-OK');
      expect(verdict.serial || '').toContain('ARM BLE ADV-OK');

      // EXTERNAL TRUTH: the independent Bumble scanner saw the guest's ADV
      // payload ("BARM" = bytes 42 41 52 4D) on the linked controller.
      const sawBarm = /BARM|42[\s:-]?41[\s:-]?52[\s:-]?4d/i.test(scanOut);
      expect(sawBarm, `external Bumble scanner did not report the guest's BARM advertisement; tail=${scanOut.slice(-800)}`).toBe(true);

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1500);
    });
  }
});
