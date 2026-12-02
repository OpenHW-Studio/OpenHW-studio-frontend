import { test, expect } from '@playwright/test';

const CASES = [
  {
    label: 'ESP32 + Adafruit SSD1306 (Adafruit GFX + BusIO with .c files)',
    fqbn: 'esp32:esp32:esp32',
    libraries_txt: 'Adafruit SSD1306\nAdafruit GFX Library\nAdafruit BusIO\n',
    code: [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      'Adafruit_SSD1306 display(128, 64, &Wire, -1);',
      'void setup() { Wire.begin(); display.begin(SSD1306_SWITCHCAPVCC, 0x3C); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'ESP32-C3 + ArduinoJson',
    fqbn: 'esp32:esp32:esp32c3',
    libraries_txt: 'ArduinoJson\n',
    code: [
      '#include <ArduinoJson.h>',
      'void setup() { JsonDocument doc; doc["ok"] = 1; }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'ESP32-S3 + ModbusMaster',
    fqbn: 'esp32:esp32:esp32s3',
    libraries_txt: 'ModbusMaster\n',
    code: [
      '#include <ModbusMaster.h>',
      'ModbusMaster node;',
      'void setup() { Serial.begin(9600); node.begin(1, Serial); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'ESP32-C6 + Adafruit SSD1306 (GFX + BusIO)',
    fqbn: 'esp32:esp32:esp32c6',
    libraries_txt: 'Adafruit SSD1306\nAdafruit GFX Library\nAdafruit BusIO\n',
    code: [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      'Adafruit_SSD1306 display(128, 64, &Wire, -1);',
      'void setup() { Wire.begin(); display.begin(SSD1306_SWITCHCAPVCC, 0x3C); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'Pico 1 + Servo + Wire',
    fqbn: 'rp2040:rp2040:rpipico',
    libraries_txt: 'Servo\n',
    code: [
      '#include <Servo.h>',
      '#include <Wire.h>',
      'Servo s;',
      'void setup() { Wire.begin(); s.attach(15); s.write(90); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'Pico 2 + ModbusMaster',
    fqbn: 'rp2040:rp2040:rpipico2',
    libraries_txt: 'ModbusMaster\n',
    code: [
      '#include <ModbusMaster.h>',
      'ModbusMaster node;',
      'void setup() { Serial1.begin(9600); node.begin(1, Serial1); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'STM32F1 (Bluepill) + OneWire + DallasTemperature',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    libraries_txt: 'OneWire\nDallasTemperature\n',
    code: [
      '#include <OneWire.h>',
      '#include <DallasTemperature.h>',
      'OneWire oneWire(PA0);',
      'DallasTemperature sensors(&oneWire);',
      'void setup() { sensors.begin(); }',
      'void loop() {}',
    ].join('\n'),
  },
  {
    label: 'STM32F4 (Nucleo F411RE) + Adafruit SSD1306 (GFX + BusIO)',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    libraries_txt: 'Adafruit SSD1306\nAdafruit GFX Library\nAdafruit BusIO\n',
    code: [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      'Adafruit_SSD1306 display(128, 64, &Wire, -1);',
      'void setup() { Wire.begin(); display.begin(SSD1306_SWITCHCAPVCC, 0x3C); }',
      'void loop() {}',
    ].join('\n'),
  },
];

test.describe('in-browser compilation matrix', () => {
  for (const c of CASES) {
    test(c.label, async ({ page, context }) => {
      test.setTimeout(240000);
      await context.route('**/api/compile**', (route) => route.abort());
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

      const res = await page.evaluate(async (item) => {
        const { compileInBrowser } = await import('/src/compile/browserCompile.js');
        try {
          const out = await compileInBrowser({
            fqbn: item.fqbn,
            code: item.code,
            libraries_txt: item.libraries_txt,
          });
          return {
            ok: true,
            compileSource: out?.compileSource,
            artifactType: out?.artifactType,
            totalMs: out?.totalMs,
            hasElf: !!out?.elf,
          };
        } catch (err) {
          return { ok: false, error: err?.message || String(err), code: err?.code || null };
        }
      }, c);

      console.log(`[MATRIX] ${c.label}: ${JSON.stringify(res)}`);
      expect(res.ok, `${c.label} failed: ${res.error}`).toBe(true);
      expect(res.compileSource).toBe('browser');
      expect(res.hasElf).toBe(true);
    });
  }
});
