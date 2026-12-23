import { test, expect } from '@playwright/test';

test.describe('ESP32-Mosaico touchscreen rapid-click stress test', () => {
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

  test('survives 35+ rapid clicks and drags on Mosaico touchscreen without crashing', async ({ page }) => {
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

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: {}, x: 180, y: 120 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);

    // Boot Vibe Mode and wait for "Choose Your Language" screen
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      selectTelemetry: ['mosaico1'],
    }));
    expect(verdict.ok).toBe(true);
    const mLive = verdict.liveOop?.mosaico1 || {};
    expect(Boolean(mLive.displayOn)).toBe(true);
    expect(Number(mLive.written ?? 0)).toBeGreaterThanOrEqual(700000);

    const scrRect = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      const host = c?.closest('[id^="comp-master-"]') || document.querySelector('#comp-master-mosaico1');
      const r = host?.querySelector('[data-mosaico-screen="true"]')?.getBoundingClientRect();
      return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
    });
    expect(scrRect).not.toBeNull();

    // Fire 35 rapid clicks + drags (10-25ms apart) across varying coordinates
    for (let i = 0; i < 35; i++) {
      const fx = 0.2 + ((i * 17) % 60) / 100;
      const fy = 0.2 + ((i * 23) % 60) / 100;
      const x = scrRect.x + scrRect.width * fx;
      const y = scrRect.y + scrRect.height * fy;
      await page.mouse.move(x, y);
      await page.mouse.down();
      if (i % 3 === 0) {
        await page.waitForTimeout(10);
        await page.mouse.move(x + 14, y + 10);
      }
      await page.waitForTimeout(15);
      await page.mouse.up();
      await page.waitForTimeout(15);
    }

    await page.waitForTimeout(2000);

    // Verify UI, canvas, and worker are still responsive after the rapid-touch storm
    const after = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      const okE2E = Boolean(window.OpenHWE2E);
      let nonZero = 0;
      if (c && c.width > 0 && c.height > 0) {
        const ctx = c.getContext('2d');
        if (ctx) {
          const d = ctx.getImageData(0, 0, c.width, c.height).data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 15 || d[i + 1] > 15 || d[i + 2] > 15) nonZero++;
          }
        }
      }
      return { okE2E, nonZero, canvasW: c?.width ?? 0, canvasH: c?.height ?? 0 };
    });

    console.log('TOUCH_STRESS_RESULT:', JSON.stringify({ after, errors }));
    expect(after.okE2E).toBe(true);
    expect(after.canvasW).toBeGreaterThan(0);
    expect(after.nonZero).toBeGreaterThan(100);
    expect(errors).toEqual([]);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(500);
  });
});

