import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// Sleep (light + deep timer wake) cells for the remaining esp32sim
// chips S3 / C3 / C6 / C5 — the FEATURES-matrix Sleep row remainder
// (classic already green in esp32-wdt-sleep.spec.js; S31 already green
// as a FIXEDBIN fixture in esp32sim-s31-fixtures3.spec.js).
//
// Mirrored pattern (guest sketch = Arduino esp_sleep_* on all four;
// no FIXEDBIN sleep fixture exists for S3/C3/C6/C5, and the brief says
// C5 takes the same Arduino path as C6):
//  - esp32-sweepc2.spec.js:78 SLEEP_CODE (C5/P4/H2 combined cell):
//    one boot prints DEEP_BOOT, enters light sleep (500 ms timer),
//    prints SLEEP_LIGHT_WOKE cause= + LIGHT_DONE, enters deep sleep
//    (500 ms timer); the rebooted second boot prints DEEP_BOOT
//    timer=1 + SLEEP_WOKE and halts. Verbatim below. 500 ms stays
//    inside the 1 s RTCWDT safety net (sweepc2 / wdt-sleep stimulus).
//  - esp32-virt-sleep-touch.spec.js:37-38: the same APIs split into
//    separate light-only / deep-only sketches for S3/C3/C6 (S3/C6 deep
//    passed there on older pins; S3/C3 light RTCWDT-reset rst:0x10
//    after SLEEP_ENTER, C6 light + C3 deep IDF abort-dump — see its
//    header). The combined sketch here subsumes the split pair in one
//    run, exactly as the sweepc2 C5 cell and the S31 combined fixture
//    do; a light-stage stall still pinpoints (last line LIGHT_ENTER,
//    no SLEEP_LIGHT_WOKE — see per-chip skips if any are restored).
//  - esp32sim-chips.spec.js:18 PINNED_WASM_SHA256 (pin 1b3a5525…):
//    the served-wasm sha is re-verified in-page by the pin cell below.
//    Engine sleep fixes expected in this pin per the lane brief:
//    S3/C3 WDT prescale across light sleep, C6 EFUSE idle seed,
//    C5 APB freeze. Historical BLOCKED signatures on older pins:
//    S3/C3 light rst:0x10 RTCWDT_RTC_RESET/RST after SLEEP_ENTER
//    before the 500 ms wake; C6 light panic/abort dump + SW_CPU
//    reset after SLEEP_ENTER; C3 deep abort dump, never SLEEP_WOKE;
//    C5 panic dump (MCAUSE 0x18) + Rebooting, then DEEP_BOOT
//    reason=5 cause=0 timer=0 + LIGHT_ENTER stall (sweepc2 header).
//    If any chip still fails on this pin it is skip-converted with
//    its verbatim serial pinpoint — asserts are never loosened.
//
// Measured on pin 1b3a5525 (this lane, 2026-12-15):
//  - S3 PASS: DEEP_BOOT reason=1 cause=0 timer=0, LIGHT_ENTER,
//    SLEEP_LIGHT_WOKE cause=4, LIGHT_DONE, DEEP_ENTER,
//    rst:0x5 (DSLEEP), DEEP_BOOT reason=8 cause=4 timer=1,
//    SLEEP_WOKE. RSS 239296 kB.
//  - C6 PASS: same boot pair (1,0,0)->(8,4,1), rst:0x5
//    (SLEEP_WAKEUP), SLEEP_WOKE. RSS 380804 kB.
//  - C5 PASS: same boot pair (1,0,0)->(8,4,1), rst:0x5
//    (SLEEP_WAKEUP), SLEEP_WOKE (the boot also prints the benign
//    "MSPI Timing: Failed to allocate dummy cacheline for PSRAM
//    memory barrier!" line on each boot — not asserted either way).
//    RSS 380732 kB.
//  - C3 PASS on pin e59a5a2f (reproof, repin-10, 2026-12-15):
//    engine fix 841b643f (C3 RTC fastmem CRC on deep entry) is in
//    this pin, so the skip-conversion is removed and the
//    tail-stable asserts below are live. Verbatim: DEEP_BOOT
//    reason=1 cause=0 timer=0, LIGHT_ENTER, SLEEP_LIGHT_WOKE
//    cause=4, LIGHT_DONE, DEEP_ENTER, rst:0x5 (DSLEEP),
//    DEEP_BOOT reason=8 cause=4 timer=1, SLEEP_WOKE — i.e.
//    (1,0,0)->(8,4,1). RSS 358252 kB.
//    Historical failure on pin 1b3a5525 (skip-converted then):
//    verdict pass=false "serial missing needle: SLEEP_WOKE";
//    rst:0xc (RTC_SW_CPU_RST) reboot loops printing DEEP_BOOT
//    reason=5 cause=0 timer=0 after LIGHT_ENTER, and on the boot
//    that gets furthest: SLEEP_LIGHT_WOKE cause=4, LIGHT_DONE,
//    DEEP_ENTER, then "Guru Meditation Error: Core  0 panic'ed
//    (Interrupt wdt timeout on CPU0)." with MEPC 0x420258b4
//    RA 0x4200981c, MCAUSE 0x00000018 MTVAL 0x00000000 — never a
//    timer=1 boot, never SLEEP_WOKE. If that signature (or any
//    failure) recurs on e59a5a2f, re-skip with its NEW verbatim
//    serial tail — asserts are never loosened.
//
// Serial capture adaptation (esp32sim-s31-fixtures3.spec.js sleep
// cell, pin 697def4b): the runner serial snapshot is a tail window —
// cycle-1 prints can scroll out amid reboot boot spam before the
// SLEEP_DONE/SLEEP_WOKE wait completes. The tail-stable proof here
// is the wake boot itself: a DEEP_BOOT line with timer=1 followed by
// SLEEP_WOKE is reachable only via esp_deep_sleep_start(), which the
// sketch reaches only after esp_light_sleep_start() has RETURNED
// and LIGHT_DONE printed — so a timer=1 wake boot proves the light
// stage completed even if SLEEP_LIGHT_WOKE/LIGHT_DONE scrolled out.
// The light-stage lines are still asserted when the window holds
// them (expected on a single clean light+deep cycle, as in the
// sweepc2 P4/H2 passes); the WDT-reset signature of the old bug
// (RTCWDT reset during light sleep) must be absent either way.
// Verbatim wake lines observed on this pin are recorded in the
// per-chip verdict logs (.tmp-vitest/logs/sleepchips-<key>-serial.txt).
//
// Env: SLEEPCHIPS_ONLY=s3|c3|c6|c5 (comma list allowed; unset = all)

const ONLY = (process.env.SLEEPCHIPS_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (key) => !ONLY.length || ONLY.includes(key);

const PINNED_WASM_SHA256 = 'bb8199dd0d06c25435845216e0ad30440a4cbb178ec92d30b8523b41779e6a26';

const SLEEP_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
];

// Verbatim from esp32-sweepc2.spec.js:78 (Arduino esp_sleep_*,
// 500 ms timer stimulus).
const SLEEP_CODE = 'void setup(){Serial.begin(115200);delay(200);int cause=(int)esp_sleep_get_wakeup_cause();Serial.print("DEEP_BOOT reason=");Serial.print((int)esp_reset_reason());Serial.print(" cause=");Serial.print(cause);Serial.print(" timer=");Serial.println(cause==(int)ESP_SLEEP_WAKEUP_TIMER);if(cause==(int)ESP_SLEEP_WAKEUP_TIMER){Serial.println("SLEEP_WOKE");for(;;){delay(1000);}}Serial.println("LIGHT_ENTER");esp_sleep_enable_timer_wakeup(500000);esp_light_sleep_start();Serial.print("SLEEP_LIGHT_WOKE cause=");Serial.println((int)esp_sleep_get_wakeup_cause());Serial.println("LIGHT_DONE");esp_sleep_enable_timer_wakeup(500000);Serial.println("DEEP_ENTER");esp_deep_sleep_start();}\nvoid loop(){delay(2000);}\n';

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports
// (esp32sim-s31-fixtures3.spec.js).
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

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('SLEEPCHIP_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) console.log('SLEEPCHIP_WORKER:', t.slice(0, 600));
  });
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

test.describe('esp32sim sleep chips S3/C3/C6/C5 (light+deep timer wake)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('served bridge wasm is the pinned sha (e59a5a2f)', async ({ page }) => {
    const digest = await page.evaluate(async () => {
      const bytes = await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer();
      const d = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    });
    console.log('SLEEPCHIPS_PIN_SHA', digest);
    expect(digest).toBe(PINNED_WASM_SHA256);
  });

  for (const chip of SLEEP_CHIPS) {
    test(`light then deep timer sleep on ${chip.type}`, async ({ page }) => {
      test.skip(!onlyOk(chip.key), 'SLEEPCHIPS_ONLY filter');
      test.skip(Boolean(chip.skip), chip.skip || '');
      const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: SLEEP_CODE,
      });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'SLEEP_WOKE', telemetryMode: 'detail',
      }));
      const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      const serial = snapSerial + String(verdict.serial || '');
      dumpSerial(`sleepchips-${chip.key}-serial.txt`, serial);
      const boots = [...serial.matchAll(/DEEP_BOOT reason=(\d+) cause=(\d+) timer=(\d)/g)]
        .map((m) => m.slice(0, 4));
      console.log('SLEEPCHIPS_VERDICT', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        boots, tail: serial.slice(-1200),
      }));
      console.log('SLEEPCHIPS_RSS_KB', chip.key, chromiumVmRssKb());
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      // Tail-stable wake proof (see header): the final boot is the
      // deep-sleep timer wake — timer=1 means esp_sleep_get_
      // wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER on that boot, and
      // SLEEP_WOKE is that boot's own halt line.
      expect(boots.length).toBeGreaterThanOrEqual(1);
      expect(boots[boots.length - 1][3]).toBe('1');
      expect(serial).toContain('SLEEP_WOKE');
      // Light stage, same boot before the deep entry (sweepc2 P4/H2
      // asserts verbatim): timer cause 4, then LIGHT_DONE.
      expect(serial).toContain('SLEEP_LIGHT_WOKE cause=4');
      expect(serial).toContain('LIGHT_DONE');
      // Old bug signature absent: no RTCWDT reset mid-light-sleep.
      expect(serial).not.toContain('RTCWDT');
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }
});
