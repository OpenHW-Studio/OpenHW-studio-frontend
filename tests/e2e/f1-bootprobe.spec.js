import { test, expect } from '@playwright/test';
test('boot probe', async ({ page }) => {
  test.setTimeout(180000);
  const logs = [];
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + String(e).slice(0, 400)));
  page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('WORKERERR')) logs.push('CONSOLE: ' + m.text().slice(0, 500)); });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
    const OrigWorker = window.Worker;
    window.Worker = function (...args) {
      const w = new OrigWorker(...args);
      w.addEventListener('error', (e) => { console.log('WORKERERR:', e.message || '', e.filename || '', e.lineno || ''); });
      return w;
    };
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 }).catch(() => logs.push('NO_E2E_HOOK'));
  await page.waitForTimeout(4000);
  const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'bp1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 }],
    wires: [],
    code: 'void setup(){Serial.begin(9600);Serial.println("HELLO_F1");}\nvoid loop(){Serial.println("TICK");delay(500);}\n',
  })).catch((e) => ({ err: String(e) }));
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 12000, serialNeedle: 'HELLO_F1', telemetryMode: 'detail' })).catch((e) => ({ err: String(e) }));
  console.log('SETUP:', JSON.stringify(setup).slice(0, 200));
  console.log('VERDICT:', JSON.stringify(verdict).slice(0, 500));
  console.log('LOGS:\n' + logs.slice(0, 15).join('\n'));
  expect(String(verdict.serial || '')).toContain('HELLO_F1');
});
