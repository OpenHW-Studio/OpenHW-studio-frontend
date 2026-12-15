import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// USB Serial/JTAG row (FEATURES.md #35 equivalent: S3/C3/C6/C5/S31/P4/H2 ⏳).
//
// WHAT THIS PROVES: the guest drives the USB-Serial/JTAG peripheral at
// register level (the same registers Arduino's HWCDC driver uses):
// CONF0 write/readback, EP1_CONF SERIAL_IN_EP_DATA_FREE, 12 TX bytes staged
// into EP1_REG, WR_DONE flush -> TX_DONE INT_RAW bit. All values are
// guest-read and printed on UART Serial, so the asserts are exact
// peripheral identity, not console echoes. Bases are the IDF v5.5.4
// DR_REG_USB_SERIAL_JTAG_BASE values (arduino-esp32 3.3.10 soc reg_base.h:
// S3 0x60038000, C3 0x60043000, C6/C5/H2 0x6000F000, P4 0x500D2000 =
// DR_REG_HPPERIPH1_BASE 0x500C0000 + 0x12000).
//
// SCOPE LIMITS (honest): the RX leg (host -> EP1 FIFO) has no wasm seam
// (no host_input export reaches UsbSerialJtag in the bridge), so RX echo
// is not asserted here. S31 has the engine mount (block 0x20391) but no
// guest firmware path (no Arduino FQBN; esp32s31/firmware carries no
// USJ fixture) — see the skipped S31 cell below.
//
// Env: USJ_CHIP=s3|c3|c6|c5|p4|h2 runs one chip only.
const CHIP_ONLY = process.env.USJ_CHIP || '';
const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', base: '0x60038000' },
  { key: 'c3', type: 'openhw-esp32c3', base: '0x60043000' },
  { key: 'c6', type: 'openhw-esp32c6', base: '0x6000F000' },
  { key: 'c5', type: 'openhw-esp32c5', base: '0x6000F000' },
  { key: 'p4', type: 'openhw-esp32p4', base: '0x500D2000' },
  { key: 'h2', type: 'openhw-esp32h2', base: '0x6000F000' },
].filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

function sketchFor(chip) {
  const tag = chip.key.toUpperCase();
  return [
    '#include <Arduino.h>',
    `static volatile uint32_t *const USJ_EP1 = (volatile uint32_t *)(${chip.base} + 0x0);`,
    `static volatile uint32_t *const USJ_EP1_CONF = (volatile uint32_t *)(${chip.base} + 0x4);`,
    `static volatile uint32_t *const USJ_INT_RAW = (volatile uint32_t *)(${chip.base} + 0x8);`,
    `static volatile uint32_t *const USJ_INT_ENA = (volatile uint32_t *)(${chip.base} + 0x10);`,
    `static volatile uint32_t *const USJ_CONF0 = (volatile uint32_t *)(${chip.base} + 0x18);`,
    'void setup() {',
    '  Serial.begin(115200); delay(300);',
    `  Serial.println("${tag}_USJ_READY");`,
    '  *USJ_INT_ENA = (1 << 2) | (1 << 3);',
    '  *USJ_CONF0 = 1;',
    '  Serial.printf("USJ_CONF0:%08x\\n", (unsigned)*USJ_CONF0);',
    '  Serial.printf("USJ_FREE:%u\\n", (unsigned)((*USJ_EP1_CONF >> 1) & 1));',
    '  const char *msg = "USJ-HELLO-42";',
    '  for (int i = 0; msg[i]; i++) *USJ_EP1 = (uint8_t)msg[i];',
    '  *USJ_EP1_CONF = 1;',
    '  delay(80);',
    '  Serial.printf("USJ_TXDONE:%u\\n", (unsigned)((*USJ_INT_RAW >> 3) & 1));',
    '  Serial.printf("USJ_RAW:%08x\\n", (unsigned)*USJ_INT_RAW);',
    '  Serial.println("USJ_DONE");',
    '}',
    'void loop() { delay(5000); }',
  ].join('\n');
}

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

test.describe('USB Serial/JTAG register TX path (guest-poked EP1/CONF0)', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (e) => console.log('USJ_PAGEERROR:', String(e.message || e).slice(0, 300)));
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
    const tag = chip.key.toUpperCase();
    test(`${chip.type} USJ CONF0 readback + EP1 TX_DONE after WR_DONE`, async ({ page }) => {
      const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 }],
        wires: [], code: args.code,
      }), { type: chip.type, code: sketchFor(chip) });
      expect(setup.ok).toBe(true);

      let verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, serialNeedle: 'USJ_DONE', telemetryMode: 'detail',
      }));
      if (!verdict.serialLines) {
        // Empty-serial retry only (backend compile starvation precedent);
        // a booted guest that never reaches USJ_DONE is a real failure.
        await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
        await page.waitForTimeout(3000);
        await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
          components: [{ id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 }],
          wires: [], code: args.code,
        }), { type: chip.type, code: sketchFor(chip) });
        verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 90000, serialNeedle: 'USJ_DONE', telemetryMode: 'detail',
        }));
      }
      const rssKb = chromiumVmRssKb();
      console.log('USJ_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
      console.log(`USJ_VERDICT_${chip.key}:`, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-800),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const serial = String(verdict.serial || '');
      expect(serial).toContain(`${tag}_USJ_READY`);
      expect(serial).toContain('USJ_CONF0:00000001');
      expect(serial).toContain('USJ_FREE:1');
      expect(serial).toContain('USJ_TXDONE:1');
      expect(serial).toContain('USJ_DONE');
      expect(rssKb).toBeLessThanOrEqual(2097152);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }

  // S31: engine mounts UsbSerialJtag (esp32s31 periph block 0x20391,
  // src::USB_SERIAL_JTAG=2) but there is no guest path for THIS
  // register-TX cell in the browser: no esp32s31 FQBN in arduino-esp32
  // 3.3.10 boards.txt, and esp32s31/firmware carries no dedicated USJ
  // stimulus fixture (hello/lcd/mosaico/sdmmc/sdspi/wifi only). Note the
  // s31-wifi_softap/s31-wifi_station fixtures do use the USJ as their
  // IDF console (engine firmware README) — a console-boot cell on those
  // is a follow-up once they are FE-committed like the other S31
  // fixtures; it would not prove the EP1/CONF0 staging asserted here.
  test.skip('openhw-esp32s31 USJ cell (BLOCKED: no guest firmware path — no FQBN, no USJ FIXEDBIN fixture)', async () => {});
});
