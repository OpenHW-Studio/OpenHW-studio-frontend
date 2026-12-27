import { test, expect } from '@playwright/test';

// F1 variant sweep (queued phase): host template + timing-sensitive
// cells (DHT22 bit slots, HC-SR04 pulseIn, NeoPixel show) per F1 board
// type. Interface cells (I2C SSD1306 / SPI MAX7219) live in
// stm32f1-i2c-sweep.spec.js / stm32f1-sweep.spec.js. Variants differ in
// FQBN + pin maps; PA1/PA2/PA3/PB8 are used (present on all F1 boards).
const VARIANTS = [
  'openhw-stm32-bluepill',
  'openhw-stm32f103cb',
  'openhw-stm32f103rc',
  'openhw-stm32-gd32f103c8',
  'openhw-stm32-gd32f103cb',
  'openhw-stm32-gd32f103rb',
  'openhw-stm32-maple-mini',
  'openhw-stm32-nucleo-f103rb',
];

const V3 = '3V3.1';
const GND = 'GND.1';

async function setupAndRun(page, type, circuit, needle, select) {
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(8000);
  const setup = await page.evaluate(({ t, c }) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'bp1', type: t, attrs: {}, x: 80, y: 100 }, ...c.components],
    wires: c.wires,
    code: c.code,
    ...(c.librariesTxt ? { librariesTxt: c.librariesTxt } : {}),
  }), { t: type, c: circuit });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
    forMs: a.forMs || 20000, selectTelemetry: a.select, serialNeedle: a.needle, telemetryMode: 'detail',
  }), { needle, select, forMs: circuit.forMs });
  console.log(`VARIANT ${type}: pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])}`);
  console.log(`VARIANT ${type} serial:`, String(verdict.serial || '').slice(0, 400));
  expect(verdict.pass).toBe(true);
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1500);
  return verdict;
}

function customOf(verdict, id) {
  const t = (verdict.telemetry || []).find((x) => x.id === id);
  return (t?.details?.custom || t?.details?.metrics?.custom || {});
}

test.describe('F1 variant sweep (host + timing cells)', () => {
  test.setTimeout(420000);

  for (const type of VARIANTS) {
    test(`host template (${type})`, async ({ page }) => {
      const verdict = await setupAndRun(page, type, {
        components: [],
        wires: [],
        code: 'void setup(){Serial.begin(9600);Serial.println("HOST_READY");}void loop(){Serial.println("HOST_TICK");delay(1000);}',
        forMs: 14000,
      }, 'HOST_READY', []);
      expect(verdict.serial || '').toContain('HOST_TICK');
    });

    test(`DHT22 timing (${type})`, async ({ page }) => {
      await setupAndRun(page, type, {
        components: [{ id: 'dht1', type: 'openhw-dht22', attrs: {}, x: 420, y: 120 }],
        wires: [
          { from: 'bp1:PA1', to: 'dht1:DATA' },
          { from: `bp1:${V3}`, to: 'dht1:VCC' },
          { from: `bp1:${GND}`, to: 'dht1:GND' },
        ],
        code: '#include <DHT.h>\nDHT dht(PA1, DHT22);\nvoid setup(){Serial.begin(9600);Serial.println("DHT_READY");dht.begin();}\nvoid loop(){float h=dht.readHumidity();float t=dht.readTemperature();Serial.print("DHT_H:");Serial.print(h,1);Serial.print(" DHT_T:");Serial.println(t,1);delay(2000);}',
        librariesTxt: 'DHT sensor library\n',
        forMs: 24000,
      }, 'DHT_READY', ['dht1']);
    });

    test(`HC-SR04 pulseIn (${type})`, async ({ page }) => {
      await setupAndRun(page, type, {
        components: [{ id: 'sr1', type: 'openhw-hc-sr04', attrs: {}, x: 420, y: 120 }],
        wires: [
          { from: 'bp1:PA2', to: 'sr1:TRIG' },
          { from: 'bp1:PA3', to: 'sr1:ECHO' },
          { from: `bp1:${V3}`, to: 'sr1:VCC' },
          { from: `bp1:${GND}`, to: 'sr1:GND' },
        ],
        code: 'void setup(){Serial.begin(9600);Serial.println("HC_READY");pinMode(PA2,OUTPUT);pinMode(PA3,INPUT);}\nvoid loop(){digitalWrite(PA2,LOW);delayMicroseconds(2);digitalWrite(PA2,HIGH);delayMicroseconds(10);digitalWrite(PA2,LOW);unsigned long e=pulseIn(PA3,HIGH);Serial.print("ECHO_US:");Serial.println(e);delay(1000);}',
        forMs: 24000,
      }, 'HC_READY', ['sr1']);
    });

    test(`NeoPixel show (${type})`, async ({ page }) => {
      const verdict = await setupAndRun(page, type, {
        components: [{ id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 420, y: 120 }],
        wires: [
          { from: 'bp1:PB8', to: 'neo1:DIN' },
          { from: `bp1:${V3}`, to: 'neo1:VCC' },
          { from: `bp1:${GND}`, to: 'neo1:GND' },
        ],
        code: '#include <Adafruit_NeoPixel.h>\nAdafruit_NeoPixel p(8, PB8, NEO_GRB + NEO_KHZ800);\nvoid setup(){Serial.begin(9600);Serial.println("NEO_READY");p.begin();p.setPixelColor(0,p.Color(255,0,0));p.setPixelColor(1,p.Color(0,255,0));p.show();Serial.println("NEO_SHOWN");}\nvoid loop(){delay(1000);}',
        librariesTxt: 'Adafruit NeoPixel\n',
        forMs: 20000,
      }, 'NEO_READY', ['neo1']);
      expect(Number(customOf(verdict, 'neo1').activePixels || 0)).toBeGreaterThanOrEqual(2);
    });
  }
});
