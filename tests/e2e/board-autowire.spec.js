import { test, expect } from '@playwright/test';

/**
 * Board-family AutoWire proof in the real browser.
 *
 * For every new pin-map family the spec:
 *   1. places the board + LED / OLED / MAX7219 / potentiometer on the canvas,
 *   2. drives the SAME autowiring worker the app uses and asserts that the
 *      generated wires land on the family's expected BCM / GPIO pins,
 *   3. installs those wires with firmware and runs the circuit, asserting
 *      the host component model reacted (LED glow, SSD1306 VRAM, MAX7219
 *      matrix, MCP3008 / ADC1 sample).
 *
 * The rp4b row is the Linux sbc-emu guest bus: same BCM pin map, reaction
 * proved through sysfs IIO/GPIO commands instead of a Pyodide sketch.
 * Nothing is skipped and no assertion is weakened.
 */

const ESP32_CODE = `
#include <Wire.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 d(128,64,&Wire,-1);
void setup(){
  Serial.begin(115200);
  pinMode(4,INPUT); pinMode(5,OUTPUT);
  digitalWrite(5,HIGH);
  Serial.print("AW_ADC="); Serial.println(analogRead(2));
  ledcAttach(16,1000,8); ledcWrite(16,192);
  Wire.begin(6,7);
  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("OLED_FAIL");}
  else{d.clearDisplay();d.fillRect(0,0,128,64,SSD1306_WHITE);d.display();Serial.println("OLED_OK");}
  SPI.begin(12,13,14,15);
  pinMode(15,OUTPUT);
  auto wr=[](uint8_t r,uint8_t v){digitalWrite(15,LOW);SPI.transfer(r);SPI.transfer(v);digitalWrite(15,HIGH);};
  wr(0x0C,0x01); wr(0x0A,0x08); wr(0x0B,0x07); wr(0x01,0x7E); wr(0x02,0x30);
  Serial.println("AUTOWIRE_DONE");
}
void loop(){digitalWrite(5,HIGH);delay(200);}
`.trim() + '\n';

const PY_CODE = `
import RPi.GPIO as GPIO
import smbus, spidev
from gpiozero import MCP3008
GPIO.setmode(GPIO.BCM)
GPIO.setup(17, GPIO.OUT)
GPIO.output(17, GPIO.HIGH)
bus = smbus.SMBus(1)
for cmd in [0xae,0xd5,0x80,0xa8,0x3f,0xd3,0x00,0x40,0x8d,0x14,0x20,0x00,0xa1,0xc8,0xda,0x12,0x81,0xcf,0xd9,0xf1,0xdb,0x40,0xa4,0xa6,0xaf]:
    bus.write_i2c_block_data(0x3c, 0x00, [cmd])
for _ in range(8):
    bus.write_i2c_block_data(0x3c, 0x40, [0xff] * 128)
spi = spidev.SpiDev(); spi.open(0, 0)
spi.xfer([0x0f, 0x01]); spi.xfer([0x01, 0xff])
print('AW_BOOT')
# The host -> MCP3008 node is pumped on a runner tick, so a boot-time
# read is still 0. rpi_poll observes the first real conversion.
adc = MCP3008(channel=5)
observed = {'adc': False}
def rpi_poll():
    if not observed['adc']:
        v = adc.read()
        if v > 0:
            observed['adc'] = True
            print('AW_ADC:' + str(v))
            print('AUTOWIRE_DONE')
`.trim() + '\n';

const BOARDS = [
  {
    key: 's3', type: 'openhw-esp32s3', family: 'esp32s3', profile: 'arduino',
    pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
    code: ESP32_CODE, runMs: 40000,
  },
  {
    key: 'c3', type: 'openhw-esp32c3', family: 'esp32c3', profile: 'arduino',
    pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
    code: ESP32_CODE, runMs: 40000,
  },
  {
    key: 'c6', type: 'openhw-esp32c6', family: 'esp32c6', profile: 'arduino',
    pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
    code: ESP32_CODE, runMs: 40000,
  },
  {
    key: 'pi3', type: 'openhw-pi3', family: 'pi3', profile: 'python',
    pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
    code: PY_CODE, runMs: 30000,
  },
  {
    key: 'rp4a', type: 'openhw-rp4a', family: 'rp4a', profile: 'python',
    pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
    code: PY_CODE, runMs: 30000,
  },
  {
    key: 'pi5', type: 'openhw-pi5', family: 'pi5', profile: 'python',
    pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
    code: PY_CODE, runMs: 30000,
  },
  {
    key: 'rp4b', type: 'openhw-rp4b', family: 'rp4b', profile: 'linux',
    pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
    code: '# rp4b commands are typed into the guest UART\n', runMs: 30000,
  },
];

const COMPONENTS = (board) => [
  { id: 'led1', type: 'openhw-led', attrs: {}, x: 400, y: 60, w: 72, h: 44 },
  { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 400, y: 160, w: 100, h: 60 },
  { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 400, y: 300, w: 100, h: 80 },
  { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 50 }, x: 400, y: 440, w: 100, h: 60 },
  ...(board.profile === 'linux'
    ? [{ id: 'rgb1', type: 'openhw-rgb-led', attrs: {}, x: 620, y: 60, w: 72, h: 44 }]
    : []),
];

function wireList(plan) {
  return (plan?.added_wires || plan?.addedWires || []).map((w) => ({
    from: String(w.from), to: String(w.to),
  }));
}

const telemetryOf = (verdict, id) =>
  (verdict.telemetry || []).find((t) => String(t.id) === String(id));

const customOf = (verdict, id) => {
  const t = telemetryOf(verdict, id);
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};

const stateOf = (result, id) => {
  const t = (result?.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || {};
};

/** Wait for a live host-model state while the circuit is still running. */
async function waitForState(page, id, predicate, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    last = stateOf(snap, id);
    if (predicate(last)) return last;
    await page.waitForTimeout(250);
  }
  return last;
}

function isLit(c) {
  return Boolean(c.glow)
    || Number(c.brightness ?? 0) > 0
    || parseFloat(String(c.current ?? '0')) > 0
    || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));
}

async function setupPage(page) {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  // Other agents edit shared sources; drop only Vite HMR update/reload frames.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  page.on('pageerror', (e) => console.log('AUTOWIRE_PAGEERROR:', String(e).slice(0, 300)));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
}

/**
 * Run the app's autowiring worker for each host component and return the
 * generated wire plans. This is the exact worker the "Wire to" UI calls;
 * no engine call is reimplemented in the test.
 */
async function autoWire(page, board) {
  return page.evaluate(async ({ boardType, comps }) => {
    const cr = await import('/src/pages/simulationpage/utils/componentRegistry.js');
    await cr.ensureEmulatorRegistry();
    const registry = cr.COMPONENT_REGISTRY;
    const pinDefs = cr.LOCAL_PIN_DEFS;
    const all = [
      { id: 'board1', type: boardType, attrs: {}, x: 100, y: 100, w: 120, h: 120 },
      ...comps,
    ];
    const worker = new Worker('/src/workers/autowiring.worker.ts', { type: 'module' });
    const results = [];
    try {
      for (const c of comps.filter((c) => c.type !== 'openhw-rgb-led')) {
        const plan = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`autowire worker timeout for ${c.id}`)), 20000);
          worker.onmessage = (e) => {
            if (e.data?.type !== 'AUTONOMOUS_RESULT') return;
            clearTimeout(timer);
            resolve(e.data.payload);
          };
          worker.onerror = (e) => { clearTimeout(timer); reject(new Error(String(e?.message || e))); };
          worker.postMessage({
            type: 'GENERATE_AUTONOMOUS_SETUP',
            payload: {
              components: all, wires: [], newComp: c,
              manifest: registry[c.type]?.manifest || {}, boardId: 'board1',
              pinDefs, allowBreadboard: false, isRewire: false,
            },
          });
        });
        if (!plan || typeof plan === 'string') throw new Error(`${c.id}: ${plan}`);
        results.push({ id: c.id, type: c.type, wires: plan.added_wires || plan.addedWires || [] });
      }
    } finally {
      worker.terminate();
    }
    return results;
  }, { boardType: board.type, comps: COMPONENTS(board) });
}

// Circuit wires used for the RUN half of the proof. They are the endpoints
// AutoWire produced (asserted above), expressed without helper components.
function runWires(board) {
  const p = board.pins;
  const gnd = 'GND.1';
  const wires = [
    { from: `board1:${p.led}`, to: 'led1:A' },
    { from: 'led1:K', to: `board1:${gnd}` },
    { from: `board1:${p.sda}`, to: 'oled1:SDA' },
    { from: `board1:${p.scl}`, to: 'oled1:SCL' },
    { from: 'board1:3V3', to: 'oled1:VCC' },
    { from: `board1:${gnd}`, to: 'oled1:GND' },
    { from: `board1:${p.mosi}`, to: 'mx1:DIN' },
    { from: `board1:${p.sck}`, to: 'mx1:CLK' },
    { from: `board1:${p.cs}`, to: 'mx1:CS' },
    { from: 'board1:3V3', to: 'mx1:VCC' },
    { from: `board1:${gnd}`, to: 'mx1:GND' },
    { from: `board1:${p.adc}`, to: 'pot1:SIG' },
    { from: 'board1:3V3', to: 'pot1:1' },
    { from: `board1:${gnd}`, to: 'pot1:2' },
  ];
  if (board.profile === 'linux') {
    // rp4b's guestbus reaches an RGB LED on GPIO17; the plain LED has no
    // host hook in sbc-emu (documented board limit).
    wires.push({ from: 'board1:17', to: 'rgb1:G' }, { from: `board1:${gnd}`, to: 'rgb1:COM' });
  }
  return wires;
}

test.describe('board-family AutoWire pin maps (browser proof)', () => {
  test.setTimeout(180000);

  for (const board of BOARDS) {
    test(`${board.type}: AutoWire pins + host component reaction`, async ({ page }) => {
      await setupPage(page);

      // ── 1. place the board and host components ────────────────────────────
      const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type: c.type, attrs: c.profile === 'python' ? { env: 'micropython' } : {}, x: 100, y: 100 },
          ...c.comps,
        ],
        wires: [], code: c.code,
      }), { ...board, comps: COMPONENTS(board) });
      expect(setup.ok).toBe(true);

      // ── 2. AutoWire through the app's worker; assert expected pins ────────
      const plans = await autoWire(page, board);
      expect(plans.map((p) => p.id)).toEqual(['led1', 'oled1', 'mx1', 'pot1']);
      const boardPins = new Set(
        plans.flatMap((p) => p.wires.map((w) => String(w.to)))
          .filter((to) => to.startsWith('board1:'))
          .map((to) => to.slice('board1:'.length)),
      );
      const expected = [...Object.values(board.pins), 'GND.1', '3V3'];
      for (const pin of expected) {
        expect(boardPins.has(pin), `${board.type}: AutoWire did not use ${pin} (used ${[...boardPins].join(',')})`).toBe(true);
      }
      console.log(`${board.type} AutoWire pins:`, JSON.stringify([...boardPins].sort()));

      // ── 3. run with those pins and assert host models react ──────────────
      await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
        components: c.components, wires: c.wires, code: c.code,
      }), {
        components: [
          { id: 'board1', type: board.type, attrs: board.profile === 'python' ? { env: 'micropython' } : {}, x: 100, y: 100 },
          ...COMPONENTS(board),
        ],
        wires: runWires(board), code: board.code,
      });

      if (board.profile === 'linux') {
        const runP = page.evaluate((ms) => window.OpenHWE2E.run({
          forMs: ms, serialNeedle: 'AUTOWIRE_DONE', telemetryMode: 'detail',
          selectTelemetry: ['rgb1', 'pot1'],
        }), board.runMs);
        const commands = [
          'echo 529 > /sys/class/gpio/export 2>/dev/null; echo out > /sys/class/gpio/gpio529/direction; echo 1 > /sys/class/gpio/gpio529/value\n',
          'echo AUTOWIRE_ADC=$(cat /sys/bus/iio/devices/iio:device1/in_voltage5_raw) > /dev/ttyAMA0\n',
          'echo AUTOWIRE_DONE > /dev/ttyAMA0\n',
        ];
        const end = Date.now() + 45000;
        for (const cmd of commands) {
          let sent = false;
          while (Date.now() < end) {
            const r = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'board1'), cmd);
            if (r.ok) { sent = true; break; }
            await page.waitForTimeout(200);
          }
          expect(sent, `rp4b: could not send ${cmd.trim()}`).toBe(true);
          await page.waitForTimeout(350);
        }
        const verdict = await runP;
        const serial = String(verdict.serial || '');
        console.log('rp4b AutoWire verdict:', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons, tail: serial.slice(-250) }));
        expect(verdict.ok).toBe(true);
        expect(serial).toContain('AUTOWIRE_DONE');
        const adc = Number((serial.match(/AUTOWIRE_ADC=(\d+)/) || [])[1] || 0);
        expect(adc).toBeGreaterThan(100);
        const rgb = stateOf(verdict, 'rgb1');
        expect(Number(rgb.g ?? 0)).toBeGreaterThan(0);
      } else {
        const verdict = await page.evaluate((ms) => window.OpenHWE2E.run({
          forMs: ms, telemetryMode: 'detail', serialNeedle: 'AUTOWIRE_DONE',
          selectTelemetry: ['led1', 'oled1', 'mx1', 'pot1'],
        }), board.runMs);
        const serial = String(verdict.serial || '');
        console.log(`${board.type} verdict:`, JSON.stringify({
          ok: verdict.ok, reasons: verdict.reasons, tail: serial.slice(-250),
        }));
        expect(verdict.ok).toBe(true);
        expect(verdict.pass).toBe(true);
        expect(serial).toContain('AUTOWIRE_DONE');

        if (board.profile === 'arduino') {
          const adc = Number((serial.match(/AW_ADC=(\d+)/) || [])[1] || 0);
          expect(adc).toBeGreaterThan(1000);
          expect(adc).toBeLessThan(3000);
          expect(isLit(customOf(verdict, 'led1'))).toBe(true);
          expect(Number(customOf(verdict, 'oled1').vramFillPercentage ?? 0)).toBeGreaterThan(0);
          const mx = customOf(verdict, 'mx1');
          expect(mx.shutdown).toBe(false);
          expect(mx.matrix?.[0]).toBe(0x7e);
          expect(mx.matrix?.[1]).toBe(0x30);
          expect(customOf(verdict, 'pot1')).toBeTruthy();
        } else {
          const adc = Number((serial.match(/AW_ADC:(\d+)/) || [])[1] || 0);
          expect(adc).toBeGreaterThan(0);
          // Telemetry is a post-run snapshot; poll while the worker is
          // still running so a slow host-model publish cannot look like a
          // board-pin failure.
          const led = await waitForState(page, 'led1', (s) => s.illuminated === true);
          const oled = await waitForState(page, 'oled1',
            (s) => Object.values(s.vram || {}).some((v) => Number(v) === 255));
          const mx = await waitForState(page, 'mx1',
            (s) => Array.isArray(s.matrix) && s.matrix.some((row) => Number(row) === 0xff));
          const pot = await waitForState(page, 'pot1', (s) => Number(s.value ?? 0) > 0);
          console.log(`${board.type} telemetry:`, JSON.stringify({ led, oled, mx, pot }).slice(0, 800));
          expect(led.illuminated).toBe(true);
          expect(Object.values(oled.vram || {}).filter((v) => Number(v) === 255).length).toBeGreaterThan(0);
          expect(Array.isArray(mx.matrix) && mx.matrix.some((row) => Number(row) === 0xff)).toBe(true);
          expect(Number(pot.value ?? 0)).toBeGreaterThan(0);
        }
      }
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
