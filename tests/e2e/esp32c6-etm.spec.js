import { test, expect } from '@playwright/test';

// ESP32-C6 ETM (event task matrix) browser cell (FEATURES.md security row,
// C6 ⏳). Arduino-ESP32 has no ETM API, so the sketch programs the exact
// register sequence proven by the engine's native C6 ETM tests
// (esp32c6/src/periph.rs `etm_tests`): TG0 timer0 alarm (event 48) ->
// ETM channel 0 -> GPIO task 1 (GpioSet ch0), with the GPIO ETM task bind
// for pin 1 (GPIO +0xfa0) and output enable (ENABLE_W1TS). The native test
// uses the toggle task (17) and asserts OUT-register parity; this cell
// uses the set task (1) so the host LED truth is steady-state: LED lit on
// the wired GPIO1 pin, driven only by the ETM task (firmware never writes
// the pin output after wiring — loop() only reads OUT and prints).
// S31 ETM has no guest-level sequence test and no Arduino board (FIXEDBIN
// firmware only, no IDF toolchain path in this lane); C5 has no FE board
// type / runner chip config / ROM path at all. Both are reported gaps,
// not covered here.
const CODE = [
  'volatile uint32_t *const TIMG0=(volatile uint32_t*)0x60008000;',
  'volatile uint32_t *const GPIO=(volatile uint32_t*)0x60091000;',
  'volatile uint32_t *const ETM=(volatile uint32_t*)0x60013000;',
  'void setup(){',
  '  Serial.begin(115200);',
  '  pinMode(1,OUTPUT);',
  '  // TG0 T0 counting up, autoreload at 100 (engine test alarm_timer).',
  '  TIMG0[0]=(1u<<31)|(1u<<30)|(1u<<29)|(1u<<10)|(80u<<13);',
  '  TIMG0[4]=100; TIMG0[6]=0; TIMG0[8]=0;',
  '  // GPIO ETM task bind: pin1 <- task ch0 enable byte (engine bind_gpio_task).',
  '  GPIO[0xfa0/4]=1u<<(8*1);',
  '  GPIO[0x24/4]=1u<<1; // ENABLE_W1TS pin1',
  '  Serial.print("ETM_PIN_PRE:"); Serial.println((GPIO[1]>>1)&1u);',
  '  // ETM ch0: event 48 (TG0 T0 alarm) -> task 1 (GPIO set ch0), enabled.',
  '  ETM[0x18/4]=48; ETM[0x18/4+1]=1; ETM[0x04/4]=1u<<0;',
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
  page.on('pageerror', (e) => console.log('ETM_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('ETM_CONSOLE:', t.slice(0, 350));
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

test.describe('esp32c6 ETM timer->GPIO task', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('TG0 alarm event drives GPIO set task onto wired LED pin', async ({ page }) => {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: 'openhw-esp32c6', attrs: {}, x: 100, y: 100 },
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
    console.log('ETM_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-400),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
    console.log('ETM_SERIAL', all.slice(0, 1000));
    expect(all).toContain('ETM_PIN_PRE:0');
    expect(all).toContain('ETM_READY');
    expect(all).toContain('ETM_PIN:1');
    const led = custom(verdict, 'led1');
    console.log('ETM_LED', JSON.stringify(led));
    // Host truth: wired LED model lit from the ETM-task-driven GPIO1 edge.
    expect(isLit(led)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
