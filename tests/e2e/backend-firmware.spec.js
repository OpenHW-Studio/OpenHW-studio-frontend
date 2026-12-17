import { test, expect } from '@playwright/test';

test.describe('Backend /api/firmware prebuilt boot (no compile)', () => {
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

  test('openhw-flipper-zero boots /api/firmware/flipper-zero without compiling', async ({ page }) => {
    let compileCalled = false;
    page.on('request', (req) => {
      if (req.url().includes('/api/compile')) compileCalled = true;
    });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'fz1', type: 'openhw-flipper-zero', attrs: { firmware: '/api/firmware/flipper-zero' }, x: 180, y: 140 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);
    await expect(page.locator('text=fz1.ino')).toHaveCount(0);
    await expect(page.locator('text=libraries.txt')).toHaveCount(0);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 35000,
      serialNeedle: 'FuriHal',
    }));
    console.log('BACKEND_FW flipper verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines, 'compileCalled:', compileCalled);
    console.log('BACKEND_FW flipper serial:', String(verdict.serial || '').slice(0, 400));

    expect(compileCalled).toBe(false);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('FuriHal');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });

  test('openhw-esp32mosaico resolves defaultFirmware /api/firmware/esp32mosaico without compiling', async ({ page }) => {
    let compileCalled = false;
    let firmwareReqUrl = '';
    page.on('request', (req) => {
      if (req.url().includes('/api/compile')) compileCalled = true;
      if (req.url().includes('/api/firmware/esp32mosaico')) firmwareReqUrl = req.url();
    });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const listRes = await page.evaluate(async () => {
      const r = await fetch('/api/firmware').catch(() => null);
      if (!r || !r.ok) return { ok: false, items: [] };
      const j = await r.json().catch(() => []);
      const items = Array.isArray(j) ? j : (Array.isArray(j?.firmware) ? j.firmware : []);
      return { ok: true, items };
    });
    const hasMosaico = listRes.items.some((it) => it?.id === 'esp32mosaico');

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mosaico1', type: 'openhw-esp32mosaico', attrs: {}, x: 160, y: 120 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);
    await expect(page.locator('text=mosaico1.ino')).toHaveCount(0);
    await expect(page.locator('text=libraries.txt')).toHaveCount(0);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 12000,
    }));
    console.log('BACKEND_FW mosaico hasMosaico:', hasMosaico, 'firmwareReqUrl:', firmwareReqUrl, 'compileCalled:', compileCalled, 'ok:', verdict.ok);
    expect(compileCalled).toBe(false);
    expect(verdict.ok).toBe(true);
    if (hasMosaico) {
      expect(firmwareReqUrl).toContain('/api/firmware/esp32mosaico');
    }

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});
