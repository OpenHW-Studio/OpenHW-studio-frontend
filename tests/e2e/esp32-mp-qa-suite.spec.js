import { test, expect } from '@playwright/test';

const MP_PWM_L298N = [
  'from machine import Pin, PWM',
  'import time',
  'in1 = Pin(17, Pin.OUT); in1.value(1)',
  'in2 = Pin(18, Pin.OUT); in2.value(0)',
  'ena = PWM(Pin(16), freq=1000, duty=800)',
  'print("MP_PWM_READY")',
  'time.sleep(0.5)',
  'print("MP_PWM_DONE")',
].join('\n');

const MP_LCD1602 = [
  'from machine import I2C, Pin',
  'import time',
  'i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=100000)',
  'print("MP_LCD_SCAN:", i2c.scan())',
  'ADDR = 0x27',
  'def pulse(b):',
  '    i2c.writeto(ADDR, bytes([b | 0x0C]))',
  '    i2c.writeto(ADDR, bytes([b | 0x08]))',
  'def cmd(c):',
  '    pulse(c & 0xF0)',
  '    pulse((c << 4) & 0xF0)',
  'def putc(ch):',
  '    v = ord(ch)',
  '    pulse((v & 0xF0) | 0x01)',
  '    pulse(((v << 4) & 0xF0) | 0x01)',
  'for nibble in (0x30, 0x30, 0x30, 0x20): pulse(nibble)',
  'for c in (0x28, 0x0C, 0x06, 0x01): cmd(c)',
  'for ch in "HiMP1602": putc(ch)',
  'print("MP_LCD_DONE")',
].join('\n');

const MP_EXTI_TIMER = [
  'from machine import Pin, Timer',
  'import time',
  'led = Pin(2, Pin.OUT)',
  'cnt = 0',
  'def cb(t):',
  '    global cnt',
  '    cnt += 1',
  '    led.value(cnt % 2)',
  '    print("MP_TMR:", cnt)',
  'tm = Timer(0)',
  'tm.init(period=300, mode=Timer.PERIODIC, callback=cb)',
  'time.sleep(1.5)',
  'tm.deinit()',
  'print("MP_EXTI_DONE", cnt)',
].join('\n');

const MP_DEEPSLEEP = [
  'import machine, time',
  'print("MP_RESET_CAUSE:", machine.reset_cause())',
  'if machine.reset_cause() != machine.DEEPSLEEP_RESET:',
  '    print("MP_ENTERING_DEEPSLEEP")',
  '    machine.deepsleep(2000)',
  'else:',
  '    print("MP_WOKE_DEEPSLEEP")',
].join('\n');

test.describe('ESP32 MicroPython QA Suite', () => {
  test.setTimeout(360000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('MP PWM + L298N motor driver', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'drv1', type: 'openhw-motor-driver', attrs: {}, x: 350, y: 100 },
        { id: 'mot1', type: 'openhw-motor', attrs: {}, x: 600, y: 100 },
        { id: 'psu1', type: 'openhw-power-supply', attrs: { voltage: '12.0' }, x: 350, y: 300 },
      ],
      wires: [
        { from: 'esp1:16', to: 'drv1:ENA' },
        { from: 'esp1:17', to: 'drv1:IN1' },
        { from: 'esp1:18', to: 'drv1:IN2' },
        { from: 'esp1:GND.1', to: 'drv1:GND' },
        { from: 'psu1:VCC', to: 'drv1:12V' },
        { from: 'psu1:GND', to: 'drv1:GND' },
        { from: 'drv1:OUT1', to: 'mot1:1' },
        { from: 'drv1:OUT2', to: 'mot1:2' },
      ],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_PWM_L298N);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['mot1', 'drv1'], serialNeedle: 'MP_PWM_DONE', telemetryMode: 'detail',
    }));
    const mot = (verdict.telemetry || []).find((t) => t.id === 'mot1');
    const drv = (verdict.telemetry || []).find((t) => t.id === 'drv1');
    console.log('MP_L298N motor speed:', mot?.details?.custom?.speed, 'drv:', JSON.stringify(drv?.details?.state?.analogVoltages || {}));
    expect(verdict.serial || '').toContain('MP_PWM_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('MP I2C LCD1602 displays text', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'lcd1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:21', to: 'lcd1:SDA' },
        { from: 'esp1:22', to: 'lcd1:SCL' },
        { from: 'esp1:3V3', to: 'lcd1:VCC' },
        { from: 'esp1:GND.1', to: 'lcd1:GND' },
      ],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_LCD1602);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['lcd1'], serialNeedle: 'MP_LCD_DONE', telemetryMode: 'detail',
    }));
    const lcd = (verdict.telemetry || []).find((t) => t.id === 'lcd1');
    console.log('MP_LCD serial:', JSON.stringify((verdict.serial || '').slice(-400)), 'lcd:', JSON.stringify(lcd?.details?.custom || {}));
    expect(JSON.stringify(lcd || {})).toContain('HiMP1602');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('MP Timer toggles LED', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 350, y: 100 },
      ],
      wires: [
        { from: 'esp1:2', to: 'led1:A' },
        { from: 'esp1:GND.1', to: 'led1:K' },
      ],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_EXTI_TIMER);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['led1'], serialNeedle: 'MP_EXTI_DONE', telemetryMode: 'detail',
    }));
    const led = (verdict.telemetry || []).find((t) => t.id === 'led1');
    console.log('MP_TIMER serial:', JSON.stringify((verdict.serial || '').slice(-300)), 'toggles:', JSON.stringify(led?.details?.state?.pinToggles || {}));
    expect(verdict.serial || '').toContain('MP_EXTI_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('MP Deep Sleep wakeup', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'esp1', type: 'openhw-esp32', attrs: { env: 'micropython' }, x: 100, y: 100 }],
      wires: [],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_DEEPSLEEP);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'MP_WOKE_DEEPSLEEP', telemetryMode: 'detail',
    }));
    console.log('MP_DEEPSLEEP serial:', JSON.stringify((verdict.serial || '').slice(-400)));
    expect(verdict.serial || '').toContain('MP_WOKE_DEEPSLEEP');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

