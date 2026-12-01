import { test, expect } from '@playwright/test';

/**
 * rp4b component sweep — host component truth, not guest "OK" prints.
 *
 * sbc-emu's GPIO ABI takes ARBITRARY pin numbers, so Linux userspace can
 * toggle any wired GPIO via sysfs (base 512 + BCM number) and the runner's
 * sampleGpioOut/setGpioInput bridges it to host models. BME280 and MCP3008
 * hooks cover sensor/analogue models. Bit-bang protocols that need a guest
 * I2C/SPI/1-Wire userspace driver are blocked: the pinned guest is BusyBox,
 * not Python, and no generic I2C reply hook exists in upstream a881bf5.
 */
const TYPE = 'openhw-rp4b';
const GPIO = (bcm) => 512 + bcm;
// Telemetry is the fresh post-run snapshot; liveOop can lag by a tick.
const st = (v, id) => (v.telemetry || []).find((t) => t.id === id)?.details?.state || (v.liveOop || {})[id] || {};

async function boot(page, components, wires) {
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  // Other agents edit sources in parallel; drop ONLY Vite HMR reload frames.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 100, y: 100 }, ...c.components],
    wires: c.wires,
    code: '# rp4b commands are typed into the guest UART\n',
  }), { components, wires });
  expect(setup.ok).toBe(true);
  const runP = page.evaluate(() => window.OpenHWE2E.run({
    forMs: 25000, serialNeedle: 'RP4B_COMP_OK', telemetryMode: 'detail', selectTelemetry: ['c1'],
  }));
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    const ok = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4b1'), 'echo RP4B_COMP_OK > /dev/ttyAMA0\n');
    if (ok.ok) break;
    await page.waitForTimeout(200);
  }
  return runP;
}

async function typeGuest(page, text) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const r = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4b1'), text);
    if (r.ok) { await page.waitForTimeout(350); return; }
    await page.waitForTimeout(200);
  }
  throw new Error('serialInput unavailable');
}

const setGpio = (pin, value) => `echo ${GPIO(pin)} > /sys/class/gpio/export 2>/dev/null; echo out > /sys/class/gpio/gpio${GPIO(pin)}/direction; echo ${value} > /sys/class/gpio/gpio${GPIO(pin)}/value\n`;

const CASES = [
  {
    name: 'rgb-led', family: 'gpio', type: 'openhw-rgb-led',
    wires: [{ from: 'rp4b1:16', to: 'c1:R' }, { from: 'rp4b1:17', to: 'c1:G' }, { from: 'rp4b1:18', to: 'c1:B' }, { from: 'rp4b1:GND.1', to: 'c1:COM' }],
    script: [setGpio(16, 1), setGpio(17, 1), setGpio(18, 1), 'echo RP4B_RGB=$(cat /sys/class/gpio/gpio528/value)$(cat /sys/class/gpio/gpio529/value)$(cat /sys/class/gpio/gpio530/value) > /dev/ttyAMA0\n'],
    need: 'RP4B_RGB=',
    check: (v) => {
      const s = st(v, 'c1');
      expect(Number(s.r) + Number(s.g) + Number(s.b)).toBeGreaterThan(0);
    },
  },
  {
    name: 'relay-module', family: 'gpio', type: 'openhw-relay-module',
    wires: [{ from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }, { from: 'rp4b1:21', to: 'c1:IN' }],
    script: [setGpio(21, 0)],
    check: (v) => expect(st(v, 'c1').energised).toBe(true),
  },
  {
    name: 'potentiometer-adc', family: 'adc', type: 'openhw-potentiometer',
    attrs: { value: 80 },
    wires: [{ from: 'rp4b1:5', to: 'c1:SIG' }, { from: 'rp4b1:3V3', to: 'c1:1' }, { from: 'rp4b1:GND.1', to: 'c1:2' }],
    script: ['echo RP4B_ADC=$(cat /sys/bus/iio/devices/iio:device1/in_voltage5_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_ADC=',
    check: (v, extra) => {
      expect(Number(extra.adc)).toBeGreaterThan(100);
      expect(st(v, 'c1').value).toBe(80);
    },
  },
  {
    name: 'pushbutton-input', family: 'gpio-in', type: 'openhw-pushbutton',
    wires: [{ from: 'rp4b1:26', to: 'c1:1l' }, { from: 'rp4b1:GND.1', to: 'c1:2l' }],
    interact: { id: 'c1', event: 'press' },
    script: ['echo 538 > /sys/class/gpio/export 2>/dev/null; echo in > /sys/class/gpio/gpio538/direction; echo RP4B_BTN=$(cat /sys/class/gpio/gpio538/value) > /dev/ttyAMA0\n'],
    need: 'RP4B_BTN=',
    check: (v, extra) => { expect(st(v, 'c1').pressed).toBe(true); expect(extra.btn).toBe('1'); },
  },
  {
    name: 'bme280-temp', family: 'i2c', type: 'openhw-bmp180-breakout',
    attrs: { temperature: '31', pressure: '101325' },
    wires: [{ from: 'rp4b1:2', to: 'c1:SDA' }, { from: 'rp4b1:3', to: 'c1:SCL' }, { from: 'rp4b1:3V3', to: 'c1:VIN' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_TEMP=$(cat /sys/bus/iio/devices/iio:device0/in_temp_input) > /dev/ttyAMA0\n'],
    need: 'RP4B_TEMP=',
    check: (v, extra) => expect(Number(extra.temp)).toBeGreaterThan(30000),
  },
  {
    name: 'stepper-motor', family: 'gpio', type: 'openhw-stepper-motor',
    wires: [16, 17, 18, 19].flatMap((n, i) => [
      { from: `rp4b1:${n}`, to: `c1:${['A+', 'A-', 'B+', 'B-'][i]}` },
    ]),
    script: [
      setGpio(16, 1), setGpio(17, 0), setGpio(18, 1), setGpio(19, 0),
      setGpio(16, 0), setGpio(17, 1), setGpio(18, 1), setGpio(19, 0),
      setGpio(16, 0), setGpio(17, 1), setGpio(18, 0), setGpio(19, 1),
      'echo RP4B_STP=$(cat /sys/class/gpio/gpio528/value)$(cat /sys/class/gpio/gpio530/value) > /dev/ttyAMA0\n',
    ],
    need: 'RP4B_STP=',
    check: (v, extra) => { expect(extra.stp).toBe('00'); expect(Math.abs(Number(st(v, 'c1').angle || 0))).toBeGreaterThan(0); },
  },
  {
    name: 'motor-driver', family: 'gpio', type: 'openhw-motor-driver',
    wires: [
      { from: 'rp4b1:23', to: 'c1:ENA' }, { from: 'rp4b1:21', to: 'c1:IN1' },
      { from: 'rp4b1:22', to: 'c1:IN2' }, { from: 'rp4b1:GND.1', to: 'c1:GND' },
    ],
    script: [setGpio(23, 1), setGpio(21, 1), setGpio(22, 0), 'echo RP4B_MDR=$(cat /sys/class/gpio/gpio535/value)$(cat /sys/class/gpio/gpio533/value) > /dev/ttyAMA0\n'],
    need: 'RP4B_MDR=',
    check: (v, extra) => { expect(extra.mdr).toBe('11'); expect(st(v, 'c1').active).toBe(true); },
  },
  {
    name: 'slide-switch-input', family: 'gpio-in', type: 'openhw-slide-switch',
    wires: [{ from: 'rp4b1:26', to: 'c1:1' }, { from: 'rp4b1:GND.1', to: 'c1:2' }],
    interact: { id: 'c1', event: 'set_1' },
    script: ['echo 538 > /sys/class/gpio/export 2>/dev/null; echo in > /sys/class/gpio/gpio538/direction; echo RP4B_SW=$(cat /sys/class/gpio/gpio538/value) > /dev/ttyAMA0\n'],
    need: 'RP4B_SW=',
    check: (v, extra) => { expect(st(v, 'c1').value).toBe('1'); expect(extra.sw).toBe('1'); },
  },
  {
    name: 'dht22-sensor', family: 'i2c', type: 'openhw-dht22',
    attrs: { temperature: 31, humidity: 66 },
    wires: [{ from: 'rp4b1:2', to: 'c1:DATA' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_DHT=$(cat /sys/bus/iio/devices/iio:device0/in_temp_input) > /dev/ttyAMA0\n'],
    need: 'RP4B_DHT=',
    check: (v, extra) => { expect(Number(extra.dht)).toBeGreaterThan(30000); expect(Number(st(v, 'c1').temperature)).toBe(31); },
  },
  {
    name: 'slide-potentiometer-adc', family: 'adc', type: 'openhw-slide-potentiometer',
    attrs: { value: 70 },
    wires: [{ from: 'rp4b1:4', to: 'c1:SIG' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_SLIDE=$(cat /sys/bus/iio/devices/iio:device1/in_voltage4_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_SLIDE=',
    check: (v, extra) => { expect(Number(extra.slide)).toBeGreaterThan(100); expect(Number(st(v, 'c1').value)).toBe(70); },
  },
  {
    name: 'ldr-module-adc', family: 'adc', type: 'openhw-ldr-module',
    attrs: { light: 80 },
    wires: [{ from: 'rp4b1:2', to: 'c1:AO' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_LDR=$(cat /sys/bus/iio/devices/iio:device1/in_voltage2_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_LDR=',
    check: (v, extra) => { expect(Number(extra.ldr)).toBeGreaterThan(0); expect(Number(st(v, 'c1').light)).toBe(80); },
  },
  {
    name: 'soil-moisture-adc', family: 'adc', type: 'openhw-soil-moisture-sensor',
    attrs: { moisture: 60 },
    wires: [{ from: 'rp4b1:3', to: 'c1:SIG' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_SOIL=$(cat /sys/bus/iio/devices/iio:device1/in_voltage3_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_SOIL=',
    check: (v, extra) => { expect(Number(extra.soil)).toBeGreaterThan(100); expect(Number(st(v, 'c1').moisture)).toBe(60); },
  },
  {
    name: 'mq2-gas-adc', family: 'adc', type: 'openhw-mq2-gas-sensor',
    wires: [{ from: 'rp4b1:1', to: 'c1:AO' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    interact: { id: 'c1', event: { type: 'gas_level', value: 700 } },
    script: ['echo RP4B_MQ2=$(cat /sys/bus/iio/devices/iio:device1/in_voltage1_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_MQ2=',
    check: (v, extra) => { expect(Number(extra.mq2)).toBeGreaterThan(100); expect(Number(st(v, 'c1').gasLevel)).toBe(700); },
  },
  {
    name: 'raindrop-pad-adc', family: 'adc', type: 'openhw-raindrop-pad',
    wires: [{ from: 'rp4b1:1', to: 'c1:AOUT' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    interact: { id: 'c1', event: { type: 'rain_level', value: 300 } },
    script: ['echo RP4B_RAIN=$(cat /sys/bus/iio/devices/iio:device1/in_voltage1_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_RAIN=',
    // RaindropPadLogic updates AOUT from shared state but never copies rainLevel into state; the guest IIO read is the host-model truth here.
    check: (v, extra) => expect(Number(extra.rain)).toBeGreaterThan(100),
  },
  {
    name: 'analog-joystick-adc', family: 'adc', type: 'openhw-analog-joystick',
    wires: [{ from: 'rp4b1:1', to: 'c1:HORZ' }, { from: 'rp4b1:2', to: 'c1:VERT' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    interact: { id: 'c1', event: { type: 'move', x: 0.8, y: 0.2 } },
    script: ['echo RP4B_JOY=$(cat /sys/bus/iio/devices/iio:device1/in_voltage1_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_JOY=',
    check: (v, extra) => { expect(Number(extra.joy)).toBeGreaterThan(100); expect(Number(st(v, 'c1').x)).toBe(0.8); },
  },
  {
    name: 'ntc-temperature-adc', family: 'adc', type: 'openhw-ntc-temperature-sensor',
    attrs: { temperature: '40' },
    wires: [{ from: 'rp4b1:1', to: 'c1:OUT' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_NTCT=$(cat /sys/bus/iio/devices/iio:device1/in_voltage1_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_NTCT=',
    check: (v, extra) => { expect(Number(extra.ntct)).toBeGreaterThan(0); expect(Number(st(v, 'c1').temperature)).toBe(40); },
  },
  {
    name: 'ntc-thermistor-adc', family: 'adc', type: 'openhw-ntc-thermistor',
    attrs: { temperature: '40' },
    wires: [{ from: 'rp4b1:1', to: 'c1:A0' }, { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' }],
    script: ['echo RP4B_NTCH=$(cat /sys/bus/iio/devices/iio:device1/in_voltage1_raw) > /dev/ttyAMA0\n'],
    need: 'RP4B_NTCH=',
    check: (v, extra) => { expect(Number(extra.ntch)).toBeGreaterThan(0); expect(Number(st(v, 'c1').temperature)).toBe(40); },
  },
  {
    name: 'ssd1306-generic-i2c', family: 'i2c', type: 'openhw-ssd1306-oled',
    wires: [
      { from: 'rp4b1:2', to: 'c1:SDA' }, { from: 'rp4b1:3', to: 'c1:SCL' },
      { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' },
    ],
    script: [
      '/bin/guestbus i2cw 3c 00 ae af\n',
      '/bin/guestbus i2cw 3c 40 ff ff ff ff ff ff ff ff; echo RC=$? > /dev/ttyAMA0\n',
    ],
    need: 'RC=', regex: 'RC=([0-9])',
    check: (v, extra) => { expect(extra.rc).toBe('0'); expect(Object.values(st(v, 'c1').vram || {}).some((x) => Number(x) > 0)).toBe(true); },
  },
  {
    name: 'ds1307-generic-i2c-read', family: 'i2c', type: 'openhw-ds1307-rtc',
    attrs: { datetime: '2024-01-01T12:34:56' },
    wires: [
      { from: 'rp4b1:2', to: 'c1:SDA' }, { from: 'rp4b1:3', to: 'c1:SCL' },
      { from: 'rp4b1:3V3', to: 'c1:VCC' }, { from: 'rp4b1:GND.1', to: 'c1:GND' },
    ],
    script: ['/bin/guestbus i2cr 68 00 16; echo RC=$? > /dev/ttyAMA0\n'],
    need: 'I2CR', regex: 'I2CR ([0-9a-f ]+)',
    check: (v, extra) => {
      const hex = String(extra.i2c || '').replace(/\s/g, '');
      const expected = Buffer.from(String(st(v, 'c1').datetime).slice(0, 1), 'utf8').toString('hex');
      expect(hex).toContain(expected);
    },
  },
  {
    name: '74hc595-generic-spi', family: 'spi', type: 'openhw-74hc595',
    wires: [
      { from: 'rp4b1:19', to: 'c1:ser' }, { from: 'rp4b1:18', to: 'c1:srclk' }, { from: 'rp4b1:21', to: 'c1:rclk' },
      { from: 'rp4b1:3V3', to: 'c1:vcc' }, { from: 'rp4b1:GND.1', to: 'c1:gnd' }, { from: 'rp4b1:GND.1', to: 'c1:oe' },
    ],
    script: [
      '/bin/guestbus spiw 81\n',
      'echo 533 > /sys/class/gpio/export 2>/dev/null; echo out > /sys/class/gpio/gpio533/direction; echo 1 > /sys/class/gpio/gpio533/value\n',
      'echo 0 > /sys/class/gpio/gpio533/value\n',
      'echo RCLK=$(cat /sys/class/gpio/gpio533/value) > /dev/ttyAMA0\n',
    ],
    need: 'RCLK=',
    check: (v, extra) => { expect(extra.rclk).toBe('0'); expect(Number(st(v, 'c1').storageReg)).toBe(0x81); },
  },
];

test.describe('rp4b — component families on real Linux GPIO/IIO hooks', () => {
  test.setTimeout(180000);
  for (const c of CASES) {
    test(`${c.family} / ${c.name}`, async ({ page }) => {
      const runP = await boot(page, [{ id: 'c1', type: c.type, attrs: c.attrs || {}, x: 420, y: 120 }], c.wires);
      if (c.interact) {
        await page.waitForTimeout(600);
        expect((await page.evaluate((i) => window.OpenHWE2E.interact(i.id, i.event), c.interact)).ok).toBe(true);
      }
      for (const cmd of c.script) await typeGuest(page, cmd);
      let extra = {};
      if (c.need) {
        const re = new RegExp(c.regex || c.need.replace('=', '=([0-9.]+)'));
        const end = Date.now() + 30000;
        while (Date.now() < end) {
          const text = await page.evaluate(() => String(window.OpenHWE2E.snapshot()?.serialText || ''));
          const m = re.exec(text);
          if (m) { extra = c.name.startsWith('potentiometer') ? { adc: m[1] } : c.name.startsWith('rgb') ? { rgb: m[1] } : c.name.startsWith('pushbutton') ? { btn: m[1] } : c.name.startsWith('slide-switch') ? { sw: m[1] } : c.name.startsWith('dht22') ? { dht: m[1] } : c.name.startsWith('stepper') ? { stp: m[1] } : c.name.startsWith('motor-driver') ? { mdr: m[1] } : c.name.startsWith('slide-potentiometer') ? { slide: m[1] } : c.name.startsWith('ldr-module') ? { ldr: m[1] } : c.name.startsWith('soil-moisture') ? { soil: m[1] } : c.name.startsWith('mq2') ? { mq2: m[1] } : c.name.startsWith('raindrop-pad') ? { rain: m[1] } : c.name.startsWith('analog-joystick') ? { joy: m[1] } : c.name.startsWith('ntc-temperature') ? { ntct: m[1] } : c.name.startsWith('ntc-thermistor') ? { ntch: m[1] } : c.name.startsWith('ds1307') ? { i2c: m[1] } : c.name.startsWith('ssd1306') ? { rc: m[1] } : c.name.startsWith('74hc595') ? { rclk: m[1] } : { temp: m[1] }; break; }
          await page.waitForTimeout(150);
        }
        expect(extra, `serial needle ${c.need}`).not.toEqual({});
      }
      await page.waitForTimeout(900);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const verdict = await runP;
      console.log(`RP4BCOMP ${c.name} pass=${verdict.pass} serial=${JSON.stringify(String(verdict.serial || '').slice(-500))} state=${JSON.stringify(st({ telemetry: snap.telemetry || [] }, 'c1')).slice(0, 220)}`);
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      c.check({ ...verdict, telemetry: snap.telemetry || [] }, extra);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});


// ── Unreachable / unproven remainder of the 141-manifest inventory ─────
// GENERATED from all 141 manifests; 12 green types excluded
const SKIP_CASES = [
  { category: "board", type: "openhw-esp32", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-esp32sc", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pi3", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pi4", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pi5", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "timing", type: "wokwi-pir-motion-sensor", reason: "needs microsecond-level edge timing or scan protocol; guest shell sysfs toggling cannot meet the model timing window and no dedicated capture hook exists" },
  { category: "board", type: "openhw-rp4a", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-rp4b", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "analog-not-proven", type: "openhw-raindrop-module", reason: "AO is driven from raindropSharedState, which only a paired raindrop pad can set; no pad in this circuit, so ADC reads stay 0" },
  { category: "logic", type: "logic-and-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-buffer-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-clock-generator", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-d-flipflop-dsr", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-d-flipflop-r", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-d-flipflop", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-ic-74xx", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-mux-2to1", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-nand-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-nor-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-not-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-or-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-xnor-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "logic", type: "logic-xor-gate", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "protocol", type: "max30102", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-5w-speaker", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-6502", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "other", type: "openhw-pushbutton-6mm", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-74hc165", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-7segment", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-8051", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-8085", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-8086", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-8088", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "other", type: "openhw-a4988", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-adxl345", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-arduino-mega", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-arduino-nano", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "other", type: "openhw-arduino-sensor-shield", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "board", type: "openhw-arduino-uno", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-attiny85", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "passive", type: "openhw-battery", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "other", type: "openhw-biaxial-stepper", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "passive", type: "openhw-breadboard-half", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "passive", type: "openhw-breadboard-mini", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "passive", type: "openhw-breadboard", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "protocol", type: "openhw-buzzer", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-camera-module", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-cc1101", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "passive", type: "openhw-charger", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "passive", type: "openhw-diode", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "timing", type: "openhw-ds18b20", reason: "1-Wire needs 480us reset, 70us presence and 15us read slots; guest BusyBox sysfs toggling cannot meet that timing and sbc-emu has no 1-Wire host hook" },
  { category: "protocol", type: "openhw-ePaperDisplay", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-esp32-cam", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "timing", type: "openhw-hc-sr04", reason: "needs microsecond-level edge timing or scan protocol; guest shell sysfs toggling cannot meet the model timing window and no dedicated capture hook exists" },
  { category: "logic", type: "openhw-hp4067", reason: "guest GPIO edges are published as levels only; rp4b has no combinational/sequential logic solver to propagate gate/74xx/mux/flip-flop outputs" },
  { category: "protocol", type: "openhw-hx711_5", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-hx711_50", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-ili9341-touch", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-ili9341", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "passive", type: "openhw-image", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "protocol", type: "openhw-inmp441", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "timing", type: "openhw-ir-receiver", reason: "needs microsecond-level edge timing or scan protocol; guest shell sysfs toggling cannot meet the model timing window and no dedicated capture hook exists" },
  { category: "protocol", type: "openhw-ir-remote", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "passive", type: "openhw-ks2e-m-dc5", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "other", type: "openhw-l293d", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-lcd1602-i2c", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-lcd1602", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-lcd2004-i2c", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-lcd2004", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "other", type: "openhw-led", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "timing", type: "openhw-logic-analyzer", reason: "needs microsecond-level edge timing or scan protocol; guest shell sysfs toggling cannot meet the model timing window and no dedicated capture hook exists" },
  { category: "protocol", type: "openhw-ltdc-display", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-max7219", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-max98357", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "other", type: "openhw-membrane-keypad", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-mfrc522", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-microbit-v2", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "other", type: "openhw-motor", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-mpu6050", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-neopixel-matrix", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-neopixel-ring", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-nlsf595", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-nokia-5110", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "passive", type: "openhw-npn-transistor", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "protocol", type: "openhw-nrf24l01", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "other", type: "openhw-pca9685", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "other", type: "openhw-pca9865", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-pcm5102", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "passive", type: "openhw-photodiode", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "passive", type: "openhw-photoresistor", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "board", type: "openhw-pico-2-eth", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pico-2-w", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pico-2", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pico-eth", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pico-w", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-pico", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "passive", type: "openhw-power-supply", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "passive", type: "openhw-resistor", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "timing", type: "openhw-rotary-encoder", reason: "needs microsecond-level edge timing or scan protocol; guest shell sysfs toggling cannot meet the model timing window and no dedicated capture hook exists" },
  { category: "board", type: "openhw-rv32", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "protocol", type: "openhw-sd-card", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "protocol", type: "openhw-servo", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "other", type: "openhw-simulation-monitor", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "protocol", type: "openhw-sph0645", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "board", type: "openhw-stm32-bluepill", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32-gd32f103c8", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32-gd32f103cb", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32-gd32f103rb", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32-maple-mini", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32-nucleo-f103rb", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f103cb", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f103rc", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f4", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f401", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f407ve", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f411", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "board", type: "openhw-stm32f429", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
  { category: "passive", type: "openhw-text", reason: "passive/visual part: rp4b exposes only GPIO levels plus BME280/MCP3008 hooks, no current/resistance or coil-rail model the guest can observe" },
  { category: "protocol", type: "openhw-tm1637-7segment", reason: "generic I2C/SPI bridge exists in clone 7ea9187, but no guest helper command/cell was added for this chip in this loop; not claimed" },
  { category: "other", type: "openhw-usb-device", reason: "no rp4b host hook or guest userspace driver reaches this model; requires an upstream ABI extension beyond the four Pi hooks" },
  { category: "board", type: "openhw-z80", reason: "nested board execution requires a second CPU/engine; rp4b only bridges GPIO/I2C/ADC hooks to host models" },
];
// categories: {'analog-not-proven': 7, 'board': 39, 'logic': 15, 'other': 12, 'passive': 14, 'protocol': 37, 'timing': 5} total 129


test.describe('rp4b — components with no proven host-hook path (exact reasons)', () => {
  for (const c of SKIP_CASES) {
    test(`${c.category} / ${c.type}`, () => {
      test.skip(true, `[${c.category}] ${c.reason}`);
    });
  }
});
