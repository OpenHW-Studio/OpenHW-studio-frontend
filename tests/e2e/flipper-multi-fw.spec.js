import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6';

const FLIPPER_FIRMWARES = [
  { id: 'flipper-zero', label: 'Official 1.5.1', url: '/api/firmware/flipper-zero' },
  { id: 'flipper-momentum', label: 'Momentum', url: '/api/firmware/flipper-momentum' },
  { id: 'flipper-unleashed', label: 'Unleashed', url: '/api/firmware/flipper-unleashed' },
  { id: 'flipper-rogue', label: 'RogueMaster', url: '/api/firmware/flipper-rogue' },
];

test.describe('Flipper Zero multi-firmware support', () => {
  test.setTimeout(300000);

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

  test('lists all 4 Flipper firmwares in BoardConfigModal and boots each with live LCD + buttons', async ({ page }) => {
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

    // Place openhw-flipper-zero and verify BoardConfigModal lists all 4 firmwares
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'flipper1', type: 'openhw-flipper-zero', attrs: {}, x: 180, y: 120 }],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);

    const cfgBtn = page.locator('[data-testid="board-config-btn-flipper1"]');
    await cfgBtn.click({ force: true });
    await page.locator('[data-testid="board-config-tab-firmware"]').click();
    const fwSelect = page.locator('[data-testid="board-firmware-select"]');
    await expect(fwSelect).toBeVisible({ timeout: 10000 });
    const optionTexts = await fwSelect.locator('option').allTextContents();
    for (const fw of FLIPPER_FIRMWARES) {
      expect(optionTexts.some((t) => t.includes(fw.label))).toBe(true);
    }
    await page.getByRole('button', { name: 'Cancel' }).click();

    const results = [];
    for (const fw of FLIPPER_FIRMWARES) {
      await page.evaluate((url) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'flipper1', type: 'openhw-flipper-zero', attrs: { firmware: url }, x: 180, y: 120 }],
        wires: [],
        code: '',
      }), fw.url);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 25000,
        selectTelemetry: ['flipper1'],
      }));
      expect(verdict.ok).toBe(true);

      const getLcdPath = () => page.evaluate(() => {
        const host = document.querySelector('#comp-master-flipper1:not([data-thumb-id])') || document.querySelector('#comp-master-flipper1');
        const paths = host ? Array.from(host.querySelectorAll('svg path')) : [];
        let best = '';
        for (const p of paths) {
          const d = p.getAttribute('d') || '';
          if (d.length > best.length) best = d;
        }
        return best;
      });
      const lcdBefore = await getLcdPath();

      // Click & hold [data-flipper-btn="BACK"] (dismisses "No Factory Keys Found" if shown) then [data-flipper-btn="OK"]
      for (const btnName of ['BACK', 'OK']) {
        const box = await page.evaluate((b) => {
          const host = document.querySelector('#comp-master-flipper1:not([data-thumb-id])') || document.querySelector('#comp-master-flipper1');
          const el = host?.querySelector(`[data-flipper-btn="${b}"]`);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }, btnName);
        expect(box).not.toBeNull();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(300);
        await page.mouse.up();
        await page.waitForTimeout(1200);
      }
      const lcdAfter = await getLcdPath();
      const lcdChanged = lcdBefore !== lcdAfter;

      const fLive = verdict.liveOop?.flipper1 || {};
      const speedBadge = await page.evaluate(() => {
        const m = (document.body?.innerText || '').match(/flipper1:\s*(\d+)%/i);
        return m ? Number(m[1]) : null;
      });
      await page.screenshot({ path: `${ARTIFACT_DIR}/flipper-fw-${fw.id}.png`, fullPage: true, animations: 'disabled', timeout: 15000 });

      const row = {
        id: fw.id,
        displayOn: Boolean(fLive.displayOn),
        vramFillPercent: Number(fLive.vramFillPercent ?? 0),
        serialLines: Number(verdict.serialLines ?? 0),
        speedPct: speedBadge,
        lcdChanged,
      };
      results.push(row);
      console.log('FLIPPER_FW_RESULT:', JSON.stringify(row));
      expect(row.displayOn).toBe(true);
      expect(row.vramFillPercent).toBeGreaterThan(0);
      expect(row.lcdChanged).toBe(true);

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(800);
    }

    console.log('FLIPPER_MULTI_FW_SUMMARY:', JSON.stringify(results));
    expect(errors).toEqual([]);
  });
});

