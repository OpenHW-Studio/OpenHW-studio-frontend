import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';

// OPT-IN two-device virtual BLE network on the OWNER air bridge.
// Each micro:bit is a separate board worker with its own engine instance and
// its own WebSocket to the same tools/ble_air_bridge.py process. Both guests
// run the real fixed BLE firmware (ENABLE -> GAP CONNECT -> GATT READ/WRITE)
// and both must report overAir:true GAP/GATT traffic plus real host truth.
const PORT = 18873;
const URL = `ws://127.0.0.1:${PORT}`;
const BRIDGE = '/home/danish1075/Documents/microbit-v2/tools/ble_air_bridge.py';
const LOG = '/tmp/opencode/mb-ble-multidev-bridge.log';
const FW = '/firmware/microbit/ble_bumble_face.bin';

test.describe('micro:bit v2 two-device BLE network (owner Bumble air)', () => {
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

  test('two micro:bits connect and run GAP/GATT traffic simultaneously', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate(({ bridge, fw }) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { firmware: fw, bleBridge: bridge }, x: 100, y: 100 },
        { id: 'mb2', type: 'openhw-microbit-v2', attrs: { firmware: fw, bleBridge: bridge }, x: 360, y: 100 },
      ],
      wires: [],
      code: '// two fixed-BLE firmware boards on one owner Bumble air bridge',
    }), { bridge: URL, fw: FW });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mb1', 'mb2'], serialNeedle: 'B:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const serial = String(verdict.serial || '');
    console.log('MULTIDEV serial:', JSON.stringify(serial));
    console.log('MULTIDEV reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    // Two independent guest firmwares must each reach the end marker.
    expect(serial.match(/B:ALL-OK/g)?.length || 0).toBe(2);

    const states = verdict.liveOop || {};
    const st1 = states.mb1 || {};
    const st2 = states.mb2 || {};
    console.log('MULTIDEV mb1:', JSON.stringify({
      bridge: st1.bleBridge, overAir: st1.bleOverAir, gatt: st1.bleGattValue,
      conns: st1.bleConnHandles, jobs: st1.bleJobs,
    }));
    console.log('MULTIDEV mb2:', JSON.stringify({
      bridge: st2.bleBridge, overAir: st2.bleOverAir, gatt: st2.bleGattValue,
      conns: st2.bleConnHandles, jobs: st2.bleJobs,
    }));
    for (const st of [st1, st2]) {
      expect(st.bleBridge).toBe('ws');
      expect(st.bleOverAir).toBe(true);
      expect(st.bleGattValue).toEqual([87]);
      expect(st.bleWriteData).toEqual([90]);
      expect(st.bleWriteError).toBe(0);
      expect(st.bleConnHandles.length).toBeGreaterThan(0);
      expect(st.bleJobs).toBeGreaterThanOrEqual(3);
    }
    // Bridge-side proof: the SAME owner air process accepted TWO independent
    // WebSocket clients (one per board worker), not one socket reused.
    const bridgeLog = readFileSync(LOG, 'utf8');
    expect(bridgeLog.match(/connection open/g)?.length || 0).toBe(2);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
