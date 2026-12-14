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

const PINNED_WASM_SHA256 = 'a4f5f315963a365025d69712f7a74a63ec119b3b428884274991d118ca931a23';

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
});

// ESP32-C5 board-type registration (deliberately NOT a CHIPS row, same
// shape as S31 above): the pinned bridge (a4f5f315) routes esp32c5/c5 in
// its factory — esp32sim_new_bridge('esp32c5') constructs non-null at
// 240 MHz with bridge_i2c_set rc=0 (Node probe 2026-12-14) — and the
// backend compiles esp32:esp32:esp32c5 sketches (arduino-esp32 core
// 3.3.10, merged.bin exactly 4 MiB, bootloader@0x2000 + ptable@0x8000 +
// app@0x10000). Two engine gaps bound what can be asserted today:
//   1. esp32c5_rev0_rom.elf carries a PT_LOAD for .eh_frame at vaddr 0
//      (unlike C6); the shared esp_soc loader rejects it ("load: address
//      0x00000000 not mapped"), so kind-0 load fails wholesale. The
//      runner mirrors the engine external test's skip
//      (esp32c5/tests/boot_proof.rs) by rewriting that one header to the
//      flash window before esp32sim_load(kind=0) — see
//      skipC5EhFrameLoad in esp32sc-runner.ts. With the skip, the mask
//      ROM banner boots in-browser (ESP-ROM:esp32c5-20240329).
//   2. The ROM then stops at boot:0x0 (USB_BOOT) "wait usb download":
//      the C5 boot-mode source is not modelled in the pinned engine.
//      Native evidence (2026-12-14): esp32sim-c5 CLI --strap sweep
//      (0x10/0x1/0x2/0x3/0x8/0xf) and pre-boot bridge_gpio_set pin drives
//      (GPIO0/1 all combos, GPIO0-5 all0/all1) all leave boot:0x0
//      unchanged; engine C5-DELTA.md claims the ROM banner only, no
//      ROM-to-app boot. So compiled sketches never execute here yet:
//      the boot cell below asserts the ROM-stage banner + USB_BOOT stop
//      honestly, and the wired-LED host cell stays test.skip until the
//      engine models C5 boot mode and the bridge is repinned. The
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

  test('openhw-esp32c5 compiles via backend and boots mask ROM banner to serial (app boot blocked engine-side)', async ({ page }) => {
    // Sketch compiled through the page's backend path (FQBN from the
    // freshly registered kind). The app itself cannot run yet (USB_BOOT
    // stop, see describe comment), so the honest boot-to-serial assert
    // is the mask-ROM banner + the USB_BOOT wait line, and BOOT_C5 must
    // be ABSENT. When the engine models C5 boot mode this cell must be
    // rewritten to assert BOOT_C5 + the GPIO host cell below — do not
    // weaken it into a pass by removing the absence assert.
    const code = [
      'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);Serial.println("BOOT_C5");Serial.println("C5_READY");}',
      'void loop(){Serial.print("TICK ");Serial.println(millis());delay(200);}',
    ].join('\n');
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }, {
      forMs: 60000, serialNeedle: 'ESP-ROM:esp32c5-20240329',
    });
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('CHIP_C5_BOOT', JSON.stringify({ pass: verdict.pass, snapTail: tail.slice(-500) }));
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('ESP-ROM:esp32c5-20240329');
    expect(tail).toContain('ESP-ROM:esp32c5-20240329');
    // Documented engine gap, not a pass-through: ROM stops at USB_BOOT.
    expect(tail).toContain('wait usb download');
    expect(tail).not.toContain('BOOT_C5');
  });

  test.skip('openhw-esp32c5 wired GPIO5 LED host cell (BLOCKED: engine C5 boot-mode gap, ROM stops at USB_BOOT)', async ({ page }) => {
    // Blocked cell, kept as a named skip (never weakened into a serial-
    // only pass): the sketch drives GPIO5 HIGH in setup(), but the app
    // never runs on the pinned bridge because the C5 mask ROM waits in
    // USB download mode (boot:0x0). Node + native CLI evidence in the
    // describe comment above. Un-skip when the engine models C5 boot
    // mode, the bridge is repinned, and the boot cell above asserts
    // BOOT_C5 — then assert the wired LED model here from drained
    // GPIO edges, never from the guest's serial self-report.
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
    expect(isLit(custom(verdict, 'led1'))).toBe(true);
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
// goldens hello_world_p4 pairing). Two pinned-engine facts bound what
// can be asserted today (probed 2026-12-14, Node + this spec):
//   1. The pinned bridge (a4f5f315) PREDATES engine 56ad4bd8 ("make
//      ESP32-P4 a bridge-factory chip", source-only, no binary
//      rebuilt): esp32sim_new_bridge refuses every P4 name, while the
//      plain esp32sim_new('esp32p4') constructs non-null at 360 MHz
//      and boots the hello image to 'Hello world!'. The runner falls
//      back to esp32sim_new for esp32p4 only (bridgeLive=false), so
//      the construct cell below asserts plain-non-null +
//      bridge-null on THIS pin honestly — when the bridge is repinned
//      past 56ad4bd8 this cell must flip to the S31/C5 shape and the
//      GPIO skip below must be revisited. Do not weaken either into
//      a pass by deleting the null assert.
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

  test('pinned wasm constructs esp32p4 via plain factory (360 MHz); new_bridge refuses P4 on this pin', async ({ page }) => {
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
        out[board + ':bridge'] = { emu: bridged || null };
        if (bridged && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(bridged); } catch { /* probe cleanup */ } }
      }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('CHIP_P4_CONSTRUCT', JSON.stringify(r));
    expect(r.shaOk).toBe(true);
    expect(r['esp32p4:plain'].emu).toBeTruthy();
    expect(r['esp32p4:plain'].cpuHz).toBe(360000000);
    expect(r['p4:plain'].emu).toBeTruthy();
    // Documented pin gap (describe comment): the a4f5f315 bridge
    // allowlist predates engine 56ad4bd8. Flip these two asserts when
    // the pin moves past it — do not delete them.
    expect(r['esp32p4:bridge'].emu).toBeNull();
    expect(r['p4:bridge'].emu).toBeNull();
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
    // assertion is the test.skip below (bridge factory gap).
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

  test.skip('openhw-esp32p4 wired GPIO5 LED host cell (BLOCKED: host GPIO drain needs bridge factory (post-repin))', async ({ page }) => {
    // Host-side pin-state assertion, kept as a named skip (never
    // weakened into the guest-readback cell above): on the pinned
    // a4f5f315 wasm the runner boots P4 via the plain factory
    // (esp32sim_new_bridge refuses P4 names), so no host GPIO edges
    // can drain (Node-probed: bridge_gpio_get=-1, bridge_i2c_set rc=1
    // on the plain machine). FLIP INSTRUCTIONS: when the bridge is
    // repinned past engine 56ad4bd8 (esp32sim_new_bridge accepting
    // 'esp32p4'), (1) flip the construct cell above to the S31/C5
    // shape (bridge non-null, 360 MHz), (2) remove test.skip here,
    // (3) verify board1:GPIO5 exists on the openhw-esp32p4 shell pin
    // map, then assert the wired LED model from drained GPIO edges —
    // never from the guest's serial self-report.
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
});

// ESP32-H2 board-type registration (deliberately NOT a CHIPS row, same
// shape as C5/S31 above): H2 is C6's sibling — RISC-V RV32IMA @ 96 MHz,
// BLE + IEEE 802.15.4 silicon, NO Wi-Fi (IDF v5.5.4 esp32h2 soc_caps.h:
// SOC_IEEE802154_SUPPORTED, SOC_BLE_SUPPORTED, no SOC_WIFI caps; 96 MHz
// per esp_system Kconfig.cpu default + arduino-esp32 3.3.10 boards.txt
// esp32h2.build.f_cpu=96000000L; default flash 4MB boards.txt:615; no
// PSRAM caps in soc_caps.h). The esp32h2 board EXISTS in arduino-esp32
// core 3.3.10 (boards.txt:586 'ESP32H2 Dev Module'), so BOARD_FQBN
// esp32:esp32:esp32h2 is registered. Two engine gaps bound what can be
// asserted today:
//   1. The esp32h2 engine crate (agent/esp32h2-crate in esp32sim) is
//      UNMERGED at registration time (branch absent 2026-12-14), and the
//      pinned bridge WASM predates the H2 factory — esp32sim_new_bridge
//      has no esp32h2/h2 board arg, so construct returns null. The
//      factory name 'esp32h2' assumed in CHIP_CONFIG must be verified
//      against wasm/src/lib.rs on that branch when it lands.
//   2. No H2 hello/flash image exists yet (the boot cell waits for the
//      engine hello; do not fabricate a flash image from a C6 binary).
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

  test.skip('pinned bridge constructs esp32h2 machine (BLOCKED: esp32h2 engine crate unmerged; pinned WASM predates the H2 factory)', async ({ page }) => {
    // Blocked cell, kept as a named skip: agent/esp32h2-crate had not
    // landed when this registration was made (2026-12-14) and the pinned
    // bridge (PINNED_WASM_SHA256) has no esp32h2/h2 factory arm, so
    // esp32sim_new_bridge('esp32h2', ...) returns null today. Un-skip
    // when ALL of: (a) the esp32h2 crate merges on agent/esp32h2-crate
    // (verify the factory board name in wasm/src/lib.rs on that branch —
    // CHIP_CONFIG assumes 'esp32h2'), (b) public/wasm/esp32sim-bridge.wasm
    // is repinned to a build containing the H2 factory and
    // PINNED_WASM_SHA256 updated, (c) this cell then asserts truthy
    // bridge + cpuHz 96000000 from esp32sim_cpu_hz. Never weaken into a
    // serial-only pass.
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

  test.skip('openhw-esp32h2 boots committed hello flash to serial (BLOCKED: no H2 hello image exists; engine crate unmerged)', async ({ page }) => {
    // Blocked cell, kept as a named skip (never weakened): there is NO
    // H2 flash image in public/firmware yet — the first H2 hello parts
    // come from the engine crate lane (bootloader@0x2000 + ptable@0x8000
    // + app@0x10000 layout, sized to the CHIP_CONFIG flashMb). Do NOT
    // fabricate one from a C6 binary. Un-skip when: (a) the esp32h2
    // engine crate merges + hello flash is committed under
    // public/firmware/, (b) the bridge is repinned with the H2 factory,
    // (c) the construct cell above passes — then boot via the board
    // firmware attr (FIXEDBIN) or backend compile (esp32:esp32:esp32h2)
    // and assert the ROM's own ESP-ROM banner + a sketch BOOT_H2 marker
    // from guest serial, plus a wired-LED host cell from drained GPIO
    // edges only (never from the guest's serial self-report).
    const verdict = await runCircuit(page, {
      components: [{ id: 'board1', type: 'openhw-esp32h2', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: 'void setup(){Serial.begin(115200);Serial.println("BOOT_H2");} void loop(){}',
    }, {
      forMs: 60000, serialNeedle: 'BOOT_H2',
    });
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('BOOT_H2');
  });
});
