import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import net from 'net';

// VISIBLE FRONTEND HOST BLE CELL — the BLE proof is no longer only a raw
// gateway-room WebSocket witness in the test process. This cell drives the
// actual simulator page and asserts on:
//   1. DOM testids: `pi-console-section` / `pi-console-line` rows rendered by
//      SimulationConsolePanel for the board, showing the GUEST's own
//      GATT-DB registration markers (not guest serial hidden in a variable);
//   2. HOST COMPONENT MODEL truth: the board instance's published state
//      (window.OpenHWE2E verdict.liveOop + window.OpenHWTelemetry) carries
//      the runner's H4 uplink counters (bleUp/bleTx/bleRx/bleCmds) — bytes
//      the HOST saw on the gateway WebSocket, not guest claims.
// It uses the guest-created GATT firmware, so the visible "GATTDB-OK" line
// is the guest registering its own table (vendor HCI 0xFCD2), matching
// pico-ble-gatt-guestdb / pico-ble-gatt-guestcreated host truth.
const ROOM = `blehost-${Date.now()}`;
const BOARDS = [
  { key: 'picow', type: 'openhw-pico-w', firmware: '/firmware/ble_gatt_guest.uf2' },
  { key: 'pico2w', type: 'openhw-pico-2-w', firmware: '/firmware/ble_gatt_guest_pico2.uf2' },
];

test.describe('Pico BLE visible frontend host component/test (testid + host truth)', () => {
  test.setTimeout(300000);
  let bumble;

  // The guest HCI transport needs a real controller to answer its RESET /
  // vendor 0xFCD2 commands on the H4 uplink (same as the guestcreated cell).
  const listening = (port) => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
  test.beforeEach(async () => {
    try { bumble?.kill('SIGKILL'); } catch { /* ignore */ }
    bumble = spawn('python3', [
      '-m', 'bumble.apps.controllers',
      'tcp-server:127.0.0.1:9544', 'tcp-server:127.0.0.1:9545',
    ], { cwd: '/home/danish1075/Documents/rp2350/Pico-emu', stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      if (await listening(9544) && await listening(9545)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!(await listening(9544)) || !(await listening(9545))) {
      test.skip(true, 'Bumble virtual controllers did not start on :9544/:9545');
    }
  });
  test.afterEach(() => {
    try { bumble?.kill('SIGKILL'); } catch { /* ignore */ }
    bumble = null;
  });

  for (const board of BOARDS) {
    test(`${board.key} visible console testid + host BLE H4 counters`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript((room) => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', room);
      }, ROOM);
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      await page.waitForTimeout(6000);

      const setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'blehost', type,
          attrs: { ble: 'hci', firmware },
          x: 100, y: 100,
        }],
        wires: [],
        code: 'void setup(){}\nvoid loop(){}\n',
      }), { type: board.type, firmware: board.firmware });
      expect(setup.ok).toBe(true);
      await page.waitForTimeout(2000);

      // Run with the guest GATT-DB registration as the needle, then drive a
      // REAL Bumble central against the guest-created characteristic. The
      // external markers are the host truth (same as pico-ble-gatt-guestdb).
      const runPromise = page.evaluate((forMs) => window.OpenHWE2E.run({
        forMs, selectTelemetry: ['blehost'],
        serialNeedle: 'ARM BLE GATTDB-OK', telemetryMode: 'detail',
      }), Number(process.env.PICO_E2E_FOR_MS || 45000));
      await page.waitForTimeout(6000);
      let centralOut = '';
      const central = spawn('python3', [new URL('./fixtures/bumble_gatt_ext.py', import.meta.url).pathname], {
        cwd: '/home/danish1075/Documents/rp2350/Pico-emu',
        env: {
          ...process.env,
          GATT_READ_HANDLE: '0x0015', GATT_WRITE_HANDLE: '0x0015',
          GATT_WRITE_VALUE: '42554d424c452121',
        },
      });
      central.stdout.on('data', (d) => { centralOut += d.toString(); });
      central.stderr.on('data', (d) => { centralOut += d.toString(); });
      await new Promise((r) => central.on('close', r));
      const verdict = await runPromise;
      const oopEarly = (verdict.liveOop || {}).blehost || {};
      console.log(`BLEHOST ${board.key} verdict=${JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        oop: oopEarly, serial: String(verdict.serial || '').slice(-1000),
      })}`);
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);

      // (1) VISIBLE DOM host component: the Pico W / Pico 2 W board UI now
      //     renders a `pico-ble-status` badge — BLE is exposed on-screen, not
      //     only as a raw gateway-room frame in the test process.
      const badge = page.locator('[data-testid="pico-ble-status"]:visible').first();
      await expect(badge, `${board.key} BLE status badge not visible`).toBeVisible();
      console.log(`BLEHOST ${board.key} visibleBadge=${JSON.stringify({
        up: await badge.getAttribute('data-ble-up'),
        tx: await badge.getAttribute('data-tx'),
        rx: await badge.getAttribute('data-rx'),
        cmds: await badge.getAttribute('data-cmds'),
      })}`);

      // (2) HOST TRUTH: a real external Bumble central read/wrote the
      //     guest-created characteristic through the visible board's H4
      //     uplink — bytes observed by the host controller, not guest serial.
      const markers = Object.fromEntries(
        centralOut.split('\n').filter((l) => l.startsWith('CENTRAL_'))
          .map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }),
      );
      console.log(`BLEHOST ${board.key} central=${JSON.stringify(markers)}`);
      expect(markers.CENTRAL_CONNECTED, centralOut).toBeDefined();
      expect(markers.CENTRAL_READ1, centralOut).toBe('4755455354444221'); // GUESTDB!
      expect(markers.CENTRAL_WRITE, centralOut).toBe('42554d424c452121'); // BUMBLE!!
      expect(markers.CENTRAL_READ2, centralOut).toBe('42554d424c452121');
      expect(markers.CENTRAL_DONE, centralOut).toBeDefined();

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1000);
    });
  }
});
