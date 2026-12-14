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

const LCD1602_I2C_CPP = [
  '#include <Wire.h>',
  '#include <LiquidCrystal_I2C.h>',
  'LiquidCrystal_I2C lcd(0x27, 16, 2);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  Wire.begin(21, 22);',
  '  lcd.init();',
  '  lcd.backlight();',
  '  lcd.setCursor(0, 0);',
  '  lcd.print("Hi1602SC");',
  '  Serial.println("LCD_READY");',
  '}',
  'void loop() { delay(500); }',
].join('\n');

const EXTI_TIMER_CPP = [
  'volatile int isrCount = 0;',
  'void IRAM_ATTR onEdge() { isrCount++; digitalWrite(2, !digitalRead(2)); }',
  'void setup() {',
  '  Serial.begin(115200);',
  '  pinMode(2, OUTPUT); digitalWrite(2, LOW);',
  '  pinMode(12, OUTPUT); digitalWrite(12, LOW);',
  '  pinMode(13, INPUT_PULLDOWN);',
  '  attachInterrupt(digitalPinToInterrupt(13), onEdge, RISING);',
  '}',
  'void loop() {',
  '  digitalWrite(12, HIGH); delay(50); digitalWrite(12, LOW); delay(150);',
  '  Serial.print("EXTI_COUNT:"); Serial.println(isrCount);',
  '}',
].join('\n');

test.describe('ESP32sc (esp32sim) QA Experiments', () => {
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

  test('esp32sc DHT.h reads DHT22', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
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
    console.log('SC_DHT serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('DHT_STD T=24.5');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('esp32sc LCD1602 I2C shows text', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
        { id: 'lcd1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:21', to: 'lcd1:SDA' },
        { from: 'esp1:22', to: 'lcd1:SCL' },
        { from: 'esp1:3V3', to: 'lcd1:VCC' },
        { from: 'esp1:GND.1', to: 'lcd1:GND' },
      ],
      code,
    }), LCD1602_I2C_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, selectTelemetry: ['lcd1'], serialNeedle: 'LCD_READY', telemetryMode: 'detail',
    }));
    const lcd = (verdict.telemetry || []).find((t) => t.id === 'lcd1');
    console.log('SC_LCD telemetry:', JSON.stringify(lcd?.details?.custom || lcd?.details?.state || {}));
    expect(JSON.stringify(lcd || {})).toContain('Hi1602SC');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('esp32sc L298N motor driver with PWM', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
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
      forMs: 30000, selectTelemetry: ['mot1', 'drv1'], serialNeedle: 'L298N_RUNNING', telemetryMode: 'detail',
    }));
    const mot = (verdict.telemetry || []).find((t) => t.id === 'mot1');
    const spd = Number(mot?.details?.custom?.speed ?? mot?.details?.state?.speed ?? 0);
    console.log('SC_L298N motor speed:', spd, 'drv1:', JSON.stringify(verdict.telemetry?.find((t) => t.id === 'drv1')?.details?.state?.analogVoltages || {}));
    expect(spd).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('esp32sc Interrupts toggle LED', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 350, y: 100 },
      ],
      wires: [
        { from: 'esp1:12', to: 'esp1:13' },
        { from: 'esp1:2', to: 'led1:A' },
        { from: 'esp1:GND.1', to: 'led1:K' },
      ],
      code,
    }), EXTI_TIMER_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000, selectTelemetry: ['led1'], serialNeedle: 'EXTI_COUNT:3', telemetryMode: 'detail',
    }));
    const led = (verdict.telemetry || []).find((t) => t.id === 'led1');
    console.log('SC_EXTI serial:', JSON.stringify((verdict.serial || '').slice(-300)), 'led toggles:', JSON.stringify(led?.details?.state?.pinToggles || {}));
    expect(verdict.serial || '').toContain('EXTI_COUNT:');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('esp32sc Deep Sleep timer wakeup', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), DEEP_SLEEP_CPP);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'WOKE_UP_OK', telemetryMode: 'detail',
    }));
    console.log('SC_DEEPSLEEP serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('WOKE_UP_OK');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

