import { test, expect } from '@playwright/test';
import * as fs from 'fs';

test('enumerate catalog from running app', async ({ page }) => {
  test.setTimeout(180000);
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  const out = await page.evaluate(async () => {
    const res = { viaImport: null, error: null, keys: null };
    try {
      const mod = await import('/src/pages/simulationpage/utils/emulatorLoader.js');
      const cat = mod.LOCAL_CATALOG || [];
      res.viaImport = cat.map((g) => ({ group: g.group, items: (g.items || []).map((i) => i.type) }));
      res.keys = Object.keys(mod);
    } catch (e) {
      res.error = String(e && e.message || e);
    }
    return res;
  });
  console.log('CATALOG_PROBE:', JSON.stringify(out).slice(0, 2000));
  fs.writeFileSync('/tmp/opencode/f4-catalog-app.json', JSON.stringify(out, null, 2));
  // DOM palette fallback count
  const domCount = await page.evaluate(() => document.body.innerText.length);
  console.log('DOM text len', domCount);
  expect(out.viaImport || out.error).toBeTruthy();
});
