import { test, expect } from '@playwright/test';

// PSRAM browser cells (FEATURES.md PSRAM row): the sketch is compiled
// with the Arduino PSRAM menu option on (board attr fqbnOpts:
// 'PSRAM=opi' on esp32s3, 'PSRAM=enabled' on classic esp32 — the
// esp32cam/esp32sc board types compile as plain esp32), so the core
// boots PSRAM up itself; the guest then also calls esp_psram_init
// (printed, idempotent when already up) and allocates a 256 KiB
// SPIRAM heap buffer, writes a sparse pseudo-random pattern and reads
// every sampled byte back. Printed readbacks are the measured truth:
// FOUND0/PSRAM_INIT/FOUND1/PSRAM_SIZE/PTR plus mismatch count.
// (A raw window dereference without guest MMU/SPI1 init faults
// StoreProhibited in-engine — proven by the first version of this
// spec: EXCVADDR=0x3f800000 crash loop — so the stimulus goes through
// the real init path instead.)
// S3 runner config sizes 2 MiB backing; CAM 4 MiB. Classic
// cells pass psramMb:'4' board attr (runner opt-in override; engine
// classic accepts 0|4). SC is the same classic silicon via
// openhw-esp32sc.
// S3 coherence (fixed engine-side 2026-12-14, in the repin batch):
// a 2 MiB request has no MR2 density code (octal densities start at
// 4 MiB), so the engine now rounds the backing UP to the smallest
// coded chip — the guest reports PSRAM_SIZE=4194304, not 2097152,
// and the pre-fix 8 MiB MR2 claim faulted inside window pages past
// the backing (StoreProhibited in tlsf_create_with_pool). The s3
// cell was test.skip until the bridge passed that fix; un-skipped
// on pin f09555bf (2026-12-14 sweep) with the corrected 4194304
// expectation — must print FOUND1=1 / PSRAM_SIZE=4194304 /
// PSRAM_BAD:0 or the failure is pinpointed, never loosened.

const CODE = [
  '#include <Arduino.h>',
  '#include "esp_psram.h"',
  '#include "esp_heap_caps.h"',
  'static uint8_t pat(uint32_t i){ return (uint8_t)((i * 2654435761u >> 24) ^ (i >> 3) ^ 0xA5u); }',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("PSRAM_READY");',
  '  Serial.print("FOUND0="); Serial.println(psramFound() ? 1 : 0);',
  '  esp_err_t e = esp_psram_init();',
  '  Serial.print("PSRAM_INIT="); Serial.println((int)e);',
  '  Serial.print("FOUND1="); Serial.println(psramFound() ? 1 : 0);',
  '  Serial.print("PSRAM_SIZE="); Serial.println((unsigned long)ESP.getPsramSize());',
  '  uint8_t *p = (uint8_t*)heap_caps_malloc(256*1024, MALLOC_CAP_SPIRAM);',
  '  Serial.print("PSRAM_PTR=0x"); Serial.println(p ? (uint32_t)p : 0, HEX);',
  '  if(!p){ Serial.println("PSRAM_BAD:-1"); Serial.println("PSRAM_DONE"); return; }',
  '  for(uint32_t i=0;i<256*1024;i+=4096){ p[i]=pat(i); p[i+2048]=pat(i+2048); }',
  '  int bad=0;',
  '  for(uint32_t i=0;i<256*1024;i+=4096){ if(p[i]!=pat(i)) bad++; if(p[i+2048]!=pat(i+2048)) bad++; }',
  '  Serial.print("PSRAM_BAD:"); Serial.println(bad);',
  '  Serial.println("PSRAM_DONE");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n') + '\n';

const CELLS = [
  // Un-skipped on pin f09555bf: engine coherence fix (MR2 claim
  // rounds 2 MiB -> 4 MiB backing) is in the pinned bridge.
  { key: 's3', type: 'openhw-esp32s3', attrs: { fqbnOpts: 'PSRAM=opi' }, expectSize: '4194304' },
  { key: 'cam', type: 'openhw-esp32-cam', attrs: { fqbnOpts: 'PSRAM=enabled' }, expectSize: '4194304' },
  { key: 'esp32', type: 'openhw-esp32', attrs: { psramMb: '4', fqbnOpts: 'PSRAM=enabled' }, expectSize: '4194304' },
  { key: 'sc', type: 'openhw-esp32sc', attrs: { psramMb: '4', fqbnOpts: 'PSRAM=enabled' }, expectSize: '4194304' },
];
const ONLY = process.env.ESP32SIM_PSRAM_ONLY || '';
const CASES = ONLY ? CELLS.filter((c) => c.key === ONLY) : CELLS;

for (const cell of CASES) {
  test.describe(`PSRAM (${cell.key})`, () => {
    test.setTimeout(300000);
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
    });

    (cell.skip ? test.skip : test)(`${cell.type} runtime-init PSRAM pattern write/readback`, async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      page.on('pageerror', (e) => console.log('PSRAM_PAGEERROR:', String(e.message || e).slice(0, 300)));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
      const setup = await page.evaluate(({ code, type, attrs }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs, x: 100, y: 100 }],
        wires: [],
        code,
      }), { code: CODE, type: cell.type, attrs: cell.attrs });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, selectTelemetry: [], serialNeedle: 'PSRAM_DONE', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log(`PSRAM-${cell.key} verdict:`, JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
      console.log(`PSRAM-${cell.key} serial:`, (verdict.serial || '').slice(0, 600));
      const serial = verdict.serial || '';
      expect(serial).toContain('FOUND1=1');
      expect(serial).toContain(`PSRAM_SIZE=${cell.expectSize}`);
      expect(serial).toContain('PSRAM_BAD:0');
      expect(serial).toContain('PSRAM_DONE');
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  });
}
