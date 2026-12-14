import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';

// OPT-IN both-sides SMP proof on the OWNER air bridge. The pinned S132 SVC
// face owns its Security Manager and cannot carry raw SMP PDUs (see the
// hook spec), so the owner adds an ADDITIVE ABI: guest SVC 0xC0..0xC3 plus
// the three ble_owner_smp_* host exports. The guest (ble_smp_guest.bin)
// takes Bumble's real Pairing PublicKey/Random PDUs off the air, derives
// DHKey + LTK with the engine's LE Secure Connections crypto, stores the
// LTK, and posts its own DHKey-Check PDU back. Bumble derives the other
// LTK. The cell asserts the two LTKs are byte-equal in host truth.
const PORT = 18875;
const URL = `ws://127.0.0.1:${PORT}`;
const BRIDGE = '/home/danish1075/Documents/microbit-v2/tools/ble_air_bridge.py';
const LOG = '/tmp/opencode/mb-smp-both-bridge.log';
const FW = '/firmware/microbit/ble_smp_guest.bin';

test.describe('micro:bit v2 raw-SMP ABI (both sides derive the LTK)', () => {
  let proc;
  test.setTimeout(360000);

  test.beforeAll(async () => {
    if (existsSync(LOG)) unlinkSync(LOG);
    proc = spawn('python3', [BRIDGE, '--port', String(PORT)], {
      stdio: ['ignore', 'pipe', 'pipe'], detached: false,
    });
    const sink = (chunk) => { try { writeFileSync(LOG, readFileSync(LOG, 'utf8') + String(chunk)); } catch { writeFileSync(LOG, String(chunk)); } };
    proc.stdout.on('data', sink);
    proc.stderr.on('data', sink);
    for (let i = 0; i < 120; i++) {
      try { if (readFileSync(LOG, 'utf8').includes('ble_air_bridge on ws')) break; } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(existsSync(LOG) && readFileSync(LOG, 'utf8').includes('ble_air_bridge on ws')).toBe(true);
  });

  test.afterAll(async () => {
    try { proc?.kill('SIGTERM'); } catch { /* ignore */ }
  });

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('guest and Bumble derive byte-identical pairing keys', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate(({ bridge, fw }) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { firmware: fw, bleBridge: bridge }, x: 100, y: 100 },
      ],
      wires: [],
      code: '// owner additive raw-SMP ABI: guest derives its own pairing key',
    }), { bridge: URL, fw: FW });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, selectTelemetry: ['mb1'], serialNeedle: 'S:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const serial = String(verdict.serial || '');
    console.log('SMP-BOTH serial:', JSON.stringify(serial));
    console.log('SMP-BOTH reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    for (const marker of ['S:BOOT', 'S:pdus:OK', 'S:dh:OK', 'S:post:OK', 'S:ALL-OK']) {
      expect(serial).toContain(marker);
    }
    const guestHex = /S:LTK:([0-9A-F]{32})/.exec(serial)?.[1];
    expect(guestHex, 'guest printed its derived LTK').toBeTruthy();

    const st = (verdict.liveOop || {}).mb1 || {};
    console.log('SMP-BOTH host:', JSON.stringify({
      bridge: st.bleBridge, source: st.bleSmpSource, guestLtk: st.bleOwnerGuestLtk,
      bumbleLtk: st.bleOwnerBumbleLtk, in: st.bleOwnerSmpPdusIn, out: st.bleOwnerSmpPdusOut,
    }));
    expect(st.bleBridge).toBe('ws');
    expect(st.bleSmpSource).toBe('bumble');
    expect(st.bleOwnerBumbleLtk?.length).toBe(16);
    expect(st.bleOwnerGuestLtk?.length).toBe(16);
    expect(st.bleOwnerGuestLtk).toEqual(st.bleOwnerBumbleLtk);
    expect(Buffer.from(st.bleOwnerGuestLtk).toString('hex').toUpperCase()).toBe(guestHex);
    // Raw PDU flow in BOTH directions over the owner ABI.
    expect(st.bleOwnerSmpPdusIn).toBeGreaterThanOrEqual(4);
    expect(st.bleOwnerSmpPdusOut).toBeGreaterThanOrEqual(1);
    const bridgeLog = readFileSync(LOG, 'utf8');
    expect(bridgeLog).toContain('owner-ABI guest raw SMP PDU');
    // Bumble's stack-derived LTK is the air-side half of the equality above.
    expect(st.bleSmpSource).toBe('bumble');
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
