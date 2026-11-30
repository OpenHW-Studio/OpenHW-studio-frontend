import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';

// OPT-IN real Bumble air path. The page does not emulate a Linux hciN and
// does not run Bumble itself: it speaks the owner bridge's documented JSON
// over WebSocket to tools/ble_air_bridge.py, which runs Bumble 0.0.231
// LocalLink peers. Every reply carries overAir:true. The default cells
// still use the in-process virtual air peer.
const PORT = 18872;
const URL = `ws://127.0.0.1:${PORT}`;
const BRIDGE = '/home/danish1075/Documents/microbit-v2/tools/ble_air_bridge.py';
const LOG = '/tmp/opencode/mb-ble-bumble-bridge.log';

test.describe('micro:bit v2 BLE over real Bumble air (opt-in)', () => {
  let proc;
  test.setTimeout(300000);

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

  test('guest GATT read and write are answered over Bumble air', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate((bridge) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: {
          firmware: '/firmware/microbit/ble_bumble_face.bin', bleBridge: bridge,
        }, x: 100, y: 100 },
      ],
      wires: [],
      code: '// fixed BLE firmware + opt-in Bumble bridge',
    }), URL);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['mb1'], serialNeedle: 'B:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('BUMBLE state early:', JSON.stringify((verdict.telemetry || []).find((t) => t.id === 'mb1')?.details?.state || {}).slice(0, 900));
    const serial = String(verdict.serial || '');
    console.log('BUMBLE serial:', JSON.stringify(serial));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(serial).toContain('B:enable:OK');
    expect(serial).toContain('B:connected:OK');
    expect(serial).toContain('B:rsp:87');
    expect(serial).toContain('B:wrsp:OK');
    expect(serial).toContain('B:ALL-OK');

    const st = (verdict.telemetry || []).find((t) => t.id === 'mb1')?.details?.state || {};
    console.log('BUMBLE host:', JSON.stringify({
      bleBridge: st.bleBridge, bleOverAir: st.bleOverAir, bleGattValue: st.bleGattValue,
      bleWriteData: st.bleWriteData, bleWriteError: st.bleWriteError,
      bleJobs: st.bleJobs, bleConnHandles: st.bleConnHandles,
    }));
    expect(st.bleBridge).toBe('ws');
    expect(st.bleOverAir).toBe(true);
    expect(st.bleGattValue).toEqual([87]);
    expect(st.bleWriteData).toEqual([90]);
    expect(st.bleWriteError).toBe(0);
    expect(st.bleJobs).toBeGreaterThanOrEqual(3);
    expect(st.bleConnHandles.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
  test('pairing and RSSI complete over real Bumble air', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate((bridge) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: {
          firmware: '/firmware/microbit/ble_phys_fw.bin', bleBridge: bridge, blePathLossDb: 57,
        }, x: 100, y: 100 },
      ],
      wires: [],
      code: '// fixed BLE pairing firmware + opt-in Bumble bridge',
    }), URL);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mb1'], serialNeedle: 'P:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const serial = String(verdict.serial || '');
    console.log('BUMBLE-PHY serial:', JSON.stringify(serial));
    console.log('BUMBLE-PHY state:', JSON.stringify((verdict.liveOop || {}).mb1 || {}).slice(0, 900));
    console.log('BUMBLE-PHY reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    const rssiM = /P:RSSI:([0-9A-F]{2})/.exec(serial);
    expect(rssiM).toBeTruthy();
    const rssiRaw = parseInt(rssiM[1], 16);
    const rssiGuest = rssiRaw > 127 ? rssiRaw - 256 : rssiRaw;
    expect(serial).toContain('P:SEC:21');
    expect(serial).toContain('P:ALL-OK');
    const st = (verdict.liveOop || {}).mb1 || {};
    console.log('BUMBLE-PHY host:', JSON.stringify({
      bridge: st.bleBridge, overAir: st.bleOverAir, rssi: st.bleRssiDbm,
      bond: st.bleBondHasKeys, keyLen: st.bleBondKeyBytes?.length,
      lastReply: st.bleLastReply,
    }));
    expect(st.bleBridge).toBe('ws');
    expect(st.bleOverAir).toBe(true);
    expect(st.bleRssiDbm).toBe(rssiGuest); // air-derived, not virtual path loss
    expect(st.bleRssiDbm).toBeLessThanOrEqual(-40);
    expect(st.bleBondHasKeys).toBe(true);
    expect(st.bleBondKeyBytes?.length).toBe(58);
    // Real SMP: Bumble derived the LTK over Pairing Confirm/Random/DHKey
    // Check traffic; it must not be the old deterministic 16..31 pattern.
    expect(st.bleSmpSource).toBe('bumble');
    expect(st.bleRealLtk?.length).toBe(16);
    expect(st.bleRealLtk).not.toEqual(Array.from({ length: 16 }, (_, i) => i + 16));
    expect(st.bleBondKeyBytes.slice(0, 16)).toEqual(st.bleRealLtk);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });

});
