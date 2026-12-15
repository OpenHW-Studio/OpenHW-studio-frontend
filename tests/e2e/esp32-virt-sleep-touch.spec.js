import { test, expect } from '@playwright/test';

// Virtual-component cells for the ⏳ Sleep and Touch rows (FEATURES.md).
// Sleep: same sketch as the green classic cell (esp32-wdt-sleep.spec.js) —
// timer-wakeup light sleep prints on wake (cause=timer asserted); deep
// sleep reboots on the timer and the wake boot prints SLEEP_WOKE with
// timer=1. Stimulus is a <1s (500ms) timer wakeup (sweep-system lane on
// pin f09555bf; fe-seams-virt2 has no stimulus change for this file).
// Engine-internal, no host tap.
//
// Measured on pin f09555bf (sweep-system, 2026-12-14): light CAM PASS
// (SLEEP_WOKE cause=4 timer=1); light S3 RTCWDT-resets mid-sleep
// (rst:0x10 RTCWDT_RTC_RESET after SLEEP_ENTER, no SLEEP_WOKE — engine
// does not pause RTC WDT across S3 light sleep on the IDF path);
// light C3/C6 guest-crash (IDF abort dump on esp_light_sleep_start,
// no SLEEP_WOKE; native register tests pass — IDF entry path only);
// deep S3/C6/CAM PASS (boot2 reason=8 cause=4 timer=1); deep C3 crash
// (same abort dump family). Re-runs on b06d3b65 / 3a8cd6c2 /
// 9a705e38: S3/C3 light RTCWDT-reset cleanly (rst:0x10) but still
// before the 500ms wake; C6 light + C3 deep still abort-dump;
// S3/C6 deep PASS (reason=8 cause=4). Skips restored with per-pin
// pinpoints above — asserts unchanged, do not loosen. (md 19de8bc4
// carries the same 500ms stimulus; this branch's cause asserts
// subsume it — overlap flag for merge sequencing.)
// Touch: same recipe as esp32-touch.spec.js (slide-switch wiper wired to a
// touch pad drives the runner touch pump -> bridge_touch_set). S3 pads are
// already in the runner pump list (family esp32s3, GPIO1-14); SC reuses the
// classic pad list. Engine counts are 300 touched / 1000 untouched
// (FEATURES Touch section), asserted at the same <500/>500 midline.
//
// Env: VIRT_ONLY=sleep|touch  VIRT_CHIP=s3|c3|c6|cam|sc

const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const SLEEP_CODE = 'void setup(){Serial.begin(115200);delay(200);Serial.println("SLEEP_READY");esp_sleep_enable_timer_wakeup(500000);Serial.println("SLEEP_ENTER");esp_light_sleep_start();Serial.print("SLEEP_WOKE cause=");Serial.print((int)esp_sleep_get_wakeup_cause());Serial.print(" timer=");Serial.println((int)esp_sleep_get_wakeup_cause()==(int)ESP_SLEEP_WAKEUP_TIMER);}\nvoid loop(){delay(2000);}\n';
const DEEP_CODE = 'void setup(){Serial.begin(115200);delay(200);int cause=(int)esp_sleep_get_wakeup_cause();Serial.print("DEEP_BOOT reason=");Serial.print((int)esp_reset_reason());Serial.print(" cause=");Serial.print(cause);Serial.print(" timer=");Serial.println(cause==(int)ESP_SLEEP_WAKEUP_TIMER);if(cause==(int)ESP_SLEEP_WAKEUP_TIMER){Serial.println("SLEEP_WOKE");for(;;){delay(1000);}}esp_sleep_enable_timer_wakeup(500000);Serial.println("DEEP_ENTER");esp_deep_sleep_start();}\nvoid loop(){delay(2000);}\n';

const SLEEP_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', lightSkip: 'BLOCKED-engine: S3 light sleep RTCWDT-resets (rst:0x10 after SLEEP_ENTER) before 500ms timer wake — holds on f09555bf/b06d3b65/3a8cd6c2/9a705e38' },
  { key: 'c3', type: 'openhw-esp32c3', lightSkip: 'BLOCKED-engine: C3 light sleep RTCWDT-resets (rst:0x10 RTCWDT_RTC_RST after SLEEP_ENTER) before 500ms timer wake — holds on b06d3b65/3a8cd6c2/9a705e38', deepSkip: 'BLOCKED-engine: C3 IDF deep-sleep entry guest-crashes (abort dump, never reaches SLEEP_WOKE) — holds on f09555bf/b06d3b65/9a705e38' },
  { key: 'c6', type: 'openhw-esp32c6', lightSkip: 'BLOCKED-engine: C6 IDF light-sleep entry guest-crashes (panic/abort dump after SLEEP_ENTER, SW_CPU reset) — holds on f09555bf/b06d3b65/3a8cd6c2/9a705e38' },
  { key: 'cam', type: 'openhw-esp32-cam' },
];

// touchRead argument + wired GPIO per chip (S3: GPIO14 touch pad; SC classic T0=GPIO4).
const TOUCH_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', pin: 14, arg: '14' },
  { key: 'sc', type: 'openhw-esp32sc', pin: 4, arg: 'T0' },
];

const touchCode = (arg) => `void setup(){Serial.begin(115200);Serial.println("TOUCH_READY");}\nvoid loop(){int v=touchRead(${arg});Serial.print("TOUCH_VAL:");Serial.println(v);delay(500);}\n`;

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

async function runTouch(page, chip, swValue) {
  const setup = await page.evaluate(({ type, pin, code, v }) => window.OpenHWE2E.setupCircuit({
    components: [
      { id: 'esp1', type, attrs: {}, x: 100, y: 100 },
      { id: 'sw1', type: 'openhw-slide-switch', attrs: { value: v }, x: 450, y: 120 },
    ],
    wires: [
      { from: 'esp1:3V3', to: 'sw1:3' },
      { from: 'esp1:GND.1', to: 'sw1:1' },
      { from: 'sw1:2', to: `esp1:${pin}` },
    ],
    code,
  }), { type: chip.type, pin: chip.pin, code: touchCode(chip.arg), v: swValue });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({
    forMs: 30000, selectTelemetry: ['sw1'], serialNeedle: 'TOUCH_VAL:', telemetryMode: 'detail',
  }));
  console.log('VIRT_TOUCH', chip.key, swValue, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    serial: String(verdict.serial || '').slice(0, 400),
  }));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

test.describe('virt light-sleep timer wake (S3/C3/C6/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(SLEEP_CHIPS)) {
    test(`light sleep wakes on timer on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'sleep', 'VIRT_ONLY filter');
      test.skip(Boolean(chip.lightSkip), chip.lightSkip || '');
      const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'esp1', type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
      }), { type: chip.type, code: SLEEP_CODE });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'SLEEP_WOKE', telemetryMode: 'detail',
      }));
      console.log('VIRT_SLEEP', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('SLEEP_WOKE');
      expect(verdict.serial || '').toContain('timer=1');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }

  for (const chip of pick(SLEEP_CHIPS)) {
    test(`deep sleep wakes on timer on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'sleep', 'VIRT_ONLY filter');
      test.skip(Boolean(chip.deepSkip), chip.deepSkip || '');
      const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'esp1', type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
      }), { type: chip.type, code: DEEP_CODE });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'SLEEP_WOKE', telemetryMode: 'detail',
      }));
      console.log('VIRT_DEEP', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('SLEEP_WOKE');
      const boots = [...(verdict.serial || '').matchAll(/DEEP_BOOT reason=(\d+) cause=(\d+) timer=(\d)/g)];
      console.log('VIRT_DEEP_BOOTS', chip.key, JSON.stringify(boots.map((m) => m.slice(0, 4))));
      expect(boots.length).toBeGreaterThanOrEqual(2);
      expect(boots[boots.length - 1][3]).toBe('1');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('virt touch counts (S3/SC)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(TOUCH_CHIPS)) {
    test(`${chip.type} HIGH wiper reads touched-low`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'touch', 'VIRT_ONLY filter');
      const verdict = await runTouch(page, chip, '1');
      const vals = [...(verdict.serial || '').matchAll(/TOUCH_VAL:(\d+)/g)].map((m) => Number(m[1]));
      console.log('VIRT_TOUCH_VALS', chip.key, 'HIGH', JSON.stringify(vals.slice(0, 10)));
      expect(vals.length).toBeGreaterThan(2);
      for (const v of vals.slice(2)) expect(v).toBeLessThan(500);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });

    test(`${chip.type} LOW wiper reads untouched-high`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'touch', 'VIRT_ONLY filter');
      const verdict = await runTouch(page, chip, '0');
      const vals = [...(verdict.serial || '').matchAll(/TOUCH_VAL:(\d+)/g)].map((m) => Number(m[1]));
      console.log('VIRT_TOUCH_VALS', chip.key, 'LOW', JSON.stringify(vals.slice(0, 10)));
      expect(vals.length).toBeGreaterThan(2);
      for (const v of vals.slice(2)) expect(v).toBeGreaterThan(500);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
