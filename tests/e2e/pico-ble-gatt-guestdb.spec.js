import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import net from 'net';

// EXTERNAL GATT AGAINST A GUEST-DEFINED CHARACTERISTIC.
//
// The old external-GATT cell proved Bumble read/wrote the engine's STATIC DB
// (handles 0x0011/0x0012). This cell registers a characteristic that does
// NOT exist in that static table — handle 0x0015, UUID 0x2A58, initial
// value "GUESTDB!" — through the new guest-DB bridge ABI. A real Bumble
// central then reads and writes it over the same H4 uplink. If the bridge
// fell back to the static DB, the read would be an ATT error and the cell
// would fail.
const CONTROLLER_CWD = '/home/danish1075/Documents/rp2350/Pico-emu';
const CENTRAL_SCRIPT = new URL('./fixtures/bumble_gatt_ext.py', import.meta.url).pathname;
const GUEST_VALUE = '47554553444221';  // "GUESTDB!"
const WRITE_VALUE = '42554d424c452121'; // "BUMBLE!!"

function listening(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

test.describe('Pico W external GATT on a guest-defined characteristic', () => {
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
    { key: 'picow', type: 'openhw-pico-w', firmware: '/firmware/ble_adv.uf2' },
    { key: 'pico2w', type: 'openhw-pico-2-w', firmware: '/firmware/ble_adv_pico2.uf2' },
  ]) {
    test(`${board.key} Bumble reads/writes handle 0x0015 (guest DB)`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', `guestdb-${Date.now()}`);
      });
      const ready = async () => {
        await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit,
          null, { timeout: 60000 });
        await page.waitForTimeout(8000);
      };
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await ready();

      // A dev-server reload can land between ready() and the first setup;
      // retry from a clean navigation instead of failing on a stale realm.
      let setup;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
            components: [{
              id: 'b1', type,
              attrs: {
                ble: 'hci', firmware,
                // Guest-defined service/characteristic registered with the
                // host bridge (same rows a guest emits via vendor HCI).
                gattDb: [{
                  handle: '0x0015', uuid: '0x2A58', props: '0x0A',
                  value: '47554553444221', // "GUESTDB!"
                }],
              },
              x: 100, y: 100,
            }],
            wires: [],
            code: 'void setup(){}\nvoid loop(){}\n',
          }), { type: board.type, firmware: board.firmware });
          break;
        } catch (e) {
          if (attempt === 2) throw e;
          await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
          await ready();
        }
      }
      expect(setup?.ok).toBe(true);
      page.on('framenavigated', (f) => {
        if (f === page.mainFrame()) console.log(`GUESTDB ${board.key} NAV ${f.url()}`);
      });
      // Let any post-setup reload settle before starting the long run.
      await page.waitForTimeout(3000);
      await page.waitForFunction(() => !!window.OpenHWE2E?.run, null, { timeout: 60000 });

      const runPromise = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'ARM BLE ADV-OK', telemetryMode: 'detail',
      }));
      await page.waitForTimeout(6000);

      let centralOut = '';
      const central = spawn('python3', [CENTRAL_SCRIPT], {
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
      console.log(`GUESTDB ${board.key} central=${JSON.stringify(centralOut.slice(-1200))}`);
      console.log(`GUESTDB ${board.key} guest=${JSON.stringify(String(verdict.serial || '').slice(-600))}`);
      const markers = Object.fromEntries(
        centralOut.split('\n').filter((l) => l.startsWith('CENTRAL_'))
          .map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }),
      );
      console.log(`GUESTDB ${board.key} markers=${JSON.stringify(markers)}`);

      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('ARM BLE ADV-OK');
      // EXTERNAL TRUTH: the guest-defined characteristic (absent from the
      // engine's static 0x0010-0x0014 DB) was read and written exactly.
      expect(markers.CENTRAL_CONNECTED, centralOut).toBeDefined();
      expect(markers.CENTRAL_READ1, centralOut).toBe(GUEST_VALUE);
      expect(markers.CENTRAL_WRITE, centralOut).toBe(WRITE_VALUE);
      expect(markers.CENTRAL_READ2, centralOut).toBe(WRITE_VALUE);
      expect(markers.CENTRAL_DONE, centralOut).toBeDefined();

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1500);
    });
  }
});
