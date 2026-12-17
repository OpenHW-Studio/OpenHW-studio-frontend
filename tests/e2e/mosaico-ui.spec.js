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

  test('openhw-esp32mosaico squircle and openhw-can-transceiver render cleanly without errors', async ({ page }) => {
    const errors = [];
    const isMonacoNoise = (s) => /Monaco initialization|ERR_CONNECTION_CLOSED|Failed to load resource|^(pageerror|console):Event$/i.test(s);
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

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: {}, x: 140, y: 100 },
        { id: 'can1', type: 'openhw-can-transceiver', attrs: { channel: 'CAN1', variant: 'TJA1050' }, x: 520, y: 180 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);

    // Scope to the placed canvas instance (palette thumbnails carry data-thumb-id);
    // the outer #comp-master-* wrapper is position:absolute 0x0, so assert visibility on its inner <svg>.
    const mosaicoRoot = page.locator('#comp-master-mosaico1:not([data-thumb-id])').last();
    const mosaicoSvg = mosaicoRoot.locator('svg').first();
    await mosaicoSvg.waitFor({ state: 'visible', timeout: 15000 });
    const mosaicoBox = await mosaicoSvg.boundingBox();
    expect(mosaicoBox).not.toBeNull();
    expect(mosaicoBox.width).toBeGreaterThan(200);
    expect(mosaicoBox.height).toBeGreaterThan(200);

    await expect(mosaicoRoot.locator('rect[width="190"][height="190"][rx="28"]')).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'CO5300 480x480' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'CST9220 Touch' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'AI button' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'panel' })).toBeVisible();
    await expect(mosaicoRoot.locator('text', { hasText: 'motor' })).toBeVisible();

    // Verify placing openhw-esp32mosaico does NOT auto-create .ino or libraries.txt in Explorer
    await expect(page.locator('text=mosaico1.ino')).toHaveCount(0);
    await expect(page.locator('text=libraries.txt')).toHaveCount(0);

    // Direct canvas touch on the AMOLED rect -> TOUCH (x, y) -> capture screenshot -> release
    const amoledScreen = mosaicoRoot.locator('[data-mosaico-screen="true"]');
    await expect(amoledScreen).toBeVisible();
    const screenBox = await amoledScreen.boundingBox();
    expect(screenBox).not.toBeNull();
    await page.mouse.move(screenBox.x + screenBox.width / 2, screenBox.y + screenBox.height / 2);
    await page.mouse.down();
    await expect(mosaicoRoot.locator('text', { hasText: 'TOUCH (' })).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
    await page.mouse.up();

    // AI button click
    const aiBtn = mosaicoRoot.locator('text', { hasText: 'AI button' });
    const aiBox = await aiBtn.boundingBox();
    expect(aiBox).not.toBeNull();
    await page.mouse.click(aiBox.x + aiBox.width / 2, aiBox.y + aiBox.height / 2);

    const canRoot = page.locator('#comp-master-can1:not([data-thumb-id])').last();
    const canSvg = canRoot.locator('svg').first();
    await canSvg.waitFor({ state: 'visible', timeout: 15000 });
    const canBox = await canSvg.boundingBox();
    expect(canBox).not.toBeNull();
    expect(canBox.width).toBeGreaterThan(50);
    expect(canBox.height).toBeGreaterThan(30);
    await expect(canRoot.locator('text', { hasText: 'CAN1' })).toBeVisible();
    await expect(canRoot.locator('text', { hasText: 'TJA1050' })).toBeVisible();

    // Run openhw-esp32mosaico (auto-resolved to /api/firmware/esp32mosaico, zero .ino files)
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 12000,
      selectTelemetry: ['mosaico1'],
    }));

    console.log('MOSAICO_UI boxes:', JSON.stringify({ mosaicoBox, canBox }), 'verdictOk:', verdict.ok, 'serialLines:', verdict.serialLines, 'errors:', JSON.stringify(errors.slice(0, 5)));
    expect(errors).toEqual([]);
    expect(verdict.ok).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});
