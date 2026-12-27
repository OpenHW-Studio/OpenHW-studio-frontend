import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6';

test.describe('ESP32-Mosaico speed + UI navigation benchmark', () => {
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

  test('measures speed % across Vibe Mode & Tactility OS v0.8.0 UI navigation', async ({ page }) => {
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

    const rows = [];
    const tStart = Date.now();

    const sampleBadges = async (firmware, stage) => {
      const snap = await page.evaluate(() => {
        const text = document.body?.innerText || '';
        const spdM = text.match(/mosaico1:\s*(\d+)%/i);
        const cpuM = text.match(/CPU\s*(\d+)%/i);
        const simM = text.match(/\b(\d{2}:\d{2})\b/);
        const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
        let nonZero = 0;
        if (c && c.width > 0 && c.height > 0) {
          const ctx = c.getContext('2d');
          if (ctx) {
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 16) {
              if (d[i] > 15 || d[i + 1] > 15 || d[i + 2] > 15) nonZero++;
            }
          }
        }
        return {
          speedPct: spdM ? Number(spdM[1]) : null,
          cpuPct: cpuM ? Number(cpuM[1]) : null,
          simTime: simM ? simM[1] : null,
          nonZero,
        };
      });
      const row = {
        firmware,
        stage,
        speedPct: snap.speedPct,
        cpuPct: snap.cpuPct,
        simTime: snap.simTime,
        wallMs: Date.now() - tStart,
      };
      rows.push(row);
      return snap;
    };

    const tapScreenRel = async (fx, fy, holdMs = 350) => {
      const r = await page.evaluate(() => {
        const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
        const host = c?.closest('[id^="comp-master-"]') || document.querySelector('#comp-master-mosaico1');
        const b = host?.querySelector('[data-mosaico-screen="true"]')?.getBoundingClientRect();
        return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
      });
      expect(r).not.toBeNull();
      await page.mouse.move(r.x + r.width * fx, r.y + r.height * fy);
      await page.mouse.down();
      await page.waitForTimeout(holdMs);
      await page.mouse.up();
    };

    // 1. Vibe Mode (/api/firmware/esp32mosaico)
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: { firmware: '/api/firmware/esp32mosaico' }, x: 180, y: 120 },
      ],
      wires: [],
      code: '',
    }));

    const v1 = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 4000,
      selectTelemetry: ['mosaico1'],
    }));
    expect(v1.ok).toBe(true);
    await sampleBadges('vibe-mode', 'boot');

    // Wait for Language screen (written >= 700000 / canvas non-zero)
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      if (!c || c.width <= 0) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nz = 0;
      for (let i = 0; i < d.length; i += 64) {
        if (d[i] > 20 || d[i + 1] > 20 || d[i + 2] > 20) nz++;
      }
      return nz > 200;
    }, null, { timeout: 30000 });
    await page.waitForTimeout(2000);
    await sampleBadges('vibe-mode', 'language-idle');

    // Tap "English" (0.31, 0.58) -> Connect Wi-Fi
    await tapScreenRel(0.31, 0.58, 350);
    await page.waitForTimeout(3000);
    await sampleBadges('vibe-mode', 'after-english-wifi');

    // Tap "Skip ->" (top-right area around 0.80, 0.16)
    await tapScreenRel(0.80, 0.16, 350);
    await page.waitForTimeout(3000);
    await sampleBadges('vibe-mode', 'after-skip');
    await page.screenshot({ path: `${ARTIFACT_DIR}/mosaico-speed-vibe-final.png`, fullPage: true, animations: 'disabled', timeout: 15000 });

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);

    // 2. Tactility OS v0.8.0 (/api/firmware/esp32mosaico-tactility)
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: { firmware: '/api/firmware/esp32mosaico-tactility' }, x: 180, y: 120 },
      ],
      wires: [],
      code: '',
    }));

    const v2 = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 4000,
      selectTelemetry: ['mosaico1'],
    }));
    expect(v2.ok).toBe(true);
    await sampleBadges('tactility-0.8.0', 'boot');

    // Wait for Tactility Language screen
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas[data-mosaico-canvas="true"]');
      if (!c || c.width <= 0) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nz = 0;
      for (let i = 0; i < d.length; i += 64) {
        if (d[i] > 20 || d[i + 1] > 20 || d[i + 2] > 20) nz++;
      }
      return nz > 400;
    }, null, { timeout: 30000 });
    await page.waitForTimeout(2000);
    await sampleBadges('tactility-0.8.0', 'language-idle');

    // Tap "Continue" (bottom-center around 0.50, 0.87)
    await tapScreenRel(0.50, 0.87, 350);
    await page.waitForTimeout(3000);
    await sampleBadges('tactility-0.8.0', 'after-continue');
    await page.screenshot({ path: `${ARTIFACT_DIR}/mosaico-speed-tactility-final.png`, fullPage: true, animations: 'disabled', timeout: 15000 });

    console.log('MOSAICO_SPEED_TABLE:', JSON.stringify(rows));
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

