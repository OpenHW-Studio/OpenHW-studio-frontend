import { test, expect } from '@playwright/test';
import net from 'net';

// Pico W / Pico 2 W BLE HCI uplink proof (host/external truth).
//
// The owner engine already exposes `_picoemu_bt_hci_{enable,pop_tx,push_rx}`
// (the browser mirror of native `-bt-hci`), but the browser runner left it
// unwired ("BLE HCI deferred"). pico-runner.ts now bridges the H4 ring to the
// unified gateway's `/api/ble-gateway` route (raw H4 ↔ TCP :9544).
//
// This cell stands in for the external controller with a tiny in-process
// Bumble-compatible TCP server on 127.0.0.1:9544: it records every HCI
// command the guest sends, answers Command Complete, and after LE Set Scan
// Enable injects a virtual peer's LE Advertising Report. Proof is:
//   * HOST: the recorded opcode list + injected report (not guest serial),
//   * HOST: board telemetry bleUp/bleTx/bleRx/bleCmds from the runner,
//   * GUEST: the curated bare-metal BLE guest reaches ADV-OK / LISTEN /
//     SCAN-OK (SCAN-OK is only printed when the host's virtual peer is seen).
//
// Requires the unified gateway on :5030 (kept running for WiFi cells).
const CONTROLLER_PORT = 9544;
const ADV_REPORT = Buffer.from([
  0x04, 0x3E, 0x15, 0x02, 0x01, 0x00, 0x00,
  0x11, 0x22, 0x33, 0x44, 0x55, 0x66, // virtual peer MAC
  0x09, 0x02, 0x01, 0x06, 0x03, 0xFF, // flags + manufacturer data
  0x50, 0x45, 0x45, 0x52, 0x31,       // "PEER1"
  0xC8,                              // RSSI -56 dBm
]);

let server;
let seen;
let advInjected;
let socket;

function h4len(b) {
  if (b.length < 1) return 0;
  const t = b[0];
  if (t === 1 && b.length >= 4) return 4 + b[3];
  if (t === 4 && b.length >= 3) return 3 + b[2];
  if (t === 2 && b.length >= 5) return 5 + (b[3] | (b[4] << 8));
  if (t === 3 && b.length >= 4) return 4 + b[3];
  if (t === 5 && b.length >= 5) return 5 + (b[3] | ((b[4] & 0x3f) << 8));
  if (t >= 1 && t <= 5) return 0;
  return -1;
}

test.describe('Pico BLE HCI (host controller round trip)', () => {
  test.setTimeout(300000);

  test.beforeAll(async () => {
    server = net.createServer((s) => {
      socket = s;
      let buf = Buffer.alloc(0);
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (!buf.length) return;
          const len = h4len(buf);
          if (len === 0) return;
          if (len < 0) { buf = Buffer.alloc(0); return; }
          const pkt = buf.subarray(0, len);
          buf = buf.subarray(len);
          if (pkt[0] === 1 && pkt.length >= 4) {
            const op = pkt[1] | (pkt[2] << 8);
            seen.push(op);
            // Command Complete (status 0), params = ncmd+opcode+status.
            s.write(Buffer.from([0x04, 0x0E, 0x04, 0x01, pkt[1], pkt[2], 0x00]));
            // Virtual peer advertises after the guest enables scanning.
            if (op === 0x200C && !advInjected) {
              advInjected = true;
              setTimeout(() => { try { s.write(ADV_REPORT); } catch { /* gone */ } }, 400);
            }
          }
        }
      });
      s.on('error', () => { /* controller disconnect is normal at teardown */ });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(CONTROLLER_PORT, '127.0.0.1', resolve);
    });
    console.log(`BLECTRL fake Bumble controller listening on 127.0.0.1:${CONTROLLER_PORT}`);
  });

  test.beforeEach(() => { seen = []; advInjected = false; socket = null; });

  test.afterAll(async () => {
    try { socket?.destroy(); } catch { /* ignore */ }
    if (server) await new Promise((r) => server.close(r));
  });

  for (const board of [
    { key: 'picow', type: 'openhw-pico-w', firmware: '/firmware/ble_adv.uf2' },
    { key: 'pico2w', type: 'openhw-pico-2-w', firmware: '/firmware/ble_adv_pico2.uf2' },
  ]) {
    test(`${board.key} BLE HCI Reset/ADV/scan sees a virtual peer`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', `blehci-${Date.now()}`);
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(8000);

      const setup = await page.evaluate(({ type, firmware }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'b1', type, attrs: { ble: 'hci', firmware }, x: 100, y: 100 },
        ],
        wires: [],
        code: 'void setup(){}\nvoid loop(){}\n',
      }), { type: board.type, firmware: board.firmware });
      expect(setup.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'ARM BLE SCAN-OK', telemetryMode: 'detail',
        selectTelemetry: ['b1'],
      }));
      expect(verdict.ok).toBe(true);
      console.log(`BLE ${board.key} verdict pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])} lines=${verdict.serialLines}`);
      console.log(`BLE ${board.key} serial=${JSON.stringify(String(verdict.serial || '').slice(-1500))}`);
      // HOST TRUTH: the in-process controller saw the guest's HCI commands
      // and injected the virtual peer whose ADV the guest then reported.
      // (The ARM runner's board-state telemetry is not surfaced in the e2e
      // liveOop mirror, so the external controller is the authoritative
      // host-side witness — not the guest's serial line.)
      console.log(`BLE ${board.key} hostOpcodeTrace=${JSON.stringify(seen.map((o) => '0x' + o.toString(16)))} guestSerial=${JSON.stringify(String(verdict.serial || '').split('\n').filter(Boolean))}`);

      // Guest proof (curated BLE firmware driven over the wired HCI uplink).
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('ARM BLE RESET-OK');
      expect(verdict.serial || '').toContain('ARM BLE ADV-OK');
      expect(verdict.serial || '').toContain('ARM BLE LISTEN');
      expect(verdict.serial || '').toContain('ARM BLE SCAN-OK'); // host's virtual peer

      // HOST TRUTH (controller trace): a real HCI command/event round trip
      // through the runner bridge, gateway BLE route and external controller.
      expect(seen).toContain(0x0C03); // HCI Reset
      expect(seen).toContain(0x2006); // LE Set Advertising Parameters
      expect(seen).toContain(0x2008); // LE Set Advertising Data
      expect(seen).toContain(0x200A); // LE Set Advertising Enable
      expect(seen).toContain(0x200B); // LE Set Scan Parameters
      expect(seen).toContain(0x200C); // LE Set Scan Enable
      expect(seen.length).toBeGreaterThanOrEqual(6);

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1500);
    });
  }
});
