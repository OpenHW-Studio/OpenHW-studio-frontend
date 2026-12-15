import { test, expect } from '@playwright/test';

// Host-temperature seam cells: the board attr tempC (degrees C) is driven by
// the runner into the engine's TSENS model through
// esp32sim_bridge_temp_set (millidegrees; classic/S3/S31 models, raw8 =
// 128 + 2*(T-25) — 0.5 C per count, so 37.5 C lands exact at raw 153 and the
// guest-side conversion is asserted to ±1.0 C). The guest reads its die
// temperature through the Arduino core API temperatureRead() and prints it.
// Sweep-N1 (2026-12-15, pin 2c2f2aa2... = engine md 75adb3bf + rebuild;
// TSENS conversion fix 8729296c verified IN that base): + SC
// (openhw-esp32sc, engine board 'esp32') and CAM (openhw-esp32-cam, engine
// board 'ai-thinker-cam') cases — both ride the classic TSENS path. The S3
// case below was authored pre-repin (bec84da7: "Browser PASS verdict waits
// for the engine repin"); agent/sweep-c2 carries no separate temp-cell
// result (its esp32sim-temp.spec.js is byte-identical to md), so the S3
// case is run here on pin 2c2f2aa2 rather than duplicated elsewhere.
// Feature-detect FIRST: on a pinned wasm without the export (any pin before
// the temp-seam repin) the cell skips with reason instead of failing on the
// stub value; on a pin with the export it runs the full assertion.

const CODE = [
  '#include <Arduino.h>',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("TEMP_READY");',
  '}',
  'void loop(){',
  '  Serial.print("TEMP_C:");',
  '  Serial.println(temperatureRead(), 1);',
  '  delay(500);',
  '}',
].join('\n') + '\n';

const HOST_C = 37.5;
const CELLS = [
  { key: 'esp32', type: 'openhw-esp32' },
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'sc', type: 'openhw-esp32sc' },
  { key: 'cam', type: 'openhw-esp32-cam' },
];
const ONLY = process.env.ESP32SIM_TEMP_ONLY || '';
const CASES = ONLY ? CELLS.filter((c) => c.key === ONLY) : CELLS;

for (const cell of CASES) {
  test.describe(`host temperature seam (${cell.key})`, () => {
    test.setTimeout(300000);
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
    });

    test(`${cell.type} temperatureRead() tracks board tempC=37.5`, async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      page.on('pageerror', (e) => console.log('TEMP_PAGEERROR:', String(e.message || e).slice(0, 300)));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      // Pre-repin pins have no temp seam export: skip-with-reason (the runner
      // pump no-ops there by design). Repinned wasm runs the real cell.
      const hasTempExport = await page.evaluate(async () => {
        const res = await fetch('/wasm/esp32sim-bridge.wasm');
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        return WebAssembly.Module.exports(mod).some((e) => e.name === 'esp32sim_bridge_temp_set');
      });
      test.skip(!hasTempExport, 'pinned wasm lacks esp32sim_bridge_temp_set (pre-repin pin): host tempC seam lands with the repin');
      await page.waitForTimeout(2000);
      const setup = await page.evaluate(({ code, type, hostC }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs: { tempC: String(hostC) }, x: 100, y: 100 }],
        wires: [],
        code,
      }), { code: CODE, type: cell.type, hostC: HOST_C });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, selectTelemetry: [], serialNeedle: 'TEMP_C:', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log(`TEMP-${cell.key} verdict:`, JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
      console.log(`TEMP-${cell.key} serial:`, (verdict.serial || '').slice(0, 600));
      const serial = verdict.serial || '';
      const vals = [...serial.matchAll(/TEMP_C:(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
      console.log(`TEMP-${cell.key} values:`, JSON.stringify(vals.slice(0, 12)));
      expect(vals.length).toBeGreaterThan(0);
      expect(vals.some((v) => Math.abs(v - HOST_C) <= 1.0)).toBe(true);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  });
}
