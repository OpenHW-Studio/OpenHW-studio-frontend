import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

// ESP-MOSAICO PARTS (FE lane): the seven esp-emulator example parts that
// esp32sim-parity-sd.spec.js audited ABSENT (grep co5300/cst9220/bq27220/
// es8311/bmi270/sc101iot/mosaico_interact = 0 hits), now implemented as
// FE components in openhw-studio-emulator/src/components/openhw-{...} +
// FE registries (component-registry LOGIC_REGISTRY/COMPONENT_PINS) and
// the board-example fixture (src/worker/fixtures/mosaico-board-example.ts
// mirroring upstream examples/boards/mosaico/board.json).
//
// Fidelity per part (upstream Rust parts -> TS models, see each logic.ts):
//  co5300      QSPI opcode-word frames, CASET/RASET/RAMWR+R amWRC/COLMOD/
//              sleep/display/TE/brightness, RGB565+888 framebuffer.
//  cst9220     I2C 0x5A 16-bit regs (D000 report, D1F8/D1FC/D204), INT
//              pulses, tap/move/up injection.
//  bq27220     I2C 0x55 SBS commands + Control() subcommands/unseal/
//              CFGUPDATE data memory; SOC integrates current (FE drain).
//  es8311      I2C 0x19 regfile + fixed identity, DAC gain/mute/PA tap
//              (onI2SFrame), mic feed/tone (onMicrophoneRequest).
//  bmi270      I2C 0x69 chip-id/config-upload handshake, scaled data,
//              tilt/flat/shake injection.
//  sc101iot    SCCB 0x68 paged regs, page-31 ID DA4A, window/YUV order,
//              synthetic colour-bar frames (generateFrame).
//  mosaico_interact 24C02 identity EEPROM 0x50 (type 16h + 3 CRCs,
//              set:type=7 camera), KEY_L/R, PIR, LDR.
//
// Guest surfaces (honest boundaries, recorded not faked):
//  * Arduino-compilable guests run on openhw-esp32s3 (I2C SDA8/SCL9,
//    the proto-sensors spot-check board) and classic esp32sc (CO5300
//    VSPI byte-serial frames). openhw-esp32mosaico itself is
//    FIXEDBIN-only (no-arduino-compile, boards-registry) — its cell
//    here is construct+boot on the hello FIXEDBIN with the full
//    7-part fixture wired, exactly like esp32sim-mosaico.spec.js.
//  * CO5300 guest QSPI quad-line delivery needs an engine export
//    (FE SPI bridge is single-MOSI); the guest cell drives the same
//    upstream frames byte-serially. esp_lcd QSPI on the mosaico
//    preset is engine-side (s31-mosaico-demo), not this component.
//  * SC101IOT frame delivery to a guest on the mosaico preset is the
//    engine DVP synthetic source (camcap2 cells); this cell proves
//    the SCCB programming surface + telemetry mode. generateFrame()
//    is unit-proven in the emulator test file.
//  * s31-mosaico-demo (factory) firmware is private/unavailable.
//
// Env: MOSAICO_PARTS_ONLY=probe,construct,bmi270,bq27220,es8311,
// cst9220,sc101iot,co5300,interact

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const ONLY = (process.env.MOSAICO_PARTS_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (g) => !ONLY.length || ONLY.includes(g);

const S3 = { type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3', sda: '8', scl: '9' };
const CLASSIC = { type: 'openhw-esp32sc', fqbn: 'esp32:esp32:esp32' };

const TYPES = ['openhw-co5300', 'openhw-cst9220', 'openhw-bq27220', 'openhw-es8311',
  'openhw-bmi270', 'openhw-sc101iot', 'openhw-mosaico-interact'];

function decAfter(serial, label) {
  const m = new RegExp(`${label}(-?\\d+)`).exec(String(serial || ''));
  return m ? Number(m[1]) : NaN;
}
function hexAfter(serial, label) {
  const m = new RegExp(`${label}:([0-9A-Fa-f]+)`).exec(String(serial || ''));
  return m ? parseInt(m[1], 16) : NaN;
}
function lastDecAfter(serial, label) {
  const ms = [...String(serial || '').matchAll(new RegExp(`${label}(-?\\d+)`, 'g'))];
  return ms.length ? Number(ms[ms.length - 1][1]) : NaN;
}
function lastHexAfter(serial, label) {
  const ms = [...String(serial || '').matchAll(new RegExp(`${label}:([0-9A-Fa-f]+)`, 'g'))];
  return ms.length ? parseInt(ms[ms.length - 1][1], 16) : NaN;
}
function tailAfter(serial, marker) {
  const s = String(serial || '');
  const i = s.indexOf(marker);
  return i >= 0 ? s.slice(i) : s;
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('MOSPART_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim_boot/i.test(t)) console.log('MOSPART_WORKER:', t.slice(0, 300));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domloaded', timeout: 60000 }).catch(async () => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function serialText(page) {
  try {
    return String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  } catch { return ''; }
}

async function waitForSerial(page, needle, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const txt = await serialText(page);
    if (txt.includes(needle)) return txt;
    await page.waitForTimeout(800);
  }
  throw new Error(`timeout waiting serial "${needle}"; tail=${(await serialText(page)).slice(-800)}`);
}

async function waitForSerialAfter(page, marker, needle, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const txt = tailAfter(await serialText(page), marker);
    if (txt.includes(needle)) return txt;
    await page.waitForTimeout(800);
  }
  throw new Error(`timeout waiting serial "${needle}" after "${marker}"`);
}

const i2cWires = (sen, chip) => (b) => [
  { from: `${b}:${chip.sda}`, to: `${sen}:SDA` },
  { from: `${b}:${chip.scl}`, to: `${sen}:SCL` },
  { from: `${b}:3V3`, to: `${sen}:VCC` },
  { from: `${b}:GND.1`, to: `${sen}:GND` },
];

async function startRun(page, { done, telemetry = ['sen1'], forMs = 240000 }) {
  const p = page.evaluate((a) => window.OpenHWE2E.run({
    forMs: a.forMs, serialNeedle: a.done, telemetryMode: 'detail', selectTelemetry: a.telemetry,
  }), { done, telemetry, forMs });
  p.catch(() => {});
  return p;
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1200);
}

function stateOf(snapshot, id) {
  const t = (snapshot?.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
}
function customOf(snapshot, id) {
  const t = (snapshot?.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
}

// Primed Wire helpers (proto-sensors precedent: staged queues lag one txn).
const PRIMED = (addr, sda, scl) => [
  '#include <Wire.h>',
  `uint8_t rd8(uint8_t r){uint8_t v=0;for(int k=0;k<5;k++){Wire.beginTransmission(${addr});Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(${addr},(uint8_t)1);v=Wire.read();delay(40);}return v;}`,
  `void wr8(uint8_t r,uint8_t v){Wire.beginTransmission(${addr});Wire.write(r);Wire.write(v);Wire.endTransmission();delay(50);}`,
  `uint16_t rd16le(uint8_t r){uint16_t v=0;for(int k=0;k<4;k++){Wire.beginTransmission(${addr});Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(${addr},(uint8_t)2);v=Wire.read()|(Wire.read()<<8);delay(40);}return v;}`,
  `void setup(){ Serial.begin(115200); Wire.begin(${sda},${scl}); delay(200);`,
];

test.describe('ESP-Mosaico parts (co5300/cst9220/bq27220/es8311/bmi270/sc101iot/mosaico_interact)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: 7 types registered + pins + board fixture + served sha == PINNED', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'MOSAICO_PARTS_ONLY filter');
    const r = await page.evaluate(async (types) => {
      const reg = await import('/src/worker/registries/component-registry.ts');
      const fx = await import('/src/worker/fixtures/mosaico-board-example.ts');
      const logic = {};
      const pins = {};
      for (const t of types) {
        logic[t] = typeof reg.LOGIC_REGISTRY[t];
        pins[t] = (reg.COMPONENT_PINS[t] || []).map((p) => p.id);
      }
      return {
        logic, pins,
        fixtureParts: fx.MOSAICO_BOARD_EXAMPLE.parts.map((p) => p.type),
        upstreamDisplay: fx.MOSAICO_BOARD_EXAMPLE.upstream.parts.display,
        upstreamImuAddr: fx.MOSAICO_BOARD_EXAMPLE.upstream.parts.imu.addr,
        upstreamCodecAddr: fx.MOSAICO_BOARD_EXAMPLE.upstream.parts.codec.addr,
        cameraNote: fx.MOSAICO_BOARD_EXAMPLE.upstream.parts.camera.note,
        boardType: fx.MOSAICO_BOARD_EXAMPLE.boardType,
        componentTypes: fx.MOSAICO_BOARD_EXAMPLE.components.map((c) => c.type),
      };
    }, TYPES);
    console.log('MOSPART_PROBE', JSON.stringify(r).slice(0, 1600));
    for (const t of TYPES) expect(r.logic[t], `${t} in LOGIC_REGISTRY`).toBe('function');
    expect(r.pins['openhw-co5300']).toEqual(expect.arrayContaining(['CS', 'SCK', 'D0', 'D1', 'D2', 'D3', 'TE']));
    expect(r.pins['openhw-sc101iot']).toEqual(expect.arrayContaining(['SIOC', 'SIOD', 'PCLK', 'VSYNC', 'D0', 'D7']));
    expect(r.pins['openhw-bmi270']).toEqual(expect.arrayContaining(['SCL', 'SDA', 'SDO']));
    expect([...r.fixtureParts].sort()).toEqual([...TYPES].sort());
    expect(r.upstreamDisplay.pins).toEqual({ CS: 50, SCK: 42, D0: 36, D1: 51, D2: 35, D3: 9, TE: 43 });
    expect(r.upstreamImuAddr).toBe(105);
    expect(r.upstreamCodecAddr).toBe(25);
    expect(r.cameraNote).toContain('set:type=7');
    expect(r.boardType).toBe('openhw-esp32mosaico');
    for (const t of r.componentTypes) {
      if (t === 'openhw-esp32mosaico') continue;
      expect(TYPES).toContain(t);
    }
    // Served engine wasm sha == PINNED (mosaico spec pattern).
    const probe = await page.evaluate(async (expectedSha) => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      return { digest, shaOk: digest === expectedSha };
    }, PINNED_WASM_SHA256);
    console.log('MOSPART_SHA', JSON.stringify({ pinned: PINNED_WASM_SHA256.slice(0, 8), shaOk: probe.shaOk }));
    expect(PINNED_WASM_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(probe.shaOk).toBe(true);
  });

  test('construct: openhw-esp32mosaico + 7-part fixture boots hello FIXEDBIN', async ({ page }) => {
    test.skip(!onlyOk('construct'), 'MOSAICO_PARTS_ONLY filter');
    const circuit = await page.evaluate(async () => {
      const fx = await import('/src/worker/fixtures/mosaico-board-example.ts');
      const ex = fx.MOSAICO_BOARD_EXAMPLE;
      return {
        components: ex.components.map((c) => ({ ...c, attrs: { ...(c.attrs || {}), ...(c.id === 'board1' ? { firmware: '/firmware/esp32s31-hello-flash.bin' } : {}) } })),
        wires: ex.wires,
        code: '// fixed S31 hello firmware (FIXEDBIN) + mosaico parts fixture',
      };
    });
    // HMR retry (esp32sim-mosaico.spec.js runFixture pattern): a dev-server
    // reload can destroy the execution context at the run() evaluate.
    let verdict = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2 && !verdict; attempt++) {
      try {
        const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
        console.log('MOSPART_CONSTRUCT_SETUP', JSON.stringify(setup));
        expect(setup.ok).toBe(true);
        verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 120000, serialNeedle: 'Hello world!', telemetryMode: 'detail',
          selectTelemetry: ['display1', 'touch1', 'gauge1', 'codec1', 'imu1', 'interact1', 'camera1'],
        }));
      } catch (e) {
        lastErr = e;
        if (!/Execution context was destroyed|navigation|Target closed/i.test(String(e?.message || e)) || attempt >= 1) throw e;
        console.log('MOSPART_CONSTRUCT_RETRY after HMR', attempt, String(e?.message || e).slice(0, 160));
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
        await page.waitForTimeout(3000);
      }
    }
    if (!verdict) throw lastErr;
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    const constructSerial = snapSerial + String(verdict.serial || '');
    console.log('MOSPART_CONSTRUCT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialTail: constructSerial.slice(-300),
    }).slice(0, 1200));
    expect(verdict.ok).toBe(true);
    expect(constructSerial).toContain('Hello world!');
    await stopPage(page);
  });

  test('bmi270: chip id + config handshake + flat data, tilt inject moves gravity', async ({ page }) => {
    test.skip(!onlyOk('bmi270'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      ...PRIMED('0x69', S3.sda, S3.scl),
      ' Serial.print("BMI_ID:"); Serial.println(rd8(0x00),HEX);',
      ' wr8(0x7E,0xB6); wr8(0x59,0x00);',
      ' Serial.print("BMI_INIT0:"); Serial.println(rd8(0x21));',
      ' wr8(0x59,0x01);',
      ' Serial.print("BMI_INIT1:"); Serial.println(rd8(0x21));',
      ' Serial.print("BMI_ST:"); Serial.println(rd8(0x03),HEX);',
      ' Serial.println("BMI_PHASE1"); }',
      'void loop(){uint8_t b[6]={0,0,0,0,0,0};for(int k=0;k<4;k++){Wire.beginTransmission(0x69);Wire.write(0x0C);Wire.endTransmission(false);Wire.requestFrom(0x69,(uint8_t)6);for(int i=0;i<6;i++)b[i]=Wire.read();delay(40);}',
      ' int16_t ax=(int16_t)((b[1]<<8)|b[0]); int16_t az=(int16_t)((b[5]<<8)|b[4]);',
      ' Serial.print("BMI_AX:");Serial.println(ax); Serial.print("BMI_AZ:");Serial.println(az); delay(250);}',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-bmi270', attrs: { address: '0x69' }, x: 430, y: 150 },
      ],
      wires: [...i2cWires('sen1', S3)('board1'), { from: 'board1:3V3', to: 'sen1:SDO' }],
      code,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'BMI_AX:' });
    const s1 = await waitForSerial(page, 'BMI_PHASE1');
    expect(hexAfter(s1, 'BMI_ID')).toBe(0x24);
    expect(decAfter(s1, 'BMI_INIT0:')).toBe(0);
    expect(decAfter(s1, 'BMI_INIT1:')).toBe(1);
    expect(hexAfter(s1, 'BMI_ST')).toBe(0xc0);
    const flat = await waitForSerialAfter(page, 'BMI_PHASE1', 'BMI_AX:');
    expect(decAfter(flat, 'BMI_AX:')).toBe(0);
    expect(decAfter(flat, 'BMI_AZ:')).toBe(4096); // 1 g at power-on ±8 g
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'tilt', x: 30, y: 0 }));
    const tilted = await waitForSerialAfter(page, 'BMI_PHASE1', 'BMI_AX:2048', 60000);
    console.log('MOSPART_BMI_TILT', JSON.stringify({ ax: lastDecAfter(tilted, 'BMI_AX:'), az: lastDecAfter(tilted, 'BMI_AZ:') }));
    expect(lastDecAfter(tilted, 'BMI_AX:')).toBe(2048);
    expect(Math.abs(lastDecAfter(tilted, 'BMI_AZ:') - 3547)).toBeLessThanOrEqual(1);
    const verdict = await runP;
    console.log('MOSPART_BMI_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });

  test('bq27220: SBS defaults + device number, battery-set inject drains SOC', async ({ page }) => {
    test.skip(!onlyOk('bq27220'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      ...PRIMED('0x55', S3.sda, S3.scl),
      ' Serial.print("BQ_SOC0:"); Serial.println(rd16le(0x2C));',
      ' Serial.print("BQ_V0:"); Serial.println(rd16le(0x08));',
      ' Serial.print("BQ_T0:"); Serial.println(rd16le(0x06));',
      ' Wire.beginTransmission(0x55);Wire.write(0x00);Wire.write(0x01);Wire.write(0x00);Wire.endTransmission();delay(80);',
      ' Serial.print("BQ_DEV:"); Serial.println(rd16le(0x40),HEX);',
      ' Serial.print("BQ_OP0:"); Serial.println(rd16le(0x3A),HEX);',
      ' Serial.println("BQ_PHASE1"); }',
      'void loop(){ Serial.print("BQ_SOC:"); Serial.println(rd16le(0x2C)); Serial.print("BQ_CUR:"); Serial.println((int16_t)rd16le(0x0C)); Serial.print("BQ_ST:"); Serial.println(rd16le(0x0A),HEX); delay(400); }',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-bq27220', attrs: {}, x: 430, y: 150 },
      ],
      wires: i2cWires('sen1', S3)('board1'),
      code,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'BQ_PHASE1' });
    const s1 = await waitForSerial(page, 'BQ_PHASE1');
    expect(decAfter(s1, 'BQ_SOC0:')).toBe(80);
    expect(decAfter(s1, 'BQ_V0:')).toBe(3900);
    expect(decAfter(s1, 'BQ_T0:')).toBe(2982);
    expect(hexAfter(s1, 'BQ_DEV')).toBe(0x0220);
    expect(hexAfter(s1, 'BQ_OP0') >> 1 & 3).toBe(3); // sealed at start
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'battery-set', charge: 15, current: -250 }));
    const s2 = await waitForSerialAfter(page, 'BQ_PHASE1', 'BQ_SOC:15', 90000);
    console.log('MOSPART_BQ_SET', JSON.stringify({ soc: lastDecAfter(s2, 'BQ_SOC:'), cur: lastDecAfter(s2, 'BQ_CUR:') }));
    expect(lastDecAfter(s2, 'BQ_CUR:')).toBe(-250);
    expect(lastHexAfter(s2, 'BQ_ST')).toBe(1); // discharging, not full
    const verdict = await runP;
    console.log('MOSPART_BQ_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });

  test('cst9220: ids/resolution/no-touch, tap inject reports 300,45', async ({ page }) => {
    test.skip(!onlyOk('cst9220'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      '#include <Wire.h>',
      'void rdReg(uint16_t r,uint8_t*buf,uint8_t n){for(int k=0;k<4;k++){Wire.beginTransmission(0x5A);Wire.write((uint8_t)(r>>8));Wire.write((uint8_t)(r&0xFF));Wire.endTransmission(false);Wire.requestFrom(0x5A,n);for(int i=0;i<n;i++)buf[i]=Wire.read();delay(45);}}',
      'void ack(){Wire.beginTransmission(0x5A);Wire.write(0xD0);Wire.write(0x00);Wire.write(0xAB);Wire.endTransmission();delay(40);}',
      'void setup(){Serial.begin(115200);Wire.begin(8,9);delay(200);uint8_t b[8]={0};',
      ' rdReg(0xD204,b,4); Serial.print("CST_PID:"); Serial.println(((uint16_t)b[1]<<8)|b[0],HEX); Serial.print("CST_CID:"); Serial.println(((uint16_t)b[3]<<8)|b[2],HEX);',
      ' rdReg(0xD1F8,b,4); Serial.print("CST_RESX:"); Serial.println(((uint16_t)b[1]<<8)|b[0]);',
      ' rdReg(0xD000,b,7); Serial.print("CST_R0:"); Serial.print(b[0]); Serial.print(":"); Serial.print(b[5]); Serial.println("");',
      ' Serial.println("CST_PHASE1"); }',
      // Loop: single-attempt reads on a fast cadence (a tap holds 120 ms);
      // ack only a release report (b0==0 && b5==1).
      'void loop(){uint8_t b[7]={0,0,0,0,0,0,0};Wire.beginTransmission(0x5A);Wire.write(0xD0);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x5A,(uint8_t)7);for(int i=0;i<7;i++)b[i]=Wire.read();',
      'int x=((int)b[1]<<4)|(b[3]>>4);int y=((int)b[2]<<4)|(b[3]&0x0F);',
      ' Serial.print("CST_R:");Serial.print(b[0]);Serial.print(":");Serial.print(x);Serial.print(":");Serial.println(y);',
      ' if(b[0]==0&&b[5]==1)ack(); delay(35); }',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-cst9220', attrs: {}, x: 430, y: 150 },
      ],
      wires: [...i2cWires('sen1', S3)('board1'), { from: 'board1:4', to: 'sen1:INT' }],
      code,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'CST_PHASE1' });
    const s1 = await waitForSerial(page, 'CST_PHASE1');
    expect(hexAfter(s1, 'CST_PID')).toBe(0x6854);
    expect(hexAfter(s1, 'CST_CID')).toBe(0x9220);
    expect(decAfter(s1, 'CST_RESX:')).toBe(480);
    expect(s1).toContain('CST_R0:0:0');
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'tap', x: 300, y: 45 }));
    const s2 = await waitForSerialAfter(page, 'CST_PHASE1', 'CST_R:6:300:45', 90000);
    console.log('MOSPART_CST_TAP', JSON.stringify({ found: s2.includes('CST_R:6:300:45') }));
    expect(s2).toContain('CST_R:6:300:45');
    const verdict = await runP;
    console.log('MOSPART_CST_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });

  test('sc101iot: SCCB page-31 chip id + VGA window programming + awake mode state', async ({ page }) => {
    test.skip(!onlyOk('sc101iot'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      ...PRIMED('0x68', S3.sda, S3.scl),
      ' wr8(0xF0,0x31);',
      ' Serial.print("SC_ID1:"); Serial.println(rd8(0xF7),HEX);',
      ' Serial.print("SC_ID2:"); Serial.println(rd8(0xF8),HEX);',
      ' Serial.print("SC_PAGE:"); Serial.println(rd8(0xF0),HEX);',
      ' wr8(0xF0,0x01); wr8(0x70,0x40); wr8(0x71,0xC0); wr8(0x72,0x31); wr8(0x73,0x78); wr8(0x74,0x58); wr8(0x75,0x20); wr8(0x79,0x02);',
      ' wr8(0x70,0x40); Serial.print("SC_W70:"); Serial.println(rd8(0x70),HEX);',
      ' wr8(0xF0,0x31); wr8(0x00,0x00); wr8(0x00,0x01);',
      ' Serial.println("SC_PHASE1"); }',
      'void loop(){ Serial.print("SC_ID:"); Serial.println(rd8(0xF7),HEX); delay(600); }',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-sc101iot', attrs: {}, x: 430, y: 150 },
      ],
      wires: [
        ...i2cWires('sen1', S3)('board1').map((w) => w.to === 'sen1:SDA' ? { ...w, to: 'sen1:SIOD' } : w.to === 'sen1:SCL' ? { ...w, to: 'sen1:SIOC' } : w),
        { from: 'board1:12', to: 'sen1:PCLK' }, { from: 'board1:13', to: 'sen1:VSYNC' },
      ],
      code,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'SC_PHASE1' });
    const s1 = await waitForSerial(page, 'SC_PHASE1');
    expect(hexAfter(s1, 'SC_ID1')).toBe(0xda);
    expect(hexAfter(s1, 'SC_ID2')).toBe(0x4a);
    expect(hexAfter(s1, 'SC_PAGE')).toBe(0x31);
    expect(hexAfter(s1, 'SC_W70')).toBe(0x40);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const st = stateOf(snap, 'sen1');
    console.log('MOSPART_SC_STATE', JSON.stringify(st));
    expect(st.format).toBe('UYVY');
    expect(Number(st.width)).toBe(640);
    expect(Number(st.height)).toBe(480);
    expect(st.awake).toBe(true);
    const verdict = await runP;
    console.log('MOSPART_SC_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });

  test('es8311: reg readback + identity, guest I2S RX tone after inject, TX tap frames', async ({ page }) => {
    test.skip(!onlyOk('es8311'), 'MOSAICO_PARTS_ONLY filter');
    const bck = 12, ws = 13, din = 14, dout = 15;
    const code = [
      '#include <Wire.h>',
      '#include "driver/i2s_std.h"',
      'uint8_t rd8(uint8_t r){uint8_t v=0;for(int k=0;k<5;k++){Wire.beginTransmission(0x19);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(0x19,(uint8_t)1);v=Wire.read();delay(40);}return v;}',
      'void wr8(uint8_t r,uint8_t v){Wire.beginTransmission(0x19);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(50);}',
      'static i2s_chan_handle_t rx=NULL; static i2s_chan_handle_t tx=NULL;',
      'int16_t rxBuf[128]; int16_t txBuf[128]; int toneSeen=0;',
      'void setup(){Serial.begin(115200);Wire.begin(8,9);delay(200);pinMode(45,OUTPUT);digitalWrite(45,HIGH);',
      ' wr8(0x32,0xBF); Serial.print("ES_VOL:"); Serial.println(rd8(0x32),HEX);',
      ' Serial.print("ES_ID1:"); Serial.println(rd8(0xFD),HEX);',
      ' Serial.print("ES_ID2:"); Serial.println(rd8(0xFE),HEX);',
      ' wr8(0xFD,0x00); Serial.print("ES_ID1R:"); Serial.println(rd8(0xFD),HEX);',
      ' i2s_chan_config_t ccfg=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0,I2S_ROLE_MASTER);ccfg.dma_desc_num=6;ccfg.dma_frame_num=64;ccfg.auto_clear=true;',
      ' esp_err_t e=i2s_new_channel(&ccfg,&tx,&rx);Serial.print("ES_I2SNEW:");Serial.println(e==ESP_OK?1:0);',
      ` i2s_std_config_t rcfg={.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(16000),.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO),.gpio_cfg={.mclk=I2S_GPIO_UNUSED,.bclk=(gpio_num_t)${bck},.ws=(gpio_num_t)${ws},.dout=I2S_GPIO_UNUSED,.din=(gpio_num_t)${din}}};`,
      ' rcfg.slot_cfg.slot_mask=I2S_STD_SLOT_BOTH;',
      ` i2s_std_config_t tcfg={.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(16000),.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO),.gpio_cfg={.mclk=I2S_GPIO_UNUSED,.bclk=(gpio_num_t)${bck},.ws=(gpio_num_t)${ws},.dout=(gpio_num_t)${dout},.din=I2S_GPIO_UNUSED}};`,
      ' tcfg.slot_cfg.slot_mask=I2S_STD_SLOT_BOTH;',
      ' e=i2s_channel_init_std_mode(rx,&rcfg);Serial.print("ES_RXINIT:");Serial.println(e==ESP_OK?1:0);',
      ' e=i2s_channel_init_std_mode(tx,&tcfg);Serial.print("ES_TXINIT:");Serial.println(e==ESP_OK?1:0);',
      ' e=i2s_channel_enable(rx);Serial.print("ES_RXEN:");Serial.println(e==ESP_OK?1:0);',
      ' e=i2s_channel_enable(tx);Serial.print("ES_TXEN:");Serial.println(e==ESP_OK?1:0);',
      ' Serial.println("ES_PHASE1"); }',
      'void loop(){',
      ' for(int i=0;i<128;i+=2){txBuf[i]=12000;txBuf[i+1]=12000;} size_t tw=0; i2s_channel_write(tx,txBuf,sizeof(txBuf),&tw,20);',
      ' size_t got=0; esp_err_t e=i2s_channel_read(rx,rxBuf,sizeof(rxBuf),&got,pdMS_TO_TICKS(300));',
      ' int mx=0; int n=(int)(got/2); for(int i=0;i<n;i++){int a=rxBuf[i]<0?-rxBuf[i]:rxBuf[i]; if(a>mx)mx=a;}',
      ' Serial.print("ES_MIC_MAX:"); Serial.println(mx);',
      ' if(!toneSeen&&mx>7000&&mx<9000){toneSeen=1;Serial.println("ES_TONE_SEEN");} delay(120); }',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-es8311', attrs: { address: '0x19' }, x: 430, y: 150 },
      ],
      wires: [
        ...i2cWires('sen1', S3)('board1'),
        { from: `board1:${bck}`, to: 'sen1:DSDIN' }, { from: `board1:${din}`, to: 'sen1:ASDOUT' },
        { from: 'board1:45', to: 'sen1:PA' },
      ],
      code,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'ES_PHASE1' });
    const s1 = await waitForSerial(page, 'ES_PHASE1');
    expect(hexAfter(s1, 'ES_VOL')).toBe(0xbf);
    expect(hexAfter(s1, 'ES_ID1')).toBe(0x83);
    expect(hexAfter(s1, 'ES_ID2')).toBe(0x11);
    expect(hexAfter(s1, 'ES_ID1R')).toBe(0x83);
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'tone', hz: 1000 }));
    await waitForSerialAfter(page, 'ES_PHASE1', 'ES_TONE_SEEN', 120000);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const custom = customOf(snap, 'sen1');
    console.log('MOSPART_ES_CUSTOM', JSON.stringify(custom));
    expect(Number(custom.toneHz)).toBe(1000);
    expect(Number(custom.playedFrames)).toBeGreaterThan(0);
    expect(Number(custom.tapHeld)).toBeGreaterThan(0);
    const verdict = await runP;
    console.log('MOSPART_ES_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });

  test('co5300: opcode-word frames over VSPI, window fill + brightness in telemetry', async ({ page }) => {
    test.skip(!onlyOk('co5300'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      '#include <SPI.h>',
      'void xf(uint8_t c,const uint8_t* a,int n){digitalWrite(5,LOW);SPI.transfer(0x02);SPI.transfer(0);SPI.transfer(c);SPI.transfer(0);for(int i=0;i<n;i++)SPI.transfer(a[i]);digitalWrite(5,HIGH);delay(15);}',
      'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);SPI.begin();SPI.beginTransaction(SPISettings(8000000,MSBFIRST,SPI_MODE0));delay(50);',
      ' xf(0x11,NULL,0); xf(0x29,NULL,0);',
      ' uint8_t cs[4]={0,10,0,59}; xf(0x2A,cs,4);', // cols 10..59
      ' uint8_t rs[4]={0,100,0,109}; xf(0x2B,rs,4);', // rows 100..109
      // esp_lcd-style chunked flush: 20px per CS frame (RAMWRC continues
      // the window), so the engine SPI drain never overflows its chunk.
      ' for(int ch=0;ch<25;ch++){digitalWrite(5,LOW);SPI.transfer(0x32);SPI.transfer(0);SPI.transfer(ch==0?0x2C:0x3C);SPI.transfer(0);for(int i=0;i<20;i++){SPI.transfer(0xF8);SPI.transfer(0x00);}digitalWrite(5,HIGH);delay(6);}',
      ' delay(20);',
      ' uint8_t br[1]={204}; xf(0x51,br,1); delay(600);',
      ' Serial.println("CO5300_SENT"); }',
      'void loop(){delay(1000);}',
    ].join('\n');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: CLASSIC.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-co5300', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:5', to: 'sen1:CS' }, { from: 'board1:18', to: 'sen1:SCK' },
        { from: 'board1:23', to: 'sen1:D0' }, { from: 'board1:19', to: 'sen1:D1' },
        { from: 'board1:21', to: 'sen1:D2' }, { from: 'board1:22', to: 'sen1:D3' },
        { from: 'board1:14', to: 'sen1:TE' }, { from: 'board1:15', to: 'sen1:RESET' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code,
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'CO5300_SENT', telemetryMode: 'detail', selectTelemetry: ['sen1'],
    }));
    console.log('MOSPART_CO5300', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(-400),
    }).slice(0, 1400));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // SPI drain to the model lags the guest print by a few ticks: poll
    // the telemetry snapshot until the full 50x10 window has landed.
    let custom = customOf(verdict, 'sen1');
    for (let i = 0; i < 40 && Number(custom.written) < 500; i++) {
      await page.waitForTimeout(1000);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      custom = customOf(snap, 'sen1');
    }
    console.log('MOSPART_CO5300_CUSTOM', JSON.stringify(custom));
    expect(Number(custom.written)).toBe(500);
    expect(Number(custom.brightness)).toBe(204);
    expect(custom.displayOn).toBe(true);
    await stopPage(page);
  });

  test('mosaico_interact: EEPROM identity guest read, key + PIR inject, LDR state', async ({ page }) => {
    test.skip(!onlyOk('interact'), 'MOSAICO_PARTS_ONLY filter');
    const code = [
      ...PRIMED('0x50', S3.sda, S3.scl).map((l) => l),
      ' uint8_t b[4]={0,0,0,0}; for(int k=0;k<5;k++){Wire.beginTransmission(0x50);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x50,(uint8_t)4);for(int i=0;i<4;i++)b[i]=Wire.read();delay(50);}',
      ' Serial.print("IK_MAGIC:"); Serial.print((char)b[0]); Serial.print((char)b[1]); Serial.print((char)b[2]); Serial.print(":"); Serial.println(b[3],HEX);',
      ' Serial.println("IK_PHASE1"); }',
      'void loop(){ Serial.print("IK_L:"); Serial.println(digitalRead(4)); Serial.print("IK_PIR:"); Serial.println(digitalRead(6)); delay(300); }',
    ].join('\n');
    // PRIMED opens setup() with Wire.begin; the loop body above uses pin reads.
    const fullCode = code.replace('Serial.println("IK_PHASE1"); }', 'Serial.println("IK_PHASE1"); pinMode(4,INPUT); pinMode(6,INPUT); }');
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: S3.type, attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-mosaico-interact', attrs: {}, x: 430, y: 150 },
      ],
      wires: [
        ...i2cWires('sen1', S3)('board1'),
        { from: 'board1:4', to: 'sen1:KEY_L' }, { from: 'board1:5', to: 'sen1:KEY_R' },
        { from: 'board1:6', to: 'sen1:PIR' },
      ],
      code: fullCode,
    });
    expect(setup.ok).toBe(true);
    const runP = startRun(page, { done: 'IK_PHASE1' });
    const s1 = await waitForSerial(page, 'IK_PHASE1');
    expect(s1).toContain('IK_MAGIC:ESP:16');
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'press', key: 'l' }));
    const s2 = await waitForSerialAfter(page, 'IK_PHASE1', 'IK_L:0', 60000);
    expect(s2).toContain('IK_L:0');
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'motion', on: true }));
    const s3 = await waitForSerialAfter(page, 'IK_L:0', 'IK_PIR:1', 60000);
    expect(s3).toContain('IK_PIR:1');
    await page.evaluate(() => window.OpenHWE2E.interact('sen1', { type: 'light', percent: 25 }));
    await page.waitForTimeout(1200);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const st = stateOf(snap, 'sen1');
    console.log('MOSPART_IK_STATE', JSON.stringify(st));
    expect(Number(st.light)).toBe(25);
    expect(st.keyL).toBe(true);
    const verdict = await runP;
    console.log('MOSPART_IK_VERDICT', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons }));
    await stopPage(page);
  });
});
