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

      // Run with the guest GATT-DB registration as the needle, then open the
      // visible console so the rendered testid rows are queryable.
      const verdict = await page.evaluate((forMs) => window.OpenHWE2E.run({
        forMs, serialNeedle: 'ARM BLE GATTDB-OK', telemetryMode: 'detail',
      }), Number(process.env.PICO_E2E_FOR_MS || 45000));
      console.log(`BLEHOST ${board.key} verdict=${JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(-1000),
      })}`);
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);

      // (1) VISIBLE DOM: the simulator console renders the board serial via
      //     data-testid rows — assert the guest-created GATT table marker is
      //     actually on screen, not merely inside an evaluate() result.
      const consoleRows = page.getByTestId('pi-console-line');
      const rowCount = await consoleRows.count();
      let visible = '';
      for (let i = 0; i < rowCount; i++) visible += `${await consoleRows.nth(i).innerText()}\n`;
      console.log(`BLEHOST ${board.key} visibleConsoleRows=${rowCount} hasGattDB=${visible.includes('GATTDB-OK')}`);
      expect(await page.getByTestId('pi-console-section').count(), 'board console section not visible').toBeGreaterThan(0);
      expect(rowCount, 'no visible pi-console-line rows').toBeGreaterThan(0);
      expect(visible, 'guest GATT-DB creation not visible in DOM').toContain('ARM BLE GATTDB-OK');
      expect(visible, 'guest advertising not visible in DOM').toContain('ARM BLE ADV-OK');

      // (2) HOST TRUTH from the visible board's component model: the runner's
      //     BLE H4 gateway pump published these counters; they are not guest
      //     serial text and cannot be faked by a `Serial.println`.
      const oop = (verdict.liveOop || {}).blehost || {};
      const tel = (verdict.telemetry || []).find((t) => t?.id === 'blehost');
      const telState = tel?.details?.state || tel?.details?.custom || {};
      const host = {
        bleUp: oop.bleUp ?? telState.bleUp,
        bleTx: oop.bleTx ?? telState.bleTx,
        bleRx: oop.bleRx ?? telState.bleRx,
        bleCmds: oop.bleCmds ?? telState.bleCmds,
      };
      console.log(`BLEHOST ${board.key} hostState=${JSON.stringify(host)}`);
      expect(host.bleUp, 'host BLE H4 uplink not up').toBe(true);
      expect(Number(host.bleTx) || 0, 'host saw no guest->controller H4 bytes').toBeGreaterThan(0);
      expect(Number(host.bleCmds) || 0, 'host saw no guest HCI commands').toBeGreaterThan(0);

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1000);
    });
  }
});
