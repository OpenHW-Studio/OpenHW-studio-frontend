import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6';

test.describe('ESP32-Mosaico Vibe Mode UI navigation', () => {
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

  test('navigates Vibe Mode Language screen -> English tap -> AI button', async ({ page }) => {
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
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: {}, x: 180, y: 120 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);
    await expect(page.locator('text=mosaico1.ino')).toHaveCount(0);

    // Start Vibe Mode firmware and wait for initial "Choose Your Language" screen (written >= 700000)
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      selectTelemetry: ['mosaico1'],
    }));
    expect(verdict.ok).toBe(true);
    const mLive1 = verdict.liveOop?.mosaico1 || {};
    expect(Boolean(mLive1.displayOn)).toBe(true);
    expect(Number(mLive1.written ?? 0)).toBeGreaterThanOrEqual(700000);

    const readMosaicoState = () => page.evaluate(() => {
      const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
      const t = (Array.isArray(list) ? list : []).find((x) => x && x.id === 'mosaico1') || {};
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      let pixels = [];
      let nonZero = 0;
      if (c && c.width > 0 && c.height > 0) {
        const ctx = c.getContext('2d');
        if (ctx) {
          const d = ctx.getImageData(0, 0, c.width, c.height).data;
          pixels = Array.from(d);
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 15 || d[i + 1] > 15 || d[i + 2] > 15) nonZero++;
          }
        }
      }
      const serialEl = document.querySelector('[data-testid="serial-monitor"], .serial-output');
      return {
        written: Number(t?.custom?.written ?? t?.written ?? 0),
        nonZero,
        pixels,
        serialTail: serialEl ? String(serialEl.textContent || '').slice(-400) : '',
      };
    });

    const diffPercent = (a, b) => {
      if (!a.length || a.length !== b.length) return 100;
      let changed = 0;
      const total = a.length / 4;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) > 12 || Math.abs(a[i + 1] - b[i + 1]) > 12 || Math.abs(a[i + 2] - b[i + 2]) > 12) {
          changed++;
        }
      }
      return Math.round((changed / total) * 10000) / 100;
    };

    const s1 = await readMosaicoState();
    expect(s1.nonZero).toBeGreaterThan(100);
    await page.screenshot({ path: `${ARTIFACT_DIR}/mosaico-nav-1-lang.png`, fullPage: true, animations: 'disabled', timeout: 15000 });
    console.log('NAV_STEP_1_LANG:', JSON.stringify({ displayOn: mLive1.displayOn, written: mLive1.written, vramFillPercent: mLive1.vramFillPercent, nonZero: s1.nonZero }));

    // Fresh bounding box of [data-mosaico-screen="true"] -> tap "English" button (x ≈ 0.31, y ≈ 0.58)
    const rects = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      const host = c?.closest('[id^="comp-master-"]') || document.querySelector('#comp-master-mosaico1');
      const scr = host?.querySelector('[data-mosaico-screen="true"]')?.getBoundingClientRect();
      const ai = host?.querySelector('[data-mosaico-ai-btn="true"]')?.getBoundingClientRect();
      return {
        scr: scr ? { x: scr.x, y: scr.y, width: scr.width, height: scr.height } : null,
        ai: ai ? { x: ai.x, y: ai.y, width: ai.width, height: ai.height } : null,
      };
    });
    expect(rects.scr).not.toBeNull();
    expect(rects.ai).not.toBeNull();

    const engX = rects.scr.x + rects.scr.width * 0.31;
    const engY = rects.scr.y + rects.scr.height * 0.58;
    await page.mouse.move(engX, engY);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();

    // Wait for canvas pixels to change after tapping English
    await page.waitForFunction((prevPixels) => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      if (!c || c.width <= 0 || c.height <= 0) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      if (d.length !== prevPixels.length) return true;
      let changed = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (Math.abs(d[i] - prevPixels[i]) > 12 || Math.abs(d[i + 1] - prevPixels[i + 1]) > 12 || Math.abs(d[i + 2] - prevPixels[i + 2]) > 12) {
          changed++;
        }
      }
      return (changed / (d.length / 4)) > 0.01;
    }, s1.pixels, { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(1500);

    const s2 = await readMosaicoState();
    const diff12 = diffPercent(s1.pixels, s2.pixels);
    await page.screenshot({ path: `${ARTIFACT_DIR}/mosaico-nav-2-after-english.png`, fullPage: true, animations: 'disabled', timeout: 15000 });
    console.log('NAV_STEP_2_AFTER_ENGLISH:', JSON.stringify({
      engTap: { x: Math.round(engX), y: Math.round(engY) },
      writtenBefore: mLive1.written,
      writtenAfter: s2.written,
      pixelDiffPct: diff12,
      nonZero: s2.nonZero,
    }));

    // Press and hold AI button ~400ms then release
    const aiX = rects.ai.x + rects.ai.width / 2;
    const aiY = rects.ai.y + rects.ai.height / 2;
    await page.mouse.move(aiX, aiY);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();
    await page.waitForTimeout(3000);

    const s3 = await readMosaicoState();
    const diff23 = diffPercent(s2.pixels, s3.pixels);
    await page.screenshot({ path: `${ARTIFACT_DIR}/mosaico-nav-3-after-ai.png`, fullPage: true, animations: 'disabled', timeout: 15000 });
    console.log('NAV_STEP_3_AFTER_AI:', JSON.stringify({
      writtenBefore: s2.written,
      writtenAfter: s3.written,
      pixelDiffPct: diff23,
      nonZero: s3.nonZero,
    }));

    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(500);
  });
});
