import { test, expect } from '@playwright/test';

async function measureEsp32Mode(page, mode) {
  await page.addInitScript((m) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', m);
  }, mode);
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

  await page.evaluate(async () => {
    await window.OpenHWE2E.setupCircuit({
      components: [{ id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: 'void setup(){ Serial.begin(115200); }\nvoid loop(){ delay(100); }\n',
    });
  });

  const runPromise = page.evaluate(() => window.OpenHWE2E.run({ forMs: 12000 }));
  await page.waitForSelector('[data-speed-pill]', { timeout: 60000 });

  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(1500);
    const sample = await page.evaluate(() => {
      const el = document.querySelector('[data-speed-pill]');
      return el ? el.textContent : null;
    });
    if (sample) samples.push(sample);
  }

  const runResult = await runPromise;
  const compileSource = await page.evaluate(() => window.__openhwLastCompileResult?.compileSource || null);
  const workerAlive = await page.evaluate(async () => {
    const { compileWorkerIsRunning } = await import('/src/compile/compileClient.js');
    return compileWorkerIsRunning();
  });

  return { mode, compileSource, workerAlive, ok: runResult?.ok, samples };
}

test('ESP32 A/B emulation speed: backend vs browser compile mode', async ({ page }) => {
  test.setTimeout(180000);
  const backend = await measureEsp32Mode(page, 'backend');
  console.log('[ESP32 A/B] backend:', JSON.stringify(backend));
  expect(backend.ok).toBe(true);
  expect(backend.compileSource).toBe('backend');

  const browser = await measureEsp32Mode(page, 'browser');
  console.log('[ESP32 A/B] browser:', JSON.stringify(browser));
  expect(browser.ok).toBe(true);
  expect(browser.compileSource).toBe('browser');
  expect(browser.workerAlive).toBe(false);
});

