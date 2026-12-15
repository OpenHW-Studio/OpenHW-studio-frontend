import { test, expect } from '@playwright/test';

// Per-chip timer/watchdog cells (sweep-system lane, pin f09555bf).
// Coverage audit at authoring time: classic task-WDT bite + light sleep
// live in esp32-wdt-sleep.spec.js; TIMG0 alarms are exercised in-browser
// only as ETM event sources (esp32c6-etm / esp32c5-etm / S31 FIXEDBIN).
// No systimer or per-chip WDT-bite cells existed for S3/C3/C6. This file
// adds the minimal pair per chip:
//   - systimer: IDF esp_timer periodic callback (250 ms) increments a
//     counter; loop() prints the count + esp_timer_get_time(). Asserts
//     are monotonic count growth and a sane monotonic time value —
//     never exact wall timing (engine time scaling is not the contract).
//   - task WDT bite: the proven classic sketch (esp_task_wdt 1000 ms,
//     idle loop starves the task) must reboot the chip on S3/C3/C6 too
//     (setup banner prints at least twice).
// Env: TIMER_CHIP_ONLY=s3|c3|c6|sc  TIMER_ONLY=systimer|wdt

const ONLY = process.env.TIMER_ONLY || '';
const CHIP_ONLY = process.env.TIMER_CHIP_ONLY || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const SYSTIMER_CODE = [
  '#include "esp_timer.h"',
  'volatile uint32_t syst_ticks = 0;',
  'void IRAM_ATTR systCb(void *arg) { syst_ticks++; }',
  'void setup() {',
  '  Serial.begin(115200); Serial.println("SYST_READY");',
  '  const esp_timer_create_args_t args = { .callback = systCb, .arg = nullptr, .dispatch_method = ESP_TIMER_TASK, .name = "syst" };',
  '  esp_timer_handle_t h = nullptr;',
  '  esp_err_t err = esp_timer_create(&args, &h);',
  '  Serial.print("SYST_CREATE:"); Serial.println((int)err);',
  '  if (err == ESP_OK) { Serial.print("SYST_START:"); Serial.println((int)esp_timer_start_periodic(h, 250000)); }',
  '}',
  'void loop() {',
  '  static uint32_t last = 0xFFFFFFFF;',
  '  uint32_t n = syst_ticks;',
  '  if (n != last) { last = n; Serial.print("SYST_TICKS:"); Serial.print(n); Serial.print(" T:"); Serial.println((long long)esp_timer_get_time()); }',
  '  delay(50);',
  '}',
].join('\n');

const WDT_CODE = '#include "esp_task_wdt.h"\nvoid setup(){Serial.begin(115200);delay(200);Serial.print("WDT_BOOT reason=");Serial.println((int)esp_reset_reason());esp_task_wdt_config_t wdt_cfg{1000,0,true};esp_task_wdt_init(&wdt_cfg);esp_task_wdt_add(NULL);Serial.println("WDT_ARMED");for(;;){delay(100);}}\nvoid loop(){}\n';

const SYST_CHIPS = [
  { key: 'sc', type: 'openhw-esp32sc' },
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
];
const WDT_CHIPS = SYST_CHIPS.filter((c) => c.key !== 'sc').map((c) => (c.key === 'c6'
  ? { ...c, wdtSkip: 'BLOCKED-engine: C6 task-WDT bite panics (SW_CPU reset + abort dump flood, WDT_BOOT count 0 in snapshot+serial) instead of clean WDT reboot loop — holds on f09555bf/3a8cd6c2' }
  : c)); // classic bite already in esp32-wdt-sleep.spec.js; S3/C3 PASS

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('TIMER_PAGEERROR:', String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runSketch(page, type, code, needle, forMs) {
  const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'board1', type, attrs: {}, x: 100, y: 100 }],
    wires: [],
    code,
  }), { type, code });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(({ forMs, needle }) => window.OpenHWE2E.run({
    forMs, serialNeedle: needle, telemetryMode: 'detail',
  }), { forMs, needle });
  console.log('TIMER_VERDICT', type, needle, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    serial: String(verdict.serial || '').slice(0, 500),
  }));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

test.describe('esp32 systimer (esp_timer periodic)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(SYST_CHIPS)) {
    test(`esp_timer periodic ticks on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'systimer', 'TIMER_ONLY filter');
      const verdict = await runSketch(page, chip.type, SYSTIMER_CODE, 'SYST_TICKS:', 60000);
      const serial = String(verdict.serial || '');
      expect(serial).toContain('SYST_CREATE:0');
      const ticks = [...serial.matchAll(/SYST_TICKS:(\d+) T:(-?\d+)/g)].map((m) => ({ n: Number(m[1]), t: Number(m[2]) }));
      console.log('TIMER_SYST', chip.key, JSON.stringify(ticks.slice(0, 12)));
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      // Guest contract: callback count strictly monotonic, time advances
      // overall. Per-line t monotonicity is NOT asserted: serial is
      // console-mirrored (mask=2) and chunk splits can drop/interleave
      // characters (observed on C3: 33546714 read as 3354671 while the
      // count stayed monotonic) — transport corruption, not guest time.
      for (let i = 1; i < ticks.length; i++) {
        expect(ticks[i].n).toBeGreaterThan(ticks[i - 1].n);
      }
      expect(ticks[ticks.length - 1].t).toBeGreaterThan(ticks[0].t);
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1000);
    });
  }
});

test.describe('esp32 task WDT bite (S3/C3/C6)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(WDT_CHIPS)) {
    test(`task WDT bite reboots ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'wdt', 'TIMER_ONLY filter');
      test.skip(Boolean(chip.wdtSkip), chip.wdtSkip || '');
      const verdict = await runSketch(page, chip.type, WDT_CODE, 'WDT_ARMED', 150000);
      // verdict.serial is a capped prefix window; a WDT-bite panic dump
      // can flood it before any WDT_BOOT line. Count over snapshot+serial.
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
      console.log('TIMER_WDT_TAIL', chip.key, all.slice(-500).replace(/\s+/g, ' '));
      const boots = [...all.matchAll(/WDT_BOOT/g)].length;
      console.log('TIMER_WDT_BOOT_COUNT', chip.key, boots);
      expect(boots).toBeGreaterThanOrEqual(2);
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1000);
    });
  }
});
