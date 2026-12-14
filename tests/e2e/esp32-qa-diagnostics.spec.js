import { test, expect } from '@playwright/test';

const DHT_LIB_CPP = [
  '#include <DHT.h>',
  'DHT dht(4, DHT22);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  dht.begin();',
  '  delay(2200);',
  '  float t = dht.readTemperature();',
  '  float h = dht.readHumidity();',
  '  Serial.print("DHT_STD T="); Serial.print(t);',
  '  Serial.print(" H="); Serial.println(h);',
  '}',
  'void loop() { delay(2500); float t = dht.readTemperature(); float h = dht.readHumidity(); Serial.print("DHT_STD T="); Serial.print(t); Serial.print(" H="); Serial.println(h); }',
].join('\n');

const DEEP_SLEEP_CPP = [
  '#include <esp_sleep.h>',
  'RTC_DATA_ATTR int bootCount = 0;',
  'void setup() {',
  '  Serial.begin(115200);',
  '  bootCount++;',
  '  Serial.print("BOOT_COUNT="); Serial.println(bootCount);',
  '  if (bootCount < 2) {',
  '    esp_sleep_enable_timer_wakeup(2000000ULL);',
  '    Serial.println("ENTERING_DEEP_SLEEP");',
  '    Serial.flush();',
  '    esp_deep_sleep_start();',
  '  }',
  '  Serial.println("WOKE_UP_OK");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

const L298N_CPP = [
  'void setup() {',
  '  Serial.begin(115200);',
  '  pinMode(16, OUTPUT);',
  '  pinMode(17, OUTPUT);',
  '  pinMode(18, OUTPUT);',
  '  digitalWrite(17, HIGH);',
  '  digitalWrite(18, LOW);',
  '  ledcAttach(16, 1000, 8);',
  '  ledcWrite(16, 200);',
  '  Serial.println("L298N_RUNNING");',
  '}',
  'void loop() { delay(500); }',
].join('\n');

const MP_BLINK = [
  'from machine import Pin',
  'import time',
  'led = Pin(16, Pin.OUT)',
  'for i in range(4):',
  '    led.value(1)',
  '    print("MP_LED=1")',
  '    time.sleep(0.5)',
  '    led.value(0)',
  '    print("MP_LED=0")',
  '    time.sleep(0.5)',
  'print("MP_BLINK_DONE")',
].join('\n');

const MP_DHT = [
  'from machine import Pin',
  'import dht, time',
  'd = dht.DHT22(Pin(4))',
  'time.sleep(1)',
  'try:',
  '    d.measure()',
  '    print("MP_DHT_OK", d.temperature(), d.humidity())',
  'except Exception as e:',
  '    print("MP_DHT_ERR", repr(e))',
].join('\n');

test.describe('ESP32 QA Diagnostics (DHT.h, DeepSleep, L298N, MicroPython)', () => {
  test.setTimeout(420000);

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

  test('C++ standard DHT.h library reads DHT22', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'dht1', type: 'openhw-dht22', attrs: { temperature: 24.5, humidity: 55.0 }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:GPIO4', to: 'dht1:DATA' },
        { from: 'esp1:3V3', to: 'dht1:VCC' },
        { from: 'esp1:GND.1', to: 'dht1:GND' },
      ],
      code,
    }), DHT_LIB_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: 'DHT_STD T=24.5', telemetryMode: 'detail',
    }));
    console.log('DHT_STD serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('DHT_STD T=24.5');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('C++ Deep Sleep timer wakeup', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), DEEP_SLEEP_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'WOKE_UP_OK', telemetryMode: 'detail',
    }));
    console.log('DEEPSLEEP serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('WOKE_UP_OK');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('C++ L298N motor driver with PWM', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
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
      code,
    }), L298N_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000, selectTelemetry: ['mot1', 'drv1'], serialNeedle: 'L298N_RUNNING', telemetryMode: 'detail',
    }));
    console.log('L298N telemetry:', JSON.stringify(verdict.telemetry || []));
    expect(verdict.serial || '').toContain('L298N_RUNNING');
    const mot = (verdict.telemetry || []).find((t) => t.id === 'mot1');
    const spd = Number(mot?.details?.custom?.speed ?? mot?.details?.state?.speed ?? 0);
    console.log('L298N motor speed:', spd);
    expect(spd).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('MicroPython LED blink and DHT22', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 320, y: 100 },
        { id: 'dht1', type: 'openhw-dht22', attrs: { temperature: 24.5, humidity: 55.0 }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:16', to: 'led1:A' },
        { from: 'esp1:GND.1', to: 'led1:K' },
        { from: 'esp1:GPIO4', to: 'dht1:DATA' },
        { from: 'esp1:3V3', to: 'dht1:VCC' },
        { from: 'esp1:GND.2', to: 'dht1:GND' },
      ],
      code: '//mp-placeholder',
    }));
    expect(setup.ok).toBe(true);
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_BLINK + '\n' + MP_DHT);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['led1'], serialNeedle: 'MP_DHT_', telemetryMode: 'detail',
    }));
    console.log('MP_QA serial:', JSON.stringify((verdict.serial || '').slice(-1500)));
    console.log('MP_QA telemetry:', JSON.stringify(verdict.telemetry || []));
    expect(verdict.serial || '').toContain('MP_BLINK_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

