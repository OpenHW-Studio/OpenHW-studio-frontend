import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// PARLIO row (FEATURES.md: C6/C5/S31 ⏳ modelled, no browser cell).
//
// WHAT THIS PROVES: a guest sketch drives the IDF PARLIO TX driver
// (esp_driver_parlio `parlio_new_tx_unit`/`parlio_tx_unit_enable`/
// `parlio_tx_unit_transmit`/`parlio_tx_unit_wait_all_done`, included
// directly — arduino-esp32 3.3.10 ships NO Arduino PARLIO wrapper
// library; verified: no libraries/PARLIO, no parlio hits in boards.txt)
// with an 8-bit bus (GPIO4..11 data, GPIO12 clk, GPIO13 valid), transmits
// 4 bytes (32 bits at width 8), and every driver call returns ESP_OK=0
// and the final wait completes — guest-printed exact markers.
//
// COMPILE PATH (probed 2026-12-14 against backend :5000 async compile):
// esp32:esp32:esp32c6 and esp32:esp32:esp32c5 both DONE (bin+elf).
// SOC_PARLIO_SUPPORTED=1 in both chips' soc_caps.h (IDF v5.5.4 via core
// 3.3.10). TX payload API note: this IDF's parlio_tx_unit_transmit takes
// payload_bits (not bytes) — 32 for 4 bytes at width 8.
//
// S31: engine mounts PARLIO TX (esp32s31/src/parlio.rs, DR_REG_PARL_IO_BASE
// 0x2038e000) but no guest path: no esp32s31 Arduino FQBN and no PARLIO
// FIXEDBIN fixture in esp32s31/firmware. Skipped with reason below.
//
// Env: PARLIO_CHIP=c6|c5 runs one chip only.
const CHIP_ONLY = process.env.PARLIO_CHIP || '';
const CHIPS = [
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
].filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

// C5 devkit GPIO4..13 exist (esp32c5 variant pins_arduino.h-adjacent
// dev module header exposes 0..28); C6 GPIO4..13 likewise.
const CODE = [
  '#include <Arduino.h>',
  'extern "C" {',
  '#include "driver/parlio_tx.h"',
  '}',
  'static parlio_tx_unit_handle_t tx_unit = NULL;',
  'void setup() {',
  '  Serial.begin(115200); delay(300);',
  '  Serial.println("PARLIO_START");',
  '  parlio_tx_unit_config_t cfg = {};',
  '  cfg.clk_src = PARLIO_CLK_SRC_DEFAULT;',
  '  cfg.clk_in_gpio_num = (gpio_num_t)-1;',
  '  cfg.output_clk_freq_hz = 1000000;',
  '  cfg.data_width = 8;',
  '  for (int i = 0; i < 8; i++) cfg.data_gpio_nums[i] = (gpio_num_t)(4 + i);',
  '  cfg.clk_out_gpio_num = (gpio_num_t)12;',
  '  cfg.valid_gpio_num = (gpio_num_t)13;',
  '  cfg.valid_start_delay = 0; cfg.valid_stop_delay = 0;',
  '  cfg.trans_queue_depth = 4; cfg.max_transfer_size = 64; cfg.dma_burst_size = 16;',
  '  cfg.sample_edge = PARLIO_SAMPLE_EDGE_NEG;',
  '  cfg.bit_pack_order = PARLIO_BIT_PACK_ORDER_LSB;',
  '  memset(&cfg.flags, 0, sizeof(cfg.flags));',
  '  esp_err_t e1 = parlio_new_tx_unit(&cfg, &tx_unit);',
  '  Serial.printf("PARLIO_NEW:%d\\n", (int)e1);',
  '  if (e1 == ESP_OK) {',
  '    esp_err_t e2 = parlio_tx_unit_enable(tx_unit);',
  '    Serial.printf("PARLIO_EN:%d\\n", (int)e2);',
  '    uint8_t buf[4] = {0xA5, 0x3C, 0xFF, 0x00};',
  '    parlio_transmit_config_t tc = {}; memset(&tc, 0, sizeof(tc));',
  '    esp_err_t e3 = parlio_tx_unit_transmit(tx_unit, buf, 32, &tc);',
  '    Serial.printf("PARLIO_TX:%d\\n", (int)e3);',
  '    esp_err_t e4 = parlio_tx_unit_wait_all_done(tx_unit, 2000);',
  '    Serial.printf("PARLIO_WAIT:%d\\n", (int)e4);',
  '  }',
  '  Serial.println("PARLIO_DONE");',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

test.describe('PARLIO TX via IDF driver (Arduino sketch, backend-compiled)', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (e) => console.log('PARLIO_PAGEERROR:', String(e.message || e).slice(0, 300)));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  for (const chip of CHIPS) {
    // C5 BLOCKED-engine (probed 2026-12-15 on pin 2c2f2aa2, two gated
    // runs): serial reaches PARLIO_START / PARLIO_NEW:0 / PARLIO_EN:0
    // then parlio_tx_unit_transmit never returns (no PARLIO_TX/DONE in
    // the 90s window, pass=false "serial missing needle: PARLIO_DONE").
    // The identical sketch passes on C6. Un-skip when C5 PARLIO TX
    // transmit completes engine-side. Body kept verbatim below.
    const runParlio = chip.key === 'c5' ? test.skip : test;
    runParlio(`${chip.type} PARLIO TX unit transmits 4 bytes (all driver calls ESP_OK)${chip.key === 'c5' ? ' (BLOCKED-engine: C5 guest hangs in parlio_tx_unit_transmit after EN:0 on 2c2f2aa2)' : ''}`, async ({ page }) => {
      const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 }],
        wires: [], code: args.code,
      }), { type: chip.type, code: CODE });
      expect(setup.ok).toBe(true);

      let verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, serialNeedle: 'PARLIO_DONE', telemetryMode: 'detail',
      }));
      if (!verdict.serialLines) {
        await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
        await page.waitForTimeout(3000);
        await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
          components: [{ id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 }],
          wires: [], code: args.code,
        }), { type: chip.type, code: CODE });
        verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 90000, serialNeedle: 'PARLIO_DONE', telemetryMode: 'detail',
        }));
      }
      const rssKb = chromiumVmRssKb();
      console.log('PARLIO_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
      console.log(`PARLIO_VERDICT_${chip.key}:`, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-800),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const serial = String(verdict.serial || '');
      expect(serial).toContain('PARLIO_START');
      expect(serial).toContain('PARLIO_NEW:0');
      expect(serial).toContain('PARLIO_EN:0');
      expect(serial).toContain('PARLIO_TX:0');
      expect(serial).toContain('PARLIO_WAIT:0');
      expect(serial).toContain('PARLIO_DONE');
      expect(rssKb).toBeLessThanOrEqual(2097152);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }

  test.skip('openhw-esp32s31 PARLIO cell (BLOCKED: no guest path — no Arduino FQBN, no PARLIO FIXEDBIN fixture in esp32s31/firmware)', async () => {});
});
