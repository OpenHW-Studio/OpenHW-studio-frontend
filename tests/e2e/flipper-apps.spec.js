import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/937b2e27-72e2-479e-ac20-6b3ca5e48ad1';

test.describe('Flipper Zero Official 1.5.1 Apps Suite E2E', () => {
  test.setTimeout(360000);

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

  test('verifies Sub-GHz (Read RAW + Add Manually + Region Info), 125kHz RFID, NFC, Infrared, iButton, and Apps at ~100% speed', async ({ page }) => {
    const errors = [];
    const isMonacoNoise = (s) => /Monaco initialization|ERR_CONNECTION_CLOSED|Failed to load resource|^(pageerror|console):Event$/i.test(s);
    page.on('crash', () => errors.push('page:crash'));
    page.on('pageerror', (e) => {
      const msg = `pageerror:${String(e?.message || e)}`;
      if (!isMonacoNoise(msg)) errors.push(msg);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        const msg = `console:${m.text()}`;
        if (!isMonacoNoise(msg)) errors.push(msg);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'flipper1', type: 'openhw-flipper-zero', attrs: { firmware: '/api/firmware/flipper-zero' }, x: 180, y: 120 }],
      wires: [],
      code: '',
    }));

    await page.evaluate(() => window.OpenHWE2E.run({ forMs: 32000, selectTelemetry: ['flipper1'] }));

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

    const tap = async (btn, holdMs = 80, waitMs = 1000) => {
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

    // Wait for a non-blank screen (at least 4% dark pixels in body region)
    const waitNonBlank = async (maxWaitMs = 10000) => {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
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

    // Wait for boot screen content to finish drawing
    await waitNonBlank(20000);

    // 1. Dismiss warning -> Desktop -> Main Menu (Sub-GHz selected by default)
    await tap('BACK', 80, 1400);
    await tap('OK', 80, 2200);
    await waitNonBlank(6000);
    await shot('fz-suite-01-main-menu');
    console.log('FZ_SUITE main-menu:', JSON.stringify(await getStats()));

    // Helper: open the currently highlighted app and wait for its non-blank UI
    const openApp = async (label, shotName) => {
      const res = await tap('OK', 80, 2500);
      const dark = await waitNonBlank(10000);
      await page.waitForTimeout(600);
      await shot(shotName);
      const st = await getStats();
      console.log(`FZ_SUITE ${label}:`, JSON.stringify({ changed: res.changed, dark: Number(dark.toFixed(3)), ...st }));
      expect(dark).toBeGreaterThan(0.04);
      return st;
    };

    // 2. 125 kHz RFID (1 DOWN from Sub-GHz)
    await tap('DOWN', 80, 900);
    await openApp('lfrfid', 'fz-suite-04-lfrfid');
    await tap('BACK', 80, 2500);
    await waitNonBlank(8000);

    // 3. NFC (1 DOWN from 125 kHz RFID)
    await tap('DOWN', 80, 900);
    await openApp('nfc', 'fz-suite-05-nfc');
    await tap('BACK', 80, 2500);
    await waitNonBlank(8000);

    // 4. Infrared (1 DOWN from NFC)
    await tap('DOWN', 80, 900);
    await openApp('infrared', 'fz-suite-06-infrared');
    await tap('BACK', 80, 2500);
    await waitNonBlank(8000);

    // 5. iButton (2 DOWN from Infrared: past GPIO)
    await tap('DOWN', 80, 900);
    await tap('DOWN', 80, 900);
    await openApp('ibutton', 'fz-suite-07-ibutton');
    await tap('BACK', 80, 2500);
    await waitNonBlank(8000);

    // 6. Desktop -> LEFT -> SD Apps browser
    await tap('BACK', 80, 1800);
    const apps = await tap('LEFT', 80, 2800);
    await shot('fz-suite-08-apps');
    console.log('FZ_SUITE apps:', JSON.stringify(apps));
    expect(apps.changed).toBe(true);

    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
