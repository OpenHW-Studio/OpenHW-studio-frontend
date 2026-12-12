import { test, expect } from '@playwright/test';

// Isolated single-component diagnoses for ambiguous sweep failures plus
// catalog components not covered by the batched sweep. Each cell uses the
// proven pattern from the existing specs where one exists.

let backendCompileRequests = 0;
let lastCircuit = null;

async function boot(page, circuit) {
  lastCircuit = circuit;
  backendCompileRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/compile')) backendCompileRequests += 1;
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(3500);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
}

async function run(page, name, runArgs) {
  let verdict;
  try {
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || !lastCircuit) throw err;
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3500);
    await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), lastCircuit);
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`ISO_RESULT ${name} pass=${verdict.pass} compile=${compile?.compileSource}/${compile?.compilerFallback?.code || ''} backendReq=${backendCompileRequests}`);
  console.log(`ISO_SERIAL ${name}: ${(verdict.serial || '').slice(0, 700).replace(/\n/g, ' | ')}`);
  console.log(`ISO_LIVE ${name}: ${JSON.stringify(verdict.liveOop || {}).slice(0, 700)}`);
  // keepRunning: caller polls snapshot() until telemetry settles, then stops.
  if (!runArgs?.keepRunning) {
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  }
  return { verdict, compile };
}

const num = (s, re) => Number(new RegExp(re).exec(s)?.[1] ?? NaN);
const telem = (v, id) => (v.telemetry || []).find((t) => t.id === id);
const custom = (t) => t?.details?.custom || t?.details?.metrics?.custom || {};

test.describe('Uno isolated diagnoses', () => {
  test.setTimeout(300000);

  test('I1a MFRC522 solo correct VersionReg framing', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'rfid1', type: 'openhw-mfrc522', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:11', to: 'rfid1:MOSI' }, { from: 'uno1:12', to: 'rfid1:MISO' }, { from: 'uno1:13', to: 'rfid1:SCK' },
        { from: 'uno1:10', to: 'rfid1:SDA' }, { from: 'uno1:9', to: 'rfid1:RST' },
        { from: 'uno1:3v3', to: 'rfid1:3V3' }, { from: 'uno1:gnd_1', to: 'rfid1:GND' },
      ],
      code: '#include <SPI.h>\nbyte reg(uint8_t r){digitalWrite(10,LOW);SPI.transfer(((r<<1)&0x7E)|0x80);byte v=SPI.transfer(0x00);digitalWrite(10,HIGH);return v;}\nvoid setup(){Serial.begin(9600);Serial.println("ISO1_READY");SPI.begin();pinMode(10,OUTPUT);digitalWrite(10,HIGH);pinMode(9,OUTPUT);digitalWrite(9,HIGH);Serial.print("VER:");Serial.println(reg(0x37),HEX);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'I1a', { forMs: 9000, selectTelemetry: ['rfid1'], serialNeedle: 'ISO1_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('VER:92');
  });

  test('I1b MCP3008 solo standard framing', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'adc1', type: 'openhw-mcp3008', attrs: { ch1: '2.5', ch0: '0.0', vref: '5' }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:11', to: 'adc1:DIN' }, { from: 'uno1:12', to: 'adc1:DOUT' }, { from: 'uno1:13', to: 'adc1:CLK' },
        { from: 'uno1:10', to: 'adc1:CS' }, { from: 'uno1:5V', to: 'adc1:VDD' }, { from: 'uno1:5V', to: 'adc1:VREF' }, { from: 'uno1:gnd_1', to: 'adc1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'int rdADC(int ch){digitalWrite(10,LOW);SPI.transfer(0x01);byte hi=SPI.transfer(0x80|(ch<<4));byte lo=SPI.transfer(0x00);digitalWrite(10,HIGH);return ((hi&0xFF)<<2)|(lo>>6);}',
        'void setup(){Serial.begin(9600);Serial.println("ISO1B_READY");SPI.begin();pinMode(10,OUTPUT);digitalWrite(10,HIGH);',
        'Serial.print("CH1:");Serial.println(rdADC(1));Serial.print("CH0:");Serial.println(rdADC(0));}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'I1b', { forMs: 9000, selectTelemetry: ['adc1'], serialNeedle: 'ISO1B_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(num(verdict.serial, 'CH1:(\\d+)')).toBeGreaterThan(490);
    expect(num(verdict.serial, 'CH1:(\\d+)')).toBeLessThan(535);
    expect(num(verdict.serial, 'CH0:(\\d+)')).toBeLessThan(60);
  });

  test('I1c MAX7219+ST7735 solo write-only SPI', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 400, y: 100 },
        { id: 'tft1', type: 'openhw-st7735', attrs: {}, x: 400, y: 220 },
      ],
      wires: [
        { from: 'uno1:11', to: 'mx1:DIN' }, { from: 'uno1:13', to: 'mx1:CLK' }, { from: 'uno1:8', to: 'mx1:CS' },
        { from: 'uno1:5V', to: 'mx1:VCC' }, { from: 'uno1:gnd_1', to: 'mx1:GND' },
        { from: 'uno1:11', to: 'tft1:MOSI' }, { from: 'uno1:13', to: 'tft1:SCK' }, { from: 'uno1:10', to: 'tft1:CS' },
        { from: 'uno1:9', to: 'tft1:DC' }, { from: 'uno1:5V', to: 'tft1:VCC' }, { from: 'uno1:gnd_1', to: 'tft1:GND' }, { from: 'uno1:5V', to: 'tft1:LED' },
      ],
      code: [
        '#include <SPI.h>',
        'void mxwr(uint8_t r,uint8_t d){digitalWrite(8,LOW);SPI.transfer(r);SPI.transfer(d);digitalWrite(8,HIGH);}',
        'void stcmd(uint8_t c){digitalWrite(10,LOW);digitalWrite(9,LOW);SPI.transfer(c);digitalWrite(10,HIGH);}',
        'void stdata(uint8_t d){digitalWrite(10,LOW);digitalWrite(9,HIGH);SPI.transfer(d);digitalWrite(10,HIGH);}',
        'void setup(){Serial.begin(9600);Serial.println("ISO1C_READY");SPI.begin();pinMode(8,OUTPUT);digitalWrite(8,HIGH);pinMode(10,OUTPUT);digitalWrite(10,HIGH);pinMode(9,OUTPUT);',
        'mxwr(0x0C,0x01);mxwr(0x0A,0x08);mxwr(0x0B,0x07);mxwr(0x01,0x7E);mxwr(0x02,0x30);Serial.println("MAX_DONE");',
        'stcmd(0x11);delay(10);',
        'digitalWrite(10,LOW);digitalWrite(9,LOW);SPI.transfer(0x2A);digitalWrite(9,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(19);digitalWrite(10,HIGH);',
        'digitalWrite(10,LOW);digitalWrite(9,LOW);SPI.transfer(0x2B);digitalWrite(9,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(9);digitalWrite(10,HIGH);',
        'digitalWrite(10,LOW);digitalWrite(9,LOW);SPI.transfer(0x2C);digitalWrite(9,HIGH);for(int i=0;i<100;i++){SPI.transfer(0xF8);SPI.transfer(0x00);}digitalWrite(10,HIGH);stcmd(0x29);Serial.println("ST7735_DONE");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'I1c', { forMs: 10000, selectTelemetry: ['mx1', 'tft1'], serialNeedle: 'ISO1C_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I1c mx custom:', JSON.stringify(custom(telem(verdict, 'mx1'))).slice(0, 300), 'st7735 custom:', JSON.stringify(custom(telem(verdict, 'tft1'))).slice(0, 300), 'st7735 live:', JSON.stringify((verdict.liveOop || {}).tft1).slice(0, 300));
    expect(Number(custom(telem(verdict, 'tft1')).written || (verdict.liveOop || {}).tft1?.written || 0)).toBeGreaterThanOrEqual(100);
  });

  test('I2a NRF24 loopback pair (cluster pattern)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'nrfA', type: 'openhw-nrf24l01', attrs: {}, x: 400, y: 80 },
        { id: 'nrfB', type: 'openhw-nrf24l01', attrs: {}, x: 400, y: 220 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'nrfA:VCC' }, { from: 'uno1:gnd_1', to: 'nrfA:GND' },
        { from: 'uno1:11', to: 'nrfA:MOSI' }, { from: 'uno1:12', to: 'nrfA:MISO' }, { from: 'uno1:13', to: 'nrfA:SCK' },
        { from: 'uno1:8', to: 'nrfA:CE' }, { from: 'uno1:9', to: 'nrfA:CSN' },
        { from: 'uno1:5V', to: 'nrfB:VCC' }, { from: 'uno1:gnd_1', to: 'nrfB:GND' },
        { from: 'uno1:11', to: 'nrfB:MOSI' }, { from: 'uno1:12', to: 'nrfB:MISO' }, { from: 'uno1:13', to: 'nrfB:SCK' },
        { from: 'uno1:7', to: 'nrfB:CE' }, { from: 'uno1:6', to: 'nrfB:CSN' },
      ],
      code: '#include <SPI.h>\n#define CE_A 8\n#define CSN_A 9\n#define CE_B 7\n#define CSN_B 6\nvoid wreg(uint8_t csn,uint8_t r,uint8_t v){digitalWrite(csn,LOW);SPI.transfer(0x20|r);SPI.transfer(v);digitalWrite(csn,HIGH);}\nuint8_t rreg(uint8_t csn,uint8_t r){digitalWrite(csn,LOW);SPI.transfer(r);uint8_t v=SPI.transfer(0xFF);digitalWrite(csn,HIGH);return v;}\nvoid setup(){Serial.begin(9600);Serial.println("ISO2A_READY");SPI.begin();pinMode(CE_A,OUTPUT);pinMode(CSN_A,OUTPUT);pinMode(CE_B,OUTPUT);pinMode(CSN_B,OUTPUT);digitalWrite(CE_A,LOW);digitalWrite(CE_B,LOW);digitalWrite(CSN_A,HIGH);digitalWrite(CSN_B,HIGH);\nwreg(CSN_B,0x00,0x0B);digitalWrite(CE_B,HIGH);\nwreg(CSN_A,0x00,0x0A);\ndigitalWrite(CSN_A,LOW);SPI.transfer(0xA0);SPI.transfer(0xDE);SPI.transfer(0xAD);SPI.transfer(0xBE);SPI.transfer(0xEF);digitalWrite(CSN_A,HIGH);\ndigitalWrite(CE_A,HIGH);delayMicroseconds(30);digitalWrite(CE_A,LOW);\nSerial.println("NRF_TX");}\nvoid loop(){uint8_t st=rreg(CSN_B,0x07);if(st&0x40){digitalWrite(CSN_B,LOW);SPI.transfer(0x61);uint8_t b[4];for(int i=0;i<4;i++)b[i]=SPI.transfer(0xFF);digitalWrite(CSN_B,HIGH);Serial.print("NRF_RX:");for(int i=0;i<4;i++){if(b[i]<16)Serial.print("0");Serial.print(b[i],HEX);}Serial.println();delay(500);}else{Serial.println("NRF_WAIT");delay(500);}}\n',
    });
    const { verdict } = await run(page, 'I2a', { forMs: 14000, selectTelemetry: ['nrfB'], serialNeedle: 'ISO2A_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('NRF_RX:DEADBEEF');
  });

  test('I2b CC1101 loopback pair (cluster pattern)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'ccA', type: 'openhw-cc1101', attrs: {}, x: 400, y: 80 },
        { id: 'ccB', type: 'openhw-cc1101', attrs: {}, x: 400, y: 220 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'ccA:VCC' }, { from: 'uno1:gnd_1', to: 'ccA:GND' },
        { from: 'uno1:11', to: 'ccA:MOSI' }, { from: 'uno1:12', to: 'ccA:MISO' }, { from: 'uno1:13', to: 'ccA:SCK' }, { from: 'uno1:9', to: 'ccA:CSN' },
        { from: 'uno1:5V', to: 'ccB:VCC' }, { from: 'uno1:gnd_1', to: 'ccB:GND' },
        { from: 'uno1:11', to: 'ccB:MOSI' }, { from: 'uno1:12', to: 'ccB:MISO' }, { from: 'uno1:13', to: 'ccB:SCK' }, { from: 'uno1:6', to: 'ccB:CSN' },
      ],
      code: '#include <SPI.h>\n#define CSN_A 9\n#define CSN_B 6\nvoid strobe(uint8_t csn,uint8_t s){digitalWrite(csn,LOW);SPI.transfer(s);digitalWrite(csn,HIGH);}\nvoid setup(){Serial.begin(9600);Serial.println("ISO2B_READY");SPI.begin();pinMode(CSN_A,OUTPUT);pinMode(CSN_B,OUTPUT);digitalWrite(CSN_A,HIGH);digitalWrite(CSN_B,HIGH);\nstrobe(CSN_A,0x30);strobe(CSN_B,0x30);strobe(CSN_B,0x34);\ndigitalWrite(CSN_A,LOW);SPI.transfer(0x7F);SPI.transfer(0xCA);SPI.transfer(0xFE);digitalWrite(CSN_A,HIGH);\nstrobe(CSN_A,0x35);Serial.println("CC_TX");}\nvoid loop(){digitalWrite(CSN_B,LOW);SPI.transfer(0xFF);uint8_t b0=SPI.transfer(0xFF);uint8_t b1=SPI.transfer(0xFF);digitalWrite(CSN_B,HIGH);if(b0==0xCA&&b1==0xFE){Serial.println("CC_RX:CAFE");}else{Serial.println("CC_WAIT");}delay(500);}\n',
    });
    const { verdict } = await run(page, 'I2b', { forMs: 14000, selectTelemetry: ['ccB'], serialNeedle: 'ISO2B_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('CC_RX:CAFE');
  });

  test('I3 HP4067 solo + ePaper A-pin style', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'mux16', type: 'openhw-hp4067', attrs: {}, x: 360, y: 80 },
        { id: 'ep1', type: 'openhw-ePaperDisplay', attrs: {}, x: 360, y: 240 },
      ],
      wires: [
        { from: 'uno1:gnd_1', to: 'mux16:GND' }, { from: 'uno1:5V', to: 'mux16:VCC' }, { from: 'uno1:gnd_1', to: 'mux16:EN' },
        { from: 'uno1:2', to: 'mux16:S0' }, { from: 'uno1:3', to: 'mux16:S1' }, { from: 'uno1:4', to: 'mux16:S2' }, { from: 'uno1:gnd_1', to: 'mux16:S3' },
        { from: 'mux16:SIG', to: 'uno1:A0' }, { from: 'uno1:5V', to: 'mux16:C0' }, { from: 'uno1:gnd_1', to: 'mux16:C1' }, { from: 'uno1:3v3', to: 'mux16:C2' },
        { from: 'uno1:11', to: 'ep1:DIN' }, { from: 'uno1:13', to: 'ep1:CLK' }, { from: 'uno1:A1', to: 'ep1:CS' },
        { from: 'uno1:A2', to: 'ep1:DC' }, { from: 'uno1:A3', to: 'ep1:RST' }, { from: 'uno1:5V', to: 'ep1:VCC' }, { from: 'uno1:gnd_1', to: 'ep1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'void wcmd(uint8_t c){digitalWrite(A2,LOW);digitalWrite(A1,LOW);SPI.transfer(c);digitalWrite(A1,HIGH);}',
        'void wdat(uint8_t d){digitalWrite(A2,HIGH);digitalWrite(A1,LOW);SPI.transfer(d);digitalWrite(A1,HIGH);}',
        'void setup(){Serial.begin(9600);Serial.println("ISO3_READY");SPI.begin();',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);digitalWrite(2,LOW);digitalWrite(3,LOW);digitalWrite(4,LOW);delay(40);Serial.print("HP0:");Serial.println(analogRead(A0));',
        'digitalWrite(2,HIGH);delay(40);Serial.print("HP1:");Serial.println(analogRead(A0));',
        'digitalWrite(2,LOW);digitalWrite(3,HIGH);delay(40);Serial.print("HP2:");Serial.println(analogRead(A0));',
        'pinMode(A1,OUTPUT);pinMode(A2,OUTPUT);pinMode(A3,OUTPUT);digitalWrite(A3,LOW);delay(10);digitalWrite(A3,HIGH);',
        'wcmd(0x24);for(int i=0;i<64;i++)wdat(0x00);Serial.println("EP_DONE");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'I3', { forMs: 10000, selectTelemetry: ['mux16', 'ep1'], serialNeedle: 'ISO3_READY', telemetryMode: 'detail', keepRunning: true });
    expect(verdict.pass).toBe(true);
    console.log('I3 mux live:', JSON.stringify((verdict.liveOop || {}).mux16), 'ep custom:', JSON.stringify(custom(telem(verdict, 'ep1'))).slice(0, 200));
    // Poll-until-stable: guest setup + telemetry emit cadence lag the
    // run() window under host load; wait (bounded) for EP_DONE in
    // serial and ep1 ramPointer>=64 in telemetry before asserting.
    let snap = null;
    let epReady = false;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      if (snap && String(snap.serialText || '').includes('EP_DONE')) {
        const ep = (snap.telemetry || []).find((t) => t.id === 'ep1');
        const ram = Number(ep?.details?.custom?.ramPointer ?? ep?.details?.metrics?.custom?.ramPointer ?? 0);
        if (ram >= 64) { epReady = true; break; }
      }
      await page.waitForTimeout(500);
    }
    const i3Serial = String(snap?.serialText || verdict.serial || '');
    console.log('I3 poll epReady:', epReady, 'HP:', num(i3Serial, 'HP0:(\\d+)'), num(i3Serial, 'HP1:(\\d+)'), num(i3Serial, 'HP2:(\\d+)'));
    expect(epReady, 'ep ramPointer>=64 settled').toBe(true);
    expect(num(i3Serial, 'HP0:(\\d+)')).toBeGreaterThan(900);
    expect(num(i3Serial, 'HP1:(\\d+)')).toBeLessThan(100);
    expect(i3Serial).toContain('EP_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  test('I4 AND+BUF solo delay5 vs delay40', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'g_and', type: 'logic-and-gate', attrs: {}, x: 400, y: 80 },
        { id: 'g_buf', type: 'logic-buffer-gate', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: 'uno1:2', to: 'g_and:IN1' }, { from: 'uno1:3', to: 'g_and:IN2' }, { from: 'g_and:OUT', to: 'uno1:5' },
        { from: 'uno1:2', to: 'g_buf:IN' }, { from: 'g_buf:OUT', to: 'uno1:12' },
      ],
      code: [
        'void rd(const char*tag,int d){digitalWrite(2,(d>>1)&1);digitalWrite(3,d&1);delay(d<100?5:40);Serial.print(tag);Serial.print(" A:");Serial.print(digitalRead(5));Serial.print(" B:");Serial.println(digitalRead(12));}',
        'void setup(){Serial.begin(9600);Serial.println("ISO4_READY");pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(5,INPUT);pinMode(12,INPUT);',
        'rd("D5_00",0);rd("D5_01",1);rd("D5_10",2);rd("D5_11",3);delay(200);',
        'rd("D40_00",100);rd("D40_01",101);rd("D40_10",102);rd("D40_11",103);}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'I4', { forMs: 10000, selectTelemetry: ['g_and', 'g_buf'], serialNeedle: 'ISO4_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I4 and live:', JSON.stringify((verdict.liveOop || {}).g_and), 'buf live:', JSON.stringify((verdict.liveOop || {}).g_buf));
  });

  test('I5 analog solo looped prints', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '50' }, x: 360, y: 40 },
        { id: 'spot1', type: 'openhw-slide-potentiometer', attrs: { value: '50' }, x: 360, y: 110 },
        { id: 'mq1', type: 'openhw-mq2-gas-sensor', attrs: { gasLevel: '600' }, x: 360, y: 180 },
        { id: 'ldr1', type: 'openhw-ldr-module', attrs: {}, x: 360, y: 250 },
        { id: 'soil1', type: 'openhw-soil-moisture-sensor', attrs: {}, x: 360, y: 320 },
        { id: 'rain1', type: 'openhw-raindrop-module', attrs: {}, x: 520, y: 180 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'pot1:1' }, { from: 'uno1:gnd_1', to: 'pot1:2' }, { from: 'pot1:SIG', to: 'uno1:A0' },
        { from: 'uno1:5V', to: 'spot1:VCC' }, { from: 'uno1:gnd_1', to: 'spot1:GND' }, { from: 'spot1:SIG', to: 'uno1:A1' },
        { from: 'uno1:5V', to: 'mq1:VCC' }, { from: 'uno1:gnd_1', to: 'mq1:GND' }, { from: 'mq1:AO', to: 'uno1:A2' },
        { from: 'uno1:5V', to: 'ldr1:VCC' }, { from: 'uno1:gnd_1', to: 'ldr1:GND' }, { from: 'ldr1:AO', to: 'uno1:A3' },
        { from: 'uno1:5V', to: 'soil1:VCC' }, { from: 'uno1:gnd_1', to: 'soil1:GND' }, { from: 'soil1:SIG', to: 'uno1:A4' },
        { from: 'uno1:5V', to: 'rain1:VCC' }, { from: 'uno1:gnd_1', to: 'rain1:GND' }, { from: 'rain1:AO', to: 'uno1:A5' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("ISO5_READY");}\nvoid loop(){Serial.print("POT:");Serial.print(analogRead(A0));Serial.print(" SPOT:");Serial.print(analogRead(A1));Serial.print(" MQ2:");Serial.print(analogRead(A2));Serial.print(" LDR:");Serial.print(analogRead(A3));Serial.print(" SOIL:");Serial.print(analogRead(A4));Serial.print(" RAIN:");Serial.println(analogRead(A5));delay(1500);}\n',
    });
    const { verdict } = await run(page, 'I5', { forMs: 10000, selectTelemetry: ['pot1', 'spot1', 'mq1'], serialNeedle: 'ISO5_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const s = verdict.serial || '';
    // First loop iteration can read 0 before the pot's first update tick.
    expect(s).toContain('POT:512');
    expect(num(s, 'SPOT:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'SPOT:(\\d+)')).toBeLessThan(620);
    expect(num(s, 'MQ2:(\\d+)')).toBeGreaterThan(550); expect(num(s, 'MQ2:(\\d+)')).toBeLessThan(650);
  });

  test('I6 HX711 solo + raindrop-pad solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: '2.5' }, x: 360, y: 80 },
        { id: 'rpad1', type: 'openhw-raindrop-pad', attrs: {}, x: 360, y: 200 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'hx1:VCC' }, { from: 'uno1:gnd_1', to: 'hx1:GND' }, { from: 'hx1:DT', to: 'uno1:2' }, { from: 'hx1:SCK', to: 'uno1:3' },
        { from: 'rpad1:AOUT', to: 'uno1:A1' }, { from: 'rpad1:GND', to: 'uno1:gnd_1' },
      ],
      code: 'long readHX(){unsigned long t0=millis();while(digitalRead(2)==HIGH){if(millis()-t0>3000){Serial.println("HX_TIMEOUT");return -1;}}long v=0;for(int i=0;i<24;i++){digitalWrite(3,HIGH);delayMicroseconds(10);v=(v<<1)|digitalRead(2);digitalWrite(3,LOW);delayMicroseconds(10);}digitalWrite(3,HIGH);delayMicroseconds(10);digitalWrite(3,LOW);return v;}\n' +
        'void setup(){Serial.begin(9600);Serial.println("ISO6_READY");pinMode(3,OUTPUT);pinMode(2,INPUT);delay(500);Serial.print("PAD:");Serial.println(analogRead(A1));}\nvoid loop(){Serial.print("HX:");Serial.println(readHX());delay(1500);}\n',
    });
    const { verdict } = await run(page, 'I6', { forMs: 14000, selectTelemetry: ['hx1', 'rpad1'], serialNeedle: 'ISO6_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I6 pad live:', JSON.stringify((verdict.liveOop || {}).rpad1), 'pad serial PAD:', num(verdict.serial, 'PAD:(\\d+)'));
    expect(num(verdict.serial, 'HX:(\\d+)')).toBeGreaterThan(1000);
    expect(num(verdict.serial, 'HX:(\\d+)')).toBeLessThan(1100);
  });

  test('I7 stepper+ULN+L293D solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'stp1', type: 'openhw-stepper-motor', attrs: {}, x: 360, y: 60 },
        { id: 'uln1', type: 'openhw-uln2003', attrs: {}, x: 360, y: 160 },
        { id: 'l29', type: 'openhw-l293d', attrs: {}, x: 560, y: 120 },
      ],
      wires: [
        { from: 'uno1:2', to: 'stp1:A-' }, { from: 'uno1:3', to: 'stp1:A+' }, { from: 'uno1:4', to: 'stp1:B+' }, { from: 'uno1:5', to: 'stp1:B-' },
        { from: 'uno1:6', to: 'uln1:IN1' }, { from: 'uno1:7', to: 'uln1:IN2' }, { from: 'uno1:8', to: 'uln1:IN3' }, { from: 'uno1:9', to: 'uln1:IN4' },
        { from: 'uno1:5V', to: 'uln1:VCC' }, { from: 'uno1:5V', to: 'uln1:COM' }, { from: 'uno1:gnd_1', to: 'uln1:GND' },
        { from: 'uno1:5V', to: 'l29:VCC1' }, { from: 'uno1:5V', to: 'l29:VCC2' }, { from: 'uno1:gnd_1', to: 'l29:GND1' }, { from: 'uno1:gnd_1', to: 'l29:GND2' },
        { from: 'uno1:gnd_1', to: 'l29:GND3' }, { from: 'uno1:gnd_1', to: 'l29:GND4' },
        { from: 'uno1:10', to: 'l29:EN1,2' }, { from: 'uno1:11', to: 'l29:IN1' }, { from: 'uno1:gnd_1', to: 'l29:IN2' },
        { from: 'l29:OUT1', to: 'uno1:A0' }, { from: 'l29:OUT2', to: 'uno1:A1' },
        { from: 'uno1:5V', to: 'l29:EN3,4' }, { from: 'uno1:gnd_1', to: 'l29:IN3' }, { from: 'uno1:gnd_1', to: 'l29:IN4' },
      ],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("ISO7_READY");',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(9,OUTPUT);pinMode(10,OUTPUT);pinMode(11,OUTPUT);',
        'byte seq1[4]={0x06,0x05,0x09,0x0A};',
        'for(int i=0;i<12;i++){byte v=seq1[i%4];digitalWrite(2,v&1);digitalWrite(3,(v>>1)&1);digitalWrite(4,(v>>2)&1);digitalWrite(5,(v>>3)&1);delay(40);}',
        'Serial.println("STP_DONE");',
        'byte useq[8]={0x01,0x03,0x02,0x06,0x04,0x0C,0x08,0x09};',
        'for(int i=0;i<16;i++){byte v=useq[i%8];digitalWrite(6,v&1);digitalWrite(7,(v>>1)&1);digitalWrite(8,(v>>2)&1);digitalWrite(9,(v>>3)&1);delay(40);}',
        'Serial.println("ULN_DONE");',
        'digitalWrite(10,HIGH);digitalWrite(11,HIGH);delay(100);Serial.print("L293_OUT1:");Serial.println(analogRead(A0));Serial.print("L293_OUT2:");Serial.println(analogRead(A1));}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'I7', { forMs: 12000, selectTelemetry: ['stp1', 'uln1', 'l29'], serialNeedle: 'ISO7_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I7 stp live:', JSON.stringify((verdict.liveOop || {}).stp1), 'uln live:', JSON.stringify((verdict.liveOop || {}).uln1), 'uln custom:', JSON.stringify(custom(telem(verdict, 'uln1'))).slice(0, 300));
    expect(Number((verdict.liveOop || {}).stp1?.angle || 0)).not.toBe(0);
    expect(num(verdict.serial, 'L293_OUT1:(\\d+)')).toBeGreaterThan(900);
    expect(num(verdict.serial, 'L293_OUT2:(\\d+)')).toBeLessThan(100);
  });

  test('I8 6mm pushbutton correct pairing 1A-2A', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'btn2', type: 'openhw-pushbutton-6mm', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:3', to: 'btn2:1A' }, { from: 'uno1:gnd_1', to: 'btn2:2A' },
      ],
      code: 'int last=1;int n=0;\nvoid setup(){Serial.begin(9600);Serial.println("ISO8_READY");pinMode(3,INPUT_PULLUP);}\nvoid loop(){int v=digitalRead(3);if(v!=last){Serial.print("BTN6:");Serial.println(v);last=v;}if(++n%20==0){Serial.print("P3:");Serial.println(v);}delay(50);}\n',
    });
    // Telemetry/state-based assert (serial-cap-proof): poll snapshot()
    // telemetry for btn2 custom.pressed while the run is in flight.
    // The release edge print (BTN6:1) previously fell off the serial
    // capture cap in final runs; pressed-state transitions in
    // telemetry are deterministic evidence of both edges.
    const runPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 14000, selectTelemetry: ['btn2'], serialNeedle: 'ISO8_READY', telemetryMode: 'detail',
      events: [
        { compId: 'btn2', afterMs: 3000, event: 'press' },
        { compId: 'btn2', afterMs: 9000, event: 'release' },
      ],
    }));
    let sawPressed = false;
    let sawReleasedAfterPress = false;
    const pollDeadline = Date.now() + 25000;
    while (Date.now() < pollDeadline) {
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      const btn = (snap?.telemetry || []).find((t) => t.id === 'btn2');
      const pressed = btn?.details?.custom?.pressed ?? btn?.details?.metrics?.custom?.pressed;
      if (pressed === true) sawPressed = true;
      if (sawPressed && pressed === false) { sawReleasedAfterPress = true; break; }
      await page.waitForTimeout(400);
    }
    const verdict = await runPromise;
    console.log('ISO_SERIAL I8:', String(verdict.serial || '').slice(0, 700).replace(/\n/g, ' | '));
    console.log('I8 telemetry transitions: pressed=', sawPressed, 'releasedAfterPress=', sawReleasedAfterPress);
    expect(verdict.pass).toBe(true);
    expect(sawPressed, 'btn2 telemetry pressed=true observed during press window').toBe(true);
    expect(sawReleasedAfterPress, 'btn2 telemetry pressed=false observed after release').toBe(true);
    expect(verdict.serial).toContain('BTN6:0');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  test('I9 DS18B20 solo pin2 + HC-SR04 solo pins8/9', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 400, y: 80 },
        { id: 'sr1', type: 'openhw-hc-sr04', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: 'uno1:2', to: 'ds1:DQ' }, { from: 'uno1:5V', to: 'ds1:VCC' }, { from: 'uno1:gnd_1', to: 'ds1:GND' },
        { from: 'uno1:8', to: 'sr1:TRIG' }, { from: 'uno1:9', to: 'sr1:ECHO' }, { from: 'uno1:5V', to: 'sr1:VCC' }, { from: 'uno1:gnd_1', to: 'sr1:GND' },
      ],
      code: [
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'OneWire ow(2);DallasTemperature sensors(&ow);',
        'void setup(){Serial.begin(9600);Serial.println("ISO9_READY");pinMode(8,OUTPUT);pinMode(9,INPUT);',
        'digitalWrite(8,LOW);delayMicroseconds(2);digitalWrite(8,HIGH);delayMicroseconds(10);digitalWrite(8,LOW);unsigned long e=pulseIn(9,HIGH);Serial.print("ECHO_US:");Serial.println(e);',
        'sensors.begin();sensors.requestTemperatures();Serial.print("DS_TEMP:");Serial.println(sensors.getTempCByIndex(0));}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'DallasTemperature\nOneWire\n',
    });
    const { verdict } = await run(page, 'I9', { forMs: 14000, selectTelemetry: ['ds1', 'sr1'], serialNeedle: 'ISO9_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const s = verdict.serial || '';
    console.log('I9 ds live:', JSON.stringify((verdict.liveOop || {}).ds1).slice(0, 300), 'sr live:', JSON.stringify((verdict.liveOop || {}).sr1).slice(0, 300));
    expect(num(s, 'ECHO_US:(\\d+)')).toBeGreaterThan(5000);
    expect(num(s, 'ECHO_US:(\\d+)')).toBeLessThan(6500);
    expect(s).toContain('DS_TEMP:25.00');
  });

  test('I10a relay-module + rgb-led + photodiode', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'rl1', type: 'openhw-relay-module', attrs: {}, x: 400, y: 60 },
        { id: 'rgb1', type: 'openhw-rgb-led', attrs: {}, x: 400, y: 160 },
        { id: 'pd1', type: 'openhw-photodiode', attrs: {}, x: 400, y: 260 },
        { id: 'rpd', type: 'openhw-resistor', attrs: { value: '10000' }, x: 340, y: 260 },
      ],
      wires: [
        { from: 'uno1:2', to: 'rl1:IN' }, { from: 'uno1:5V', to: 'rl1:VCC' }, { from: 'uno1:gnd_1', to: 'rl1:GND' },
        { from: 'uno1:gnd_1', to: 'rl1:COM' }, { from: 'rl1:NO', to: 'uno1:A0' },
        { from: 'uno1:9', to: 'rgb1:R' }, { from: 'uno1:gnd_1', to: 'rgb1:COM' },
        { from: 'uno1:5V', to: 'rpd:p1' }, { from: 'rpd:p2', to: 'pd1:A' }, { from: 'pd1:C', to: 'uno1:gnd_1' },
        { from: 'rpd:p2', to: 'uno1:A1' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("ISO10A_READY");pinMode(2,OUTPUT);digitalWrite(2,LOW);analogWrite(9,255);pinMode(A0,INPUT_PULLUP);delay(300);Serial.print("RL_NO:");Serial.println(digitalRead(A0));Serial.print("PD_A1:");Serial.println(analogRead(A1));}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'I10a', { forMs: 10000, selectTelemetry: ['rl1', 'rgb1', 'pd1'], serialNeedle: 'ISO10A_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I10a rl live:', JSON.stringify((verdict.liveOop || {}).rl1), 'rgb live:', JSON.stringify((verdict.liveOop || {}).rgb1), 'pd live:', JSON.stringify((verdict.liveOop || {}).pd1).slice(0, 300), 'PD:', num(verdict.serial, 'PD_A1:(\\d+)'));
    expect(((verdict.liveOop || {}).rl1 || {}).energised).toBe(true);
    expect(Number(((verdict.liveOop || {}).rgb1 || {}).r ?? -1)).toBe(255);
  });

  test('I10b SD card solo (peripherals pattern)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:11', to: 'sd1:MOSI' }, { from: 'uno1:12', to: 'sd1:MISO' }, { from: 'uno1:13', to: 'sd1:SCK' },
        { from: 'uno1:4', to: 'sd1:CS' }, { from: 'uno1:5V', to: 'sd1:VCC' }, { from: 'uno1:gnd_1', to: 'sd1:GND' },
      ],
      code: '#include <SPI.h>\n#include <SD.h>\nvoid setup(){Serial.begin(9600);Serial.println("ISO10B_READY");if(!SD.begin(4)){Serial.println("SD_FAIL");return;}File f=SD.open("t.txt",FILE_WRITE);Serial.print("FOPEN_W:");Serial.println(!!f);if(!f){Serial.println("SD_FAIL");return;}f.println("sdhi");f.close();File r=SD.open("t.txt");Serial.print("FOPEN_R:");Serial.println(!!r);while(r.available())Serial.write(r.read());r.close();Serial.println("SD_DONE");}\nvoid loop(){Serial.println("SD_TICK");delay(2000);}\n',
      librariesTxt: 'SD\n',
    });
    const { verdict } = await run(page, 'I10b', { forMs: 16000, selectTelemetry: ['sd1'], serialNeedle: 'ISO10B_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('SD_DONE');
    expect(verdict.serial).toContain('sdhi');
  });

  test('I10c NLSF595 solo (cluster pattern)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'rgb1', type: 'openhw-nlsf595', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:11', to: 'rgb1:MOSI' }, { from: 'uno1:13', to: 'rgb1:SCK' }, { from: 'uno1:10', to: 'rgb1:CS' },
        { from: 'uno1:5V', to: 'rgb1:VCC' }, { from: 'uno1:gnd_1', to: 'rgb1:GND' },
      ],
      code: '#include <SPI.h>\nvoid setup(){Serial.begin(9600);Serial.println("ISO10C_READY");SPI.begin();pinMode(10,OUTPUT);digitalWrite(10,HIGH);digitalWrite(10,LOW);SPI.transfer(0x00);SPI.transfer(0x00);SPI.transfer(0x07);digitalWrite(10,HIGH);Serial.println("NLSF_LAT");}\nvoid loop(){delay(2000);}\n',
    });
    const { verdict } = await run(page, 'I10c', { forMs: 10000, selectTelemetry: ['rgb1'], serialNeedle: 'ISO10C_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const rgb = (verdict.liveOop || {}).rgb1 || {};
    expect(Number(rgb.r)).toBe(255);
    expect(Number(rgb.g)).toBe(255);
    expect(Number(rgb.b)).toBe(255);
  });

  test('I11 breadboard-half + breadboard-mini rows drive LEDs', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'bbh', type: 'openhw-breadboard-half', attrs: {}, x: 400, y: 60 },
        { id: 'bbm', type: 'openhw-breadboard-mini', attrs: {}, x: 400, y: 240 },
        { id: 'ledh', type: 'openhw-led', attrs: { color: 'red' }, x: 520, y: 60 },
        { id: 'ledm', type: 'openhw-led', attrs: { color: 'green' }, x: 520, y: 240 },
        { id: 'rh', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 80 },
        { id: 'rm', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 260 },
      ],
      wires: [
        { from: 'uno1:2', to: 'bbh:1a' }, { from: 'bbh:1e', to: 'rh:p1' }, { from: 'rh:p2', to: 'ledh:A' }, { from: 'ledh:K', to: 'uno1:gnd_1' },
        { from: 'uno1:3', to: 'bbm:1a' }, { from: 'bbm:1e', to: 'rm:p1' }, { from: 'rm:p2', to: 'ledm:A' }, { from: 'ledm:K', to: 'uno1:gnd_1' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("ISO11_READY");pinMode(2,OUTPUT);pinMode(3,OUTPUT);digitalWrite(2,HIGH);digitalWrite(3,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'I11', { forMs: 9000, selectTelemetry: ['ledh', 'ledm'], serialNeedle: 'ISO11_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('I11 ledh:', JSON.stringify((verdict.liveOop || {}).ledh), 'ledm:', JSON.stringify((verdict.liveOop || {}).ledm));
    expect((verdict.liveOop || {}).ledh?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).ledm?.illuminated).toBe(true);
  });

  test('I12 camera-module placement (pin-less Pi frame source)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'cam1', type: 'openhw-camera-module', attrs: {}, x: 450, y: 120 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 450, y: 260 },
      ],
      wires: [
        { from: 'uno1:2', to: 'led1:A' }, { from: 'uno1:gnd_1', to: 'led1:K' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("ISO12_READY");pinMode(2,OUTPUT);digitalWrite(2,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'I12', { forMs: 9000, selectTelemetry: ['led1', 'cam1'], serialNeedle: 'ISO12_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const placed = await page.evaluate(() => !!document.getElementById('comp-master-cam1'));
    console.log('I12 cam placed DOM:', placed, 'led live:', JSON.stringify((verdict.liveOop || {}).led1));
    expect(placed).toBe(true);
  });

  test('J1 gates pin-swap: AND->4 OR->5 BUF->6 NAND->12', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'g_and', type: 'logic-and-gate', attrs: {}, x: 400, y: 60 },
        { id: 'g_or', type: 'logic-or-gate', attrs: {}, x: 400, y: 140 },
        { id: 'g_buf', type: 'logic-buffer-gate', attrs: {}, x: 400, y: 220 },
        { id: 'g_nand', type: 'logic-nand-gate', attrs: {}, x: 400, y: 300 },
      ],
      wires: [
        { from: 'uno1:2', to: 'g_and:IN1' }, { from: 'uno1:3', to: 'g_and:IN2' }, { from: 'g_and:OUT', to: 'uno1:4' },
        { from: 'uno1:2', to: 'g_or:IN1' }, { from: 'uno1:3', to: 'g_or:IN2' }, { from: 'g_or:OUT', to: 'uno1:5' },
        { from: 'uno1:2', to: 'g_buf:IN' }, { from: 'g_buf:OUT', to: 'uno1:6' },
        { from: 'uno1:2', to: 'g_nand:IN1' }, { from: 'uno1:3', to: 'g_nand:IN2' }, { from: 'g_nand:OUT', to: 'uno1:12' },
      ],
      code: [
        'int ok=1;',
        'void chk(const char*n,int got,int want){if(got!=want){Serial.print("FAIL:");Serial.print(n);Serial.print(got);Serial.print("!=");Serial.println(want);ok=0;}}',
        'void setup(){Serial.begin(9600);Serial.println("J1_READY");pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,INPUT);pinMode(5,INPUT);pinMode(6,INPUT);pinMode(12,INPUT);',
        'for(int a=0;a<2;a++)for(int b=0;b<2;b++){digitalWrite(2,a);digitalWrite(3,b);delay(40);chk("AND",digitalRead(4),a&b);chk("OR",digitalRead(5),a|b);chk("BUF",digitalRead(6),a);chk("NAND",digitalRead(12),!(a&b));}',
        'if(ok)Serial.println("J1_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'J1', { forMs: 10000, selectTelemetry: ['g_and', 'g_or', 'g_buf', 'g_nand'], serialNeedle: 'J1_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J1_OK');
    expect(verdict.serial).not.toContain('FAIL:');
  });

  test('J2 DS18B20 raw OneWire search + scratchpad', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:2', to: 'ds1:DQ' }, { from: 'uno1:5V', to: 'ds1:VCC' }, { from: 'uno1:gnd_1', to: 'ds1:GND' },
      ],
      code: [
        '#include <OneWire.h>',
        'OneWire ow(2);uint8_t addr[8];',
        'void setup(){Serial.begin(9600);Serial.println("J2_READY");',
        'Serial.print("PRESENCE:");Serial.println(ow.reset());',
        'ow.write(0xCC);ow.write(0x44);delay(1000);ow.reset();ow.write(0xCC);ow.write(0xBE);byte sb[9];for(int i=0;i<9;i++)sb[i]=ow.read();Serial.print("SKIP_B0:");Serial.print(sb[0],HEX);Serial.print(" B1:");Serial.println(sb[1],HEX);',
        // Waveform probe: manual read slots sampling DQ at +13/+33/+73us (scratchpad bit4 should read 1)
        'ow.reset();ow.write(0xCC);ow.write(0xBE);',
        'Serial.print("WAVE:");',
        'for(int i=0;i<8;i++){pinMode(2,OUTPUT);digitalWrite(2,LOW);delayMicroseconds(3);pinMode(2,INPUT);delayMicroseconds(10);int a=digitalRead(2);delayMicroseconds(17);int b=digitalRead(2);delayMicroseconds(20);int c=digitalRead(2);Serial.print(a);Serial.print(b);Serial.print(c);Serial.print(" ");delayMicroseconds(30);}',
        'Serial.println();',
        // Manual triplet walk for the first byte (family 0x28 = bits 0,0,0,1,0,1,0,0)
        'ow.reset();ow.write(0xF0);',
        'Serial.print("MANUAL:");',
        'for(int i=0;i<8;i++){int id=ow.read_bit();int cmp=ow.read_bit();ow.write_bit(id);Serial.print(id);Serial.print(cmp);Serial.print(" ");}',
        'Serial.println();',
        'ow.reset_search();int found=ow.search(addr);Serial.print("FOUND:");Serial.println(found);',
        'if(found){Serial.print("ADDR0:");Serial.println(addr[0],HEX);',
        'ow.reset();ow.select(addr);ow.write(0x44,1);delay(1000);',
        'ow.reset();ow.select(addr);ow.write(0xBE);byte b[9];for(int i=0;i<9;i++)b[i]=ow.read();',
        'int raw=(b[1]<<8)|b[0];Serial.print("RAW:");Serial.println(raw);Serial.print("TEMP:");Serial.println(raw/16.0,2);}',
        'if(found&&addr[0]==0x28)Serial.println("J2_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'OneWire\n',
    });
    const { verdict } = await run(page, 'J2', { forMs: 12000, selectTelemetry: ['ds1'], serialNeedle: 'J2_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J2 ds live:', JSON.stringify((verdict.liveOop || {}).ds1).slice(0, 400));
    expect(verdict.serial).toContain('J2_OK');
    expect(verdict.serial).toContain('TEMP:25.00');
  });

  test('J4 big pushbutton solo continuous poll (control for I8)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:3', to: 'btn1:1l' }, { from: 'uno1:gnd_1', to: 'btn1:2l' },
      ],
      code: 'int last=1;int n=0;\nvoid setup(){Serial.begin(9600);Serial.println("J4_READY");pinMode(3,INPUT_PULLUP);}\nvoid loop(){int v=digitalRead(3);if(v!=last){Serial.print("BTN:");Serial.println(v);last=v;}if(++n%20==0){Serial.print("P3:");Serial.println(v);}delay(50);}\n',
    });
    const { verdict } = await run(page, 'J4', {
      forMs: 14000, selectTelemetry: ['btn1'], serialNeedle: 'J4_READY', telemetryMode: 'detail',
      events: [
        { compId: 'btn1', afterMs: 3000, event: 'press' },
        { compId: 'btn1', afterMs: 9000, event: 'release' },
      ],
    });
    expect(verdict.pass).toBe(true);
    console.log('J4 serial:', (verdict.serial || '').slice(0, 600));
    expect(verdict.serial).toContain('BTN:0');
  });

  test('J5 clock-gen + TTP223 + IR-receiver solos poll', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'clk1', type: 'logic-clock-generator', attrs: { frequency: '2', units: 'Hz' }, x: 360, y: 60 },
        { id: 'ttp1', type: 'openhw-ttp223', attrs: {}, x: 360, y: 160 },
        { id: 'irr1', type: 'openhw-ir-receiver', attrs: {}, x: 360, y: 260 },
      ],
      wires: [
        { from: 'clk1:OUT', to: 'uno1:2' },
        { from: 'uno1:5V', to: 'ttp1:VCC' }, { from: 'uno1:gnd_1', to: 'ttp1:GND' }, { from: 'ttp1:OUT', to: 'uno1:3' },
        { from: 'uno1:5V', to: 'irr1:VCC' }, { from: 'uno1:gnd_1', to: 'irr1:GND' }, { from: 'irr1:OUT', to: 'uno1:4' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J5_READY");pinMode(2,INPUT);pinMode(3,INPUT);pinMode(4,INPUT_PULLUP);int hi=0,lo=0;unsigned long t0=millis();while(millis()-t0<2600){int v=digitalRead(2);if(v)hi=1;else lo=1;delay(20);}Serial.print("CLK_HI:");Serial.print(hi);Serial.print(" LO:");Serial.println(lo);Serial.print("TTP_IDLE:");Serial.println(digitalRead(3));Serial.print("IR_IDLE:");Serial.println(digitalRead(4));}\nvoid loop(){Serial.print("TTP:");Serial.print(digitalRead(3));Serial.print(" IR:");Serial.println(digitalRead(4));delay(700);}\n',
    });
    const { verdict } = await run(page, 'J5', {
      forMs: 14000, selectTelemetry: ['clk1', 'ttp1', 'irr1'], serialNeedle: 'J5_READY', telemetryMode: 'detail',
      events: [
        { compId: 'ttp1', afterMs: 5000, event: { type: 'touch' } },
        { compId: 'irr1', afterMs: 8000, event: { type: 'ir-send', button: 'POWER' } },
      ],
    });
    expect(verdict.pass).toBe(true);
    console.log('J5 clk live:', JSON.stringify((verdict.liveOop || {}).clk1), 'ttp live:', JSON.stringify((verdict.liveOop || {}).ttp1), 'irr live:', JSON.stringify((verdict.liveOop || {}).irr1));
    expect(verdict.serial).toContain('CLK_HI:1 LO:1');
  });

  test('J6 DFF-R + DFF-DSR + 74HC165 solos', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'dffr1', type: 'logic-d-flipflop-r', attrs: {}, x: 360, y: 60 },
        { id: 'dffdsr1', type: 'logic-d-flipflop-dsr', attrs: {}, x: 360, y: 160 },
        { id: 'sr165', type: 'openhw-74hc165', attrs: {}, x: 360, y: 260 },
      ],
      wires: [
        { from: 'uno1:2', to: 'dffr1:D' }, { from: 'uno1:3', to: 'dffr1:CLK' }, { from: 'uno1:4', to: 'dffr1:R' }, { from: 'dffr1:Q', to: 'uno1:5' }, { from: 'dffr1:Qbar', to: 'uno1:6' },
        { from: 'uno1:2', to: 'dffdsr1:D' }, { from: 'uno1:3', to: 'dffdsr1:CLK' }, { from: 'uno1:4', to: 'dffdsr1:S' }, { from: 'uno1:7', to: 'dffdsr1:R' }, { from: 'dffdsr1:Q', to: 'uno1:8' },
        { from: 'uno1:5V', to: 'sr165:vcc' }, { from: 'uno1:gnd_1', to: 'sr165:gnd' }, { from: 'uno1:gnd_1', to: 'sr165:ce' },
        { from: 'uno1:5V', to: 'sr165:d3' }, { from: 'uno1:gnd_1', to: 'sr165:d0' }, { from: 'uno1:gnd_1', to: 'sr165:d1' },
        { from: 'uno1:gnd_1', to: 'sr165:d2' }, { from: 'uno1:gnd_1', to: 'sr165:d4' }, { from: 'uno1:gnd_1', to: 'sr165:d5' },
        { from: 'uno1:gnd_1', to: 'sr165:d6' }, { from: 'uno1:gnd_1', to: 'sr165:d7' },
        { from: 'sr165:q7', to: 'uno1:9' }, { from: 'uno1:10', to: 'sr165:cp' }, { from: 'uno1:11', to: 'sr165:pl' },
      ],
      code: [
        'int ok=1;',
        'void chk(const char*n,int got,int want){if(got!=want){Serial.print("FAIL:");Serial.print(n);Serial.print(got);Serial.print("!=");Serial.println(want);ok=0;}}',
        'void setup(){Serial.begin(9600);Serial.println("J6_READY");',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(7,OUTPUT);pinMode(5,INPUT);pinMode(6,INPUT);pinMode(8,INPUT);pinMode(9,INPUT);pinMode(10,OUTPUT);pinMode(11,OUTPUT);',
        'digitalWrite(10,LOW);digitalWrite(11,HIGH);digitalWrite(2,HIGH);digitalWrite(3,LOW);digitalWrite(4,HIGH);digitalWrite(7,LOW);delay(40);chk("DFFR_RST",digitalRead(5),LOW);chk("DFFR_RSTQB",digitalRead(6),HIGH);',
        'digitalWrite(4,LOW);digitalWrite(3,HIGH);delay(40);digitalWrite(3,LOW);delay(40);chk("DFFR_Q",digitalRead(5),HIGH);',
        'digitalWrite(4,HIGH);digitalWrite(7,LOW);delay(40);chk("DSR_SET",digitalRead(8),HIGH);digitalWrite(4,LOW);digitalWrite(7,HIGH);delay(40);chk("DSR_RST",digitalRead(8),LOW);digitalWrite(7,LOW);',
        'digitalWrite(11,HIGH);delayMicroseconds(100);digitalWrite(11,LOW);delayMicroseconds(100);digitalWrite(11,HIGH);delay(10);Serial.print("165_BITS:");for(int i=0;i<8;i++){Serial.print(digitalRead(9));digitalWrite(10,HIGH);delayMicroseconds(100);digitalWrite(10,LOW);delay(5);}Serial.println();',
        'if(ok)Serial.println("J6_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await run(page, 'J6', { forMs: 10000, selectTelemetry: ['dffr1', 'dffdsr1', 'sr165'], serialNeedle: 'J6_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J6 dffr live:', JSON.stringify((verdict.liveOop || {}).dffr1), 'dsr live:', JSON.stringify((verdict.liveOop || {}).dffdsr1), '165 live:', JSON.stringify((verdict.liveOop || {}).sr165).slice(0, 300));
    expect(verdict.serial).toContain('J6_OK');
    expect(verdict.serial).not.toContain('FAIL:');
  });

  test('J7 pinless placement: text/image/usb/ble/ltdc/create', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 400, y: 100 },
        { id: 'txt1', type: 'openhw-text', attrs: {}, x: 550, y: 60 },
        { id: 'img1', type: 'openhw-image', attrs: {}, x: 550, y: 140 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 550, y: 220 },
        { id: 'ble1', type: 'openhw-ble-network', attrs: {}, x: 550, y: 300 },
        { id: 'ltdc1', type: 'openhw-ltdc-display', attrs: {}, x: 700, y: 140 },
        { id: 'cre1', type: 'openhw-create-component', attrs: {}, x: 700, y: 240 },
      ],
      wires: [
        { from: 'uno1:2', to: 'led1:A' }, { from: 'uno1:gnd_1', to: 'led1:K' },
        { from: 'uno1:5V', to: 'usb1:VCC' }, { from: 'uno1:gnd_1', to: 'usb1:GND' },
        { from: 'uno1:5V', to: 'ltdc1:VCC' }, { from: 'uno1:gnd_1', to: 'ltdc1:GND' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J7_READY");pinMode(2,OUTPUT);digitalWrite(2,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J7', { forMs: 9000, selectTelemetry: ['led1', 'usb1', 'ltdc1'], serialNeedle: 'J7_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const placed = await page.evaluate(() => ['txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1'].map((id) => !!document.getElementById(`comp-master-${id}`)));
    console.log('J7 placement DOM:', JSON.stringify(placed));
    expect(placed.every(Boolean)).toBe(true);
  });

  test('J8 TB6612FNG solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'tb1', type: 'openhw-tb6612fng', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'tb1:VM' }, { from: 'uno1:5V', to: 'tb1:VCC' }, { from: 'uno1:gnd_1', to: 'tb1:GND' },
        { from: 'uno1:8', to: 'tb1:STBY' }, { from: 'uno1:9', to: 'tb1:PWMA' }, { from: 'uno1:10', to: 'tb1:AIN1' },
        { from: 'uno1:gnd_1', to: 'tb1:AIN2' }, { from: 'uno1:9', to: 'tb1:PWMB' }, { from: 'uno1:10', to: 'tb1:BIN1' }, { from: 'uno1:gnd_1', to: 'tb1:BIN2' },
        { from: 'tb1:AO1', to: 'uno1:A0' }, { from: 'tb1:AO2', to: 'uno1:A1' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J8_READY");pinMode(8,OUTPUT);pinMode(9,OUTPUT);pinMode(10,OUTPUT);digitalWrite(8,HIGH);analogWrite(9,153);digitalWrite(10,HIGH);delay(300);Serial.print("TB_AO1:");Serial.println(analogRead(A0));Serial.print("TB_AO2:");Serial.println(analogRead(A1));Serial.println("J8_OK");}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J8', { forMs: 10000, selectTelemetry: ['tb1'], serialNeedle: 'J8_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J8 tb live:', JSON.stringify((verdict.liveOop || {}).tb1), 'tb custom:', JSON.stringify(custom(telem(verdict, 'tb1'))).slice(0, 300));
    expect(verdict.serial).toContain('J8_OK');
    expect(num(verdict.serial, 'TB_AO1:(\\d+)')).toBeGreaterThan(400);
    expect(num(verdict.serial, 'TB_AO2:(\\d+)')).toBeLessThan(100);
  });

  test('J9 full breadboard + resistor + LED solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'bb1', type: 'openhw-breadboard', attrs: {}, x: 400, y: 80 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 80 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 560, y: 80 },
      ],
      wires: [
        { from: 'uno1:8', to: 'bb1:1a' }, { from: 'bb1:1e', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'uno1:gnd_1' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J9_READY");pinMode(8,OUTPUT);digitalWrite(8,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J9', { forMs: 9000, selectTelemetry: ['led1', 'bb1'], serialNeedle: 'J9_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J9 led live:', JSON.stringify((verdict.liveOop || {}).led1));
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
  });

  test('J10 sensor-shield stacked LED solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'sh1', type: 'openhw-arduino-sensor-shield', attrs: {}, x: 400, y: 80 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 80 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'yellow' }, x: 560, y: 80 },
      ],
      wires: [
        { from: 'uno1:9', to: 'sh1:D2_IN' }, { from: 'sh1:S_2', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'uno1:gnd_1' },
        { from: 'uno1:5V', to: 'sh1:5V_IN' }, { from: 'uno1:gnd_1', to: 'sh1:GND1_IN' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J10_READY");pinMode(9,OUTPUT);digitalWrite(9,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J10', { forMs: 9000, selectTelemetry: ['led1', 'sh1'], serialNeedle: 'J10_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J10 led live:', JSON.stringify((verdict.liveOop || {}).led1), 'sh live:', JSON.stringify((verdict.liveOop || {}).sh1).slice(0, 300));
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
  });

  test('J11 NPN transistor + diode series LED solos', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'npn1', type: 'openhw-npn-transistor', attrs: {}, x: 360, y: 60 },
        { id: 'rb1', type: 'openhw-resistor', attrs: { value: '1000' }, x: 300, y: 60 },
        { id: 'r3', type: 'openhw-resistor', attrs: { value: '220' }, x: 440, y: 60 },
        { id: 'led2', type: 'openhw-led', attrs: { color: 'green' }, x: 520, y: 60 },
        { id: 'd1', type: 'openhw-diode', attrs: {}, x: 360, y: 200 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 300, y: 200 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 440, y: 200 },
      ],
      wires: [
        { from: 'uno1:7', to: 'rb1:p1' }, { from: 'rb1:p2', to: 'npn1:B' }, { from: 'uno1:5V', to: 'npn1:C' },
        { from: 'npn1:E', to: 'r3:p1' }, { from: 'r3:p2', to: 'led2:A' }, { from: 'led2:K', to: 'uno1:gnd_1' },
        { from: 'uno1:6', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'd1:A' }, { from: 'd1:C', to: 'uno1:gnd_1' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J11_READY");pinMode(7,OUTPUT);pinMode(6,OUTPUT);digitalWrite(6,HIGH);digitalWrite(7,LOW);delay(400);Serial.print("NPN_OFF_A:");Serial.println(analogRead(A0));digitalWrite(7,HIGH);delay(400);Serial.print("NPN_ON_E:");Serial.println(analogRead(A1));}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J11', { forMs: 10000, selectTelemetry: ['led1', 'led2', 'npn1', 'd1'], serialNeedle: 'J11_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    console.log('J11 led1(diode):', JSON.stringify((verdict.liveOop || {}).led1), 'led2(npn):', JSON.stringify((verdict.liveOop || {}).led2), 'npn:', JSON.stringify((verdict.liveOop || {}).npn1).slice(0, 300), 'diode:', JSON.stringify((verdict.liveOop || {}).d1).slice(0, 200));
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led2?.illuminated).toBe(true);
  });

  test('J12 LDR-module + photoresistor dividers track lux (pollADCChannels)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'ldr1', type: 'openhw-ldr-module', attrs: { lux: '200' }, x: 340, y: 40 },
        { id: 'ldr2', type: 'openhw-ldr-module', attrs: { lux: '200' }, x: 340, y: 120 },
        { id: 'rdiv1', type: 'openhw-resistor', attrs: { value: '10000' }, x: 420, y: 120 },
        { id: 'ph1', type: 'openhw-photoresistor', attrs: { lux: '200' }, x: 340, y: 200 },
        { id: 'rdiv2', type: 'openhw-resistor', attrs: { value: '10000' }, x: 420, y: 200 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '50' }, x: 340, y: 280 },
      ],
      wires: [
        // A0: LDR1 AO direct (reference). A1: LDR2 AO + 10k pull-up divider node.
        { from: 'uno1:5V', to: 'ldr1:VCC' }, { from: 'uno1:gnd_1', to: 'ldr1:GND' }, { from: 'ldr1:AO', to: 'uno1:A0' },
        { from: 'uno1:5V', to: 'ldr2:VCC' }, { from: 'uno1:gnd_1', to: 'ldr2:GND' }, { from: 'ldr2:AO', to: 'uno1:A1' },
        { from: 'uno1:5V', to: 'rdiv1:p1' }, { from: 'rdiv1:p2', to: 'uno1:A1' },
        // A2: photoresistor divider 5V -10k- node(A2) -photo- GND (lux 200)
        { from: 'uno1:5V', to: 'rdiv2:p1' }, { from: 'rdiv2:p2', to: 'uno1:A2' }, { from: 'uno1:A2', to: 'ph1:p2' }, { from: 'ph1:p1', to: 'uno1:gnd_1' },
        // A3: potentiometer regression (direct SIG)
        { from: 'uno1:5V', to: 'pot1:1' }, { from: 'uno1:gnd_1', to: 'pot1:2' }, { from: 'pot1:SIG', to: 'uno1:A3' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J12_READY");delay(600);Serial.print("LDR_DIRECT:");Serial.println(analogRead(A0));Serial.print("LDR_DIV:");Serial.println(analogRead(A1));Serial.print("PHOTO_DIV:");Serial.println(analogRead(A2));Serial.print("POT:");Serial.println(analogRead(A3));}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J12', { forMs: 9000, selectTelemetry: ['ldr1', 'ldr2', 'ph1', 'pot1'], serialNeedle: 'J12_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const s = verdict.serial || '';
    console.log('J12 serial:', s.slice(0, 400));
    // LDR direct lux200 -> ~200; divider (AO held by driven output) must
    // also read ~200, not the ~819 resistor-traverse artifact or 1023.
    expect(num(s, 'LDR_DIV:(\\d+)')).toBeGreaterThan(120);
    expect(num(s, 'LDR_DIV:(\\d+)')).toBeLessThan(320);
    // Photoresistor divider lux200 -> ~200, not the ~819 resistor artifact
    expect(num(s, 'PHOTO_DIV:(\\d+)')).toBeGreaterThan(120);
    expect(num(s, 'PHOTO_DIV:(\\d+)')).toBeLessThan(320);
    // Potentiometer regression: mid ~512
    expect(num(s, 'POT:(\\d+)')).toBeGreaterThan(420);
    expect(num(s, 'POT:(\\d+)')).toBeLessThan(600);
  });

  test('J13 servo telemetry priming from imported robots circuit (24-parking)', async ({ page }) => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'ble-workflows', '24-automated-parking-system.json'), 'utf8'));
    const ino = (file.projectFiles || []).find((f) => String(f.path || '').endsWith('.ino'));
    const libTxt = (file.projectFiles || []).find((f) => String(f.path || '').endsWith('library.txt'));
    await boot(page, {
      components: file.components,
      wires: file.connections,
      code: ino?.content || file.code || '',
      librariesTxt: libTxt?.content || null,
    });
    const { verdict } = await run(page, 'J13', { forMs: 12000, selectTelemetry: ['servo1'], serialNeedle: 'R24:BOOT', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const sv = telem(verdict, 'servo1');
    console.log('J13 servo custom:', JSON.stringify(custom(sv)).slice(0, 300), 'live:', JSON.stringify((verdict.liveOop || {}).servo1).slice(0, 300));
    const freq = parseFloat(String(custom(sv).frequencyHz || '0'));
    expect(freq).toBeGreaterThan(40);
  });

  test('J14 PIR motion_start/stop headless', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'pir1', type: 'wokwi-pir-motion-sensor', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:2', to: 'pir1:OUT' }, { from: 'uno1:5V', to: 'pir1:VCC' }, { from: 'uno1:gnd_1', to: 'pir1:GND' },
      ],
      code: 'int last=0;\nvoid setup(){Serial.begin(9600);Serial.println("J14_READY");pinMode(2,INPUT);}\nvoid loop(){int v=digitalRead(2);if(v!=last){Serial.print("MOTION:");Serial.println(v);last=v;}delay(100);}\n',
    });
    const { verdict } = await run(page, 'J14', {
      forMs: 14000, selectTelemetry: ['pir1'], serialNeedle: 'J14_READY', telemetryMode: 'detail',
      events: [
        { compId: 'pir1', afterMs: 3000, event: { type: 'motion_start' } },
        { compId: 'pir1', afterMs: 8000, event: { type: 'motion_stop' } },
      ],
    });
    expect(verdict.pass).toBe(true);
    console.log('J14 pir live:', JSON.stringify((verdict.liveOop || {}).pir1));
    expect(verdict.serial).toContain('MOTION:1');
    expect(verdict.serial).toContain('MOTION:0');
  });

  test('J15 T14 subset neo+595+165', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 60 },
        { id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 400, y: 40 },
        { id: 'neo2', type: 'openhw-neopixel-ring', attrs: {}, x: 400, y: 140 },
        { id: 'sr595', type: 'openhw-74hc595', attrs: {}, x: 400, y: 240 },
        { id: 'sr165', type: 'openhw-74hc165', attrs: {}, x: 400, y: 320 },
      ],
      wires: [
        { from: 'uno1:6', to: 'neo1:DIN' }, { from: 'uno1:5V', to: 'neo1:VCC' }, { from: 'uno1:gnd_1', to: 'neo1:GND' },
        { from: 'uno1:6', to: 'neo2:DIN' }, { from: 'uno1:5V', to: 'neo2:VCC' }, { from: 'uno1:gnd_1', to: 'neo2:GND' },
        { from: 'uno1:2', to: 'sr595:ser' }, { from: 'uno1:3', to: 'sr595:srclk' }, { from: 'uno1:4', to: 'sr595:rclk' },
        { from: 'uno1:5V', to: 'sr595:srclr' }, { from: 'uno1:gnd_1', to: 'sr595:oe' }, { from: 'uno1:5V', to: 'sr595:vcc' }, { from: 'uno1:gnd_1', to: 'sr595:gnd' },
        { from: 'uno1:5V', to: 'sr165:vcc' }, { from: 'uno1:gnd_1', to: 'sr165:gnd' }, { from: 'uno1:gnd_1', to: 'sr165:ce' },
        { from: 'uno1:5V', to: 'sr165:d7' }, { from: 'uno1:gnd_1', to: 'sr165:d0' },
        { from: 'sr165:q7', to: 'uno1:5' }, { from: 'uno1:6', to: 'sr165:cp' }, { from: 'uno1:7', to: 'sr165:pl' },
      ],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        'Adafruit_NeoPixel p(8,6,NEO_GRB+NEO_KHZ800);',
        'void wbit(int v){digitalWrite(2,v);delayMicroseconds(50);digitalWrite(3,HIGH);delayMicroseconds(50);digitalWrite(3,LOW);delayMicroseconds(50);}',
        'void setup(){Serial.begin(9600);Serial.println("J15_READY");',
        'p.begin();p.setPixelColor(0,p.Color(255,0,0));p.setPixelColor(1,p.Color(0,255,0));p.show();Serial.println("NEO_OK");',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(5,INPUT);',
        'int b[]={1,0,1,0,1,0,1,0};for(int i=0;i<8;i++)wbit(b[i]);digitalWrite(4,HIGH);delayMicroseconds(50);digitalWrite(4,LOW);Serial.println("595_OK");',
        'digitalWrite(7,LOW);delayMicroseconds(100);digitalWrite(7,HIGH);delay(5);Serial.print("165_Q7_FIRST:");Serial.println(digitalRead(5));',
        'Serial.println("J15_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel\n',
    });
    const { verdict } = await run(page, 'J15', { forMs: 12000, selectTelemetry: ['neo1', 'neo2', 'sr595', 'sr165'], serialNeedle: 'J15_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J15_OK');
    console.log('J15 neo1:', JSON.stringify(custom(telem(verdict, 'neo1'))).slice(0, 160), '595:', JSON.stringify((verdict.liveOop || {}).sr595));
  });

  test('J16 T14 subset LCD parallels', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 60 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 400, y: 60 },
        { id: 'lc3', type: 'openhw-lcd2004', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: 'uno1:8', to: 'lc2:RS' }, { from: 'uno1:9', to: 'lc2:E' }, { from: 'uno1:10', to: 'lc2:D4' }, { from: 'uno1:11', to: 'lc2:D5' }, { from: 'uno1:12', to: 'lc2:D6' }, { from: 'uno1:13', to: 'lc2:D7' },
        { from: 'uno1:5V', to: 'lc2:VDD' }, { from: 'uno1:gnd_1', to: 'lc2:VSS' },
        { from: 'uno1:A0', to: 'lc3:RS' }, { from: 'uno1:A1', to: 'lc3:E' }, { from: 'uno1:A2', to: 'lc3:D4' }, { from: 'uno1:A3', to: 'lc3:D5' }, { from: 'uno1:A4', to: 'lc3:D6' }, { from: 'uno1:A5', to: 'lc3:D7' },
        { from: 'uno1:5V', to: 'lc3:VDD' }, { from: 'uno1:gnd_1', to: 'lc3:VSS' },
      ],
      code: [
        '#include <LiquidCrystal.h>',
        'LiquidCrystal lcd2(8,9,10,11,12,13);',
        'LiquidCrystal lcd3(A0,A1,A2,A3,A4,A5);',
        'void setup(){Serial.begin(9600);Serial.println("J16_READY");',
        'lcd2.begin(16,2);lcd2.print("Hi1602P");Serial.println("LC2_OK");',
        'lcd3.begin(20,4);lcd3.print("Hello20x4");Serial.println("LC3_OK");',
        'Serial.println("J16_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'LiquidCrystal\n',
    });
    const { verdict } = await run(page, 'J16', { forMs: 12000, selectTelemetry: ['lc2', 'lc3'], serialNeedle: 'J16_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J16_OK');
    console.log('J16 lc2:', JSON.stringify(String(custom(telem(verdict, 'lc2')).textContent || '').slice(0, 40)), 'lc3:', JSON.stringify(String(custom(telem(verdict, 'lc3')).textContent || '').slice(0, 40)));
  });

  test('J17 T14 subset pinless placement + LED', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 400, y: 100 },
        { id: 'txt1', type: 'openhw-text', attrs: {}, x: 550, y: 60 },
        { id: 'img1', type: 'openhw-image', attrs: {}, x: 550, y: 140 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 550, y: 220 },
        { id: 'ble1', type: 'openhw-ble-network', attrs: {}, x: 550, y: 300 },
        { id: 'ltdc1', type: 'openhw-ltdc-display', attrs: {}, x: 700, y: 140 },
        { id: 'cre1', type: 'openhw-create-component', attrs: {}, x: 700, y: 240 },
      ],
      wires: [
        { from: 'uno1:2', to: 'led1:A' }, { from: 'uno1:gnd_1', to: 'led1:K' },
        { from: 'uno1:5V', to: 'usb1:VCC' }, { from: 'uno1:gnd_1', to: 'usb1:GND' },
        { from: 'uno1:5V', to: 'ltdc1:VCC' }, { from: 'uno1:gnd_1', to: 'ltdc1:GND' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J17_READY");pinMode(2,OUTPUT);digitalWrite(2,HIGH);}\nvoid loop(){delay(3000);}\n',
    });
    const { verdict } = await run(page, 'J17', { forMs: 9000, selectTelemetry: ['led1', 'usb1', 'ltdc1'], serialNeedle: 'J17_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    const placed = await page.evaluate(() => ['txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1'].map((id) => !!document.getElementById(`comp-master-${id}`)));
    console.log('J17 placement:', JSON.stringify(placed));
    expect(placed.every(Boolean)).toBe(true);
  });

  test('J18 LCD1602 parallel solo pins8-13', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:8', to: 'lc2:RS' }, { from: 'uno1:9', to: 'lc2:E' }, { from: 'uno1:10', to: 'lc2:D4' },
        { from: 'uno1:11', to: 'lc2:D5' }, { from: 'uno1:12', to: 'lc2:D6' }, { from: 'uno1:13', to: 'lc2:D7' },
        { from: 'uno1:5V', to: 'lc2:VDD' }, { from: 'uno1:gnd_1', to: 'lc2:VSS' },
      ],
      code: '#include <LiquidCrystal.h>\nLiquidCrystal lcd(8,9,10,11,12,13);\nvoid setup(){Serial.begin(9600);Serial.println("J18_READY");lcd.begin(16,2);lcd.print("Hi1602P");Serial.println("J18_OK");}\nvoid loop(){delay(3000);}\n',
      librariesTxt: 'LiquidCrystal\n',
    });
    const { verdict } = await run(page, 'J18', { forMs: 10000, selectTelemetry: ['lc2'], serialNeedle: 'J18_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J18_OK');
    console.log('J18 lc2 text:', JSON.stringify(String(custom(telem(verdict, 'lc2')).textContent || '').slice(0, 40)));
  });

  test('J19 LCD2004 parallel solo A-pins', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'lc3', type: 'openhw-lcd2004', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:A0', to: 'lc3:RS' }, { from: 'uno1:A1', to: 'lc3:E' }, { from: 'uno1:A2', to: 'lc3:D4' },
        { from: 'uno1:A3', to: 'lc3:D5' }, { from: 'uno1:A4', to: 'lc3:D6' }, { from: 'uno1:A5', to: 'lc3:D7' },
        { from: 'uno1:5V', to: 'lc3:VDD' }, { from: 'uno1:gnd_1', to: 'lc3:VSS' },
      ],
      code: '#include <LiquidCrystal.h>\nLiquidCrystal lcd(A0,A1,A2,A3,A4,A5);\nvoid setup(){Serial.begin(9600);Serial.println("J19_READY");lcd.begin(20,4);lcd.print("Hello20x4");Serial.println("J19_OK");}\nvoid loop(){delay(3000);}\n',
      librariesTxt: 'LiquidCrystal\n',
    });
    const { verdict } = await run(page, 'J19', { forMs: 10000, selectTelemetry: ['lc3'], serialNeedle: 'J19_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J19_OK');
    console.log('J19 lc3 text:', JSON.stringify(String(custom(telem(verdict, 'lc3')).textContent || '').slice(0, 40)));
  });

  test('J20 LCD1602 parallel pins7-12 (peripherals replica)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:7', to: 'lc2:RS' }, { from: 'uno1:8', to: 'lc2:E' }, { from: 'uno1:9', to: 'lc2:D4' },
        { from: 'uno1:11', to: 'lc2:D5' }, { from: 'uno1:12', to: 'lc2:D6' }, { from: 'uno1:13', to: 'lc2:D7' },
        { from: 'uno1:5V', to: 'lc2:VDD' }, { from: 'uno1:gnd_1', to: 'lc2:VSS' },
      ],
      code: '#include <LiquidCrystal.h>\nLiquidCrystal lcd(7,8,9,11,12,13);\nvoid setup(){Serial.begin(9600);Serial.println("J20_READY");lcd.begin(16,2);lcd.print("Hi1602P");Serial.println("J20_OK");}\nvoid loop(){delay(3000);}\n',
      librariesTxt: 'LiquidCrystal\n',
    });
    const { verdict } = await run(page, 'J20', { forMs: 10000, selectTelemetry: ['lc2'], serialNeedle: 'J20_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J20_OK');
  });

  test('J21 pin10 OUTPUT blink with LCD wired on D4 (no LiquidCrystal lib)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:7', to: 'lc2:RS' }, { from: 'uno1:8', to: 'lc2:E' }, { from: 'uno1:10', to: 'lc2:D4' },
        { from: 'uno1:11', to: 'lc2:D5' }, { from: 'uno1:12', to: 'lc2:D6' }, { from: 'uno1:13', to: 'lc2:D7' },
        { from: 'uno1:5V', to: 'lc2:VDD' }, { from: 'uno1:gnd_1', to: 'lc2:VSS' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J21_READY");pinMode(10,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);}\nvoid loop(){digitalWrite(10,HIGH);digitalWrite(7,HIGH);digitalWrite(8,HIGH);delay(200);digitalWrite(10,LOW);digitalWrite(7,LOW);digitalWrite(8,LOW);Serial.println("J21_TICK");delay(800);}\n',
    });
    const { verdict } = await run(page, 'J21', { forMs: 9000, selectTelemetry: ['lc2'], serialNeedle: 'J21_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(verdict.serial).toContain('J21_TICK');
  });

  test('J3 HX711_50 solo', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
        { id: 'hx2', type: 'openhw-hx711_50', attrs: { load: '2.5' }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'hx2:VCC' }, { from: 'uno1:gnd_1', to: 'hx2:GND' }, { from: 'hx2:DT', to: 'uno1:2' }, { from: 'hx2:SCK', to: 'uno1:3' },
      ],
      code: 'long readHX(){unsigned long t0=millis();while(digitalRead(2)==HIGH){if(millis()-t0>3000){Serial.println("HX_TIMEOUT");return -1;}}long v=0;for(int i=0;i<24;i++){digitalWrite(3,HIGH);delayMicroseconds(10);v=(v<<1)|digitalRead(2);digitalWrite(3,LOW);delayMicroseconds(10);}digitalWrite(3,HIGH);delayMicroseconds(10);digitalWrite(3,LOW);return v;}\nvoid setup(){Serial.begin(9600);Serial.println("J3_READY");pinMode(3,OUTPUT);pinMode(2,INPUT);delay(500);}\nvoid loop(){Serial.print("HX50:");Serial.println(readHX());delay(1500);}\n',
    });
    const { verdict } = await run(page, 'J3', { forMs: 12000, selectTelemetry: ['hx2'], serialNeedle: 'J3_READY', telemetryMode: 'detail' });
    expect(verdict.pass).toBe(true);
    expect(num(verdict.serial, 'HX50:(\\d+)')).toBeGreaterThan(1000);
    expect(num(verdict.serial, 'HX50:(\\d+)')).toBeLessThan(1100);
  });
});
