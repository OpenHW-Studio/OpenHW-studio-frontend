import { test, expect } from '@playwright/test';

// ESP32-C5 ETM (event task matrix) browser cell, ported from
// esp32c6-etm.spec.js: TG0 timer0 alarm -> ETM channel 0 -> GPIO set
// task 1 on pin 1, LED host truth (firmware never writes the pin output
// after wiring — loop() only reads OUT and prints; set task 1, not the
// engine test's toggle task 17, so the host truth is steady-state).
// Register sequence mirrors the engine's native C5 ETM tests
// (esp32c5/src/periph.rs `etm_tests`, md 91cf02c2): ETM base 0x60013000,
// GPIO 0x60091000, TIMG0 0x60008000 (periph.rs:1900-1903); channel wire
// evt at ETM+0x18+8*ch, task at +4, enable ETM+0x04 bit ch (:1905-1909);
// alarm_timer config (1<<31|1<<30|1<<29|1<<10|80<<13), alarm0 at
// TIMG0+0x10=100, load/reload 0 (:1912-1917); bind_gpio_task pin at
// GPIO+0xfa0 byte 8*(pin%4) plus ENABLE_W1TS (:1919-1923).
// C5-vs-C6 differences applied here:
//   - ENABLE_W1TS is GPIO+0x38 on C5 (engine periph.rs:1922; IDF v5.5.4
//     gpio_reg.h:152 GPIO_ENABLE_W1TS_REG = DR_REG_GPIO_BASE+0x38), not
//     C6's +0x24 (esp-idf-v5.5.4 gpio_reg.h C6:125). OUT stays +0x04
//     (C5 gpio_reg.h:38) in both.
//   - TG0 T0 alarm event = 47 (IDF v5.5.4 soc_etm_source.h:55
//     TG0_EVT_CNT_CMP_TIMER0 = 47; TIMER1 = 48 at :56). RESOLVED
//     2026-12-14 (audit lane): the engine dispatch now fires 47+2g
//     (esp32c5/src/periph.rs:1730) and systimer 51+c (:1733), pinned by
//     native regression test tg0_alarm_fires_idf_event_47_not_48 — the
//     earlier 48/50+c dispatch was a C6-clone off-by-one. This cell
//     therefore programs 47; it only becomes runnable once the bridge
//     is repinned past that fix (pinned a4f5f315 still fires 48).
//   - GPIO set task 1 = GPIO_TASK_CH0_SET (soc_etm_source.h:153; engine
//     decode_task 1..=8 -> GpioSet, esp-periph etm.rs:286); toggle 17
//     (header :169) is the native test's task, not used here.
const CODE = [
  'volatile uint32_t *const TIMG0=(volatile uint32_t*)0x60008000;',
  'volatile uint32_t *const GPIO=(volatile uint32_t*)0x60091000;',
  'volatile uint32_t *const ETM=(volatile uint32_t*)0x60013000;',
  'void setup(){',
  '  Serial.begin(115200);',
  '  pinMode(1,OUTPUT);',
  '  // TG0 T0 counting up, autoreload at 100 (engine alarm_timer).',
  '  TIMG0[0]=(1u<<31)|(1u<<30)|(1u<<29)|(1u<<10)|(80u<<13);',
  '  TIMG0[4]=100; TIMG0[6]=0; TIMG0[8]=0;',
  '  // GPIO ETM task bind: pin1 <- task ch0 enable byte (engine bind_gpio_task).',
  '  GPIO[0xfa0/4]=1u<<(8*1);',
  '  GPIO[0x38/4]=1u<<1; // ENABLE_W1TS pin1 (C5 +0x38, not C6 +0x24)',
  '  Serial.print("ETM_PIN_PRE:"); Serial.println((GPIO[1]>>1)&1u);',
  '  // ETM ch0: event 47 (TG0 T0 alarm per IDF soc_etm_source.h:55; engine dispatch 47+2g post-fix) -> task 1 (GPIO set ch0), enabled.',
  '  ETM[0x18/4]=47; ETM[0x18/4+1]=1; ETM[0x04/4]=1u<<0;',
  '  Serial.println("ETM_READY");',
  '}',
  'void loop(){Serial.print("ETM_PIN:");Serial.println((GPIO[1]>>1)&1u);delay(500);}',
].join('\n');

const custom = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const isLit = (c) => Boolean(c.glow)
  || Number(c.brightness ?? 0) > 0
  || parseFloat(String(c.current ?? '0')) > 0
  || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C5ETM_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('C5ETM_CONSOLE:', t.slice(0, 350));
  });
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

test.describe('esp32c5 ETM timer->GPIO task', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  // BLOCKED-on-pin, kept as a named skip (esp32sim-chips.spec.js C5
  // pattern, same gap as esp32c5-crypto.spec.js): boot probe on pinned
  // bridge a4f5f315 (2026-12-14) reached only
  //   ESP-ROM:esp32c5-20240329 / rst:0x1 (POWERON),boot:0x0 (USB_BOOT)
  //   / wait usb download
  // Engine-side that gap is now FIXED (boot-mode strapping + rev100
  // ROM + CLIC matrix-ID; external ROM->app test prints BOOT_C5) and
  // the TG event numbering is corrected to IDF 47 (see header) — but
  // the pinned wasm predates both fixes, so ETM_READY/ETM_PIN can
  // never print here. Un-skip at the final rebuild/repin together
  // with the chips boot cell asserting BOOT_C5. The ETM_PIN +
  // wired-LED asserts below stand as-is — do not loosen.
  test.skip('TG0 alarm event drives GPIO set task onto wired LED pin (BLOCKED: pinned wasm predates C5 boot + ETM 47 fixes; un-skip at repin)', async ({ page }) => {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO1', to: 'led1:A' },
        { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code: CODE,
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000, serialNeedle: 'ETM_PIN:1', telemetryMode: 'detail',
      selectTelemetry: ['led1'],
    }));
    console.log('C5ETM_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-400),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
    console.log('C5ETM_SERIAL', all.slice(0, 1000));
    expect(all).toContain('ETM_PIN_PRE:0');
    expect(all).toContain('ETM_READY');
    expect(all).toContain('ETM_PIN:1');
    const led = custom(verdict, 'led1');
    console.log('C5ETM_LED', JSON.stringify(led));
    // Host truth: wired LED model lit from the ETM-task-driven GPIO1 edge.
    expect(isLit(led)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
