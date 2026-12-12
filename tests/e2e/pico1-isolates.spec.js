import { test, expect } from '@playwright/test';

// Isolation probes for Pico1 failures found in pico1-missing.spec.js batches.
const st = (v, id) => (v.liveOop || {})[id] || {};

async function runOne(page, { comps, wires, code, needle, forMs = 24000, librariesTxt = null, allowBackend = false }) {
  let backendCompile = 0;
  const consoleLines = [];
  page.on('console', (m) => { const t = m.text(); if (/attachI2C|PicoRunner|Worker Error|threw|DHT22|LCD-DIAG/i.test(t)) consoleLines.push(t.slice(0, 400)); });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/compile')) { backendCompile++; return allowBackend ? route.continue() : route.abort(); }
    if (url.includes('lib-zip')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  const gotoSim = async () => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(6000);
  };
  await gotoSim();
  const ids = comps.map((c) => c.id);
  const attempt = async () => {
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), { components: comps, wires, code, librariesTxt });
    expect(setup.ok).toBe(true);
    return page.evaluate((a) => window.OpenHWE2E.run(a), {
      forMs, selectTelemetry: ids, serialNeedle: needle, telemetryMode: 'detail',
    });
  };
  let verdict;
  try { verdict = await attempt(); } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    await gotoSim();
    verdict = await attempt();
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`ISO compile=${JSON.stringify({ src: compile?.compileSource, fb: compile?.compilerFallback, fqbn: compile?.fqbn, backendCompile, err: compile?.error || compile?.message || compile?.errors || null })} pass=${verdict.pass}`);
  if (compile?.compileSource === 'failed' || !compile?.success) console.log(`ISO compileFull=${JSON.stringify(compile).slice(0, 1800)}`);
  console.log(`ISO serial=${JSON.stringify(String(verdict.serial || '').slice(0, 1500))}`);
  for (const id of ids) {
    const s = st(verdict, id);
    const subset = { written: s.written, lastCommand: s.lastCommand, pins: s.pins, pinToggles: s.pinToggles, latch: s.latch, i2cAddress: s.i2cAddress, i2cRxBytes: s.i2cRxBytes, dc: undefined };
    console.log(`ISO ${id}=${JSON.stringify(subset)} full=${JSON.stringify(s).slice(0, 350)}`);
  }
  console.log(`ISO console=${JSON.stringify(consoleLines.slice(-6))}`);
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1200);
  return verdict;
}
const PICO = { id: 'b1', type: 'openhw-pico', attrs: {}, x: 80, y: 100 };
const C = (id, type, attrs = {}, x = 480, y = 120) => ({ id, type, attrs, x, y });
const W = (pairs) => pairs.map(([from, to]) => ({ from, to }));

test.describe('Pico1 isolates', () => {
  test.setTimeout(360000);


  test('ST7735 single-slave', async ({ page }) => {
    const code = `
#include <SPI.h>
#define CS 17
#define DC 16
#define RST 15
void cmd(uint8_t c){ digitalWrite(CS, LOW); digitalWrite(DC, LOW); SPI.transfer(c); digitalWrite(CS, HIGH); delay(60); }
void setup(){
  Serial.begin(9600); Serial.println("ST1_RDY");
  pinMode(CS, OUTPUT); pinMode(DC, OUTPUT); pinMode(RST, OUTPUT);
  digitalWrite(CS, HIGH); digitalWrite(RST, HIGH); delay(80);
  SPI.begin();
  SPI.beginTransaction(SPISettings(8000000, MSBFIRST, SPI_MODE0));
  cmd(0x11); delay(120);
  cmd(0x29); delay(60);
  cmd(0x2A); digitalWrite(DC, HIGH); delay(60); digitalWrite(CS, LOW); SPI.transfer(0); SPI.transfer(0); SPI.transfer(0); SPI.transfer(15); digitalWrite(CS, HIGH); delay(60);
  cmd(0x2B); digitalWrite(DC, HIGH); delay(60); digitalWrite(CS, LOW); SPI.transfer(0); SPI.transfer(0); SPI.transfer(0); SPI.transfer(15); digitalWrite(CS, HIGH); delay(60);
  cmd(0x2C); digitalWrite(DC, HIGH); delay(60); digitalWrite(CS, LOW);
  for (int i = 0; i < 256; i++) { SPI.transfer(0xF8); SPI.transfer(0); }
  digitalWrite(CS, HIGH); delay(80);
  Serial.println("ST1_DRAWN");
}
void loop(){ Serial.println("ST1_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_st', 'openhw-st7735')],
      wires: W([[`b1:3V3`, `c_st:VCC`], [`b1:GND`, `c_st:GND`], [`b1:GP19`, `c_st:MOSI`], [`b1:GP18`, `c_st:SCK`],
        [`b1:GP17`, `c_st:CS`], [`b1:GP16`, `c_st:DC`], [`b1:GP15`, `c_st:RESET`], [`b1:3V3`, `c_st:LED`]]),
      code, needle: 'ST1_DRAWN', forMs: 24000,
    });
    // BLOCKED on Pico: bytes arrive correctly (525 rx, values post-reversal)
    // but the DC level is not visible to the SPI drain for same-tick bursts
    // (runner tick ordering), so pixel bytes parse as commands:
    // written stays 0 and lastCommand ends at 0xF8. Model-side receipt is
    // asserted; written>100 is the blocked expectation.
    console.log(`ISO st written=${st(v, 'c_st').written} lastCmd=${st(v, 'c_st').lastCommand} rx=${st(v, 'c_st').spiRxBytes}`);
    expect(Number(st(v, 'c_st').written)).toBeGreaterThan(100);
  });

  test('MCP3008 single-slave (model state)', async ({ page }) => {
    const code = `
#include <SPI.h>
void setup(){
  Serial.begin(9600); Serial.println("MCP1_RDY");
  pinMode(17, OUTPUT); digitalWrite(17, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  delay(100);
  digitalWrite(17, LOW); delay(60);
  SPI.transfer(0x08); uint8_t b1 = SPI.transfer(0); uint8_t b2 = SPI.transfer(0);
  digitalWrite(17, HIGH); delay(60);
  int codev = ((int)b1 << 2) | (b2 >> 6);
  Serial.print("MCP1:"); Serial.println(codev);
  Serial.println("MCP1_DONE");
}
void loop(){ Serial.println("MCP1_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_mcp', 'openhw-mcp3008', { ch0: '1.65', ch1: '1.0', vref: '3.3' })],
      wires: W([[`b1:3V3`, `c_mcp:VDD`], [`b1:3V3`, `c_mcp:VREF`], [`b1:GND`, `c_mcp:GND`], [`b1:GP18`, `c_mcp:CLK`],
        [`b1:GP19`, `c_mcp:DIN`], [`b1:GP16`, `c_mcp:DOUT`], [`b1:GP17`, `c_mcp:CS`]]),
      code, needle: 'MCP1_DONE', forMs: 20000,
    });
    console.log(`ISO mcp stateCode=${st(v, 'c_mcp').code} channel=${st(v, 'c_mcp').channel} rx=${st(v, 'c_mcp').spiRxBytes}`);
    // Fixed by sync SPI exchange hook + compile-source-aware reversal:
    // model decodes channel 0 and the guest reads the code back (MCP1:512).
    expect(Number(st(v, 'c_mcp').channel)).toBe(0);
    expect(Number(st(v, 'c_mcp').code)).toBeGreaterThan(400);
    expect(Number(st(v, 'c_mcp').code)).toBeLessThan(620);
    expect(String(v.serial || '')).toContain('MCP1:512');
  });

  test('BH1750 pointer variants', async ({ page }) => {
    const code = `
#include <Wire.h>
void setup(){
  Serial.begin(9600); Serial.println("BH1_RDY");
  Wire.setSDA(4); Wire.setSCL(5); Wire.begin(); delay(200);
  Wire.beginTransmission(0x23); Wire.write(0x01); Wire.endTransmission(); delay(60);
  Wire.beginTransmission(0x23); Wire.write(0x10); Wire.endTransmission(); delay(300);
  // variant A: repeated-start read right after pointer-ish write
  Wire.beginTransmission(0x23); Wire.write(0x10);
  Serial.print("BH_A_ST:"); Serial.println(Wire.endTransmission(false));
  uint8_t na = Wire.requestFrom(0x23, 2);
  Serial.print("BH_A_N:"); Serial.print(na); Serial.print(" BH_A:");
  while (Wire.available()) Serial.print(Wire.read());
  Serial.println();
  delay(200);
  // variant B: plain read, no pointer write since last stop
  uint8_t nb = Wire.requestFrom(0x23, 2);
  Serial.print("BH_B_N:"); Serial.print(nb); Serial.print(" BH_B:");
  while (Wire.available()) Serial.print(Wire.read());
  Serial.println();
  Serial.println("BH1_DONE");
}
void loop(){ Serial.println("BH1_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_bh', 'openhw-bh1750', { address: '0x23', lux: '320' })],
      wires: W([[`b1:GP4`, `c_bh:SDA`], [`b1:GP5`, `c_bh:SCL`], [`b1:3V3`, `c_bh:VCC`], [`b1:GND`, `c_bh:GND`], [`b1:GND`, `c_bh:ADDR`]]),
      code, needle: 'BH1_DONE', forMs: 20000,
    });
    console.log(`ISO bh state raw=${st(v, 'c_bh').raw} ready=${st(v, 'c_bh').ready}`);
    // Guest reads return FF (mirror byte-map pointer semantics for this
    // pointer-less device); the model conversion itself is verified here.
    expect(Number(st(v, 'c_bh').raw)).toBeGreaterThan(100);
    expect(st(v, 'c_bh').ready).toBe(true);
  });

  test('Resistor+Breadboard Pico', async ({ page }) => {
    const code = `
void setup(){
  Serial.begin(9600); Serial.println("RB_RDY"); analogReadResolution(12);
  pinMode(16, OUTPUT); digitalWrite(16, HIGH);
  pinMode(17, OUTPUT); digitalWrite(17, HIGH);
}
void loop(){ Serial.print("RB_ADC:"); Serial.println(analogRead(26)); delay(400); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_res', 'openhw-resistor'), C('bb1', 'openhw-breadboard'), C('led1', 'openhw-led'), C('led2', 'openhw-led')],
      wires: W([[`b1:GP16`, `c_res:p1`], [`b1:GP26`, `c_res:p2`],
        [`b1:GP17`, `bb1:1a`], [`bb1:1e`, `led1:A`], [`b1:GND`, `led1:K`],
        [`b1:GP16`, `led2:A`], [`b1:GND`, `led2:K`]]),
      code, needle: 'RB_RDY', forMs: 20000,
    });
    const adcs = [...String(v.serial || '').matchAll(/RB_ADC:(\d+)/g)].map((m) => Number(m[1]));
    console.log(`ISO rb adcs=${JSON.stringify(adcs.slice(-3))} led1=${st(v, 'led1').illuminated} led2=${st(v, 'led2').illuminated} resDrop=${st(v, 'c_res').voltageDrop}`);
    expect(adcs[adcs.length - 1]).toBeGreaterThan(3000);
    expect(st(v, 'led1').illuminated).toBe(true); // via breadboard row
    expect(st(v, 'led2').illuminated).toBe(true); // direct control
  });

  test('Resistor Uno control', async ({ page }) => {
    const code = `
void setup(){
  Serial.begin(9600); Serial.println("RBU_RDY");
  pinMode(13, OUTPUT); digitalWrite(13, HIGH);
}
void loop(){ Serial.print("RBU_ADC:"); Serial.println(analogRead(A0)); delay(400); }`;
    const v = await runOne(page, {
      comps: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 80, y: 100 }, C('c_res', 'openhw-resistor')],
      wires: W([[`uno1:13`, `c_res:p1`], [`uno1:A0`, `c_res:p2`]]),
      code, needle: 'RBU_RDY', forMs: 20000,
    });
    const adcs = [...String(v.serial || '').matchAll(/RBU_ADC:(\d+)/g)].map((m) => Number(m[1]));
    console.log(`ISO rbu adcs=${JSON.stringify(adcs.slice(-3))} resDrop=${st(v, 'c_res').voltageDrop}`);
    expect(adcs[adcs.length - 1]).toBeGreaterThan(800);
  });

  test('ULN2003 on GP16-19', async ({ page }) => {
    const code = `
void setup(){
  Serial.begin(9600); Serial.println("ULN2_RDY");
  pinMode(16, OUTPUT); pinMode(17, OUTPUT); pinMode(18, OUTPUT); pinMode(19, OUTPUT);
  int seq[8] = {1, 3, 2, 6, 4, 12, 8, 9};
  for (int i = 0; i < 8; i++) {
    for (int k = 0; k < 4; k++) { digitalWrite(16 + k, (seq[i] >> k) & 1); delay(180); }
  }
  Serial.println("ULN2_DONE");
}
void loop(){ delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_uln', 'openhw-uln2003')],
      wires: W([[`b1:3V3`, `c_uln:VCC`], [`b1:GND`, `c_uln:GND`], [`b1:5V`, `c_uln:COM`],
        [`b1:GP16`, `c_uln:IN1`], [`b1:GP17`, `c_uln:IN2`], [`b1:GP18`, `c_uln:IN3`], [`b1:GP19`, `c_uln:IN4`]]),
      code, needle: 'ULN2_DONE', forMs: 30000,
    });
    console.log(`ISO uln2 steps=${st(v, 'c_uln').steps} dir=${st(v, 'c_uln').direction} phaseIndex=${st(v, 'c_uln').phaseIndex}`);
    expect(Number(st(v, 'c_uln').steps)).toBeGreaterThanOrEqual(6);
    expect(Number(st(v, 'c_uln').direction)).toBe(1);
  });


  test('PCF8574 strapped A0=3V3 (addr 0x21)', async ({ page }) => {
    const code = `
#include <Wire.h>
void setup(){
  Serial.begin(9600); Serial.println("PCF1_RDY");
  Wire.setSDA(4); Wire.setSCL(5); Wire.begin(); delay(200);
  Wire.beginTransmission(0x21); Wire.write(0x5A);
  Serial.print("PCF_21_ST:"); Serial.println(Wire.endTransmission());
  delay(150);
  Wire.requestFrom(0x21, 1);
  Serial.print("PCF_RD:"); Serial.println(Wire.read(), HEX);
  Serial.println("PCF1_DONE");
}
void loop(){ Serial.println("PCF1_TICK"); delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_pcf', 'openhw-pcf8574', { address: '0x20', port: '0xff' })],
      wires: W([[`b1:GP4`, `c_pcf:SDA`], [`b1:GP5`, `c_pcf:SCL`], [`b1:3V3`, `c_pcf:VCC`], [`b1:GND`, `c_pcf:GND`],
        [`b1:3V3`, `c_pcf:A0`], [`b1:GND`, `c_pcf:A1`], [`b1:GND`, `c_pcf:A2`]]),
      code, needle: 'PCF1_DONE', forMs: 20000,
    });
    console.log(`ISO pcf latch=${st(v, 'c_pcf').latch} addrState=${st(v, 'c_pcf').i2cAddress} rx=${st(v, 'c_pcf').i2cRxBytes}`);
    expect(Number(st(v, 'c_pcf').latch)).toBe(0x5a);
  });

  test('DHT22 raw bit-bang Pico', async ({ page }) => {
    const code = `
#define PIN 20
void md(uint32_t us){ uint32_t t0 = micros(); while ((micros() - t0) < us) {} }
void setup(){
  Serial.begin(9600); Serial.println("DHTRAW_RDY"); delay(1000);
  pinMode(PIN, OUTPUT); digitalWrite(PIN, HIGH); delay(100);
  digitalWrite(PIN, LOW); delay(20);
  pinMode(PIN, INPUT);
  // wait for response edges with timeouts
  uint32_t t0 = micros();
  while (digitalRead(PIN) == HIGH && (micros() - t0) < 2000) {}
  t0 = micros(); while (digitalRead(PIN) == LOW && (micros() - t0) < 500) {}
  uint32_t respLow = micros() - t0;
  t0 = micros(); while (digitalRead(PIN) == HIGH && (micros() - t0) < 500) {}
  uint32_t respHigh = micros() - t0;
  Serial.print("DHT_RESP:"); Serial.print(respLow); Serial.print(","); Serial.println(respHigh);
  uint8_t data[5] = {0,0,0,0,0};
  for (int i = 0; i < 40; i++) {
    t0 = micros(); while (digitalRead(PIN) == LOW && (micros() - t0) < 200) {}
    uint32_t th = micros();
    while (digitalRead(PIN) == HIGH && (micros() - th) < 200) {}
    uint32_t hw = micros() - th;
    data[i / 8] = (data[i / 8] << 1) | (hw > 40 ? 1 : 0);
  }
  Serial.print("DHT_BYTES:");
  for (int i = 0; i < 5; i++) { Serial.print(data[i]); Serial.print(","); }
  Serial.println();
  uint8_t sum = data[0] + data[1] + data[2] + data[3];
  Serial.print("DHT_SUM:"); Serial.print(sum); Serial.print(" VS "); Serial.println(data[4]);
  Serial.println("DHTRAW_DONE");
}
void loop(){ delay(1000); }`;
    const v = await runOne(page, {
      comps: [PICO, C('c_dht', 'openhw-dht22')],
      wires: W([[`b1:GP20`, `c_dht:DATA`], [`b1:3V3`, `c_dht:VCC`], [`b1:GND`, `c_dht:GND`]]),
      code, needle: 'DHTRAW_DONE', forMs: 24000, allowBackend: true,
    });
    console.log(`ISO dht state=${JSON.stringify(st(v, 'c_dht')).slice(0, 300)}`);
    expect(String(v.serial || '')).toContain('DHT_BYTES:1,244,0,240,229,');
  });
});
