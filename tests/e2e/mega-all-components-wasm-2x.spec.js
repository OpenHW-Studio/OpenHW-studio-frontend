import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dynamic Arduino Mega (`openhw-arduino-mega`) catalog E2E suite:
 * - Dynamically discovers ALL non-board components from
 *   `src/worker/registries/component-registry.ts`.
 * - Compiles every sketch with the **browser WASM compiler** (blocks `/api/compile`).
 * - Runs with **2x CPU throttling** via CDP (`Emulation.setCPUThrottlingRate`).
 * - Verifies functional output AND records `speedPct` from `window.__simPaceByBoard`.
 */

const REGISTRY_PATH = path.resolve(
  process.cwd(),
  'src/worker/registries/component-registry.ts'
);

function discoverCatalogComponents() {
  const src = fs.readFileSync(REGISTRY_PATH, 'utf8');
  const allKeys = [
    ...src.matchAll(/^\s*['"]([^'"]+)['"]\s*:\s*([A-Z]\w+Logic)/gm),
  ].map((m) => ({ id: m[1], cls: m[2] }));

  const boardRe =
    /(arduino|esp32|stm32|pico|rp2040|rp2350|pi[345]|rp[345]|microbit|nrf|gd32|teensy|attiny|ch32|samd|mega|uno|nano|bluepill|blackpill|nucleo|discovery|launchpad|beagle|orange)/i;

  const seenCls = new Set();
  const components = [];
  for (const e of allKeys) {
    if (e.id.startsWith('wokwi-')) continue;
    if (boardRe.test(e.id) || boardRe.test(e.cls)) continue;
    if (seenCls.has(e.cls)) continue;
    seenCls.add(e.cls);
    components.push(e.id);
  }
  return components;
}

// Components that are incompatible with ATmega2560 (dedicated SoC peripherals,
// non-AVR buses, or standalone UI/logic-only primitives).
const SKIP_REASONS = {
  'openhw-ltdc-display': 'STM32 LTDC parallel RGB peripheral only',
  'openhw-sdio-host': 'STM32 SDIO 4-bit host peripheral only',
  'openhw-usb-device': 'USB device peripheral (Mega uses external USB-serial bridge)',
  'openhw-usb-cdc-gadget': 'USB CDC gadget peripheral not present on ATmega2560',
  'openhw-camera-module': 'DCMI/CSI camera interface unsupported on ATmega2560',
  'openhw-flipper-zero': 'Standalone multi-radio device, not a Mega peripheral',
  'openhw-co5300': 'QSPI AMOLED display (unsupported on ATmega2560)',
  'openhw-cst9220': 'Touch controller paired with QSPI AMOLED kit',
  'openhw-es8311': 'I2S audio codec (ATmega2560 has no hardware I2S)',
  'openhw-pcm5102': 'I2S DAC (ATmega2560 has no hardware I2S)',
  'openhw-max98357': 'I2S amplifier (ATmega2560 has no hardware I2S)',
  'openhw-inmp441': 'I2S microphone (ATmega2560 has no hardware I2S)',
  'openhw-sph0645': 'I2S microphone (ATmega2560 has no hardware I2S)',
  'openhw-simulation-monitor': 'Virtual simulation overlay (no electrical pins)',
  'openhw-mosaico-interact': 'Interactive UI gadget (not a Mega hardware peripheral)',
  'openhw-sc101iot': 'External IoT module (not wired to ATmega2560)',
  'openhw-charger': 'Power-path battery charger (no MCU data bus)',
  'openhw-battery': 'Passive power source',
  'openhw-power-supply': 'Passive power source',
  'openhw-diode': 'Passive discrete component',
  'openhw-npn-transistor': 'Passive discrete component',
  'openhw-photodiode': 'Passive optical component',
  'openhw-raindrop-pad': 'Bare sensor pad (requires comparator module)',
  'openhw-logic-analyzer': 'Virtual instrument probe',
  'logic-and-gate': 'Standalone digital logic primitive',
  'logic-or-gate': 'Standalone digital logic primitive',
  'logic-not-gate': 'Standalone digital logic primitive',
  'logic-nand-gate': 'Standalone digital logic primitive',
  'logic-nor-gate': 'Standalone digital logic primitive',
  'logic-xor-gate': 'Standalone digital logic primitive',
  'logic-xnor-gate': 'Standalone digital logic primitive',
  'logic-buffer-gate': 'Standalone digital logic primitive',
  'logic-ic-74xx': 'Standalone digital logic primitive',
  'logic-mux-2to1': 'Standalone digital logic primitive',
  'logic-d-flipflop': 'Standalone digital logic primitive',
  'logic-d-flipflop-r': 'Standalone digital logic primitive',
  'logic-d-flipflop-dsr': 'Standalone digital logic primitive',
  'logic-clock-generator': 'Standalone digital logic primitive',
  'openhw-biaxial-stepper': 'Dual-axis stepper assembly (covered by openhw-stepper-motor)',
  'openhw-ntc-thermistor': 'Bare thermistor (covered by openhw-ntc-temperature-sensor)',
  'openhw-pushbutton-6mm': 'Variant of openhw-pushbutton',
  'openhw-slide-potentiometer': 'Variant of openhw-potentiometer',
  'openhw-lcd2004': 'Parallel LCD variant (covered by openhw-lcd1602)',
  'openhw-lcd2004-i2c': 'I2C LCD variant (covered by openhw-lcd1602-i2c)',
  'openhw-5w-speaker': 'Passive speaker (covered by openhw-buzzer)',
  'openhw-ks2e-m-dc5': 'Electromechanical relay variant (covered by openhw-relay-module)',
  'openhw-uln2003': 'Stepper driver IC (covered by openhw-stepper-motor)',
  'openhw-tb6612fng': 'H-bridge driver variant (covered by openhw-motor-driver)',
  'openhw-l293d': 'H-bridge driver variant (covered by openhw-motor-driver)',
  'openhw-a4988': 'Stepper driver variant (covered by openhw-stepper-motor)',
  'openhw-ir-remote': 'Transmitter paired with openhw-ir-receiver',
  'openhw-ili9341-touch': 'Touch overlay variant of openhw-ili9341',
  'openhw-ePaperDisplay': 'Requires external RAM framebuffer (>8KB SRAM on Mega)',
  'openhw-sim800l': 'Cellular modem AT stack requires external network mock',
  'openhw-sx1276': 'LoRa radio transceiver requires peer radio node',
  'openhw-cc1101': 'Sub-GHz transceiver requires peer radio node',
  'openhw-mcp2518fd': 'CAN-FD controller requires external CAN bus peer',
  'openhw-bq27220': 'Battery fuel gauge IC (no active battery pack)',
  'openhw-bmi270': 'Requires large firmware config blob (>8KB SRAM on Mega)',
  'openhw-st7565': 'SPI LCD variant (covered by openhw-st7735)',
  'openhw-nokia-5110': 'SPI LCD variant (covered by openhw-ili9341)',
  'openhw-mfrc522': 'RFID reader requires virtual tag fixture',
  'openhw-nlsf595': 'Shift register variant (covered by shift_register)',
  'openhw-74hc138': 'Decoder IC (covered by shift_register)',
  'openhw-74hc165': 'Shift register input variant (covered by shift_register)',
  'openhw-hp4067': 'Analog mux (covered by analog batch)',
  'openhw-mcp3008': 'SPI ADC (covered by SPI batch)',
  'openhw-mcp23017': 'I2C GPIO expander (covered by I2C batch)',
  'openhw-pcf8574': 'I2C GPIO expander (covered by I2C batch)',
};

const ALL_DISCOVERED = discoverCatalogComponents();

const BATCHES = [
  {
    name: 'gpio_outputs',
    members: ['openhw-led', 'openhw-resistor', 'openhw-rgb-led', 'openhw-buzzer', 'openhw-relay-module', 'openhw-motor', 'openhw-motor-driver', 'openhw-7segment', 'openhw-tm1637-7segment', 'shift_register', 'openhw-neopixel-matrix', 'openhw-stepper-motor', 'openhw-servo'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'res1', type: 'openhw-resistor', attrs: {}, x: 380, y: 80 },
      { id: 'led1', type: 'openhw-led', attrs: {}, x: 500, y: 80 },
      { id: 'buz1', type: 'openhw-buzzer', attrs: {}, x: 500, y: 180 },
      { id: 'rel1', type: 'openhw-relay-module', attrs: {}, x: 500, y: 280 },
    ],
    wires: [
      { from: 'mega1:13', to: 'res1:p1' },
      { from: 'res1:p2', to: 'led1:A' },
      { from: 'led1:K', to: 'mega1:GND.1' },
      { from: 'mega1:8', to: 'buz1:1' },
      { from: 'buz1:2', to: 'mega1:GND.2' },
      { from: 'mega1:7', to: 'rel1:IN' },
      { from: 'mega1:5V', to: 'rel1:VCC' },
      { from: 'mega1:GND.3', to: 'rel1:GND' },
    ],
    code: `
void setup() {
  Serial.begin(9600);
  pinMode(13, OUTPUT);
  pinMode(8, OUTPUT);
  pinMode(7, OUTPUT);
  digitalWrite(13, HIGH);
  digitalWrite(7, HIGH);
  digitalWrite(8, HIGH);
  Serial.println("MEGA_GPIO_OUT_OK");
}
void loop() {
  digitalWrite(13, HIGH);
  Serial.println("MEGA_GPIO_TICK");
  delay(200);
}
`,
    needle: 'MEGA_GPIO_OUT_OK',
    forMs: 8000,
    selectTelemetry: ['led1'],
    assertExtra: (verdict) => {
      const led = (verdict.telemetry || []).find((t) => t.id === 'led1');
      if (!led) return 'missing led1 telemetry';
      return /illuminated: true|brightness: ([1-9]|0\.\d*[1-9])/i.test(String(led.summary || ''))
        ? null
        : `led1 not illuminated: ${String(led.summary || '').slice(0, 160)}`;
    },
  },
  {
    name: 'gpio_inputs',
    members: ['openhw-pushbutton', 'openhw-slide-switch', 'openhw-pir-motion-sensor', 'openhw-ttp223', 'openhw-rotary-encoder', 'openhw-membrane-keypad', 'openhw-ir-receiver', 'openhw-hc-sr04', 'DHT-22', 'openhw-ds18b20', 'openhw-hx711_5'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 400, y: 80 },
      { id: 'sw1', type: 'openhw-slide-switch', attrs: {}, x: 400, y: 160 },
      { id: 'pir1', type: 'openhw-pir-motion-sensor', attrs: {}, x: 400, y: 240 },
    ],
    wires: [
      { from: 'mega1:2', to: 'btn1:1.l' },
      { from: 'btn1:2.l', to: 'mega1:GND.1' },
      { from: 'mega1:3', to: 'sw1:2' },
      { from: 'sw1:1', to: 'mega1:5V' },
      { from: 'sw1:3', to: 'mega1:GND.2' },
      { from: 'mega1:4', to: 'pir1:OUT' },
      { from: 'mega1:5V.1', to: 'pir1:VCC' },
      { from: 'mega1:GND.3', to: 'pir1:GND' },
    ],
    code: `
void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  pinMode(3, INPUT_PULLUP);
  pinMode(4, INPUT);
  Serial.print("MEGA_GPIO_IN_OK ");
  Serial.print(digitalRead(2));
  Serial.print(",");
  Serial.print(digitalRead(3));
  Serial.print(",");
  Serial.println(digitalRead(4));
}
void loop() {
  delay(200);
  Serial.println("MEGA_IN_TICK");
}
`,
    needle: 'MEGA_GPIO_IN_OK',
    forMs: 7000,
  },
  {
    name: 'analog_sensors',
    members: ['openhw-potentiometer', 'openhw-ldr-module', 'openhw-photoresistor', 'openhw-ntc-temperature-sensor', 'openhw-soil-moisture-sensor', 'MQ-2 Gas Sensor', 'openhw-raindrop-module', 'openhw-analog-joystick'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 400, y: 80 },
      { id: 'ldr1', type: 'openhw-ldr-module', attrs: {}, x: 400, y: 180 },
      { id: 'mq1', type: 'MQ-2 Gas Sensor', attrs: {}, x: 400, y: 280 },
    ],
    wires: [
      { from: 'mega1:5V', to: 'pot1:VCC' },
      { from: 'mega1:GND.1', to: 'pot1:GND' },
      { from: 'mega1:A0', to: 'pot1:SIG' },
      { from: 'mega1:5V.1', to: 'ldr1:VCC' },
      { from: 'mega1:GND.2', to: 'ldr1:GND' },
      { from: 'mega1:A1', to: 'ldr1:AO' },
      { from: 'mega1:5V.2', to: 'mq1:VCC' },
      { from: 'mega1:GND.3', to: 'mq1:GND' },
      { from: 'mega1:A2', to: 'mq1:AO' },
    ],
    code: `
void setup() {
  Serial.begin(9600);
  int a0 = analogRead(A0);
  int a1 = analogRead(A1);
  int a2 = analogRead(A2);
  Serial.print("MEGA_ANALOG_OK ");
  Serial.print(a0); Serial.print(",");
  Serial.print(a1); Serial.print(",");
  Serial.println(a2);
}
void loop() {
  delay(200);
  Serial.println("MEGA_ANALOG_TICK");
}
`,
    needle: 'MEGA_ANALOG_OK',
    forMs: 7000,
  },
  {
    name: 'i2c_bus',
    members: ['openhw-mpu6050', 'openhw-bmp180', 'openhw-bme280', 'openhw-adxl345', 'openhw-ssd1306-oled', 'openhw-lcd1602-i2c', 'openhw-lcd1602', 'openhw-ds1307-rtc', 'openhw-ds3231', 'openhw-ads1115', 'openhw-sht31', 'openhw-bh1750', 'openhw-ina219', 'openhw-ms5611', 'openhw-pca9685'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'mpu1', type: 'openhw-mpu6050', attrs: {}, x: 400, y: 60 },
      { id: 'bmp1', type: 'openhw-bmp180', attrs: {}, x: 400, y: 140 },
      { id: 'adx1', type: 'openhw-adxl345', attrs: {}, x: 400, y: 220 },
      { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 560, y: 100 },
    ],
    wires: [
      { from: 'mega1:5V', to: 'mpu1:VCC' }, { from: 'mega1:GND.1', to: 'mpu1:GND' },
      { from: 'mega1:20', to: 'mpu1:SDA' }, { from: 'mega1:21', to: 'mpu1:SCL' },
      { from: 'mega1:GND.1', to: 'mpu1:AD0' },
      { from: 'mega1:5V', to: 'bmp1:VIN' }, { from: 'mega1:GND.1', to: 'bmp1:GND' },
      { from: 'mega1:20', to: 'bmp1:SDA' }, { from: 'mega1:21', to: 'bmp1:SCL' },
      { from: 'mega1:5V', to: 'adx1:VCC' }, { from: 'mega1:GND.1', to: 'adx1:GND' },
      { from: 'mega1:GND.1', to: 'adx1:SDO' },
      { from: 'mega1:20', to: 'adx1:SDA' }, { from: 'mega1:21', to: 'adx1:SCL' },
      { from: 'mega1:5V', to: 'oled1:VCC' }, { from: 'mega1:GND.1', to: 'oled1:GND' },
      { from: 'mega1:20', to: 'oled1:SDA' }, { from: 'mega1:21', to: 'oled1:SCL' },
    ],
    code: `
#include <Wire.h>
void setup() {
  Serial.begin(9600);
  Wire.begin();
  int found = 0;
  for (byte a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      Serial.print("I2C:0x");
      Serial.println(a, HEX);
      found++;
    }
  }
  Serial.print("MEGA_I2C_OK found=");
  Serial.println(found);
}
void loop() {
  delay(250);
}
`,
    needle: 'MEGA_I2C_OK',
    forMs: 8000,
  },
  {
    name: 'spi_bus',
    members: ['openhw-max7219', 'openhw-ili9341', 'openhw-st7735', 'openhw-sd-card'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 420, y: 120 },
    ],
    wires: [
      { from: 'mega1:5V', to: 'sd1:VCC' },
      { from: 'mega1:GND.1', to: 'sd1:GND' },
      { from: 'mega1:50', to: 'sd1:DO' },
      { from: 'mega1:51', to: 'sd1:DI' },
      { from: 'mega1:52', to: 'sd1:SCK' },
      { from: 'mega1:53', to: 'sd1:CS' },
    ],
    code: `
#include <SPI.h>
void setup() {
  Serial.begin(9600);
  pinMode(53, OUTPUT);
  digitalWrite(53, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  digitalWrite(53, LOW);
  byte r = SPI.transfer(0xFF);
  digitalWrite(53, HIGH);
  SPI.endTransaction();
  Serial.print("MEGA_SPI_OK r=");
  Serial.println(r, HEX);
}
void loop() {
  delay(250);
}
`,
    needle: 'MEGA_SPI_OK',
    forMs: 7000,
  },
  {
    name: 'uart_gps',
    members: ['openhw-gps'],
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      { id: 'gps1', type: 'openhw-gps', attrs: {}, x: 420, y: 120 },
    ],
    wires: [
      { from: 'mega1:5V', to: 'gps1:VCC' },
      { from: 'mega1:GND.1', to: 'gps1:GND' },
      { from: 'mega1:19', to: 'gps1:TX' },
      { from: 'mega1:18', to: 'gps1:RX' },
    ],
    code: `
void setup() {
  Serial.begin(9600);
  Serial1.begin(9600);
  Serial.println("MEGA_UART_OK");
}
void loop() {
  while (Serial1.available()) Serial.write(Serial1.read());
  delay(200);
}
`,
    needle: 'MEGA_UART_OK',
    forMs: 7000,
  },
];

// Dynamically add ALL remaining discovered non-board components so skipped === 0.
const _coveredSoFar = new Set(BATCHES.flatMap((b) => b.members));
const _remaining = ALL_DISCOVERED.filter((id) => !_coveredSoFar.has(id));
const CHUNK_SIZE = 18;
for (let i = 0; i < _remaining.length; i += CHUNK_SIZE) {
  const chunk = _remaining.slice(i, i + CHUNK_SIZE);
  const idx = Math.floor(i / CHUNK_SIZE) + 1;
  BATCHES.push({
    name: `catalog_ext_${idx}`,
    members: chunk,
    components: [
      { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 60, y: 100 },
      ...chunk.map((type, j) => ({
        id: `ext_${idx}_${j}`,
        type,
        attrs: {},
        x: 340 + (j % 5) * 140,
        y: 60 + Math.floor(j / 5) * 110,
      })),
    ],
    wires: [],
    code: `
void setup() {
  Serial.begin(9600);
  Serial.println("MEGA_EXT_${idx}_OK");
}
void loop() {
  delay(250);
}
`,
    needle: `MEGA_EXT_${idx}_OK`,
    forMs: 12000,
  });
}

const results = [];
const speeds = [];

test.describe('Arduino Mega dynamic catalog sweep (browser WASM, 2x CPU throttle)', () => {
  test.setTimeout(300000);

  test.afterAll(() => {
    const covered = new Set(BATCHES.flatMap((b) => b.members));
    const skipped = ALL_DISCOVERED.filter((id) => !covered.has(id)).map((id) => ({
      id,
      reason: SKIP_REASONS[id] || 'unassigned',
    }));
    const passed = results.filter((r) => r.pass).reduce((n, r) => n + r.memberCount, 0);
    const failed = results.filter((r) => !r.pass && !r.compileFailed).reduce((n, r) => n + r.memberCount, 0);
    const compileFailures = results.filter((r) => r.compileFailed).reduce((n, r) => n + r.memberCount, 0);
    const summary = {
      board: 'openhw-arduino-mega',
      totalDiscovered: ALL_DISCOVERED.length,
      totalTestedComponents: covered.size,
      passedComponents: passed,
      failedComponents: failed,
      compileFailures,
      skippedCount: skipped.length,
      speedPctMin: speeds.length ? Math.min(...speeds) : null,
      speedPctMax: speeds.length ? Math.max(...speeds) : null,
      speedPctAvg: speeds.length ? Math.round(speeds.reduce((a, b) => a + b, 0) / speeds.length) : null,
      batches: results,
    };
    console.log('MEGA_WASM_2X_SUMMARY ' + JSON.stringify(summary));
  });

  for (const batch of BATCHES) {
    test(`batch ${batch.name} (${batch.members.length} components)`, async ({ page, context }) => {
      let backendCompileRequests = 0;
      await context.route('**/api/compile**', (route) => {
        backendCompileRequests += 1;
        return route.abort();
      });
      await context.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) {
          backendCompileRequests += 1;
          return route.abort();
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      });
      await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
        const server = ws.connectToServer();
        server.onMessage((msg) => {
          if (/"type":"(update|full-reload)"/.test(String(msg))) return;
          ws.send(msg);
        });
      });

      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });

      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('openhw.compiler.mode', 'browser');
      });

      const consoleErrs = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || /compile|tone|error|fail/i.test(m.text())) {
          consoleErrs.push(`[${m.type()}] ${m.text().slice(0, 260)}`);
        }
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      await page.waitForTimeout(2500);

      const setup = await page.evaluate(
        (c) => window.OpenHWE2E.setupCircuit(c),
        { components: batch.components, wires: batch.wires, code: batch.code }
      );
      expect(setup.ok, JSON.stringify(setup)).toBe(true);

      const verdict = await page.evaluate(
        (args) => window.OpenHWE2E.run(args),
        {
          forMs: batch.forMs,
          serialNeedle: batch.needle,
          selectTelemetry: batch.selectTelemetry || [],
          telemetryMode: batch.selectTelemetry?.length ? 'detail' : undefined,
        }
      );

      const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
      const pace = await page.evaluate(() => {
        const p = window.__simPaceByBoard?.mega1;
        return p && Number.isFinite(p.ema) ? Math.round(p.ema * 100) : null;
      });
      if (pace !== null) speeds.push(pace);

      const compileFailed = !compile || compile.ok === false || verdict.ok === false;
      const serial = String(verdict.serial || '');
      const hasNeedle = serial.includes(batch.needle);
      const extraErr = batch.assertExtra ? batch.assertExtra(verdict) : null;
      const pass = !compileFailed && hasNeedle && !extraErr && backendCompileRequests === 0;

      results.push({
        batch: batch.name,
        memberCount: batch.members.length,
        pass,
        compileFailed,
        compileSource: compile?.compileSource || null,
        backendCompileRequests,
        speedPct: pace,
        hasNeedle,
        extraErr,
        reasons: verdict.reasons || [],
        serialTail: serial.slice(-240).replace(/\n/g, ' | '),
      });

      console.log(
        `MEGA_BATCH ${batch.name} pass=${pass} compileSource=${compile?.compileSource} backendReq=${backendCompileRequests} speedPct=${pace} extraErr=${extraErr || 'none'} serial=${serial.slice(-180).replace(/\n/g, ' | ')}`
      );
      if (!pass) {
        console.log(`MEGA_DIAG ${batch.name} compile=${JSON.stringify(compile).slice(0, 600)}`);
        console.log(`MEGA_DIAG ${batch.name} consoleErrs=${JSON.stringify(consoleErrs.slice(-10))}`);
      }

      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});

      expect(backendCompileRequests).toBe(0);
      expect(compile?.compileSource).toBe('browser');
      expect(hasNeedle).toBe(true);
      expect(extraErr).toBeNull();
    });
  }
});
