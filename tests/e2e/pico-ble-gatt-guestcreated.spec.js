import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import net from 'net';

// EXTERNAL GATT AGAINST A **GUEST-CREATED** ATTRIBUTE TABLE.
//
// pico-ble-gatt-guestdb.spec.js proves Bumble can read a characteristic the
// RUNNER registered through `_picoemu_gatt_register_attr`. This cell closes
// the remaining gap: the row is created by the GUEST FIRMWARE ITSELF via the
// guest-side half of the same ABI — vendor HCI command 0xFCD2 emitted on the
// CYW43 H2B ring (owner test-firmware/ble_gatt_guest.S). The runner supplies
// NO `gattDb` rows here, so if the guest registration did not land in the
// engine's ATT DB, handle 0x0015 simply does not exist and Bumble's read is
// an ATT error (the cell fails). A real external Bumble central then reads
// and writes the guest-created characteristic over the H4 uplink.
const CONTROLLER_CWD = '/home/danish1075/Documents/rp2350/Pico-emu';
const CENTRAL_SCRIPT = new URL('./fixtures/bumble_gatt_ext.py', import.meta.url).pathname;
const GUEST_VALUE = '4755455354444221'; // "GUESTDB!" (guest firmware value)
const WRITE_VALUE = '42554d424c452121';  // "BUMBLE!!"

function listening(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

test.describe('Pico external GATT on a GUEST-CREATED characteristic (vendor HCI 0xFCD2)', () => {
  test.setTimeout(300000);
  let bumble;

  test.beforeEach(async () => {
    try { bumble?.kill('SIGKILL'); } catch { /* ignore */ }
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
    { key: 'picow', type: 'openhw-pico-w', firmware: '/firmware/ble_gatt_guest.uf2' },
    { key: 'pico2w', type: 'openhw-pico-2-w', firmware: '/firmware/ble_gatt_guest_pico2.uf2' },
  ]) {
    test(`${board.key} Bumble reads/writes the guest-created handle 0x0015`, async ({ page }) => {
      // Other lanes edit src/ and run `vite build` concurrently; a dev-server
      // reload can destroy the evaluate context. Retry from a clean navigation.
      let lastError;
      for (let attempt = 0; attempt < 4; attempt++) {
        let central;
        try {
          await page.route('**/api/**', async (route) => {
            const url = route.request().url();
            if (url.includes('/compile')) return route.continue();
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
          });
          await page.addInitScript(() => {
            window.localStorage.setItem('openhw-tour-completed', 'true');
            window.localStorage.setItem('NETWORK_ROOM_CODE', `guestcreated-${Date.now()}`);
          });
          await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit,
            null, { timeout: 60000 });
          await page.waitForTimeout(7000);

          // NOTE: no `gattDb` board attr — the guest firmware creates the row.
          const setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
            components: [{
              id: 'b1', type,
              attrs: { ble: 'hci', firmware },
              x: 100, y: 100,
            }],
            wires: [],
            code: 'void setup(){}\nvoid loop(){}\n',
          }), { type: board.type, firmware: board.firmware });
          expect(setup?.ok).toBe(true);
          await page.waitForTimeout(2500);
          await page.waitForFunction(() => !!window.OpenHWE2E?.run, null, { timeout: 60000 });

          const runPromise = page.evaluate(() => window.OpenHWE2E.run({
            forMs: 60000, serialNeedle: 'ARM BLE GATTDB-OK', telemetryMode: 'detail',
          }));
          await page.waitForTimeout(6000);

          let centralOut = '';
          central = spawn('python3', [CENTRAL_SCRIPT], {
            cwd: CONTROLLER_CWD,
            env: {
              ...process.env,
              GATT_READ_HANDLE: '0x0015',
              GATT_WRITE_HANDLE: '0x0015',
              GATT_WRITE_VALUE: WRITE_VALUE,
            },
          });
          central.stdout.on('data', (d) => { centralOut += d.toString(); });
          central.stderr.on('data', (d) => { centralOut += d.toString(); });
          await new Promise((r) => central.on('close', r));

          const verdict = await runPromise;
          console.log(`GUESTCREATED ${board.key} central=${JSON.stringify(centralOut.slice(-1200))}`);
          console.log(`GUESTCREATED ${board.key} guest=${JSON.stringify(String(verdict.serial || '').slice(-600))}`);
          const markers = Object.fromEntries(
            centralOut.split('\n').filter((l) => l.startsWith('CENTRAL_'))
              .map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }),
          );
          console.log(`GUESTCREATED ${board.key} markers=${JSON.stringify(markers)}`);

          // Soft assert (host truth + external truth). Thrown on mismatch is
          // also caught by the retry, so keep the final attempt's diagnostics.
          expect(verdict.pass).toBe(true);
          expect(verdict.serial || '').toContain('ARM BLE GATTDB-OK');
          expect(verdict.serial || '').toContain('ARM BLE ADV-OK');
          expect(markers.CENTRAL_CONNECTED, centralOut).toBeDefined();
          expect(markers.CENTRAL_READ1, centralOut).toBe(GUEST_VALUE);
          expect(markers.CENTRAL_WRITE, centralOut).toBe(WRITE_VALUE);
          expect(markers.CENTRAL_READ2, centralOut).toBe(WRITE_VALUE);
          expect(markers.CENTRAL_DONE, centralOut).toBeDefined();

          await page.evaluate(() => window.OpenHWE2E.stop());
          await page.waitForTimeout(1000);
          return;
        } catch (e) {
          lastError = e;
          console.log(`GUESTCREATED ${board.key} retry ${attempt}: ${String(e?.message || e).slice(0, 200)}`);
          try { central?.kill('SIGKILL'); } catch { /* ignore */ }
          try { await page.evaluate(() => window.OpenHWE2E?.stop?.()); } catch { /* ignore */ }
        }
      }
      throw lastError;
    });
  }
});
