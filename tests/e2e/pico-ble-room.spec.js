import { test, expect } from '@playwright/test';

// Internal BLE room path (NO external BLE controller): the owner engine
// announces LE ADV over the shared vnet bus (ethertype 0x88B5) and turns a
// foreign ADV frame on that bus into an LE Advertising Report
// (src/cyw43.c:cyw43_vnet_rx). This cell injects such a frame from the HOST
// into the gateway room while a Pico W runs the owner's ble_adv guest; the
// guest can print SCAN-OK only if the frame crossed the unified gateway's
// shared room to the engine's CYW43 BT model.
//
// Room protocol (owner test-firmware/ble_peer_test.py):
//   dst[6] src[6] ethertype=0x88B5 peerMAC[6] dlen data[dlen] pad-to-31
const ROOM = 'blerroom1';
const GATEWAY_WS = `ws://127.0.0.1:5030/api/network-gateway?sessionId=${ROOM}`;
const GUEST_MAC = Buffer.from([0xDE, 0xAD, 0xBE, 0xEF, 0xCA, 0xFE]);
const PEER_MAC = Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);

function advFrame() {
  const payload = Buffer.from([0x02, 0x01, 0x06, 0x03, 0xFF, 0x50, 0x45, 0x45, 0x52, 0x31]); // "PEER1"
  const frame = Buffer.alloc(14 + 6 + 1 + 31);
  Buffer.from([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]).copy(frame, 0);
  GUEST_MAC.copy(frame, 6);
  frame[12] = 0x88; frame[13] = 0xB5;
  PEER_MAC.copy(frame, 14);
  frame[20] = payload.length;
  payload.copy(frame, 21);
  return frame;
}

test.describe('Pico W BLE internal room (vnet ADV injection)', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript((room) => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('NETWORK_ROOM_CODE', room);
    }, ROOM);
  });

  test('host-injected room ADV is reported by the guest scanner', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'b1', type: 'openhw-pico-w', attrs: { firmware: '/firmware/ble_adv.uf2' }, x: 100, y: 100 },
      ],
      wires: [],
      code: 'void setup(){}\nvoid loop(){}\n',
    }));
    expect(setup.ok).toBe(true);

    // Host/gateway witness: join the same room as a raw Ethernet peer.
    const ws = new WebSocket(GATEWAY_WS);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
      setTimeout(() => reject(new Error('gateway WS did not open')), 10000);
    });
    let injected = 0;
    const pump = setInterval(() => {
      try { ws.send(advFrame()); injected++; } catch { /* closed */ }
    }, 700);

    const verdictPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'ARM BLE SCAN-OK', telemetryMode: 'detail',
    }));
    const verdict = await verdictPromise;
    clearInterval(pump);
    ws.close();

    expect(verdict.ok).toBe(true);
    console.log(`BLEROOM injectedFrames=${injected} pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])}`);
    console.log(`BLEROOM serial=${JSON.stringify(String(verdict.serial || '').slice(-1500))}`);

    expect(injected).toBeGreaterThan(5);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('ARM BLE ADV-OK');
    expect(verdict.serial || '').toContain('ARM BLE SCAN-OK'); // host room frame crossed to guest

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });
});
