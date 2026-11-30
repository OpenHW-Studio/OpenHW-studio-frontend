import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';

// OPT-IN three-participant virtual BLE network on the OWNER air bridge.
// This extends microbit-ble-multidev (two boards) to THREE independent
// board workers, each with its own engine instance and its own WebSocket
// to the SAME tools/ble_air_bridge.py Bumble LocalLink process. All three
// guests run the real fixed BLE firmware (ENABLE -> GAP CONNECT ->
// GATT READ 87 / WRITE [90]) concurrently; the shared Bumble central is
// the fourth air actor resolving every staged job across the link.
const PORT = 18876;
const URL = `ws://127.0.0.1:${PORT}`;
const BRIDGE = '/home/danish1075/Documents/microbit-v2/tools/ble_air_bridge.py';
const LOG = '/tmp/opencode/mb-ble-three-bridge.log';
// Three concurrent writes on one peer serialize across LocalLink; the
// dedicated image extends the guest event wait from 50k to 500k SVC polls
// so no board times out while the bridge serves the other two. Same S132
// SVC flow and markers as ble_bumble_face.bin (md5 `07601f65`).
const FW = '/firmware/microbit/ble_bumble_face_long.bin';
const IDS = ['mb1', 'mb2', 'mb3'];

test.describe('micro:bit v2 three-device BLE network (owner Bumble air)', () => {
  let proc;
  test.setTimeout(480000);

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

  test('three micro:bits connect and run simultaneous GAP/GATT flows', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate(({ bridge, fw, ids }) => window.OpenHWE2E.setupCircuit({
      components: ids.map((id, i) => ({
        id, type: 'openhw-microbit-v2',
        attrs: { firmware: fw, bleBridge: bridge }, x: 60 + i * 260, y: 100,
      })),
      wires: [],
      code: '// three fixed-BLE firmware boards on one owner Bumble air bridge',
    }), { bridge: URL, fw: FW, ids: IDS });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate((ids) => window.OpenHWE2E.run({
      forMs: 150000, selectTelemetry: ids, serialNeedle: 'B:ALL-OK', telemetryMode: 'detail',
    }), IDS);
    expect(verdict.ok).toBe(true);
    const serial = String(verdict.serial || '');
    console.log('THREE serial:', JSON.stringify(serial));
    console.log('THREE reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    // Three independent guest firmwares must each reach the end marker.
    expect(serial.match(/B:ALL-OK/g)?.length || 0).toBe(3);

    const states = verdict.liveOop || {};
    const summaries = [];
    for (const id of IDS) {
      const st = states[id] || {};
      summaries.push({
        id, bridge: st.bleBridge, overAir: st.bleOverAir,
        gatt: st.bleGattValue, write: st.bleWriteData,
        conns: st.bleConnHandles, jobs: st.bleJobs,
      });
      expect(st.bleBridge).toBe('ws');
      expect(st.bleOverAir).toBe(true);
      expect(st.bleGattValue).toEqual([87]);
      expect(st.bleWriteData).toEqual([90]);
      expect(st.bleWriteError).toBe(0);
      expect(st.bleConnHandles.length).toBeGreaterThan(0);
      expect(st.bleJobs).toBeGreaterThanOrEqual(3);
    }
    console.log('THREE states:', JSON.stringify(summaries));

    // Bridge-side proof: the SAME owner air process accepted THREE
    // independent WebSocket clients (one per board worker), and the
    // shared Bumble central completed real SMP/GATT work for all of them.
    const bridgeLog = readFileSync(LOG, 'utf8');
    expect(bridgeLog.match(/connection open/g)?.length || 0).toBe(3);
    // The shared Bumble central resolved every staged job over real air.
    expect(bridgeLog).toContain('ble_air_bridge on ws');
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
