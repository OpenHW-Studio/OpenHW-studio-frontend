import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// UNO R4 cells (Minima + WiFi dual-engine). Compile responses are
// intercepted with locally arduino-cli-built .bin artifacts
// (fixtures compiled in the harness shell before playwright runs):
//   arduino-cli compile --fqbn arduino:renesas_uno:minima \
//     --output-dir /tmp/uno-r4-e2e/minima tests/e2e/fixtures/uno-r4-blink
//   arduino-cli compile --fqbn arduino:renesas_uno:unor4wifi \
//     --output-dir /tmp/uno-r4-e2e/wifi  tests/e2e/fixtures/uno-r4-blink
// (same sketch source; WiFi cell uses uno-r4-wifi.ino instead).
const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = {
  minima: process.env.UNO_R4_MINIMA_BIN || '/tmp/uno-r4-e2e/minima/uno-r4-blink.ino.bin',
  wifi: process.env.UNO_R4_WIFI_BIN || '/tmp/uno-r4-e2e/wifi/uno-r4-wifi.ino.bin'
};

function interceptCompile(page, binPath) {
  const b64 = fs.readFileSync(binPath).toString('base64');
  // Anchored to the compiler API: '**/compile/**' would also match
  // Vite's own /src/compile/* module loads and break app mount.
  return page.route('**/api/compile**', async (route) => {
    const url = route.request().url();
    const fulfill = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/compile/async')) return fulfill({ jobId: 'uno-r4-test' });
    if (url.includes('/compile/jobs/')) return fulfill({ status: 'done', result: { hex: b64, buildId: 'uno-r4-test' } });
    if (url.includes('/compile')) return fulfill({ hex: b64, buildId: 'uno-r4-test' });
    return route.continue();
  });
}

async function runCell(page, { type, code, needle, binPath, forMs = 20000 }) {
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
  });
  page.on('pageerror', (err) => console.log('UNO-PAGEERROR:', String(err).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await interceptCompile(page, binPath);
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(2000);
  const setup = await page.evaluate(({ t, c }) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'uno1', type: t, attrs: {}, x: 100, y: 100 }],
    wires: [],
    code: c
  }), { t: type, c: code });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(({ ms, n }) => window.OpenHWE2E.run({ forMs: ms, serialNeedle: n }), { ms: forMs, n: needle });
  console.log(`UNO-R4 ${type}:`, JSON.stringify({
    pass: verdict.pass, reasons: verdict.reasons,
    head: (verdict.serial || '').slice(0, 120)
  }));
  expect(verdict.pass).toBe(true);
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1500);
}

const BLINK_CODE = 'void setup(){Serial.begin(115200);pinMode(13,OUTPUT);Serial.println("UNO_R4_READY");}void loop(){digitalWrite(13,HIGH);Serial.println("UNO_R4_TICK");delay(500);digitalWrite(13,LOW);delay(500);}';

test.describe('uno r4', () => {
  test.setTimeout(300000);
  test('minima boots + serial ticks', async ({ page }) => {
    test.skip(!fs.existsSync(BIN.minima), 'minima bin fixture not built');
    await runCell(page, {
      type: 'openhw-uno-r4-minima', code: BLINK_CODE,
      needle: 'UNO_R4_TICK', binPath: BIN.minima
    });
  });
  test('wifi boots + scan/connect/http (dual-engine)', async ({ page }) => {
    test.skip(!fs.existsSync(BIN.wifi), 'wifi bin fixture not built');
    // uno-r4-wifi.ino: scan -> WiFi.begin -> HTTP GET 127.0.0.1:18765.
    // The browser FetchGateway maps the TCP exchange onto fetch().
    await runCell(page, {
      type: 'openhw-uno-r4-wifi', code: 'void setup(){} void loop(){}',
      needle: 'ALL-DONE', binPath: BIN.wifi, forMs: 45000
    });
  });
});
