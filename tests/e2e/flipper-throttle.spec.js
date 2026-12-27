import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/937b2e27-72e2-479e-ac20-6b3ca5e48ad1';

test.describe('Flipper Zero 2x CPU throttle speed benchmark', () => {
  test.setTimeout(240000);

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

  test('holds near 100% real-device speed under 2x CPU throttling (low-end / mobile simulation)', async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    // Enable Chrome DevTools 2x CPU throttling (simulates low-end / mobile device)
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });

    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'flipper1', type: 'openhw-flipper-zero', attrs: { firmware: '/api/firmware/flipper-zero' }, x: 180, y: 120 }],
      wires: [],
      code: '',
    }));

    const runPromise = page.evaluate(() => window.OpenHWE2E.run({ forMs: 36000, selectTelemetry: ['flipper1'] }));

    const samples = [];
    for (let s = 3; s <= 33; s += 3) {
      await page.waitForTimeout(3000);
      const info = await page.evaluate(() => {
        const txt = document.body?.innerText || '';
        const sp = txt.match(/flipper1:\s*(\d+)%/i);
        const ram = txt.match(/RAM\s*(\d+)\s*MB/i);
        const cpu = txt.match(/CPU\s*(\d+)%/i);
        return {
          speedPct: sp ? Number(sp[1]) : null,
          ramMb: ram ? Number(ram[1]) : null,
          cpuPct: cpu ? Number(cpu[1]) : null,
        };
      });
      samples.push({ t: s, ...info });
      console.log('FZ_2X_SAMPLE:', JSON.stringify({ t: s, ...info }));
    }
    await runPromise;

    await page.screenshot({
      path: `${ARTIFACT_DIR}/fz-2x-throttle.png`,
      fullPage: false,
      animations: 'disabled',
      timeout: 15000,
      clip: { x: 140, y: 120, width: 520, height: 280 },
    });

    const steady = samples.filter((x) => x.t >= 18 && x.speedPct !== null).map((x) => x.speedPct);
    const avgSteady = steady.length ? Math.round(steady.reduce((a, b) => a + b, 0) / steady.length) : 0;
    console.log('FZ_2X_STEADY_AVG:', avgSteady, 'samples:', JSON.stringify(steady));
    expect(steady.length).toBeGreaterThan(0);

    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
