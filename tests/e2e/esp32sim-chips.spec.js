import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'fs';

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
// Radio cells stay test.skip here: WiFi forwarding and the multi-peer Bumble
// network are proven in the clone. Frontend BLE (C3, built-in virtual
// controller, host-truth [ble] lines) is covered by esp32sc-ble.spec.js.

const PINNED_WASM_SHA256 = 'bfc7817eda7d21e665bd55c69b2d7704487c4bc1b5ff8a05afa0b75e39e0c70e';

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
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || {};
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
  // Mid-cell RSS watchdog (2026-12-12 crash-loop): poll JS heap every 2s
  // during the run; on breach log the curve and close the page (evaluate
  // rejects, rssAborted suppresses the HMR retry). Post-cell sampling was
  // proven too late (renderers ballooned to 1.9GB inside long cells).
  let rssAborted = false;
  let proc0 = 0, max1 = 0;
  const rssCurve = [];
  // v2: CDP ProcessMemory too — v1 JS-heap polling missed WASM-pool growth.
  const rssCdp = await page.context().newCDPSession(page).catch(() => null);
  if (rssCdp) await rssCdp.send('Performance.enable').catch(() => {});
  const rssWatch = setInterval(async () => {
    try {
      let heap = 0, proc = 0;
      if (rssCdp) {
        const m = await rssCdp.send('Performance.getMetrics').catch(() => null);
        for (const e of m?.metrics || []) {
          if (e.name === 'JSHeapUsedSize') heap = e.value;
          else if (e.name === 'ProcessMemory') proc = e.value * 1024;
        }
      }
      // /proc VmRSS sum (CDP ProcessMemory underreports vs RSS — see sweep).
      try {
        let sum = 0;
        for (const n of readdirSync('/proc')) {
          if (!/^\d+$/.test(n)) continue;
          try {
            if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
            const mm = /VmRSS:\s*(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
            if (mm) sum += Number(mm[1]) * 1024;
          } catch { /* raced exit */ }
        }
        if (sum > proc) proc = sum;
      } catch { /* /proc unavailable */ }
      if (!heap) heap = await page.evaluate(() => (window.performance?.memory ? window.performance.memory.usedJSHeapSize : 0)).catch(() => 0);
      // /proc VmRSS: tree sum + largest single renderer (CDP underreports).
      try {
        let sum = 0; max1 = 0;
        for (const n of readdirSync('/proc')) {
          if (!/^\d+$/.test(n)) continue;
          try {
            if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
            const mm = /VmRSS:\s*(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
            if (mm) { const kb = Number(mm[1]) * 1024; sum += kb; if (kb > max1) max1 = kb; }
          } catch { /* raced exit */ }
        }
        if (sum > proc) proc = sum;
      } catch { /* /proc unavailable */ }
      if (heap || proc) rssCurve.push([Date.now(), heap, proc]);
      if (!proc0 && proc) proc0 = proc;
      if (heap > 1_000_000_000 || max1 > 1_000_000_000 || proc > 1_600_000_000 || (proc0 && proc - proc0 > 900_000_000)) {
        rssAborted = true;
        console.log(`RSS-WATCHDOG chips heap=${heap} proc=${proc} curve=${JSON.stringify(rssCurve)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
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
      clearInterval(rssWatch);
      const rssPeak = rssCurve.reduce((m, c) => Math.max(m, c[1] || 0, c[2] || 0), 0);
      if (rssPeak > 500_000_000) console.log(`RSS-WATCH chips peakMB=${(rssPeak / 1048576).toFixed(0)}`);
      return verdict;
    } catch (e) {
      clearInterval(rssWatch);
      if (rssAborted) throw new Error('RSS-GUARD chips: mid-cell heap >1000MB aborted (see RSS-WATCHDOG curve)');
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
    expect(r.old.engine).toBe('esp32sim');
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

    const HC595_CODE = [
      '#include <SPI.h>',
      'void setup(){',
      '  Serial.begin(115200);',
      '  pinMode(16,OUTPUT);digitalWrite(16,LOW);',
      '  SPI.begin(12,13,14,15);',
      '  digitalWrite(15,LOW);SPI.transfer(0xA5);digitalWrite(15,HIGH);',
      '  delay(10);digitalWrite(16,HIGH);delay(10);',
      '  Serial.println("HC595=DONE");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');

    test(`${chip.type} SPI 74HC595 shift register (host shift register truth)`, async ({ page }) => {
      const cfg = {
        components: [
          board(chip),
          { id: 'sr1', type: 'openhw-74hc595', attrs: {}, x: 430, y: 120 },
        ],
        wires: [
          { from: 'board1:14', to: 'sr1:ser' },
          { from: 'board1:12', to: 'sr1:srclk' },
          { from: 'board1:16', to: 'sr1:rclk' },
          { from: 'board1:3V3', to: 'sr1:srclr' },
          { from: 'board1:GND.1', to: 'sr1:oe' },
          { from: 'board1:3V3', to: 'sr1:vcc' },
          { from: 'board1:GND.1', to: 'sr1:gnd' },
        ],
        code: HC595_CODE,
      };
      const verdict = await runCircuit(page, cfg, {
        forMs: 25000, selectTelemetry: ['sr1'], serialNeedle: 'HC595=DONE',
      });
      expect(verdict.serial || '').toContain('HC595=DONE');
      const st = stateOf(verdict, 'sr1');
      console.log('CHIP_HC595', chip.key, JSON.stringify(st));
      // Host model state, not a guest self-report: the SPI byte 0xA5 arrived
      // at the model's onSPIByte and was shifted into its 8-bit register.
      expect(Number(st.shiftReg ?? -1)).toBe(0xa5);
      expect(Number(st.storageReg ?? -1)).toBe(0xa5);
    });

    const BUZZER_CODE = [
      'void setup(){',
      '  Serial.begin(115200);',
      '  ledcAttach(16,1000,8);',
      '  ledcWrite(16,128);',
      '  Serial.println("BZ=DONE");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');

    test(`${chip.type} PWM buzzer duty → host isBuzzing (1 kHz)`, async ({ page }) => {
      const verdict = await runCircuit(page, {
        components: [
          board(chip),
          { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 430, y: 120 },
        ],
        wires: [
          { from: 'board1:GPIO16', to: 'bz1:SIG' },
          { from: 'board1:GND.1', to: 'bz1:GND' },
        ],
        code: BUZZER_CODE,
      }, {
        forMs: 25000, selectTelemetry: ['bz1'], serialNeedle: 'BZ=DONE',
      });
      expect(verdict.serial || '').toContain('BZ=DONE');
      const bz = custom(verdict, 'bz1');
      console.log('CHIP_BUZZER', chip.key, JSON.stringify(bz));
      expect(String(bz.status || '')).toBe('Buzzing');
      expect(String(bz.frequency || '')).toContain('1000');
    });

    const UART_CODE = [
      'void setup(){',
      '  Serial.begin(115200);',
      '  Serial.println("UART_RDY");',
      '  while(!Serial.available()){delay(10);}',
      '  int c=Serial.read();',
      '  Serial.print("RX=");Serial.println((char)c);',
      '  Serial.println("UART_DONE");',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');

    test(`${chip.type} UART bidirectional (host RX injected → guest RXD → guest TX)`, async ({ page }) => {
      let verdict = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
          const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
            components: [board(chip)],
            wires: [],
            code: UART_CODE,
          });
          expect(setup.ok).toBe(true);
          let runDone = false;
          const runP = page.evaluate(() => window.OpenHWE2E.run({
            forMs: 25000, serialNeedle: 'UART_DONE', telemetryMode: 'detail',
          })).finally(() => { runDone = true; });
          let pushed = 'no-push-helper';
          const deadline = Date.now() + 20000;
          while (!runDone && Date.now() < deadline) {
            await page.waitForTimeout(1000);
            if (runDone) break;
            pushed = await page.evaluate(() => {
              try {
                if (typeof window.OpenHWE2E?.serialInput === 'function') {
                  const r = window.OpenHWE2E.serialInput('Z', 'board1');
                  if (r?.ok !== false) return 'api:board1';
                }
                if (typeof window.__sabSerialRxPushToBoard === 'function') {
                  return window.__sabSerialRxPushToBoard('board1', 'Z') ? 'ring:board1' : 'ring:refused';
                }
                return typeof window.__sabSerialRxPush === 'function'
                  ? (window.__sabSerialRxPush('Z') ? 'ring:shared' : 'ring:refused') : 'no-push-helper';
              } catch (e) { return 'push-threw:' + String(e?.message || e); }
            });
          }
          console.log('CHIP_UART_PUSH', chip.key, pushed);
          expect(pushed).toMatch(/^(api|ring):/);
          verdict = await runP;
          console.log('CHIP_UART_VERDICT', chip.key, JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: String(verdict.serial || '').slice(-260) }));
          expect(verdict.ok).toBe(true);
          expect(verdict.pass).toBe(true);
          break;
        } catch (e) {
          const msg = String(e?.message || e);
          if (!/Execution context was destroyed|navigation|Target closed/i.test(msg) || attempt === 2) throw e;
          await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForTimeout(3000);
        }
      }
      const serial = String(verdict?.serial || '');
      console.log('CHIP_UART', chip.key, JSON.stringify({ tail: serial.slice(-220) }));
      // TX leg: guest printed both needles over UART0. RX leg: the byte the
      // guest actually read out of UART0 RXD after the host injected it.
      expect(serial).toContain('UART_RDY');
      expect(serial).toContain('RX=Z');
      expect(serial).toContain('UART_DONE');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });

    test.skip(`${chip.type} I2S MAX98357 host frame`, async () => {
      // ABI reason: SocBus::audio() is populated only by the S3 GDMA TX path
      // (esp32s3/src/bus/dma.rs:390); esp32c3/src/soc.rs:268 and
      // esp32c6/src/soc.rs:245 return an empty slice, so there is no guest TX
      // PCM to feed onI2SFrame on those chips. The new
      // esp32sim_bridge_i2s_take export exposes only that snapshot, not a
      // per-port framed TX event, and no page-side cell compiles an S3-only
      // I2S TX sketch yet. Not weakened — no host-frame assertion is claimed.
    });

    test.skip(`${chip.type} 1-Wire / DHT22 host cell`, async () => {
      // ABI reason: the bridge observes board GPIO edges (gpio_take) and I2C
      // transactions (i2c_txn_take) but has no RMT/one-wire transaction hook.
      // BridgeBoard::rmt_frame forwards to the inner board without capture,
      // and DHT22/DS18B20 models need bit-level read-slot timing that the ABI
      // cannot expose. Not weakened — no component-truth assertion is claimed.
    });

    test.skip(`${chip.type} WiFi/BLE host cell`, async () => {
      // No frontend host cell bridges the esp32sim radio exports. The clone
      // proves WiFi/BLE in wasm/openhw-{s3,c3,c6}-{wifi,ble}-evidence.json;
      // that is engine evidence, NOT a frontend component proof. Not weakened.
    });
  }
});

// ESP32-S31 board-type registration (deliberately NOT a CHIPS row):
// the pinned bridge (5e0dabd7) accepts S31 — esp32sim_new_bridge
// ('esp32s31') constructs non-null (320 MHz, probed 2026-12-13) — so the
// runner creates S31 with the bridge like C6 and wireBusBridges() runs.
// Host-cell probe (Node, pinned WASM, 2026-12-13, re-checked post-boot):
// the inert hello boots to 'Hello world!' but produced 0 GPIO edges via
// bridge_gpio_take (control re-probed: 0 edges, gpio_get=-1), while the
// committed GPIO firmware (public/firmware/esp32s31-gpio-flash.bin,
// ESP-IDF v6.1 fff9895c hello_world variant, sha256 7ef52876...; build
// commands + source in esp32s31-gpio-NOTICE.txt next to it) drives GPIO5
// LOW then steady HIGH and yields exactly gpio_take edges
// [{pin:5,level:0},{pin:5,level:1}] on this pinned wasm. bridge_gpio_get
// returns -1 for S31 pins on 5e0dabd7 (pre-boot and after the READY
// print; this pin predates the engine gpio_get guard fix 46a1d663), so
// the wired cell below asserts the gpio_take -> wired-LED path ONLY and
// never gpio_get. There is also no esp32s31 board in arduino-esp32 core
// 3.3.10, so backend sketch compile cannot prove this chip; both
// committed flash images boot via FIXEDBIN (the esp32sc-ble.spec.js
// pattern). The emulator-package UI shell for openhw-esp32s31 does not
// exist yet, so no COMPONENT_REGISTRY catalog assertion is made here —
// only boards-registry family routing. I2C cell (added 2026-12-13): the
// v2 firmware (esp32s31-i2c-flash.bin, sha256 bbc6c504...; source + probe
// in esp32s31-i2c-NOTICE.txt) sends SSD1306 frames to 0x3C on GPIO6/7 after
// the unchanged GPIO5 sequence. On the pinned wasm boot 1 NACKs (rc=264, 0
// txn records) because MachineKind::attach_devices lacks an S31 arm —
// staging 0x3C on buses 0/1/2 (each bridge_i2c_set rc=0) attaches nothing;
// the firmware's esp_restart() retry lands boot 2 on the engine reset path
// that does attach_board_devices, yielding rc=0 and exactly the two
// i2c_txn_take records replayed into the wired SSD1306 model below.
test.describe('esp32sim chips (S31 registration + wired GPIO host cell)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned bridge constructs esp32s31 machine (esp32sim_new_bridge non-null, 320 MHz)', async ({ page }) => {
    const r = await page.evaluate(async (sha) => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const withText = (s, f) => {
        const buf = new TextEncoder().encode(s);
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const out = { shaOk: digest === sha };
      for (const board of ['esp32s31', 's31']) {
        const emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
        out[board] = {
          bridge: emu || null,
          cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
          i2cRc: emu ? (() => { const q = w.esp32sim_alloc(2); try { mem().set([0xff, 0xff], q); return Number(w.esp32sim_bridge_i2c_set(emu, 0, 0x3c, q, 2)); } finally { w.esp32sim_free(q, 2); } })() : null,
        };
        if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
      }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('CHIP_S31_BRIDGE_CONSTRUCT', JSON.stringify(r));
    expect(r.shaOk).toBe(true);
    expect(r.esp32s31.bridge).toBeTruthy();
    expect(r.esp32s31.cpuHz).toBe(320000000);
    expect(r.esp32s31.i2cRc).toBe(0);
    expect(r.s31.bridge).toBeTruthy();
  });

  test('family resolution: openhw-esp32s31 routes to esp32sim runner (not esp32s3)', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const br = await import('/src/worker/boards-registry.ts');
      const f = br.matchBoardFamily('openhw-esp32s31');
      return { family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage };
    });
    console.log('CHIP_S31_FAMILY', JSON.stringify(r));
    expect(r).toEqual({ family: 'esp32s31', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
  });

  test('openhw-esp32s31 boots committed hello flash (FIXEDBIN) to serial', async ({ page }) => {
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32s31', attrs: { firmware: '/firmware/esp32s31-hello-flash.bin' }, x: 100, y: 100 }],
      wires: [],
      code: '// fixed S31 hello firmware (FIXEDBIN)',
    }, {
      forMs: 90000, serialNeedle: 'Hello world!',
    });
    const serial = String(verdict.serial || '');
    // verdict.serial is capped to the first 4000 chars of the run window
    // (SimulatorPage OpenHWE2E.run slice), and the S31 console mirror
    // (mask=2: USB+UART0) doubles every line, so 'Hello world!' sits past
    // that prefix. The harness needle-checks the FULL serial text
    // (verdict.pass/reasons, asserted in runCircuit); the tail assertions
    // read snapshot()'s last-4000 window instead. Proven 2026-12-13:
    // guest boots and restarts in-browser (worker outbox rows keep
    // growing) while the 4000-char prefix ends mid-app_init.
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_S31_BOOT', JSON.stringify({ pass: verdict.pass, prefixTail: serial.slice(-300), snapTail: tail.slice(-400) }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-ROM:esp32s31-20251218');
    expect(tail).toContain('Hello world!');
    expect(tail).toContain('s31-hello-1');
  });

  test('openhw-esp32s31 wired GPIO5 LED host cell (gpio_take edges, pinned wasm)', async ({ page }) => {
    // Firmware: esp32s31-gpio-flash.bin (see NOTICE next to it for the
    // IDF v6.1 build commands/source). It prints the hello banner, then
    // configures GPIO5 (bonded function-0 pad) as INPUT_OUTPUT, drives
    // it LOW, then steady HIGH. Node probe on the pinned 5e0dabd7 wasm
    // (2026-12-13): gpio_take = [{pin:5,level:0},{pin:5,level:1}],
    // control hello = 0 edges, gpio_get(5) = -1 (expected on this pin;
    // predates engine fix 46a1d663 — NOT asserted here). The LED truth
    // below is host-model glow from those edges via the runner's
    // tickBridge publish, never the guest's own serial self-report.
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32s31', attrs: { firmware: '/firmware/esp32s31-gpio-flash.bin' }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code: '// fixed S31 gpio firmware (FIXEDBIN)',
    }, {
      forMs: 60000, selectTelemetry: ['led1'], serialNeedle: 'S31_GPIO_READY',
    });
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    const led = custom(verdict, 'led1');
    console.log('CHIP_S31_GPIO', JSON.stringify({
      pass: verdict.pass, led, tailHasTick: tail.includes('S31_GPIO_TICK GPIO5=1'),
      snapTail: tail.slice(-300),
    }));
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('ESP-ROM:esp32s31-20251218');
    expect(tail).toContain('S31_GPIO_TICK GPIO5=1');
    // Host truth: wired LED model lit by the drained GPIO5 HIGH edge.
    expect(isLit(led)).toBe(true);
  });

  test('openhw-esp32s31 wired I2C SSD1306 host cell (i2c_txn_take replay, pinned wasm)', async ({ page }) => {
    // Firmware: esp32s31-i2c-flash.bin (see esp32s31-i2c-NOTICE.txt next
    // to it for the IDF v6.1 build commands/source and the full probe).
    // After the unchanged GPIO5 ready sequence it sends SSD1306-style
    // frames on I2C0 (SDA=GPIO6, SCL=GPIO7 — the C6 matrix pads) to 0x3C:
    // cmd 00 AE 20 00 21 00 7F 22 00 07 81 CF A4 AF, then data
    // 40 (FF 81 81 FF)x8. Node probe on the pinned 5e0dabd7 wasm
    // (2026-12-13): bridge_i2c_set(0,0x3c) rc=0, then TWO boots — boot 1
    // NACKs (S31_I2C_DONE rc_cmd=264 rc_data=264 = ESP_ERR_INVALID_
    // RESPONSE, 0 txn records even with 0x3c staged on buses 0/1/2)
    // because the pinned engine's MachineKind::attach_devices has no
    // S31 arm, so the staged host device never attaches pre-boot; the
    // firmware prints S31_I2C_RETRY and esp_restart()s, and the engine
    // guest-reset path (attach_board_devices) attaches it, so boot 2
    // ACKs (rc_cmd=0 rc_data=0) and i2c_txn_take yields exactly those
    // two records (bus 0, addr 0x3c, len 14/33, bytes as above). The
    // assertions below are the host SSD1306 model's VRAM telemetry fed
    // by that replay — never the guest's serial self-report alone. The
    // retry line is NOT asserted: after an engine fix + wasm repin the
    // first boot ACKs and no restart occurs.
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32s31', attrs: { firmware: '/firmware/esp32s31-i2c-flash.bin' }, x: 100, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 430, y: 250 },
      ],
      wires: [
        { from: 'board1:GPIO6', to: 'oled1:SDA' }, { from: 'board1:GPIO7', to: 'oled1:SCL' },
        { from: 'board1:3V3', to: 'oled1:VCC' }, { from: 'board1:GND.1', to: 'oled1:GND' },
      ],
      code: '// fixed S31 gpio+i2c firmware (FIXEDBIN)',
    }, {
      forMs: 90000, selectTelemetry: ['oled1'], serialNeedle: 'S31_I2C_DONE rc_cmd=0 rc_data=0',
    });
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    const oled = custom(verdict, 'oled1');
    const ost = stateOf(verdict, 'oled1');
    console.log('CHIP_S31_I2C', JSON.stringify({
      pass: verdict.pass, oled, displayOn: ost?.displayOn,
      tailHasTick: tail.includes('S31_GPIO_TICK GPIO5=1'), snapTail: tail.slice(-300),
    }));
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('ESP-ROM:esp32s31-20251218');
    expect(tail).toContain('S31_GPIO_TICK GPIO5=1');
    // Host truth: the wired SSD1306 model's VRAM/telemetry, populated by
    // i2c_txn_take replay of the guest frames (contrast + horizontal
    // addressing from the command frame, lit pixels from the data frame).
    expect(Number(oled.vramFillPercentage ?? 0)).toBeGreaterThan(0);
    expect(Number(oled.contrast ?? -1)).toBe(0xcf);
    expect(Number(oled.addressingMode ?? -1)).toBe(0);
  });

  // BLOCKED (core-peripherals sweep, 2026-12-14): no S31 LEDC or DAC
  // analog host cell exists, and none can be authored honestly today.
  // S31 firmware is FIXEDBIN-only (no Arduino FQBN): a new LEDC/DAC
  // cell needs a new IDF v6.1 merged image (the committed-image recipe
  // in esp32s31-gpio-NOTICE.txt; no IDF 6.1 tree on this machine).
  // Engine-side, S31 LEDC is modelled (esp32s31 ledc + pwm_output) but
  // the LP DAC is a register latch only — PDMA streaming is BLOCKED in
  // the engine itself for unsourced facts (esp32s31/src/
  // analog_sensors.rs DAC_PDMA_CFG BLOCKED note), and the bridge has
  // no DAC readback export (adc/pwm only), so a DAC host-truth cell
  // has no observation seam yet. Revisit when an IDF6.1 FIXEDBIN build
  // slot and a DAC observation seam exist; do not fabricate either.
});

// ESP32-C5 board-type registration (deliberately NOT a CHIPS row, same
// shape as S31 above): the pinned bridge (f09555bf) routes esp32c5/c5 in
// its factory — esp32sim_new_bridge('esp32c5') constructs non-null at
// 240 MHz with bridge_i2c_set rc=0 (Node probe 2026-12-14) — and the
// backend compiles esp32:esp32:esp32c5 sketches (arduino-esp32 core
// 3.3.10, merged.bin exactly 4 MiB, bootloader@0x2000 + ptable@0x8000 +
// app@0x10000). Two engine facts bound the asserts below:
//   1. esp32c5_rev0_rom.elf carries a PT_LOAD for .eh_frame at vaddr 0
//      (unlike C6); the shared esp_soc loader rejects it ("load: address
//      0x00000000 not mapped"), so kind-0 load fails wholesale. The
//      runner mirrors the engine external test's skip
//      (esp32c5/tests/boot_proof.rs) by rewriting that one header to the
//      flash window before esp32sim_load(kind=0) — see
//      skipC5EhFrameLoad in esp32sc-runner.ts. With the skip, the mask
//      ROM banner boots in-browser.
//   2. ROM-to-app (rev100 resolution, 2026-12-14): the committed
//      esp32c5_rev0_rom.elf now holds rev100/eco2 content (sha256
//      49693d74..., veneer table 326/326 vs IDF v5.5.4 esp32c5.rom.ld —
//      engine esp32c5/C5-DELTA.md "ROM revision (resolved 2026-12-14)"),
//      so the banner is ESP-ROM:esp32c5-eco2-20250121 and the ROM boots
//      the app to BOOT_C5 on the f09555bf pin (earlier rev0 content
//      stopped at boot:0x0 USB_BOOT "wait usb download"). The boot cell
//      below asserts banner + BOOT_C5, and the wired-GPIO5 LED cell is
//      un-skipped with its original host-truth assert. The
//      emulator-package UI shell for openhw-esp32c5 does not exist yet
//      (registration-only, like S31), so no COMPONENT_REGISTRY catalog
//      assertion is made — only boards-registry family routing.
test.describe('esp32sim chips (C5 registration + ROM banner boot)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned bridge constructs esp32c5 machine (esp32sim_new_bridge non-null, 240 MHz)', async ({ page }) => {
    const r = await page.evaluate(async (sha) => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const withText = (s, f) => {
        const buf = new TextEncoder().encode(s);
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const out = { shaOk: digest === sha };
      for (const board of ['esp32c5', 'c5']) {
        const emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
        out[board] = {
          bridge: emu || null,
          cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
          i2cRc: emu ? (() => { const q = w.esp32sim_alloc(2); try { mem().set([0xff, 0xff], q); return Number(w.esp32sim_bridge_i2c_set(emu, 0, 0x3c, q, 2)); } finally { w.esp32sim_free(q, 2); } })() : null,
        };
        if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
      }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('CHIP_C5_BRIDGE_CONSTRUCT', JSON.stringify(r));
    expect(r.shaOk).toBe(true);
    expect(r.esp32c5.bridge).toBeTruthy();
    expect(r.esp32c5.cpuHz).toBe(240000000);
    expect(r.esp32c5.i2cRc).toBe(0);
    expect(r.c5.bridge).toBeTruthy();
  });

  test('family resolution: openhw-esp32c5 routes to esp32sim runner (not esp32c3/c6)', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const br = await import('/src/worker/boards-registry.ts');
      const f = br.matchBoardFamily('openhw-esp32c5');
      return { family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage };
    });
    console.log('CHIP_C5_FAMILY', JSON.stringify(r));
    expect(r).toEqual({ family: 'esp32c5', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
  });

  test('openhw-esp32c5 compiles via backend and boots mask ROM banner + app to serial', async ({ page }) => {
    // Sketch compiled through the page's backend path (FQBN from the
    // freshly registered kind). On the f09555bf pin with the rev100/eco2
    // ROM the app runs (see describe comment): assert the eco2 banner
    // AND the guest's own BOOT_C5/C5_READY markers, and that the old
    // USB_BOOT stop line is gone — the flipped form of the previous
    // rev0 asserts, not a loosening.
    const code = [
      'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);Serial.println("BOOT_C5");Serial.println("C5_READY");}',
      // 1 s TICK (was 200ms): with the app now running, a 200ms tick floods
      // the 4000-char snapshot window and scrolls the banner/BOOT_C5 out
      // of `tail` (measured 2026-12-14: 330 lines, banner assert failed
      // while verdict.serial contained it). Slowing the tick keeps every
      // tail assert below meaningful instead of moving them to serial.
      'void loop(){Serial.print("TICK ");Serial.println(millis());delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }, {
      forMs: 60000, serialNeedle: 'ESP-ROM:esp32c5-eco2-20250121',
    });
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_C5_BOOT', JSON.stringify({ pass: verdict.pass, snapTail: tail.slice(-500) }));
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('ESP-ROM:esp32c5-eco2-20250121');
    expect(tail).toContain('ESP-ROM:esp32c5-eco2-20250121');
    // Rev100 ROM-to-app boot (engine C5-DELTA 2026-12-14): the app runs.
    expect(tail).toContain('BOOT_C5');
    expect(tail).toContain('C5_READY');
    expect(tail).not.toContain('wait usb download');
  });

  test('openhw-esp32c5 wired GPIO5 LED host cell (gpio edges, pinned wasm)', async ({ page }) => {
    // Un-skipped on the f09555bf pin (rev100 ROM-to-app boot, see above)
    // with the original assert unchanged: the sketch drives GPIO5 HIGH
    // in setup(); the wired LED model must light from drained GPIO
    // edges, never from the guest's serial self-report.
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code: 'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);Serial.println("C5_READY");} void loop(){}',
    }, {
      forMs: 60000, selectTelemetry: ['led1'], serialNeedle: 'C5_READY',
    });
    console.log('CHIP_C5_GPIO', JSON.stringify({ pass: verdict.pass, led: custom(verdict, 'led1') }));
    expect(isLit(custom(verdict, 'led1'))).toBe(true);
  });

  test('openhw-esp32c5 LEDC PWM buzzer duty -> host isBuzzing (1 kHz) (reproof2 on b06d3b65 pin)', async ({ page }) => {
    // Authored in the core-peripherals sweep (no C5 LEDC cell existed;
    // S3/C3/C6 carry the shape at the CHIPS buzzer cell above). Same
    // host-truth shape on GPIO4 (the pin the engine esp32c5 pwm_output
    // contract test proves): guest LEDC 1 kHz/50% (ledcAttach +
    // ledcWrite(4,128) — duty 128/255), wired buzzer model must report
    // Buzzing at exactly 1000 Hz from the runner's bridge_pwm snapshot,
    // never from guest serial alone.
    // BLOCKED evidence (2026-12-14, f09555bf pin, two browser runs):
    // guest prints C5_LEDC_ATTACH:1 + C5_PWM_DONE (Arduino-core LEDC
    // attach succeeds on GPIO4 and GPIO5) but the buzzer model stays
    // Silent/0Hz — esp32sim_bridge_pwm_hz/duty never return a snapshot
    // for the guest-configured C5 LEDC channel. Engine HEAD models
    // C5 pwm_output (esp32c5/tests/pwm.rs register-level proof), so
    // this is a pin/guest-sequence gap, not a runner gap (runner
    // driveEsp32Pwm is chip-generic): un-skip when a repin (or guest
    // sequence fix) makes bridge_pwm_hz(4) report 1000 Hz here.
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 },
        { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO4', to: 'bz1:SIG' },
        { from: 'board1:GND.1', to: 'bz1:GND' },
      ],
      code: [
        'void setup(){Serial.begin(115200);Serial.print("C5_LEDC_ATTACH:");Serial.println(ledcAttach(4,1000,8)?1:0);ledcWrite(4,128);Serial.println("C5_PWM_DONE");}',
        'void loop(){delay(1000);}',
      ].join('\n'),
    }, {
      forMs: 60000, selectTelemetry: ['bz1'], serialNeedle: 'C5_PWM_DONE',
    });
    expect(verdict.serial || '').toContain('C5_LEDC_ATTACH:1');
    expect(verdict.serial || '').toContain('C5_PWM_DONE');
    const bz = custom(verdict, 'bz1');
    console.log('CHIP_C5_LEDC', JSON.stringify({ pass: verdict.pass, bz }));
    expect(String(bz.status || '')).toBe('Buzzing');
    expect(String(bz.frequency || '')).toContain('1000');
  });
});

// ESP32-P4 board-type registration (deliberately NOT a CHIPS row, same
// shape as S31/C5 above): board arg 'esp32p4' (rev < 3) on the esp32sc
// runner with its ECO0 mask ROM (esp32p4_rev0_rom.elf, sha256
// 948f2c7d...), 360 MHz chip clock (esp32p4 periph::CPU_HZ,
// esp32p4/src/periph.rs:19) and the committed FIXEDBIN hello flash
// (public/firmware/esp32p4-hello-flash.bin, sha256 bf0c7d20...;
// assembly + part hashes in esp32p4-hello-NOTICE.txt next to it:
// bootloader@0x2000 + ptable@0x8000 + app@0x10000, 2 MiB, the engine
// goldens hello_world_p4 pairing). Pinned-engine facts (probed
// 2026-12-14, Node + this spec):
//   1. The pinned bridge (f09555bf, PINNED_WASM_SHA256 above) is PAST
//      engine 56ad4bd8 ("make ESP32-P4 a bridge-factory chip"):
//      esp32sim_new_bridge('esp32p4') constructs non-null at 360 MHz
//      (probe: bridge ptr 2299184 @360MHz), so the runner's
//      probe-driven fallback keeps bridgeLive=true and host
//      GPIO/I2C/SPI drain cells below assert REAL host truth. The
//      construct cell asserts bridge-non-null + 360 MHz on this pin;
//      if a future pin regresses the factory, that cell must flip
//      back and the host cells must re-skip with the reason named —
//      never weaken into a serial-only pass.
//   2. Arduino compile pairing (added 2026-12-14): arduino-esp32 core
//      3.3.10 ships esp32p4 (boards.txt:380 name, :413 default
//      flash_size=4MB, :538-545 FlashSize menu incl. 2M). FlashSize=2M
//      ALONE still yields default.csv partitions (PartitionScheme.
//      default, boards.txt:473-474, wins build.partitions) and fails
//      in-engine: "partition 3 invalid - offset 0x150000 size
//      0x140000 exceeds flash chip size 0x200000" (Node probe on the
//      pinned wasm, 2026-12-14). BOARD_FQBN.esp32p4 therefore pairs
//      BOTH menu options — FlashSize=2M,PartitionScheme=minimal
//      (minimal.csv ends exactly 0x200000): merged.bin is exactly
//      2097152 bytes (local arduino-cli + backend :5000 compile
//      probed) and boots on the same flashMb=2 as the FIXEDBIN hello
//      (runner pads/truncates to flashMb before kind-5 load). No
//      per-load-mode flashMb split exists or is needed.
// The rev0 ROM needs no .eh_frame skip (unlike C5): .eh_frame sits in
// a LOAD at vaddr 0x40000000, vaddr-0 LOADs carry filesz 0 (readelf).
// The emulator-package UI shell for openhw-esp32p4 does not exist yet
// (registration-only, like S31/C5), so no COMPONENT_REGISTRY catalog
// assertion is made — only boards-registry family routing.
test.describe('esp32sim chips (P4 registration + FIXEDBIN hello + Arduino compile boot)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned wasm constructs esp32p4 via bridge factory (360 MHz, f09555bf past 56ad4bd8)', async ({ page }) => {
    const r = await page.evaluate(async (sha) => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const withText = (s, f) => {
        const buf = new TextEncoder().encode(s);
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const out = { shaOk: digest === sha };
      for (const board of ['esp32p4', 'p4']) {
        const plain = Number(withText(board, (p, n) => w.esp32sim_new(p, n, 2, 0))) || 0;
        out[board + ':plain'] = {
          emu: plain || null,
          cpuHz: plain ? Number(w.esp32sim_cpu_hz(plain)) || 0 : 0,
        };
        if (plain && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(plain); } catch { /* probe cleanup */ } }
        const bridged = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
        out[board + ':bridge'] = {
          emu: bridged || null,
          cpuHz: bridged ? Number(w.esp32sim_cpu_hz(bridged)) || 0 : 0,
        };
        if (bridged && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(bridged); } catch { /* probe cleanup */ } }
      }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('CHIP_P4_CONSTRUCT', JSON.stringify(r));
    expect(r.shaOk).toBe(true);
    expect(r['esp32p4:plain'].emu).toBeTruthy();
    expect(r['esp32p4:plain'].cpuHz).toBe(360000000);
    expect(r['p4:plain'].emu).toBeTruthy();
    // f09555bf is past engine 56ad4bd8: the bridge factory accepts P4
    // names (probe: esp32sim_new_bridge('esp32p4') non-null @360MHz).
    // bridgeLive therefore stays true in the runner and the host
    // GPIO/I2C/SPI cells below drain real edges. Do not delete these.
    expect(r['esp32p4:bridge'].emu).toBeTruthy();
    expect(r['esp32p4:bridge'].cpuHz).toBe(360000000);
    expect(r['p4:bridge'].emu).toBeTruthy();
  });

  test('family resolution: openhw-esp32p4 routes to esp32sim runner (not esp32s3/classic)', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const br = await import('/src/worker/boards-registry.ts');
      const f = br.matchBoardFamily('openhw-esp32p4');
      const g = br.matchBoardFamily('openhw-esp32sc');
      return {
        family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage,
        firmware: f.firmware, classicFamily: g.family,
      };
    });
    console.log('CHIP_P4_FAMILY', JSON.stringify(r));
    expect(r).toEqual({
      family: 'esp32p4', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3,
      firmware: ['arduino-sketch', 'fixed-bin'], classicFamily: 'esp32sc',
    });
  });

  test('openhw-esp32p4 boots committed hello flash (FIXEDBIN) to serial', async ({ page }) => {
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32p4', attrs: { firmware: '/firmware/esp32p4-hello-flash.bin' }, x: 100, y: 100 }],
      wires: [],
      code: '// fixed P4 hello firmware (FIXEDBIN)',
    }, {
      forMs: 90000, serialNeedle: 'Hello world!',
    });
    const serial = String(verdict.serial || '');
    // Same prefix-cap caveat as the S31 hello cell: verdict.serial is
    // capped to the first 4000 chars and the P4 console mirror
    // (mask=2: USB+UART0) doubles every line, so tail assertions read
    // snapshot()'s last-4000 window; the harness needle-checks the
    // FULL serial text (verdict.pass/reasons, asserted in runCircuit).
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_P4_BOOT', JSON.stringify({ pass: verdict.pass, prefixTail: serial.slice(-300), snapTail: tail.slice(-400) }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-ROM:esp32p4-20230811');
    expect(tail).toContain('Hello world!');
    expect(tail).toContain('This is esp32p4 chip');
    expect(tail).toContain('2MB external flash');
  });

  test('openhw-esp32p4 Arduino compile (backend, 2M+minimal FQBN) boots to serial marker', async ({ page }) => {
    // Backend-compiled sketch (no firmware attr → page compile path →
    // BOARD_FQBN.esp32p4 with FlashSize=2M,PartitionScheme=minimal).
    // Same flashMb=2 machine as the FIXEDBIN hello cell above — the
    // runner pads/truncates to flashMb before kind-5 load, and the
    // backend merged.bin is exactly 2097152 bytes (probed 2026-12-14
    // via POST /api/compile/async; Node boot of that image reached
    // this same marker).
    const code = [
      'void setup(){Serial.begin(115200);delay(200);Serial.println("P4_ARD_HELLO_9c4e");}',
      'void loop(){Serial.print("P4_TICK ");Serial.println(millis());delay(500);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }, {
      forMs: 120000, serialNeedle: 'P4_ARD_HELLO_9c4e',
    });
    const serial = String(verdict.serial || '');
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_P4_ARD', JSON.stringify({ pass: verdict.pass, prefixTail: serial.slice(-300), snapTail: tail.slice(-400) }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-ROM:esp32p4-20230811');
    expect(serial).toContain('P4_ARD_HELLO_9c4e');
    expect(serial).toMatch(/P4_TICK \d+/);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('CHIP_P4_ARD_COMPILE', JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal');
    expect(probe?.artifacts).toContain('bin');
  });

  test('openhw-esp32p4 Arduino GPIO5 guest readback (HIGH then LOW via guest GPIO_IN)', async ({ page }) => {
    // Pad source: GPIO5 is T3 in the arduino-esp32 3.3.10 esp32p4
    // variant pins_arduino.h (variants/esp32p4/pins_arduino.h: `T3 = 5`),
    // inside the engine's 57-pin GPIO model (esp32p4/src/periph.rs
    // Gpio::with_pins(57)); the engine defines no devkit LED pad for P4,
    // and GPIO5 avoids the UART0 (37/38), I2C (7/8) and SDMMC pads.
    // The guest reads back its OWN output pad (Arduino digitalRead on
    // an OUTPUT pin reads the GPIO_IN input path): HIGH must read 1,
    // then LOW must read 0 — Node-probed on the pinned wasm with the
    // same 2M+minimal image shape (2026-12-14: P4_GPIO5=1 then =0).
    // This asserts GUEST-observed levels only; the host-side wired-LED
    // assertion is the cell below (bridge drain, f09555bf pin).
    const code = [
      'void setup(){',
      '  Serial.begin(115200);delay(200);pinMode(5,OUTPUT);',
      '  digitalWrite(5,HIGH);delay(50);Serial.print("P4_GPIO5=");Serial.println(digitalRead(5));',
      '  digitalWrite(5,LOW);delay(50);Serial.print("P4_GPIO5=");Serial.println(digitalRead(5));',
      '  Serial.println("P4_GPIO_DONE");digitalWrite(5,HIGH);',
      '}',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }, {
      forMs: 120000, serialNeedle: 'P4_GPIO_DONE',
    });
    const serial = String(verdict.serial || '');
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_P4_GPIO_GUEST', JSON.stringify({ pass: verdict.pass, snapTail: tail.slice(-500) }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-ROM:esp32p4-20230811');
    // Guest-observed readback order: the HIGH readback precedes the LOW
    // readback in the serial stream (never a host-model claim here).
    const hi = tail.indexOf('P4_GPIO5=1');
    const lo = tail.indexOf('P4_GPIO5=0');
    expect(hi).toBeGreaterThan(-1);
    expect(lo).toBeGreaterThan(hi);
    expect(tail).toContain('P4_GPIO_DONE');
  });

  test('openhw-esp32p4 wired GPIO5 LED host cell (bridge drain, f09555bf pin)', async ({ page }) => {
    // Host-side pin-state assertion (never weakened into the
    // guest-readback cell above): on the pinned f09555bf wasm
    // esp32sim_new_bridge accepts 'esp32p4' (construct cell above,
    // 360 MHz), so the runner stays bridgeLive=true and drained
    // GPIO5 edges light the wired LED model. Asserted from the LED
    // component model (telemetry custom glow), never from the
    // guest's serial self-report. board1:GPIO5 is the shell pin for
    // engine pad 5 (pinNumber parses GPIO5 -> 5; T3 per the esp32p4
    // variant pins_arduino.h).
    const code = [
      'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);Serial.println("P4_GPIO_READY");}',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['led1'], serialNeedle: 'P4_GPIO_READY',
    });
    expect(isLit(custom(verdict, 'led1'))).toBe(true);
  });

  test('openhw-esp32p4 I2C DS3231 exact readback (bridge slave via Wire1/I2C1, pins 7/8)', async ({ page }) => {
    // Exact values from the emulator DS3231 model (logic.ts): guest
    // writes 2025-06-15 12:34:50 (seconds register LAST — model rebuild
    // quirk, see esp32-virt-rest-sensors.spec.js header), reads back
    // date/time exact (seconds bounded 50..59: model time advances in
    // engine cycles), DOW Sunday maps to 7 (|| 7 quirk), temperature
    // 23.5C -> DS_T1=23 DS_T2=128. Pins: variant SDA=7 SCL=8.
    // Bus: guest uses Wire1 (engine I2C1) — probed 2026-12-14 the
    // engine I2C0 master path times out (Wire endTransmission=5) while
    // I2C1 completes; runner registers the slave on board-bus 0, which
    // P4 attach maps to I2C1 (see runner i2cBus()).
    const code = [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void wr(uint8_t r,uint8_t v){Wire1.beginTransmission(0x68);Wire1.write(r);Wire1.write(v);Wire1.endTransmission();delay(30);}',
      'void setup(){ Serial.begin(115200); Wire1.begin(7,8); delay(150);',
      ' Wire1.beginTransmission(0x68); Serial.print("P4_I2C_WIRE1:"); Serial.println(Wire1.endTransmission());',
      ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
      ' delay(60);',
      ' Wire1.beginTransmission(0x68); Wire1.write(0x00); Wire1.endTransmission(false); Wire1.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire1.read()&0x7F); int min=unbcd(Wire1.read()); int hr=unbcd(Wire1.read()&0x3F); int dow=Wire1.read(); int day=unbcd(Wire1.read()); int mon=unbcd(Wire1.read()&0x7F); int yr=unbcd(Wire1.read());',
      ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Wire1.beginTransmission(0x68); Wire1.write(0x11); Wire1.endTransmission(false); Wire1.requestFrom(0x68,(uint8_t)2);',
      ' Serial.print("DS_T1:"); Serial.println(Wire1.read()); Serial.print("DS_T2:"); Serial.println(Wire1.read());',
      ' Serial.println("DS3231_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-ds3231', attrs: { address: '0x68', temperature: '23.5' }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO7', to: 'sen1:SDA' }, { from: 'board1:GPIO8', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['sen1'], serialNeedle: 'DS3231_DONE',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_P4_DS3231', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-500) }));
    expect(verdict.pass).toBe(true);
    const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
    expect(m, serial.slice(-400)).toBeTruthy();
    expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
    expect(Number(m[4])).toBe(12);
    expect(Number(m[5])).toBe(34);
    expect(Number(m[6])).toBeGreaterThanOrEqual(50);
    expect(Number(m[6])).toBeLessThanOrEqual(59);
    expect(Number(m[7])).toBe(7);
    expect(Number(/DS_T1:(\d+)/.exec(serial)?.[1])).toBe(23);
    expect(Number(/DS_T2:(\d+)/.exec(serial)?.[1])).toBe(128);
  });

  test('openhw-esp32p4 I2C DS3231 exact readback via Wire0/I2C0 (bridge slave bus1, pins 7/8)', async ({ page }) => {
    // Wire0 twin of the Wire1 cell above: engine I2C0 now mounted
    // (board-bus 1 = I2C0, esp32p4/src/bus.rs attach_board_devices) and
    // the runner registers host slaves on both P4 buses, so guest Wire
    // (I2C0) completes against the same DS3231 model. Asserts identical
    // to the Wire1 cell (2025-06-15 12:34:50 written, read back exact,
    // DOW 7, DS_T1=23 DS_T2=128).
    const code = [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x68);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(30);}',
      'void setup(){ Serial.begin(115200); Wire.begin(7,8); delay(150);',
      ' Wire.beginTransmission(0x68); Serial.print("P4_I2C_WIRE0:"); Serial.println(Wire.endTransmission());',
      ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
      ' delay(60);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
      ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2);',
      ' Serial.print("DS_T1:"); Serial.println(Wire.read()); Serial.print("DS_T2:"); Serial.println(Wire.read());',
      ' Serial.println("DS3231_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-ds3231', attrs: { address: '0x68', temperature: '23.5' }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO7', to: 'sen1:SDA' }, { from: 'board1:GPIO8', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['sen1'], serialNeedle: 'DS3231_DONE',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_P4_DS3231_WIRE0', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-500) }));
    expect(verdict.pass).toBe(true);
    const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
    expect(m, serial.slice(-400)).toBeTruthy();
    expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
    expect(Number(m[4])).toBe(12);
    expect(Number(m[5])).toBe(34);
    expect(Number(m[6])).toBeGreaterThanOrEqual(50);
    expect(Number(m[6])).toBeLessThanOrEqual(59);
    expect(Number(m[7])).toBe(7);
    expect(Number(/DS_T1:(\d+)/.exec(serial)?.[1])).toBe(23);
    expect(Number(/DS_T2:(\d+)/.exec(serial)?.[1])).toBe(128);
  });

  test('openhw-esp32p4 SPI MCP3008 exact SAR readback (bridge slave, CH2=512)', async ({ page }) => {
    // Exact: CH2=1.65V on VREF=3.3V -> round(1.65/3.3*1023)=512 (twice,
    // synchronous bridge slave answer; precedent esp32-spi-slaves-chips).
    // Pins: variant SCK=36 MISO=33 MOSI=32 SS=26 (pins_arduino.h).
    const code = [
      '#include <SPI.h>',
      'int rd3008(){ digitalWrite(26,LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(26,HIGH); delay(80); return (b2<<2)|(b3>>6); }',
      'void setup(){ Serial.begin(115200); Serial.println("MCP_RDY"); pinMode(26,OUTPUT); digitalWrite(26,HIGH);',
      ' SPI.begin(36,33,32,26); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);',
      ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b);',
      ' Serial.println("MCP_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 },
        { id: 'slv1', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch2: '1.65' }, x: 430, y: 150 },
      ],
      wires: [
        { from: 'board1:GPIO32', to: 'slv1:DIN' }, { from: 'board1:GPIO36', to: 'slv1:CLK' },
        { from: 'board1:GPIO33', to: 'slv1:DOUT' }, { from: 'board1:GPIO26', to: 'slv1:CS' },
        { from: 'board1:3V3', to: 'slv1:VDD' }, { from: 'board1:3V3', to: 'slv1:VREF' },
        { from: 'board1:GND.1', to: 'slv1:GND' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['slv1'], serialNeedle: 'MCP_DONE',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_P4_MCP3008', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-400), state: stateOf(verdict, 'slv1') }));
    expect(verdict.pass).toBe(true);
    expect(Number(/MCP3008_1:(\d+)/.exec(serial)?.[1])).toBe(512);
    expect(Number(/MCP3008:(\d+)/.exec(serial)?.[1])).toBe(512);
  });

  test.skip('openhw-esp32p4 USB host enumeration + echo vs virtual CDC gadget (BLOCKED: guest IDF enumeration stalls in-engine on P4 DWC2)', async ({ page }) => {
    // Guest IDF usb_host (Arduino core 3.3.10 libs on the P4 FQBN)
    // enumerates the engine-side CDC peer installed by the runner via
    // esp32sim_usb_host_peer_attach (f09555bf export; JS gadget
    // component supplies identity/opt-in via describe()). Target:
    // USBHOST_ENUM:303a:4001 + USBHOST_ECHO:USBHOSTCELL42. Pattern:
    // wt-fe-usbhost esp32sc-usb-host.spec.js CODE, marker renamed.
    // BLOCKED (probed 2026-12-14 x2 speeds): runner truth
    // state=attached attachRc=0 vid/pid 303a/4001 in-browser; guest
    // prints P4_USBHOST_READY + USBHOST_INSTALL:0 + USBHOST_CLIENT:0
    // then stalls — no NEW_DEV/ENUM and not even the 20 s NO_DEVICE
    // print within 180 s (20 serial lines). Engine register-level
    // fixture usb_host_peer_enumerates_and_echoes_through_the_p4_
    // bridge_machine passes engine-side, so the gap is the guest
    // IDF host-stack path (PHY/routing/completion) on the P4 DWC2
    // model, not peer attach. Body kept; un-skip when guest
    // enumeration completes in-engine.
    const truthLines = [];
    page.on('console', (m) => { const t = m.text(); if (t.includes('USB host-device truth')) truthLines.push(t); });
    const code = [
      '#include <Arduino.h>',
      'extern "C" {',
      '#include "usb/usb_host.h"',
      '#include "usb/usb_types_stack.h"',
      '}',
      'static usb_host_client_handle_t gClient = nullptr;',
      'static bool gNoDevicePrinted = false;',
      'static uint32_t gBootMs = 0;',
      'static void IRAM_ATTR onTransferDone(usb_transfer_t *t) {',
      '  if (!t) return;',
      '  if (t->status == USB_TRANSFER_STATUS_COMPLETED) {',
      '    int ctx = (int)(intptr_t)t->context;',
      '    if (ctx == 2) { char buf[65]; int n = t->actual_num_bytes < 64 ? t->actual_num_bytes : 64; memcpy(buf, t->data_buffer, n); buf[n] = 0;',
      '      Serial.printf("USBHOST_ECHO:%s\\n", buf);',
      '    } else { Serial.printf("USBHOST_CTRL_DONE ctx=%d bytes=%d\\n", ctx, (int)t->actual_num_bytes); }',
      '  } else { Serial.printf("USBHOST_XFER_ERR status=%d ctx=%d\\n", (int)t->status, (int)(intptr_t)t->context); }',
      '}',
      'static void onClientEvent(const usb_host_client_event_msg_t *msg, void *arg) {',
      '  (void)arg;',
      '  if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) Serial.printf("USBHOST_NEW_DEV addr=%d\\n", msg->new_dev.address);',
      '  else if (msg->event == USB_HOST_CLIENT_EVENT_DEV_GONE) Serial.println("USBHOST_DEV_GONE");',
      '}',
      'static usb_transfer_t *allocXfer(size_t bufSize, int ctx, uint8_t epAddr, usb_device_handle_t dev, int numBytes) {',
      '  usb_transfer_t *t = nullptr;',
      '  if (usb_host_transfer_alloc(bufSize, 0, &t) != ESP_OK || !t) return nullptr;',
      '  t->callback = onTransferDone; t->context = (void *)(intptr_t)ctx;',
      '  t->device_handle = dev; t->num_bytes = numBytes;',
      '  return t;',
      '}',
      'static void tryUseDevice(uint8_t addr) {',
      '  usb_device_handle_t dev = nullptr;',
      '  if (usb_host_device_open(gClient, addr, &dev) != ESP_OK || !dev) { Serial.println("USBHOST_OPEN_FAIL"); return; }',
      '  const usb_device_desc_t *dd = nullptr;',
      '  if (usb_host_get_device_descriptor(dev, &dd) == ESP_OK && dd) Serial.printf("USBHOST_ENUM:%04x:%04x\\n", dd->idVendor, dd->idProduct);',
      '  const usb_config_desc_t *cd = nullptr;',
      '  if (usb_host_get_active_config_descriptor(dev, &cd) != ESP_OK || !cd) { Serial.println("USBHOST_NO_ACTIVE_CONFIG"); usb_host_device_close(gClient, dev); return; }',
      '  uint8_t outEp = 0, inEp = 0; int ifaceClass = -1;',
      '  const uint8_t *p = (const uint8_t *)cd; int remaining = cd->wTotalLength;',
      '  while (remaining >= 2) {',
      '    int len = p[0], type = p[1]; if (len < 2 || len > remaining) break;',
      '    if (type == 4 && len >= 9) ifaceClass = p[5];',
      '    if (type == 5 && len >= 7 && ifaceClass == 0x0a) {',
      '      uint8_t epAddr = p[2], attrs = p[3];',
      '      if ((attrs & 3) == 2 && (epAddr & 0x80)) inEp = epAddr & 0x7f;',
      '      if ((attrs & 3) == 2 && !(epAddr & 0x80)) outEp = epAddr & 0x7f;',
      '    }',
      '    p += len; remaining -= len;',
      '  }',
      '  Serial.printf("USBHOST_CDC outEp=%d inEp=%d\\n", outEp, inEp);',
      '  usb_host_interface_claim(gClient, dev, 0, 0); usb_host_interface_claim(gClient, dev, 1, 0);',
      '  { usb_transfer_t *t = allocXfer(64, 1, 0, dev, 8 + 7);',
      '    if (t) { uint8_t *b = t->data_buffer; memset(b, 0, 64); b[0] = 0x21; b[1] = 0x20; b[6] = 7;',
      '      uint8_t lc[7] = {0x00, 0xc2, 0x01, 0x00, 0x00, 0x00, 0x08}; memcpy(b + 8, lc, 7);',
      '      usb_host_transfer_submit_control(gClient, t); } }',
      '  const char *payload = "USBHOSTCELL42"; int plen = strlen(payload);',
      '  { usb_transfer_t *t = allocXfer(64, 3, outEp, dev, plen); if (t) { memcpy(t->data_buffer, payload, plen); usb_host_transfer_submit(t); } }',
      '  { usb_transfer_t *t = allocXfer(64, 2, inEp | 0x80, dev, 64); if (t) usb_host_transfer_submit(t); }',
      '  Serial.println("USBHOST_SUBMITTED");',
      '}',
      'void setup() {',
      '  Serial.begin(115200); delay(500); gBootMs = millis();',
      '  Serial.println("P4_USBHOST_READY");',
      '  usb_host_config_t cfg = {};',
      '  cfg.skip_phy_setup = false; cfg.root_port_unpowered = false; cfg.intr_flags = 0;',
      '  cfg.enum_filter_cb = nullptr; memset(&cfg.fifo_settings_custom, 0, sizeof(cfg.fifo_settings_custom)); cfg.peripheral_map = 0;',
      '  esp_err_t err = usb_host_install(&cfg); Serial.printf("USBHOST_INSTALL:%d\\n", (int)err);',
      '  if (err != ESP_OK) return;',
      '  usb_host_client_config_t cconf = {}; cconf.is_synchronous = false; cconf.max_num_event_msg = 4;',
      '  cconf.async.client_event_callback = onClientEvent; cconf.async.callback_arg = nullptr;',
      '  err = usb_host_client_register(&cconf, &gClient); Serial.printf("USBHOST_CLIENT:%d\\n", (int)err);',
      '}',
      'static bool gOpened = false;',
      'void loop() {',
      '  if (gClient) usb_host_client_handle_events(gClient, 20);',
      '  if (!gOpened) {',
      '    uint8_t addrs[4]; int n = 0;',
      '    if (usb_host_device_addr_list_fill(4, addrs, &n) == ESP_OK && n > 0) { gOpened = true; tryUseDevice(addrs[0]); }',
      '    else if (!gNoDevicePrinted && millis() - gBootMs > 20000) { gNoDevicePrinted = true; Serial.println("USBHOST_NO_DEVICE"); }',
      '  }',
      '  delay(10);',
      '}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: { usbHostDevice: '1' }, x: 100, y: 100 },
        { id: 'gadget1', type: 'openhw-usb-cdc-gadget', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code,
    }, {
      forMs: 180000, selectTelemetry: ['board1', 'gadget1'], serialNeedle: 'USBHOST_ECHO:USBHOSTCELL42',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_P4_USBHOST', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-600), truth: truthLines }));
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('USBHOST_INSTALL:0');
    expect(serial).toContain('USBHOST_CLIENT:0');
    expect(serial).toContain('USBHOST_ENUM:303a:4001');
    expect(serial).toContain('USBHOST_ECHO:USBHOSTCELL42');
    const truth = truthLines.length ? JSON.parse(truthLines[0].slice(truthLines[0].indexOf('{'))) : null;
    console.log('CHIP_P4_USBHOST_TRUTH', JSON.stringify(truth));
    expect(truth).not.toBeNull();
    expect(truth.state).toBe('attached');
    expect(truth.vid).toBe('0x303a');
    expect(truth.pid).toBe('0x4001');
  });

  test('openhw-esp32p4 ADC host stimulus cell (reproof2 on b06d3b65 pin)', async ({ page }) => {
    // Engine adc_set_raw P4 (esp32sim 75da00b7, esp32p4/src/soc.rs:276:
    // ADC1 ch0 = GPIO16) is in pin b06d3b65, and runner adcPins now lists
    // the engine pads, so the host analog pump drives bridge_adc_set.
    // Same assert shape as the classic ADC cell (esp32-adc.spec.js): the
    // mid-rail pot settles analogRead near 2048 (12-bit), i.e. ~1650 mV
    // at 3.3 V full scale (raw*3300/4095 printed guest-side).
    const code = [
      'void setup(){Serial.begin(115200);Serial.println("P4_ADC_READY");analogReadResolution(12);}',
      'void loop(){int v=analogRead(16);Serial.print("P4_ADC_VAL:");Serial.print(v);Serial.print(" MV:");Serial.println(v*3300/4095);delay(500);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO16', to: 'pot1:SIG' },
        { from: 'board1:3V3', to: 'pot1:1' }, { from: 'board1:GND.1', to: 'pot1:2' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['pot1'], serialNeedle: 'P4_ADC_VAL:',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_P4_ADC', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-400) }));
    expect(verdict.pass).toBe(true);
    const vals = [...serial.matchAll(/P4_ADC_VAL:(\d+) MV:(\d+)/g)].map((m) => ({ raw: Number(m[1]), mv: Number(m[2]) }));
    expect(vals.length).toBeGreaterThan(0);
    const settled = vals.slice(4);
    expect(settled.length).toBeGreaterThan(0);
    for (const { raw, mv } of settled) {
      expect(Math.abs(raw - 2048)).toBeLessThan(500);
      expect(mv).toBeGreaterThan(1100);
      expect(mv).toBeLessThan(2200);
    }
  });
});

// ESP32-H2 board-type registration (deliberately NOT a CHIPS row, same
// shape as C5/S31 above): H2 is C6's sibling — RISC-V RV32IMA @ 96 MHz,
// BLE + IEEE 802.15.4 silicon, NO Wi-Fi (IDF v5.5.4 esp32h2 soc_caps.h:
// SOC_IEEE802154_SUPPORTED, SOC_BLE_SUPPORTED, no SOC_WIFI caps; 96 MHz
// per esp_system Kconfig.cpu default + arduino-esp32 3.3.10 boards.txt
// esp32h2.build.f_cpu=96000000L; default flash 4MB boards.txt:615; no
// PSRAM caps in soc_caps.h). The esp32h2 board EXISTS in arduino-esp32
// core 3.3.10 (boards.txt:586 'ESP32H2 Dev Module'), so BOARD_FQBN
// esp32:esp32:esp32h2 is registered. On the pinned f09555bf bridge
// (past the H2 factory landing; Node-probed 2026-12-14:
// esp32sim_new_bridge('esp32h2') non-null @96 MHz) the construct cell
// below runs live, and the boot cell compiles+boots a backend Arduino
// sketch (esp32:esp32:esp32h2) instead of needing a committed H2
// hello image — do not fabricate one from a C6 binary.
// The emulator-package UI shell for openhw-esp32h2 does not exist yet
// (registration-only, like C5/S31), so no COMPONENT_REGISTRY catalog
// assertion is made — only boards-registry family routing, which is
// pure frontend and runnable now. Substring hygiene under test:
// 'esp32h2' contains the generic 'esp32' token but no esp32s*/esp32c*
// token; it must route to family esp32h2, never esp32c6/esp32s3/generic.
test.describe('esp32sim chips (H2 registration + family routing)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('family resolution: openhw-esp32h2 routes to esp32sim runner (not esp32c6/esp32s3/generic esp32)', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const br = await import('/src/worker/boards-registry.ts');
      const f = br.matchBoardFamily('openhw-esp32h2');
      return { family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage };
    });
    console.log('CHIP_H2_FAMILY', JSON.stringify(r));
    expect(r).toEqual({ family: 'esp32h2', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
  });

  test('pinned bridge constructs esp32h2 machine (f09555bf: H2 factory landed, 96 MHz)', async ({ page }) => {
    // Live on the f09555bf pin (PINNED_WASM_SHA256): the esp32h2
    // engine crate has landed (esp32sim md squash 56536022, FEATURES.md
    // ESP32-H2 row) and the bridge factory accepts 'esp32h2'/'h2'.
    // Asserts truthy bridge + cpuHz 96000000 from esp32sim_cpu_hz —
    // never weakened into a serial-only pass.
    const r = await page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const withText = (s, f) => {
        const buf = new TextEncoder().encode(s);
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const out = {};
      for (const board of ['esp32h2', 'h2']) {
        const emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
        out[board] = { bridge: emu || null, cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0 };
        if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
      }
      return out;
    });
    console.log('CHIP_H2_BRIDGE_CONSTRUCT', JSON.stringify(r));
    expect(r.esp32h2.bridge).toBeTruthy();
    expect(r.esp32h2.cpuHz).toBe(96000000);
    expect(r.h2.bridge).toBeTruthy();
  });

  test('openhw-esp32h2 Arduino compile boot to serial (reproof2 on b06d3b65 pin; PCR WTC fix f9a65d94)', async ({ page }) => {
    // Backend route PROVEN (2026-12-14, in-browser CompileTiming +
    // direct POST /api/compile/async probe): BOARD_FQBN.esp32h2
    // (esp32:esp32:esp32h2, core 3.3.10 boards.txt:586) compiles the
    // marker sketch to bin+elf. Runtime BLOCKED in-engine: ROM
    // banner + bootloader load segments and reach `entry
    // 0x4083c2d0`, then the app produces no UART in 120 s (18 serial
    // lines, deterministic x2). Engine H2-DELTA.md claims no
    // ROM-to-app proof ("No ROM-to-app test is claimed"). Un-skip
    // when the engine models H2 app boot to setup() + the bridge is
    // repinned. H2 ROM banner: esp32h2-20221101 (esp32h2_rev0_rom.elf).
    const code = [
      'void setup(){Serial.begin(115200);delay(200);Serial.println("H2_ARD_HELLO_7b3a");}',
      'void loop(){Serial.print("H2_TICK ");Serial.println(millis());delay(500);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32h2', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }, {
      forMs: 120000, serialNeedle: 'H2_ARD_HELLO_7b3a',
    });
    const serial = String(verdict.serial || '');
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_H2_ARD', JSON.stringify({ pass: verdict.pass, prefixTail: serial.slice(-300), snapTail: tail.slice(-400) }));
    expect(verdict.pass).toBe(true);
    expect(serial + tail).toContain('esp32h2-20221101');
    expect(serial).toContain('H2_ARD_HELLO_7b3a');
    expect(serial).toMatch(/H2_TICK \d+/);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('CHIP_H2_ARD_COMPILE', JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32h2');
    expect(probe?.artifacts).toContain('bin');
  });

  test('openhw-esp32h2 BLE guest sketch compiles on backend (compile probe; runtime blocked by boot stall)', async ({ page }) => {
    // Compile-probe verdict ONLY (live): arduino-esp32 3.3.10 ships BLE
    // + Zigbee + OpenThread libs (architectures=esp32) and the backend
    // compiles a BLEDevice sketch for esp32:esp32:esp32h2 to bin+elf
    // (direct probe 2026-12-14: DONE cache miss). Runtime radio cells
    // stay blocked twice over: (a) the H2 app-boot stall above (no
    // setup() UART), (b) engine radio154 C5/H2 dispatch merged
    // (a6324889) AFTER the f09555bf pin, so the pin predates it.
    // Silicon: BLE + IEEE 802.15.4, NO Wi-Fi (soc_caps.h).
    const r = await page.evaluate(async () => {
      const code = [
        '#include <BLEDevice.h>',
        'void setup(){Serial.begin(115200);BLEDevice::init("H2BLE");Serial.println("H2_BLE_INIT_OK");}',
        'void loop(){delay(1000);}',
      ].join('\n');
      const base = 'http://localhost:5000/api';
      const start = await (await fetch(base + '/compile/async', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, files: [], fqbn: 'esp32:esp32:esp32h2', board: 'board1', sketchName: 'h2ble', target: 'esp32h2', artifacts: ['bin', 'elf'] }),
      })).json();
      if (!start?.jobId) return { stage: 'start', start };
      for (let i = 0; i < 90; i++) {
        await new Promise((s) => setTimeout(s, 2000));
        const job = await (await fetch(base + '/compile/jobs/' + start.jobId)).json().catch(() => ({}));
        if (job.status === 'done') {
          return { stage: 'done', artifacts: job.result?.artifacts ? Object.keys(job.result.artifacts) : [], cache: job.result?.cache };
        }
        if (job.status === 'failed' || job.error) return { stage: 'failed', error: JSON.stringify(job.error || job).slice(0, 800) };
      }
      return { stage: 'timeout' };
    });
    console.log('CHIP_H2_BLE_COMPILE', JSON.stringify(r));
    expect(r.stage).toBe('done');
    expect(r.artifacts).toContain('bin');
  });

  test('openhw-esp32h2 wired GPIO8 LED host cell (reproof2 on b06d3b65 pin)', async ({ page }) => {
    // Pad: GPIO8 = PIN_RGB_LED (variants/esp32h2/pins_arduino.h), inside
    // the 28-pin engine model; adcPins [1..5] are runner-side only.
    // Body kept verbatim-shape: un-skip with the boot cell when H2 app
    // boot lands; assert LED from drained edges, never serial.
    const code = [
      'void setup(){Serial.begin(115200);pinMode(8,OUTPUT);digitalWrite(8,HIGH);Serial.println("H2_GPIO_READY");}',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32h2', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO8', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['led1'], serialNeedle: 'H2_GPIO_READY',
    });
    expect(isLit(custom(verdict, 'led1'))).toBe(true);
  });

  test('openhw-esp32h2 I2C DS3231 exact readback (Wire/I2C0, pins 12/22)', async ({ page }) => {
    // Sweep-N1 upgrade of the reproof2/reproof-3 probe-only body
    // (H2_I2C_PROBE needle, no value asserts) to the exact cell:
    // same DS3231 model asserts as the P4 cells above and the
    // esp32-virt-rest-sensors DS3231 guest pattern (seconds register
    // written LAST — model rebuild quirk). H2 boots to setup() on
    // pin 2c2f2aa2 (see the H2 Arduino boot cell above), so the exact
    // body runs live. Pins: variant SDA=12 SCL=22; wiring unchanged
    // from the probe body. Written 2025-06-15 12:34:50, read back
    // exact (seconds bounded 50..59: model time advances in engine
    // cycles), DOW Sunday maps to 7, temperature 23.5C -> 23/128.
    const code = [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x68);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(30);}',
      'void setup(){ Serial.begin(115200); Wire.begin(12,22); delay(150);',
      ' Wire.beginTransmission(0x68); Serial.print("H2_I2C:"); Serial.println(Wire.endTransmission());',
      ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
      ' delay(60);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
      ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2);',
      ' Serial.print("DS_T1:"); Serial.println(Wire.read()); Serial.print("DS_T2:"); Serial.println(Wire.read());',
      ' Serial.println("DS3231_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32h2', attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-ds3231', attrs: { address: '0x68', temperature: '23.5' }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO12', to: 'sen1:SDA' }, { from: 'board1:GPIO22', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['sen1'], serialNeedle: 'DS3231_DONE',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_H2_DS3231', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-500) }));
    expect(verdict.pass).toBe(true);
    const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
    expect(m, serial.slice(-400)).toBeTruthy();
    expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
    expect(Number(m[4])).toBe(12);
    expect(Number(m[5])).toBe(34);
    expect(Number(m[6])).toBeGreaterThanOrEqual(50);
    expect(Number(m[6])).toBeLessThanOrEqual(59);
    expect(Number(m[7])).toBe(7);
    expect(Number(/DS_T1:(\d+)/.exec(serial)?.[1])).toBe(23);
    expect(Number(/DS_T2:(\d+)/.exec(serial)?.[1])).toBe(128);
  });

  test('openhw-esp32h2 SPI MCP3008 exact SAR readback (CH2=512)', async ({ page }) => {
    // Sweep-N1 upgrade of the reproof2/reproof-3 feasibility probe
    // (H2_SPI_PROBE needle only) to the exact cell, mirroring the
    // esp32-spi-slaves MCP3008 pattern (see the P4 cell above):
    // CH2=1.65V on VREF=3.3V -> round(1.65/3.3*1023)=512, twice.
    // H2 boots to setup() on pin 2c2f2aa2 (boot cell above), so the
    // exact body runs live. Pins: variant SCK=10 MISO=11 MOSI=25
    // SS=0; wiring unchanged from the probe body.
    const code = [
      '#include <SPI.h>',
      'int rd3008(){ digitalWrite(0,LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(0,HIGH); delay(80); return (b2<<2)|(b3>>6); }',
      'void setup(){ Serial.begin(115200); Serial.println("MCP_RDY"); pinMode(0,OUTPUT); digitalWrite(0,HIGH);',
      ' SPI.begin(10,11,25,0); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);',
      ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b);',
      ' Serial.println("MCP_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32h2', attrs: {}, x: 100, y: 100 },
        { id: 'slv1', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch2: '1.65' }, x: 430, y: 150 },
      ],
      wires: [
        { from: 'board1:GPIO25', to: 'slv1:DIN' }, { from: 'board1:GPIO10', to: 'slv1:CLK' },
        { from: 'board1:GPIO11', to: 'slv1:DOUT' }, { from: 'board1:GPIO0', to: 'slv1:CS' },
        { from: 'board1:3V3', to: 'slv1:VDD' }, { from: 'board1:3V3', to: 'slv1:VREF' },
        { from: 'board1:GND.1', to: 'slv1:GND' },
      ],
      code,
    }, {
      forMs: 120000, selectTelemetry: ['slv1'], serialNeedle: 'MCP_DONE',
    });
    const serial = String(verdict.serial || '');
    console.log('CHIP_H2_MCP3008', JSON.stringify({ pass: verdict.pass, tail: serial.slice(-400), state: stateOf(verdict, 'slv1') }));
    expect(verdict.pass).toBe(true);
    expect(Number(/MCP3008_1:(\d+)/.exec(serial)?.[1])).toBe(512);
    expect(Number(/MCP3008:(\d+)/.exec(serial)?.[1])).toBe(512);
  });
});
