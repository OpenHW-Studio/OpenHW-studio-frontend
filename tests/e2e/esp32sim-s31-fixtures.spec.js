import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// ESP32-S31 FIXEDBIN stimulus fixtures (engine docs/evidence/s31-fixtures/,
// branch agent/s31-fixtures base 34825441; IDF v6.1 guests, merged images
// bootloader@0x2000/ptable@0x8000/app@0x10000, flash 2 MiB). Copied here as
// FE-side assets with shas:
//   esp32s31-sdmmc-fixture.bin 3c8ce2ade0a4cd2beab17c1c87a1ae3234776110ca3c70066c71fbca94e1424d
//   esp32s31-sdspi-fixture.bin 15e6f8bcedd3073ede6ee772260240a55b1a4f901819d865f5207887dc0c2b4c
//   esp32s31-lcd-fixture.bin   5db89159944f0e4263cfa47e275f4f16de6b810a760ca5870382363ff8205563
// Sweep-D1 (2026-12-15, pin 2c2f2aa2...): + Wi-Fi station fixture
//   esp32s31-wifi-fixture.bin  015d6093e21b82f388191a7039f6b7e9f6329b6274a73fd92d41cf4739b77846
// merged FE-side from engine s31-wifi-{bootloader,ptable,_station}.bin
// (fetch-script pins in its NOTICE.txt; native proof goldens.rs
// wifi_station_s31_mosaico CONNECTED/GOT_IP/PING). No S31 ESP-NOW
// fixture exists in engine esp32s31/firmware (no s31-espnow-* file;
// fetch-s31-firmware.sh builds hello/wifi/board/softap/demo only) —
// that fixture is s31-fixtures-lane territory, not built here.
// Recipes per the evidence README "FE-cell recipes" section:
//  - SDMMC: board attr sdcard:1 (runner kind-8 SdCard attach, slot 0).
//  - SD-over-SPI: openhw-sd-card wired on the guest's SPI2 pins
//    (CLK42/MOSI36/MISO51/CS50); runner registers the kind-5 synchronous
//    SD slave (host derived from the SCK wire, both hosts registered).
//  - LCD: bare-register fixture, firmware attr only.
// Serial asserts are the guests' own marker lines (snapshot tail: the
// verdict serial is the first-4k boot window). No loosening vs native:
// SDMMC CMD8/ACMD41/DONE lines, SDSPI TOK/DONE (never SDSPI_BAD), LCD
// 13 named readbacks OK + LCD_DONE.

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('S31FIX_PAGEERROR:', String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runFixture(page, circuit, needle) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((n) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: n, telemetryMode: 'detail',
  }), needle);
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

test.describe('ESP32-S31 FIXEDBIN stimulus fixtures (SDMMC/SD-SPI/LCD/WiFi)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('SDMMC stimulus: CMD8 RESP0=0x1aa, ACMD41 OCR, SDMMC_DONE', async ({ page }) => {
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-sdmmc-fixture.bin', sdcard: '1' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'SDMMC_DONE');
    dumpSerial('s31-sdmmc-serial.txt', serial);
    console.log('S31_SDMMC_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-600),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // CMD58 note (evidence follow-up): in SD mode CMD58 is unanswered and
    // RESP0 keeps the previous response — guest-visible values unaffected;
    // the lines asserted here are the native-proved ones.
    expect(serial).toContain('SDMMC_CMD8 RESP0=0x000001aa');
    expect(serial).toContain('SDMMC_ACMD41 OCR=0xc0ff8000');
    expect(serial).toContain('SDMMC_CMD3 RCA=0xe624');
    expect(serial).toContain('SDMMC_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('SD-over-SPI stimulus: CMD8 R7=0x1aa, token TOK, SDSPI_DONE', async ({ page }) => {
    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          attrs: { firmware: '/firmware/esp32s31-sdspi-fixture.bin' },
        },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO36', to: 'sd1:MOSI' },
        { from: 'board1:GPIO51', to: 'sd1:MISO' },
        { from: 'board1:GPIO42', to: 'sd1:SCK' },
        { from: 'board1:GPIO50', to: 'sd1:CS' },
        { from: 'board1:3V3', to: 'sd1:VCC' },
        { from: 'board1:GND.1', to: 'sd1:GND' },
        { from: 'board1:GND.2', to: 'sd1:CD' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'SDSPI_DONE');
    dumpSerial('s31-sdspi-serial.txt', serial);
    console.log('S31_SDSPI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-600),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('SDSPI_CMD8 R1=0x01 R7=000001aa');
    expect(serial).toContain('SDSPI_TOKEN=0xfe TOK');
    expect(serial).not.toContain('SDSPI_BAD');
    expect(serial).toContain('SDSPI_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('LCD stimulus: 13 register readbacks OK, LCD_DONE', async ({ page }) => {
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-lcd-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'LCD_DONE');
    dumpSerial('s31-lcd-serial.txt', serial);
    console.log('S31_LCD_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-600),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('LCD_DATE=0x02504210');
    for (const name of ['CLOCK', 'VERTICAL', 'HORIZONTAL', 'BLANK', 'RGB_CTRL', 'MISC', 'FIRST_CMD', 'LATTER_CMD', 'USER_NOSTART', 'USER_I80', 'USER_RGB', 'USER_RESET', 'INT_ENA']) {
      expect(serial).toContain(`LCD_RB ${name} `);
    }
    const rbOk = [...serial.matchAll(/LCD_RB \w+ .* OK/g)];
    console.log('S31_LCD_RB_OK_COUNT', rbOk.length);
    expect(rbOk.length).toBeGreaterThanOrEqual(13);
    expect(serial).not.toMatch(/LCD_RB \w+ .* (FAIL|BAD)/);
    expect(serial).toContain('LCD_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('WiFi station stimulus: CONNECTED + GOT_IP + PING done', async ({ page }) => {
    // Fixed (sweep-D1 completion, pin 2c2f2aa2): this fixture's
    // bootloader/sdkconfig is built for the ESP-Mosaico preset
    // (FLASHSIZE_16MB, engine tools/s31-wifi/sdkconfig.defaults; native
    // goldens wifi_station_s31_mosaico runs --board mosaico ->
    // BoardInputs::mosaico_gd25q128(), 16 MiB GD25Q128E + 16 MiB PSRAM).
    // On the bare 'esp32s31' preset (2 MiB devkit W25Q) the guest asserted
    // in esp_flash_spi_init.c:650. The runner now takes the opt-in board
    // attr s31Board:'mosaico' (mirrors camBoard/psramMb): board arg
    // 'mosaico' + effective flashMb/psramMb 16 in loadFirmware, bare
    // preset unchanged for the hello/sdmmc/sdspi/lcd fixtures above.
    // The guest also needs the engine's internal AP to join
    // (ssid=esp32sim/psk=esp32sim-pass, subnet 10.0.2.0/24): board attr
    // wifiAp passes that spec verbatim to esp32sim_wifi (no relay), the
    // same attach the engine's idf-wifi-proof probe uses for this guest.
    // Without it the guest scans in vain (DISCONNECTED reason=201
    // NO_AP_FOUND) even on the correct flash preset.
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-wifi-fixture.bin', s31Board: 'mosaico', wifiAp: 'ssid=esp32sim,psk=esp32sim-pass' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'PING done');
    dumpSerial('s31-wifi-serial.txt', serial);
    console.log('S31_WIFI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native goldens.rs wifi_station_s31_mosaico needles, verbatim.
    expect(serial).toContain('CONNECTED channel=6 bssid=02:53:49:4d:00:01');
    expect(serial).toContain('GOT_IP ip=10.0.2.15 mask=255.255.255.0 gw=10.0.2.2');
    expect(serial).toContain('PING done sent=5 received=5');
    expect(serial).not.toContain('Guru Meditation');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
