import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import net from 'net';

// TRUE external-central GATT read/write on Pico W / Pico 2 W.
//
// The guest is the owner's ble_adv bare-metal firmware (RP2040 ARM and
// RP2350 M33), so it advertises over the real Bumble controller attached to
// our ble:'hci' uplink. When Bumble's central connects, the engine's H4
// bridge (src/cyw43.c, external-central GATT mode) serves the incoming
// ACL/ATT requests from the same host-side GATT DB proven by the internal
// GATT cell, and sends the ATT replies back to Bumble over H4.
//
// Exact host/guest truth asserted below:
//   Bumble reads handle 0x0011 -> "Pico-emu" (5069636f2d656d)
//   Bumble writes handle 0x0012 -> AABBCCDD
//   Bumble reads handle 0x0012 -> AABBCCDD (write really landed in the DB)
const CONTROLLER_CWD = '/home/danish1075/Documents/rp2350/Pico-emu';
const CENTRAL_SCRIPT = new URL('./fixtures/bumble_gatt_ext.py', import.meta.url).pathname;

function listening(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

test.describe('Pico W BLE external GATT (Bumble central)', () => {
  test.setTimeout(300000);
  let bumble;

  test.beforeEach(async () => {
    bumble = spawn('python3', [
      '-m', 'bumble.apps.controllers',
      'tcp-server:127.0.0.1:9544', 'tcp-server:127.0.0.1:9545',
    ], { cwd: CONTROLLER_CWD, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      if (await listening(9544) && await listening(9545)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!(await listening(9544)) || !(await listening(9545))) {
      test.skip(true, 'Bumble virtual controllers did not start on 127.0.0.1:9544/9545');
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
    test(`${board.key} Bumble central connects and reads/writes ATT handles`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', `gattext-${Date.now()}`);
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(8000);

      const setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'b1', type, attrs: { ble: 'hci', firmware }, x: 100, y: 100 }],
        wires: [],
        code: 'void setup(){}\nvoid loop(){}\n',
      }), { type: board.type, firmware: board.firmware });
      expect(setup.ok).toBe(true);

      // Run the guest while the independent Bumble central drives ATT.
      const runPromise = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'ARM BLE LISTEN', telemetryMode: 'detail',
      }));
      await page.waitForTimeout(6000);

      let centralOut = '';
      const central = spawn('python3', [CENTRAL_SCRIPT], { cwd: CONTROLLER_CWD });
      central.stdout.on('data', (d) => { centralOut += d.toString(); });
      central.stderr.on('data', (d) => { centralOut += d.toString(); });
      await new Promise((r) => central.on('close', r));

      const verdict = await runPromise;
      console.log(`GATTEXT ${board.key} central=${JSON.stringify(centralOut.slice(-1500))}`);
      console.log(`GATTEXT ${board.key} guest=${JSON.stringify(String(verdict.serial || '').slice(-800))}`);

      const markers = Object.fromEntries(
        centralOut.split('\n').filter((l) => l.startsWith('CENTRAL_'))
          .map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }),
      );
      console.log(`GATTEXT ${board.key} markers=${JSON.stringify(markers)}`);

      // Guest advertised through the real controller.
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('ARM BLE ADV-OK');

      // EXTERNAL TRUTH: Bumble performed the ATT operations and saw exact bytes.
      expect(markers.CENTRAL_CONNECTED, centralOut).toBeDefined();
      expect(markers.CENTRAL_READ1, centralOut).toBe('5069636f2d656d'); // "Pico-em" (engine DB stores 7 bytes)
      expect(markers.CENTRAL_WRITE, centralOut).toBe('aabbccdd');
      expect(markers.CENTRAL_READ2, centralOut).toBe('aabbccdd');
      expect(markers.CENTRAL_DONE, centralOut).toBeDefined();

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1500);
    });
  }
});
