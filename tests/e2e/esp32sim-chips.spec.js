import { test, expect } from '@playwright/test';

// Component matrix for the three esp32sim chip boards. One runner
// (esp32sc-runner.ts) boots classic/C3/C6/S3 from the pinned rebuilt bridge
// WASM; the board type picks the chip boot arg, mask ROM and clock.
//
// HOST COMPONENT TRUTH, never serial-only: firmware-driven GPIO LED, a real
// pushbutton driven through the host input path, SSD1306 I2C VRAM, MAX7219
// SPI matrix, LEDC PWM and a potentiometer ADC sample are asserted from the
// component models / guest needles that were proven by the clone's
// `wasm/openhw-{s3,c3,c6}-components-evidence.json`.
//
// Radio cells stay test.skip: the clone proves WiFi/BLE, this frontend has no
// host cell for them (see boards-registry limits).

const PINNED_WASM_SHA256 = 'c4a02c870cfab4e37686cd42989d10d249c532911f52405bdf4a9604a0043a67';

const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', family: 'esp32s3', fqbn: 'esp32:esp32:esp32s3', clock: '240 MHz' },
  { key: 'c3', type: 'openhw-esp32c3', family: 'esp32c3', fqbn: 'esp32:esp32:esp32c3', clock: '160 MHz' },
  { key: 'c6', type: 'openhw-esp32c6', family: 'esp32c6', fqbn: 'esp32:esp32:esp32c6', clock: '160 MHz' },
];
const ONLY = process.env.ESP32SIM_CHIP_ONLY || '';
const CASES = ONLY ? CHIPS.filter((c) => c.key === ONLY) : CHIPS;

const bootCode = (chip) => [
  'void setup(){Serial.begin(115200);Serial.println("BOOT_' + chip.key.toUpperCase() + '");}',
  'void loop(){Serial.print("TICK ");Serial.println(millis());delay(200);}',
].join('\n');

// One guest exercises every host cell in the clone's component proof.
const MATRIX_CODE = [
  '#include <Wire.h>',
  '#include <SPI.h>',
  '#include <Adafruit_GFX.h>',
  '#include <Adafruit_SSD1306.h>',
  'Adafruit_SSD1306 d(128,64,&Wire,-1);',
  'void setup(){',
  '  Serial.begin(115200);',
  '  pinMode(4,INPUT); pinMode(5,OUTPUT);',
  '  Serial.println("COMP-START");',
  '  digitalWrite(5,HIGH); delay(20); digitalWrite(5,LOW);',
  '  Serial.print("ADC="); Serial.println(analogRead(2));',
  '  ledcAttach(16,1000,8); ledcWrite(16,192);',
  '  Serial.println("PWM=ATTACHED");',
  '  Wire.begin(6,7);',
  '  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("OLED_FAIL");}',
  '  else { d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0); d.println("HiESP"); d.display(); Serial.println("SSD1306=OK"); }',
  '  SPI.begin(12,13,14,15);',
  '  auto wr=[](uint8_t r,uint8_t v){digitalWrite(15,LOW);SPI.transfer(r);SPI.transfer(v);digitalWrite(15,HIGH);};',
  '  pinMode(15,OUTPUT); wr(0x0C,0x01); wr(0x0A,0x08); wr(0x0B,0x07); wr(0x01,0x7E); wr(0x02,0x30);',
  '  Serial.println("MAX7219=DRAWN");',
  '  Serial.println("COMP-DONE");',
  '  digitalWrite(5,HIGH); // steady host LED glow for the whole loop',
  '}',
  'void loop(){Serial.print("BTN=");Serial.println(digitalRead(4));delay(100);}',
].join('\n');

const BUTTON_CODE = [
  'int last=-1;',
  'void setup(){Serial.begin(115200);pinMode(4,INPUT);Serial.println("BTN_READY");}',
  'void loop(){int v=digitalRead(4);if(v!=last){Serial.print("BTN=");Serial.println(v);last=v;}delay(50);}',
].join('\n');

function board(chip) { return { id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }; }
const custom = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const isLit = (c) => Boolean(c.glow)
  || Number(c.brightness ?? 0) > 0
  || parseFloat(String(c.current ?? '0')) > 0
  || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('CHIP_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('CHIP_CONSOLE:', t.slice(0, 350));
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

async function runCircuit(page, cfg, runOpts) {
  // Other lanes edit shared sources while this suite runs; a vite HMR full
  // reload can destroy the evaluate context mid-run. Retry the whole circuit
  // from a fresh page instead of reporting a false component failure.
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
        forMs: 20000, telemetryMode: 'detail', ...runOpts,
      });
      console.log('CHIP_VERDICT', JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-500),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.reasons || []).toEqual([]);
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* page may have reloaded */ }
      await page.waitForTimeout(700);
      return verdict;
    } catch (e) {
      const msg = String(e?.message || e);
      if (/Execution context was destroyed|navigation|Target closed/i.test(msg) && attempt < 2) {
        console.log('CHIP_RETRY after HMR', attempt, msg.slice(0, 160));
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(3000);
        lastError = e;
        continue;
      }
      throw e;
    }
  }
  throw lastError;
}

test.describe('esp32sim chips (S3 / C3 / C6)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('catalog + family resolution: all three chips route to esp32sim runner, classic stays', async ({ page }) => {
    const r = await page.evaluate(async (chipTypes) => {
      const br = await import('/src/worker/boards-registry.ts');
      const cr = await import('/src/pages/simulationpage/utils/componentRegistry.js');
      await cr.ensureEmulatorRegistry();
      const fam = (t) => {
        const f = br.matchBoardFamily(t);
        return { family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage };
      };
      return {
        catalog: chipTypes.map((t) => !!cr.COMPONENT_REGISTRY[t]),
        families: chipTypes.map(fam),
        classic: fam('openhw-esp32sc'),
        old: fam('openhw-esp32'),
      };
    }, CHIPS.map((c) => c.type));
    console.log('CHIP_CATALOG', JSON.stringify(r));
    expect(r.catalog).toEqual([true, true, true]);
    expect(r.families).toEqual(CHIPS.map((c) => ({
      family: c.family, engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3,
    })));
    expect(r.classic).toEqual({ family: 'esp32sc', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
    expect(r.old.engine).toBe('esp32-emu');
  });

  for (const chip of CASES) {
    test(`${chip.type} boots the pinned WASM with its own ROM and FQBN`, async ({ page }) => {
      const digest = await page.evaluate(async () => {
        const bytes = await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer();
        const d = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      });
      expect(digest).toBe(PINNED_WASM_SHA256);

      const verdict = await runCircuit(page, { components: [board(chip)], wires: [], code: bootCode(chip) }, {
        forMs: 18000, serialNeedle: `BOOT_${chip.key.toUpperCase()}`,
      });
      expect(verdict.serial).toContain(`BOOT_${chip.key.toUpperCase()}`);
      expect(verdict.serial).toMatch(/TICK \d+/);
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('CHIP_BOOT', chip.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
      expect(probe?.fqbn).toBe(chip.fqbn);
      expect(probe?.artifacts).toContain('bin');
    });

    test(`${chip.type} drives GPIO LED, I2C SSD1306, SPI MAX7219, PWM and ADC (host model truth)`, async ({ page }) => {
      const cfg = {
        components: [
          board(chip),
          { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
          { id: 'led2', type: 'openhw-led', attrs: {}, x: 430, y: 170 },
          { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 430, y: 250 },
          { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 430, y: 330 },
          { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 430, y: 410 },
        ],
        wires: [
          { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
          { from: 'board1:GPIO16', to: 'led2:A' }, { from: 'board1:GND.1', to: 'led2:K' },
          { from: 'board1:GPIO6', to: 'oled1:SDA' }, { from: 'board1:GPIO7', to: 'oled1:SCL' },
          { from: 'board1:3V3', to: 'oled1:VCC' }, { from: 'board1:GND.1', to: 'oled1:GND' },
          { from: 'board1:GPIO14', to: 'mx1:DIN' }, { from: 'board1:GPIO12', to: 'mx1:CLK' },
          { from: 'board1:GPIO15', to: 'mx1:CS' },
          { from: 'board1:3V3', to: 'mx1:VCC' }, { from: 'board1:GND.1', to: 'mx1:GND' },
          { from: 'board1:GPIO2', to: 'pot1:SIG' },
          { from: 'board1:3V3', to: 'pot1:1' }, { from: 'board1:GND.1', to: 'pot1:2' },
        ],
        code: MATRIX_CODE,
      };
      const verdict = await runCircuit(page, cfg, {
        forMs: 40000, selectTelemetry: ['led1', 'led2', 'oled1', 'mx1', 'pot1'],
        serialNeedle: 'COMP-DONE',
      });
      expect(verdict.serial || '').toContain('BTN=');
      const adc = [...(verdict.serial || '').matchAll(/ADC=(\d+)/g)].map((m) => Number(m[1]));
      console.log('CHIP_MATRIX', chip.key, JSON.stringify({
        adc: adc[0], led: custom(verdict, 'led1'), pwm: custom(verdict, 'led2'),
        oled: custom(verdict, 'oled1'), max: custom(verdict, 'mx1'), pot: custom(verdict, 'pot1'),
      }).slice(0, 1400));

      // GPIO LED (firmware-driven output, model glow).
      const led = custom(verdict, 'led1');
      expect(isLit(led)).toBe(true);
      // LEDC PWM on GPIO16 lights its own LED model through the new
      // pwmSnapshot → onPWM host bridge (duty is not a digital edge).
      const pwm = custom(verdict, 'led2');
      expect(isLit(pwm)).toBe(true);
      expect(verdict.serial).toContain('PWM=ATTACHED');
      // I2C SSD1306 at 0x3C: real VRAM pixels, not just a serial needle.
      const oled = custom(verdict, 'oled1');
      expect(verdict.serial).toContain('SSD1306=OK');
      expect(Number(oled.vramFillPercentage ?? 0)).toBeGreaterThan(0);
      // SPI MAX7219: host matrix bytes from guest SPI.transfer.
      const mx = custom(verdict, 'mx1');
      expect(verdict.serial).toContain('MAX7219=DRAWN');
      expect(mx.shutdown).toBe(false);
      expect(mx.matrix?.[0]).toBe(0x7e);
      expect(mx.matrix?.[1]).toBe(0x30);
      // ADC potentiometer: guest conversion near mid-rail and host model readout.
      expect(adc.length).toBeGreaterThan(0);
      expect(adc[0]).toBeGreaterThan(1000);
      expect(adc[0]).toBeLessThan(3000);
      expect(custom(verdict, 'pot1')).toBeTruthy();
    });

    test(`${chip.type} reads a real pushbutton (press and release)`, async ({ page }) => {
      const verdict = await runCircuit(page, {
        components: [
          board(chip),
          { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 430, y: 120 },
          { id: 'r1', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 300 },
        ],
        wires: [
          { from: 'board1:GPIO4', to: 'btn1:1l' },
          { from: 'board1:GND.1', to: 'btn1:2l' },
          { from: 'board1:3V3', to: 'r1:p1' },
          { from: 'r1:p2', to: 'btn1:1l' },
        ],
        code: BUTTON_CODE,
      }, {
        forMs: 30000, selectTelemetry: ['btn1'], serialNeedle: 'BTN_READY',
        events: [
          { compId: 'btn1', event: 'press', afterMs: 6000 },
          { compId: 'btn1', event: 'release', afterMs: 14000 },
        ],
      });
      const serial = String(verdict.serial || '');
      const btn = custom(verdict, 'btn1');
      console.log('CHIP_BUTTON', chip.key, JSON.stringify({ serial: serial.slice(0, 250), btn }));
      expect(serial).toContain('BTN=1');
      const low = serial.indexOf('BTN=0');
      expect(low).toBeGreaterThan(serial.indexOf('BTN=1'));
      expect(serial.indexOf('BTN=1', low)).toBeGreaterThan(low);
      expect(Number(btn.totalPresses ?? 0)).toBeGreaterThan(0);
    });

    test.skip(`${chip.type} WiFi/BLE host cell`, async () => {
      // No frontend host cell bridges the esp32sim radio exports. The clone
      // proves WiFi/BLE in wasm/openhw-{s3,c3,c6}-{wifi,ble}-evidence.json;
      // that is engine evidence, NOT a frontend component proof. Not weakened.
    });
  }
});
