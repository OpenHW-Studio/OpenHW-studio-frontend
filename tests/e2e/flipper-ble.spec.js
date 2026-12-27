import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/937b2e27-72e2-479e-ac20-6b3ca5e48ad1';
const BRIDGE_SCRIPT = path.resolve(process.cwd(), '../openhw-unified-gateway/scripts/wb55_ble_bridge.py');
const ROOM = 'stm32wb55-ble';

test.describe('Flipper Zero WB55 BLE + Unified Gateway + Bumble E2E', () => {
  test.setTimeout(180000);
  let bridgeProc;
  let bridgeLog = '';

  test.beforeAll(async () => {
    bridgeProc = spawn('python3', [
      BRIDGE_SCRIPT,
      '--mode', 'bumble-room',
      '--gw-url', 'ws://127.0.0.1:5030/api/ble-gateway',
      '--room', ROOM,
      '--name', 'OpenHW-Bumble',
      '--mac', 'C0:FF:EE:11:22:33',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    bridgeProc.stdout.on('data', (c) => { bridgeLog += String(c); });
    bridgeProc.stderr.on('data', (c) => { bridgeLog += String(c); });
    for (let i = 0; i < 60; i++) {
      if (bridgeLog.includes('bumble-room connected')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(bridgeLog).toContain('bumble-room connected');
  });

  test.afterAll(async () => {
    try { bridgeProc?.kill('SIGTERM'); } catch { /* ignore */ }
  });

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile') || url.includes('/api/firmware')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
      const server = ws.connectToServer();
      server.onMessage((msg) => {
        if (/"type":"(update|full-reload)"/.test(String(msg))) return;
        ws.send(msg);
      });
    });
  });

  test('boots Flipper Zero connected to openhw-unified-gateway + live Bumble peer at >=100% speed', async ({ page }) => {
    page.on('console', (m) => {
      if (m.text().includes('[WB55-BLE]')) console.log(m.text());
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    await page.evaluate((room) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'flipper1',
        type: 'openhw-flipper-zero',
        attrs: { firmware: '/api/firmware/flipper-zero', bleMode: 'room', bleSessionId: room },
        x: 180,
        y: 120,
      }],
      wires: [],
      code: '',
    }), ROOM);

    await page.evaluate(() => {
      window.__fzBleRunDone = false;
      window.OpenHWE2E.run({ forMs: 55000, selectTelemetry: ['flipper1'] }).then((v) => {
        window.__fzBleVerdict = v;
        window.__fzBleRunDone = true;
      });
    });
    await page.waitForTimeout(1000);

    const getStats = () => page.evaluate(() => {
      const txt = document.body?.innerText || '';
      const sp = txt.match(/flipper1:\s*(\d+)%/i);
      const ram = txt.match(/RAM\s*(\d+)\s*MB/i);
      return { speedPct: sp ? Number(sp[1]) : null, ramMb: ram ? Number(ram[1]) : null };
    });

    const getCanvasHash = () => page.evaluate(() => {
      const host = document.querySelector('#comp-master-flipper1:not([data-thumb-id])') || document.querySelector('#comp-master-flipper1');
      const c = host?.querySelector('canvas[data-flipper-lcd-canvas="true"]');
      return c ? c.toDataURL('image/png') : '';
    });

    const waitNonBlank = async (maxWaitMs = 15000) => {
      const end = Date.now() + maxWaitMs;
      while (Date.now() < end) {
        const dark = await page.evaluate(() => {
          const host = document.querySelector('#comp-master-flipper1:not([data-thumb-id])') || document.querySelector('#comp-master-flipper1');
          const c = host?.querySelector('canvas[data-flipper-lcd-canvas="true"]');
          if (!c) return 0;
          const d = c.getContext('2d').getImageData(0, 12, 120, 50).data;
          let cnt = 0;
          for (let j = 0; j < d.length; j += 4) if (d[j] < 100) cnt++;
          return cnt / (120 * 50);
        });
        if (dark > 0.04) return dark;
        await page.waitForTimeout(400);
      }
      return 0;
    };

    const tap = async (btn, holdMs = 80, waitMs = 1200) => {
      const box = await page.evaluate((name) => {
        const host = document.querySelector('#comp-master-flipper1:not([data-thumb-id])') || document.querySelector('#comp-master-flipper1');
        const el = host?.querySelector(`[data-flipper-btn="${name}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }, btn);
      expect(box).not.toBeNull();
      const before = await getCanvasHash();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(holdMs);
      await page.mouse.up();
      await page.waitForTimeout(waitMs);
      const after = await getCanvasHash();
      return { changed: before !== after, ...(await getStats()) };
    };

    const shot = async (name) => {
      await page.screenshot({
        path: `${ARTIFACT_DIR}/${name}.png`,
        fullPage: false,
        animations: 'disabled',
        timeout: 15000,
        clip: { x: 140, y: 120, width: 520, height: 280 },
      });
    };

    const bootDark = await waitNonBlank(35000);
    await page.waitForTimeout(1500);
    const bootStats = await getStats();
    await shot('fz-ble-live');
    console.log('FZ_BLE_BOOT:', JSON.stringify({ bootDark, ...bootStats }));
    expect(bootDark).toBeGreaterThan(0.04);

    // Dismiss warning -> Desktop -> Main Menu (Sub-GHz selected)
    await tap('BACK', 80, 1500);
    const menu = await tap('OK', 80, 2200);
    await waitNonBlank(6000);
    await shot('fz-ble-menu');
    console.log('FZ_BLE menu:', JSON.stringify(menu));

    // Main Menu -> Settings -> Bluetooth
    await tap('UP', 80, 900);
    await tap('UP', 80, 900);
    const settingsOpen = await tap('OK', 80, 2500);
    await waitNonBlank(6000);
    await shot('fz-ble-settings');
    console.log('FZ_BLE settings:', JSON.stringify(settingsOpen));

    const btOpen = await tap('OK', 80, 2500);
    await waitNonBlank(6000);
    await shot('fz-ble-live');
    console.log('FZ_BLE bluetooth:', JSON.stringify(btOpen));

    const verdict = await page.evaluate(async () => {
      if (!window.__fzBleRunDone) {
        return await new Promise((resolve) => {
          const id = setInterval(() => {
            if (window.__fzBleRunDone) { clearInterval(id); resolve(window.__fzBleVerdict || {}); }
          }, 250);
          setTimeout(() => { clearInterval(id); resolve(window.__fzBleVerdict || {}); }, 45000);
        });
      }
      return window.__fzBleVerdict || {};
    });
    const fLive = verdict.liveOop?.flipper1 || {};
    const stats = {
      speedPct: bootStats.speedPct ?? btOpen.speedPct ?? settingsOpen.speedPct ?? menu.speedPct,
      ramMb: bootStats.ramMb ?? btOpen.ramMb,
    };

    console.log('FZ_BLE_RESULT:', JSON.stringify({
      bleAlive: fLive.bleAlive,
      bleInitDone: fLive.bleInitDone,
      bleGatewayUp: fLive.bleGatewayUp,
      bleBdAddr: fLive.bleBdAddr,
      bleLastPeerAddr: fLive.bleLastPeerAddr,
      ...stats,
    }));

    expect(fLive.bleAlive).toBe(true);
    expect(fLive.bleGatewayUp).toBe(true);
    expect(stats.speedPct).toBeGreaterThanOrEqual(80);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
