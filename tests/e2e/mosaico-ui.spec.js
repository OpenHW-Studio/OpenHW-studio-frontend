import { test, expect } from '@playwright/test';

const SCREENSHOT_PATH = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6/mosaico-ui.png';

test.describe('ESP32-Mosaico squircle + CAN transceiver UI render', () => {
  test.setTimeout(180000);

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

  test('openhw-esp32mosaico squircle renders live AMOLED graphics, touch, AI button, and CAN transceiver', async ({ page }) => {
    const errors = [];
    const isMonacoNoise = (s) => /Monaco initialization|ERR_CONNECTION_CLOSED|Failed to load resource|^(pageerror|console):Event$/i.test(s);
    page.on('pageerror', (e) => {
      const msg = `pageerror:${String(e?.message || e)}`;
      if (!isMonacoNoise(msg)) errors.push(msg);
    });
    page.on('console', (m) => {
      if (m.text().includes('Esp32ScRunner') || m.text().includes('Worker')) {
        console.log('[PAGE_CONSOLE]', m.text());
      }
      if (m.type() === 'error') {
        const msg = `console:${m.text()}`;
        if (!isMonacoNoise(msg)) errors.push(msg);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: {}, x: 140, y: 100 },
        { id: 'can1', type: 'openhw-can-transceiver', attrs: { channel: 'CAN1', variant: 'TJA1050' }, x: 520, y: 180 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);

    const mosaicoRoot = page.locator('#comp-master-mosaico1:not([data-thumb-id])').last();
    const mosaicoSvg = mosaicoRoot.locator('svg').first();
    await mosaicoSvg.waitFor({ state: 'visible', timeout: 15000 });
    const mosaicoBox = await mosaicoSvg.boundingBox();
    expect(mosaicoBox).not.toBeNull();
    expect(mosaicoBox.width).toBeGreaterThan(200);
    expect(mosaicoBox.height).toBeGreaterThan(200);

    await expect(mosaicoRoot.locator('[data-mosaico-screen="true"]')).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'AI button' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'panel' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'motor' })).toBeVisible();

    const canRoot = page.locator('#comp-master-can1:not([data-thumb-id])').last();
    const canSvg = canRoot.locator('svg').first();
    await canSvg.waitFor({ state: 'visible', timeout: 15000 });
    const canBox = await canSvg.boundingBox();
    expect(canBox).not.toBeNull();
    expect(canBox.width).toBeGreaterThan(50);
    expect(canBox.height).toBeGreaterThan(30);
    await expect(canRoot.locator('text', { hasText: 'CAN1' })).toBeVisible();
    await expect(canRoot.locator('text', { hasText: 'TJA1050' })).toBeVisible();

    // Verify placing openhw-esp32mosaico does NOT auto-create .ino or libraries.txt in Explorer
    await expect(page.locator('text=mosaico1.ino')).toHaveCount(0);
    await expect(page.locator('text=libraries.txt')).toHaveCount(0);

    // Boot openhw-esp32mosaico (/api/firmware/esp32mosaico Vibe Mode, zero .ino files)
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      selectTelemetry: ['mosaico1'],
    }));
    expect(verdict.ok).toBe(true);
    expect(Number(verdict.serialLines ?? 0)).toBeGreaterThan(200);
    const mLive = verdict.liveOop?.mosaico1 || {};
    console.log('MOSAICO_LIVE:', JSON.stringify({
      displayOn: mLive.displayOn,
      written: mLive.written,
      vramFillPercent: mLive.vramFillPercent,
      serialLines: verdict.serialLines,
    }));
    expect(Boolean(mLive.displayOn)).toBe(true);
    expect(Number(mLive.written ?? 0)).toBeGreaterThan(0);

    // Verify live AMOLED canvas pixels
    expect(Number(mLive.vramFillPercent ?? 0)).toBeGreaterThan(0);
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      return Boolean(c && c.width > 0 && c.height > 0);
    }, null, { timeout: 10000 });
    const canvasNonZero = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      if (!c) return 0;
      const ctx = c.getContext('2d');
      if (!ctx) return 0;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nz = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 15 || d[i + 1] > 15 || d[i + 2] > 15) nz++;
      }
      return nz;
    });
    expect(canvasNonZero).toBeGreaterThan(100);

    // While running: test AI button click + direct AMOLED touch (TOUCH (x, y)) and capture screenshot
    const liveRects = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      const host = c?.closest('[id^="comp-master-"]') || document.querySelector('#comp-master-mosaico1');
      const ai = host?.querySelector('[data-mosaico-ai-btn="true"]');
      const scr = host?.querySelector('[data-mosaico-screen="true"]');
      const ar = ai?.getBoundingClientRect();
      const sr = scr?.getBoundingClientRect();
      return {
        ai: ar ? { x: ar.x, y: ar.y, width: ar.width, height: ar.height } : null,
        scr: sr ? { x: sr.x, y: sr.y, width: sr.width, height: sr.height } : null,
      };
    });
    expect(liveRects.ai).not.toBeNull();
    expect(liveRects.scr).not.toBeNull();
    await page.mouse.click(liveRects.ai.x + liveRects.ai.width / 2, liveRects.ai.y + liveRects.ai.height / 2);

    await page.mouse.move(liveRects.scr.x + liveRects.scr.width / 2, liveRects.scr.y + liveRects.scr.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      const host = c?.closest('[id^="comp-master-"]') || document.querySelector('#comp-master-mosaico1');
      return Boolean(host && /TOUCH \(/.test(host.textContent || ''));
    }, null, { timeout: 5000 });
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true, animations: 'disabled', timeout: 15000 });
    await page.mouse.up();

    console.log('MOSAICO_UI boxes:', JSON.stringify({ mosaicoBox, canBox }), 'written:', mLive.written, 'canvasNonZero:', canvasNonZero, 'serialLines:', verdict.serialLines, 'errors:', JSON.stringify(errors.slice(0, 5)));
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});
