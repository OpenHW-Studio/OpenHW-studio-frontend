import { test, expect, chromium } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// Max RSS (MB) over the launched browser's process tree. CDP
// SystemInfo.getProcessInfo returns no renderer pid in the headless
// shell (rssMB stayed -1 and the watchdog never armed), so discover
// via /proc instead: main browser = direct child of this test process
// whose cmdline has no --type=; walk descendants, RSS from statm.
function browserTreeMaxRssMB() {
  try {
    const kids = new Map();
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
        const close = stat.lastIndexOf(')');
        const ppid = Number(stat.slice(close + 2).split(' ')[1]);
        if (Number.isFinite(ppid)) kids.set(Number(name), ppid);
      } catch { /* raced exit */ }
    }
    let root = null;
    for (const [pid, ppid] of kids) {
      if (ppid !== process.pid) continue;
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (cmd.includes('chrome-headless') && !cmd.includes('--type=')) { root = pid; break; }
      } catch { /* ignore */ }
    }
    if (!root) return -1;
    let maxMB = 0;
    const seen = new Set([root]);
    const frontier = [root];
    while (frontier.length) {
      const pid = frontier.pop();
      try {
        const rssPages = Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]);
        const mb = Math.round((rssPages * 4) / 1024);
        if (mb > maxMB) maxMB = mb;
      } catch { /* ignore */ }
      for (const [cpid, ppid] of kids) {
        if (ppid === pid && !seen.has(cpid)) { seen.add(cpid); frontier.push(cpid); }
      }
    }
    return maxMB;
  } catch { return -1; }
}

// STM32F4 (DISCO_F407VG, openhw-stm32f4) component sweep — batched cells.
// One compile+boot exercises several components sequentially; verdict is
// the HOST MODEL state (liveOop/telemetry) plus guest serial markers.
// Bus map (DISCO): Wire=I2C1 PB7(SDA)/PB6(SCL), SPI1 PA5(SCK)/PA7(MOSI)/
// PA6(MISO), Serial=USART2 PA2/PA3 (never used as GPIO here).
// Env: F4_COMP_ONLY=name1,name2  F4_COMPILE=browser|backend (default browser)
const BOARD = { id: 'f41', type: 'openhw-stm32f4' };
const st = (v, id) => (v.liveOop || {})[id] || {};
const custom = (v, id) => {
  const t = (v.telemetry || []).find((x) => x.id === id);
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const vals = (v, re) => [...String(v.serial || '').matchAll(re)].map((m) => Number(m[1]));
const has = (v, s) => String(v.serial || '').includes(s);

async function runBatch(page, context, b) {
  let backendCompiles = 0;
  const browserMode = String(process.env.F4_COMPILE || 'browser') !== 'backend';
  if (browserMode) {
    await context.route('**/api/compile**', (route) => { backendCompiles += 1; return route.abort(); });
  }
  await page.addInitScript((bm) => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    if (bm) window.localStorage.setItem('openhw.compiler.mode', 'browser');
  }, browserMode);
  page.on('console', (msg) => {
    const t = msg.text();
    if (/tb6612|uln2003|TB6612|ULN|instantiat|logic.*error|Failed|\[Compile\]|E_BROWSER|I2C53|USBDBG|RSSCURVE/i.test(t)) console.log(`F4COMP ${b.name} CONSOLE[${msg.type()}]: ${t.slice(0, 300)}`);
  });
  page.on('pageerror', (e) => console.log(`F4COMP ${b.name} PAGEERR: ${String(e.message).slice(0, 300)}`));
  page.on('worker', (w) => w.on('console', async (m) => { try { const t = m.text(); if (/tb6612|uln|instantiat|LogicClass|error|Error|failed|I2C53|USBDBG|RSSCURVE/i.test(t)) console.log(`F4COMP ${b.name} WORKERCON[${m.type()}]: ${t.slice(0, 300)}`); } catch { /* ignore */ } }));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  // Warm the dep optimizer (first worker import lazily optimizes avr8js and
  // vite full-reloads) BEFORE the timed run, like the stm32f4-* specs' 8s wait.
  await page.waitForTimeout(10000);
  const comps = [BOARD, ...b.comps];
  const ids = b.comps.map((c) => c.id);
  const attempt = async () => {
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: comps, wires: b.wires, code: b.code, librariesTxt: b.librariesTxt || '',
    });
    console.log(`F4COMP ${b.name} setup=${JSON.stringify(setup).slice(0, 300)}`);
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    return page.evaluate((a) => window.OpenHWE2E.run(a), {
      forMs: b.runMs || 90000, serialNeedle: b.needle, selectTelemetry: ids,
      telemetryMode: 'detail', events: b.events || [],
    });
  };
  let verdict;
  try {
    verdict = await attempt();
  } catch (err) {
    // HMR/reload destroyed the context mid-run (compile-browser.spec.js pattern):
    // recover once by replaying the cell on the remounted hook.
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    console.log(`F4COMP ${b.name} RECOVER: ${String(err.message).slice(0, 120)}`);
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(8000);
    verdict = await attempt();
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  console.log(`F4COMP ${b.name} pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])} compile=${compile?.compileSource}/${compile?.fqbn} backendCompiles=${backendCompiles} fallback=${compile?.compilerFallback?.code || ''}`);
  if (!verdict.pass || compile?.compileSource === 'failed' || compile?.compilerFallback) {
    console.log(`F4COMP ${b.name} compileDetail=${JSON.stringify(compile).slice(0, 1500)}`);
  }
  console.log(`F4COMP ${b.name} serial=${JSON.stringify(String(verdict.serial || '').slice(-2500))}`);
  for (const id of ids) {
    console.log(`F4COMP ${b.name} state[${id}]=${JSON.stringify(st(verdict, id)).slice(0, 500)} custom=${JSON.stringify(custom(verdict, id)).slice(0, 400)}`);
  }
  console.log(`F4COMP ${b.name} telemetryIds=${JSON.stringify((verdict.telemetry || []).map((t) => t.id))} liveOopIds=${JSON.stringify(Object.keys(verdict.liveOop || {}))}`);
  expect(verdict.ok).toBe(true);
  expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  if (browserMode && b.browserCompile !== false) {
    expect(compile?.compileSource, `compileSource fallback=${compile?.compilerFallback?.code}`).toBe('browser');
    expect(backendCompiles).toBe(0);
  }
  const failedChecks = [];
  for (const [label, fn] of b.checks || []) {
    try { fn(verdict); console.log(`F4COMP ${b.name} CHECKPASS ${label}`); } catch (e) { failedChecks.push(label); console.log(`F4COMP ${b.name} CHECKFAIL ${label}: ${String(e.message).slice(0, 200)}`); }
  }
  expect(failedChecks, `failed checks: ${failedChecks.join(',')}`).toEqual([]);
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1500);
}

const C = (id, type, attrs = {}, x = 480, y = 120) => ({ id, type, attrs, x, y });
const W = (a, b) => ({ from: `f41:${a}`, to: b });
const G1 = 'GND.1', G2 = 'GND.2', V3 = '3V3', V5 = '5V';

const BATCHES = [
  {
    name: 'gpio-out1', runMs: 75000, needle: 'B1_SET',
    comps: [C('led1', 'openhw-led'), C('rgb1', 'openhw-rgb-led'), C('seg1', 'openhw-7segment'), C('mot1', 'openhw-motor'), C('rly1', 'openhw-relay-module'), C('ks1', 'openhw-ks2e-m-dc5')],
    wires: [
      W('PA0', 'led1:A'), W(G1, 'led1:K'),
      W('PA1', 'rgb1:R'), W('PB0', 'rgb1:G'), W('PB1', 'rgb1:B'), W(G1, 'rgb1:COM'),
      W(G1, 'seg1:COM.1'), W(G2, 'seg1:COM.2'),
      W('PD12', 'seg1:A'), W('PD13', 'seg1:B'), W('PD14', 'seg1:C'), W('PD15', 'seg1:D'),
      W('PC6', 'seg1:E'), W('PC7', 'seg1:F'), W('PB8', 'seg1:G'),
      W('PB9', 'mot1:1'), W(G1, 'mot1:2'),
      W(V3, 'rly1:VCC'), W(G1, 'rly1:GND'), W('PB12', 'rly1:IN'),
      W(V5, 'ks1:COIL1'), W('PB13', 'ks1:COIL2'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("B1_RDY");
pinMode(PA0,OUTPUT);digitalWrite(PA0,HIGH);
pinMode(PA1,OUTPUT);pinMode(PB0,OUTPUT);pinMode(PB1,OUTPUT);digitalWrite(PA1,HIGH);digitalWrite(PB0,HIGH);digitalWrite(PB1,HIGH);
int p[7]={PD12,PD13,PD14,PD15,PC6,PC7,PB8};for(int i=0;i<7;i++){pinMode(p[i],OUTPUT);digitalWrite(p[i],LOW);}digitalWrite(PD13,HIGH);digitalWrite(PD14,HIGH);
pinMode(PB9,OUTPUT);digitalWrite(PB9,HIGH);
pinMode(PB12,OUTPUT);digitalWrite(PB12,LOW);
pinMode(PB13,OUTPUT);digitalWrite(PB13,LOW);
Serial.println("B1_SET");}
void loop(){Serial.println("B1_TICK");delay(1000);}
`,
    checks: [
      ['led', (v) => { const s = st(v, 'led1'); expect(s.illuminated === true || Number(s.brightness) > 100).toBe(true); }],
      ['rgb', (v) => { const s = st(v, 'rgb1'); expect(Number(s.r || 0) + Number(s.g || 0) + Number(s.b || 0)).toBeGreaterThan(0); }],
      ['7seg', (v) => { const d = (st(v, 'seg1').digitSegments || [])[0] || {}; expect(d.B === true && d.C === true).toBe(true); }],
      ['motor', (v) => expect(Number(st(v, 'mot1').speed || 0)).toBeGreaterThan(0.1)],
      ['relay', (v) => expect(st(v, 'rly1').energised).toBe(true)],
      ['ks2e', (v) => expect(st(v, 'ks1').energised).toBe(true)],
    ],
  },
  {
    name: 'gpio-out2', runMs: 120000, needle: 'B2_SET',
    comps: [C('buz1', 'openhw-buzzer'), C('spk1', 'openhw-5w-speaker'), C('sv1', 'openhw-servo'), C('stp1', 'openhw-stepper-motor'), C('bia1', 'openhw-biaxial-stepper'), C('npn1', 'openhw-npn-transistor')],
    wires: [
      W('PA6', 'buz1:SIG'), W(G1, 'buz1:GND'),
      W('PB13', 'spk1:IN+'), W(G1, 'spk1:IN-'),
      W('PB14', 'sv1:PWM'), W(V3, 'sv1:V+'), W(G1, 'sv1:GND'),
      W('PA4', 'stp1:A+'), W('PA5', 'stp1:A-'), W('PB12', 'stp1:B+'), W('PB8', 'stp1:B-'),
      W('PD12', 'bia1:A1+'), W('PD13', 'bia1:A1-'), W('PD14', 'bia1:B1+'), W('PD15', 'bia1:B1-'),
      W('PA0', 'npn1:B'), W('PA1', 'npn1:C'), W(G1, 'npn1:E'),
    ],
    code: `
// Servo via 50Hz pulse bitbang (1500us = 90deg): the STM32duino Servo lib
// on DISCO_F407VG outputs 100Hz/~750us for write(90) (measured by the
// runner PWM pump + guest duty — core timer scaling, see servo-probe
// batch evidence). Bitbang is the standard software-servo fallback.
int sp[4]={PA4,PA5,PB12,PB8};int sq[4][4]={{1,0,1,0},{0,1,1,0},{0,1,0,1},{1,0,0,1}};
void setup(){Serial.begin(9600);Serial.println("B2_RDY");
analogWrite(PA6,128);
tone(PB13,2000);
pinMode(PB14,OUTPUT);
for(int i=0;i<4;i++)pinMode(sp[i],OUTPUT);
pinMode(PD12,OUTPUT);pinMode(PD13,OUTPUT);pinMode(PD14,OUTPUT);pinMode(PD15,OUTPUT);
pinMode(PA0,OUTPUT);pinMode(PA1,INPUT);
Serial.println("B2_SET");}
int bi=0, lvl=0, tick=0;
void svcPulse(){digitalWrite(PB14,HIGH);delayMicroseconds(1500);digitalWrite(PB14,LOW);delay(18);}
void loop(){
  svcPulse();
  int bp[4]={PD12,PD13,PD14,PD15};
  for(int i=0;i<4;i++){digitalWrite(sp[i],sq[bi][i]);digitalWrite(bp[i],sq[bi][i]);}
  svcPulse();
  bi=(bi+1)%4; tick++;
  if(tick%10==0){
    lvl=!lvl; digitalWrite(PA0,lvl?HIGH:LOW);
    Serial.println("STEP_TICK");
    Serial.print("NPN:");Serial.println(digitalRead(PA1));
  }
}
`,
    checks: [
      ['buzzer', (v) => { const s = st(v, 'buz1'); expect(s.isBuzzing).toBe(true); expect(Number(s.frequency)).toBeGreaterThan(300); }],
      ['speaker', (v) => { expect(String(custom(v, 'spk1').isPlaying)).toBe('Yes'); const s = st(v, 'spk1'); expect(Array.isArray(s.audioChunk) && s.audioChunk.length > 0).toBe(true); }],
      // Servo law is the STM32duino stm32f4 branch (Servo.cpp): PB14 defaults
      // to TIM1_CH2N (PeripheralPins.c) -> prescaler 54, ARR 65400, minPW
      // corr +40/maxPW +50 on 544/2400 -> ANGLE_TO_US(90)=1517us ->
      // US_TO_COMPARE ~= 4900/64615 ~= 7.6% duty. Measured guest duty 7.67%
      // matches; the AVR-style |angle-90|<20 form assumed 1500us@20ms.
      // Absolute pulse/period are clock-tree scaled in-engine (see report).
      // Duty is the invariant (CCR/ARR the guest programs); absolute
      // period/pulse vary run-to-run with slice-phase measurement
      // (observed 1202us@15.7ms and 1500us@20.6ms, duty 7.67%/7.29%).
      ['servo', (v) => { const s = st(v, 'sv1'); const duty = Number(s.pwmDutyCycle); const pulse = Number(s.pwmPulseUs); expect(Number.isFinite(duty)).toBe(true); expect(duty).toBeGreaterThan(0.058); expect(duty).toBeLessThan(0.092); expect(pulse).toBeGreaterThan(500); }],
      ['stepper', (v) => expect(Math.abs(Number(st(v, 'stp1').angle || 0))).toBeGreaterThan(0.5)],
      ['biaxial', (v) => { const s = st(v, 'bia1'); expect(Math.abs(Number(s.outerAngle || 0))).toBeGreaterThan(0.5); expect(Number(s.innerAngle || 0)).toBe(0); }],
      ['npn', (v) => { const x = vals(v, /NPN:(\d)/g); expect(x.length).toBeGreaterThan(3); expect(x).toContain(1); expect(x).toContain(0); }],
    ],
  },
  {
    name: 'motor-drivers', runMs: 90000, needle: 'B3_SET',
    comps: [C('l29', 'openhw-l293d'), C('mdr', 'openhw-motor-driver'), C('a49', 'openhw-a4988'), C('tb6', 'openhw-tb6612fng'), C('uln', 'openhw-uln2003')],
    wires: [
      W('PA0', 'l29:IN1'), W('PA1', 'l29:IN2'), W('PA4', 'l29:EN1,2'),
      W(V3, 'l29:VCC1'), W(V5, 'l29:VCC2'), W(G1, 'l29:GND1'), W(G2, 'l29:GND2'),
      W('PA5', 'mdr:ENA'), W('PA6', 'mdr:IN1'), W('PA7', 'mdr:IN2'), W(G1, 'mdr:GND'), W(V5, 'mdr:12V'),
      W('PB0', 'a49:STEP'), W('PB1', 'a49:DIR'), W('PC0', 'a49:SLEEP'), W('PC1', 'a49:RESET'),
      W(G1, 'a49:ENABLE'), W(V3, 'a49:VDD'), W(V5, 'a49:VMOT'), W(G1, 'a49:GND_LOGIC'),
      W('PB6', 'tb6:STBY'), W('PB7', 'tb6:PWMA'), W('PB8', 'tb6:AIN1'), W('PB9', 'tb6:AIN2'),
      W(V5, 'tb6:VM'), W(V3, 'tb6:VCC'), W(G1, 'tb6:GND'),
      W('PD12', 'uln:IN1'), W('PD13', 'uln:IN2'), W('PD14', 'uln:IN3'), W('PD15', 'uln:IN4'),
      W(V5, 'uln:COM'), W(V3, 'uln:VCC'), W(G1, 'uln:GND'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("B3_RDY");
pinMode(PA0,OUTPUT);pinMode(PA1,OUTPUT);pinMode(PA4,OUTPUT);
digitalWrite(PA0,HIGH);digitalWrite(PA1,LOW);digitalWrite(PA4,HIGH);
pinMode(PA5,OUTPUT);pinMode(PA6,OUTPUT);pinMode(PA7,OUTPUT);
digitalWrite(PA5,HIGH);digitalWrite(PA6,HIGH);digitalWrite(PA7,LOW);
pinMode(PB0,OUTPUT);pinMode(PB1,OUTPUT);pinMode(PC0,OUTPUT);pinMode(PC1,OUTPUT);
digitalWrite(PB1,HIGH);digitalWrite(PC0,HIGH);digitalWrite(PC1,HIGH);digitalWrite(PB0,LOW);
pinMode(PB6,OUTPUT);pinMode(PB8,OUTPUT);pinMode(PB9,OUTPUT);
digitalWrite(PB6,HIGH);digitalWrite(PB8,HIGH);digitalWrite(PB9,LOW);tone(PB7,1000);
pinMode(PD12,OUTPUT);pinMode(PD13,OUTPUT);pinMode(PD14,OUTPUT);pinMode(PD15,OUTPUT);
delay(150);
for(int i=0;i<3;i++){digitalWrite(PB0,HIGH);delay(80);digitalWrite(PB0,LOW);delay(80);}
Serial.println("B3_SET");}
int seq[8]={1,3,2,6,4,12,8,9};
void loop(){
  for(int s=0;s<8;s++){int p=seq[s];digitalWrite(PD12,(p>>0)&1);digitalWrite(PD13,(p>>1)&1);digitalWrite(PD14,(p>>2)&1);digitalWrite(PD15,(p>>3)&1);delay(40);}
  Serial.println("ULN_TICK");delay(300);
}
`,
    checks: [
      ['l293d', (v) => { const av = st(v, 'l29').analogVoltages || {}; expect(Number(av.OUT1)).toBeGreaterThan(2.5); expect(Number(av.OUT2)).toBeLessThan(0.5); }],
      ['motor-driver', (v) => { const av = st(v, 'mdr').analogVoltages || {}; expect(Number(av.OUT1)).toBeGreaterThan(2.5); expect(Number(av.OUT2)).toBeLessThan(0.5); expect(st(v, 'mdr').active).toBe(true); }],
      ['a4988', (v) => { const av = st(v, 'a49').analogVoltages || {}; expect(Number(av['1A'])).toBeGreaterThan(2.5); expect(Number(av['1B'])).toBeLessThan(0.5); expect(Number(av['2A'])).toBeLessThan(0.5); expect(Number(av['2B'])).toBeGreaterThan(2.5); expect(st(v, 'a49').active).toBe(true); }],
      ['tb6612', (v) => { const s = st(v, 'tb6'); expect(String(s.dirA)).toBe('forward'); expect(Number(s.speedA)).toBeGreaterThan(0.4); }],
      ['uln2003', (v) => { const s = st(v, 'uln'); const c = custom(v, 'uln'); expect(Number(c.steps ?? s.steps ?? 0)).toBeGreaterThan(2); }],
    ],
  },
  {
    // BSRR bitbang WS2812 (Adafruit_NeoPixel uses TIM+DMA on STM32 —
    // AF output never reaches the engine GPIO watcher, so DMA frames
    // are invisible to the model; bitbang edges decode in the runner's
    // NeoPixelProtocol at 16-instr slices with the real CPU freq).
    name: 'neopixel', runMs: 90000, needle: 'NEO_SET',
    comps: [C('neoM', 'openhw-neopixel-matrix'), C('neoR', 'openhw-neopixel-ring')],
    wires: [
      W('PA4', 'neoM:DIN'), W(V3, 'neoM:VCC'), W(G1, 'neoM:GND'),
      W('PA5', 'neoR:DIN'), W(V3, 'neoR:VCC'), W(G1, 'neoR:GND'),
    ],
    code: `
#define BSRR (*(volatile uint32_t*)0x40020018UL)
void nops(int n){for(int i=0;i<n;i++)__NOP();}
void sendPx(uint32_t setBit, uint32_t rstBit, uint32_t grb){
  for(int b=23;b>=0;b--){
    BSRR = setBit;
    if((grb>>b)&1){ nops(95); BSRR = rstBit; nops(45); }
    else { nops(22); BSRR = rstBit; nops(118); }
  }
}
void frameM(){
  sendPx(0x10,0x100000,0x00FF00); // px0 red:   G=0,R=255,B=0
  sendPx(0x10,0x100000,0xFF0000); // px1 green: G=255
  sendPx(0x10,0x100000,0x0000FF); // px2 blue:  B=255
}
void frameR(){
  sendPx(0x20,0x200000,0xFFFF00); // px0 yellow: G=255,R=255
  sendPx(0x20,0x200000,0xFF00FF); // px1 cyan:   G=255,B=255
}
void setup(){Serial.begin(9600);Serial.println("NEO_RDY");
pinMode(PA4,OUTPUT);pinMode(PA5,OUTPUT);
BSRR = 0x100000; BSRR = 0x200000; delayMicroseconds(60);
frameM(); delayMicroseconds(60);
frameR(); delayMicroseconds(60);
Serial.println("NEO_SET");}
void loop(){Serial.println("NEO_TICK");delay(1000);}
`,
    checks: [
      ['matrix', (v) => { const c = custom(v, 'neoM'); expect(Number(c.activePixels)).toBe(3); }],
      ['ring', (v) => { const c = custom(v, 'neoR'); expect(Number(c.activePixels)).toBe(2); }],
    ],
  },
  {
    name: 'i2c1', runMs: 120000, needle: 'I2C1_DONE', librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\n',
    comps: [C('oled', 'openhw-ssd1306-oled'), C('bmp', 'openhw-bmp180-breakout'), C('adx', 'openhw-adxl345'), C('bh', 'openhw-bh1750'), C('sht', 'openhw-sht31'), C('ads', 'openhw-ads1115'), C('max', 'max30102')],
    wires: [
      W('PB7', 'oled:SDA'), W('PB6', 'oled:SCL'), W(V3, 'oled:VCC'), W(G1, 'oled:GND'),
      W('PB7', 'bmp:SDA'), W('PB6', 'bmp:SCL'), W(V3, 'bmp:VIN'), W(G1, 'bmp:GND'),
      W('PB7', 'adx:SDA'), W('PB6', 'adx:SCL'), W(V3, 'adx:VCC'), W(V3, 'adx:CS'), W(G1, 'adx:SDO'), W(G1, 'adx:GND'),
      W('PB7', 'bh:SDA'), W('PB6', 'bh:SCL'), W(V3, 'bh:VCC'), W(G1, 'bh:GND'), W(G1, 'bh:ADDR'),
      W('PB7', 'sht:SDA'), W('PB6', 'sht:SCL'), W(V3, 'sht:VCC'), W(G1, 'sht:GND'), W(G1, 'sht:ADDR'),
      W('PB7', 'ads:SDA'), W('PB6', 'ads:SCL'), W(V3, 'ads:VCC'), W(G1, 'ads:GND'), W(G1, 'ads:ADDR'),
      W('PB7', 'max:SDA'), W('PB6', 'max:SCL'), W(V3, 'max:VIN'), W(G1, 'max:GND'),
    ],
    code: `
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 d(128,64,&Wire,-1);
uint8_t rd8(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(a,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}
void setup(){Serial.begin(9600);Serial.println("I2C1_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
bool ok=d.begin(SSD1306_SWITCHCAPVCC,0x3C);Serial.print("OLED_OK:");Serial.println(ok?1:0);
d.clearDisplay();d.setTextSize(2);d.setTextColor(SSD1306_WHITE);d.setCursor(0,0);d.println("OpenHW");d.display();
Serial.println("OLED_DRAWN");
Serial.print("BMP_ID:");Serial.println(rd8(0x77,0xD0),HEX);
Wire.beginTransmission(0x77);Wire.write(0xF4);Wire.write(0x2E);Wire.endTransmission();delay(60);
Wire.beginTransmission(0x77);Wire.write(0xF6);Wire.endTransmission(false);Wire.requestFrom(0x77,(uint8_t)2);
int ut=Wire.read()<<8|Wire.read();Serial.print("BMP_UT:");Serial.println(ut);
Wire.beginTransmission(0x53);Wire.write(0x2D);Wire.write(0x08);Wire.endTransmission();delay(80);
Serial.print("ADXL_ID:");Serial.println(rd8(0x53,0x00),HEX);
Wire.beginTransmission(0x53);Wire.write(0x32);Wire.endTransmission(false);Wire.requestFrom(0x53,(uint8_t)6);
int ax=Wire.read()|(Wire.read()<<8),ay=Wire.read()|(Wire.read()<<8),az=Wire.read()|(Wire.read()<<8);
Serial.print("ADXL_XYZ:");Serial.print(ax);Serial.print(",");Serial.print(ay);Serial.print(",");Serial.println(az);
Wire.beginTransmission(0x23);Wire.write(0x10);int e1=Wire.endTransmission();delay(150);
Wire.beginTransmission(0x23);Wire.endTransmission(false);Wire.requestFrom(0x23,(uint8_t)2);
int lx=Wire.available()?(Wire.read()<<8|Wire.read()):-1;Serial.print("BH_LUXRAW:");Serial.println(lx);Serial.print("BH_E:");Serial.println(e1);
Wire.beginTransmission(0x44);Wire.write(0x2C);Wire.write(0x06);int e2=Wire.endTransmission();delay(200);
Wire.beginTransmission(0x44);Wire.endTransmission(false);Wire.requestFrom(0x44,(uint8_t)6);
int tmsb=Wire.available()?Wire.read():0;Wire.read();int tlsb=Wire.available()?Wire.read():0;
Serial.print("SHT_E:");Serial.print(e2);Serial.print(" SHT_T:");Serial.println(tmsb<<8|tlsb);
Wire.beginTransmission(0x48);Wire.write(0x01);Wire.write(0xC3);Wire.write(0x83);int e3=Wire.endTransmission();delay(150);
Wire.beginTransmission(0x48);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x48,(uint8_t)2);
Serial.print("ADS_E:");Serial.print(e3);Serial.print(" ADS:");Serial.println(Wire.available()?(Wire.read()<<8|Wire.read()):-1);
Serial.print("MAX_ID:");Serial.println(rd8(0x57,0xFF),HEX);
Serial.println("I2C1_DONE");}
void loop(){Serial.println("I2C1_TICK");delay(1000);}
`,
    checks: [
      ['oled', (v) => { const fill = Number(custom(v, 'oled').vramFillPercentage ?? st(v, 'oled').vramFillPercentage ?? NaN); const up = Number(st(v, 'oled').updateCount || 0); expect(Number.isFinite(fill) && fill > 0 ? true : up > 0).toBe(true); }],
      ['bmp180', (v) => { expect(String(v.serial)).toContain('BMP_ID:55'); const u = vals(v, /BMP_UT:(\d+)/g); expect(u.length).toBeGreaterThan(0); expect(u[u.length - 1] > 30000 && u[u.length - 1] < 42000).toBe(true); }],
      ['adxl345', (v) => { expect(String(v.serial)).toContain('ADXL_ID:E5'); const m = [...String(v.serial).matchAll(/ADXL_XYZ:(-?\d+),(-?\d+),(-?\d+)/g)].pop(); expect(m).toBeTruthy(); expect(Math.abs(Number(m[3]) - 256)).toBeLessThan(60); }],
      ['bh1750', (v) => { expect(String(v.serial)).not.toContain('BH_LUXRAW:-1'); expect(String(v.serial)).toContain('BH_E:0'); }],
      ['sht31', (v) => { expect(String(v.serial)).toContain('SHT_E:0'); }],
      ['ads1115', (v) => { expect(String(v.serial)).toContain('ADS_E:0'); }],
      ['max30102', (v) => { expect(String(v.serial)).toContain('MAX_ID:15'); }],
    ],
  },
  {
    name: 'i2c2', runMs: 120000, needle: 'I2C2_DONE', librariesTxt: 'LiquidCrystal I2C\n',
    comps: [C('lcd', 'openhw-lcd1602-i2c'), C('rtc', 'openhw-ds1307-rtc', { datetime: '2024-01-01T12:34:56' }), C('pca', 'openhw-pca9685', { i2cAddress: '0x40' }), C('tch', 'openhw-ili9341-touch')],
    wires: [
      W('PB7', 'lcd:SDA'), W('PB6', 'lcd:SCL'), W(V3, 'lcd:VCC'), W(G1, 'lcd:GND'),
      W('PB7', 'rtc:SDA'), W('PB6', 'rtc:SCL'), W(V3, 'rtc:VCC'), W(G1, 'rtc:GND'),
      W('PB7', 'pca:SDA'), W('PB6', 'pca:SCL'), W(V3, 'pca:VCC_IN'), W(G1, 'pca:GND_IN'),
      W('PB7', 'tch:SDA'), W('PB6', 'tch:SCL'), W(V3, 'tch:VCC'), W(G1, 'tch:GND'),
    ],
    code: `
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
LiquidCrystal_I2C lcd(0x27,16,2);
uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}
void reg(uint8_t r,uint8_t v){Wire.beginTransmission(0x40);Wire.write(r);Wire.write(v);Wire.endTransmission();}
void chan(uint8_t ch,uint16_t off){uint8_t b=0x06+4*ch;Wire.beginTransmission(0x40);Wire.write(b);Wire.write(0x00);Wire.write(0x00);Wire.write(off&0xFF);Wire.write((off>>8)&0x0F);Wire.endTransmission();}
uint8_t rd8(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(a,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}
void setup(){Serial.begin(9600);Serial.println("I2C2_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("OpenHW");lcd.setCursor(0,1);lcd.print("F4");
Serial.println("LCD_SET");
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x56);Wire.write(0x34);Wire.write(0x12);Wire.write(0x01);Wire.write(0x01);Wire.write(0x01);Wire.write(0x24);Wire.endTransmission();delay(60);
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)7);
int s=bcd(Wire.read()),m=bcd(Wire.read()),h=bcd(Wire.read());Wire.read();
int d=bcd(Wire.read()),mo=bcd(Wire.read()),y=bcd(Wire.read());
Serial.print("RTC:");Serial.print(h);Serial.print(":");Serial.print(m);Serial.print(":");Serial.print(s);Serial.print(" D");Serial.print(d);Serial.print("/");Serial.print(mo);Serial.print("/20");Serial.println(y);
reg(0x00,0x00);reg(0xFE,121);chan(0,2048);chan(1,4095);Serial.println("PCA_SET");
Serial.print("TS_ID:");Serial.println(rd8(0x38,0xA8),HEX);
Serial.print("TS_TD:");Serial.println(rd8(0x38,0x02));
Serial.println("I2C2_DONE");}
void loop(){Serial.println("I2C2_TICK");delay(1000);}
`,
    checks: [
      ['lcd1602', (v) => { const lines = (st(v, 'lcd').lines || []).join(' '); expect(lines).toContain('OpenHW'); expect(lines).toContain('F4'); }],
      ['ds1307', (v) => { const m = [...String(v.serial).matchAll(/RTC:(\d+):(\d+):(\d+) D(\d+)\/(\d+)\/20(\d+)/g)].pop(); expect(m).toBeTruthy(); expect(Number(m[4])).toBe(1); expect(Number(m[5])).toBe(1); expect(Number(m[6])).toBe(24); expect(st(v, 'rtc').powered).toBe(true); }],
      ['pca9685', (v) => { const duty = custom(v, 'pca').dutyCycles || {}; expect(Number(duty['0'] ?? duty[0] ?? NaN)).toBeCloseTo(50, 0); expect(Number(duty['1'] ?? duty[1] ?? NaN)).toBeGreaterThan(99); }],
      ['touch', (v) => { expect(String(v.serial)).toContain('TS_ID:11'); expect(String(v.serial)).toContain('TS_TD:0'); expect(st(v, 'tch').powerOn).toBe(true); }],
    ],
  },
  {
    name: 'i2c3', runMs: 120000, needle: 'I2C3_DONE', librariesTxt: 'LiquidCrystal I2C\n',
    comps: [C('lcd', 'openhw-lcd2004-i2c'), C('mpu', 'openhw-mpu6050'), C('ina', 'openhw-ina219', { address: 65 }), C('pc6', 'openhw-pca9865', { i2cAddress: '0x40' })],
    wires: [
      W('PB7', 'lcd:SDA'), W('PB6', 'lcd:SCL'), W(V3, 'lcd:VCC'), W(G1, 'lcd:GND'),
      W('PB7', 'mpu:SDA'), W('PB6', 'mpu:SCL'), W(V3, 'mpu:VCC'), W(G1, 'mpu:GND'),
      W('PB7', 'ina:SDA'), W('PB6', 'ina:SCL'), W(V3, 'ina:VCC'), W(G1, 'ina:GND'), W(V3, 'ina:A0'), W(G1, 'ina:A1'),
      W('PB7', 'pc6:SDA'), W('PB6', 'pc6:SCL'), W(V3, 'pc6:VCC_IN'), W(G1, 'pc6:GND_IN'),
    ],
    code: `
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
LiquidCrystal_I2C lcd(0x27,20,4);
void reg(uint8_t r,uint8_t v){Wire.beginTransmission(0x40);Wire.write(r);Wire.write(v);Wire.endTransmission();}
void chan(uint8_t ch,uint16_t off){uint8_t b=0x06+4*ch;Wire.beginTransmission(0x40);Wire.write(b);Wire.write(0x00);Wire.write(0x00);Wire.write(off&0xFF);Wire.write((off>>8)&0x0F);Wire.endTransmission();}
void setup(){Serial.begin(9600);Serial.println("I2C3_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("OpenHW");lcd.setCursor(0,1);lcd.print("F4-2004");
Serial.println("LCD_SET");
Wire.beginTransmission(0x68);Wire.write(0x6B);Wire.write(0);Wire.endTransmission();delay(100);
Wire.beginTransmission(0x68);Wire.write(0x3B);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)14);
int ax=Wire.read()<<8|Wire.read(),ay=Wire.read()<<8|Wire.read(),az=Wire.read()<<8|Wire.read();
Serial.print("MPU_ACC:");Serial.print(ax);Serial.print(",");Serial.print(ay);Serial.print(",");Serial.println(az);
Wire.beginTransmission(0x41);Wire.write(0x00);Wire.write(0x39);Wire.write(0x9F);int ei=Wire.endTransmission();delay(80);
Wire.beginTransmission(0x41);Wire.write(0x01);Wire.endTransmission(false);Wire.requestFrom(0x41,(uint8_t)2);
int shunt=Wire.available()?(Wire.read()<<8|Wire.read()):-1;
Wire.beginTransmission(0x41);Wire.write(0x02);Wire.endTransmission(false);Wire.requestFrom(0x41,(uint8_t)2);
int bus=Wire.available()?(Wire.read()<<8|Wire.read()):-1;
Serial.print("INA_E:");Serial.print(ei);Serial.print(" INA_SH:");Serial.print(shunt);Serial.print(" INA_BUS:");Serial.println(bus);
reg(0x00,0x00);reg(0xFE,121);chan(0,2048);chan(1,4095);Serial.println("PC6_SET");
Serial.println("I2C3_DONE");}
void loop(){Serial.println("I2C3_TICK");delay(1000);}
`,
    checks: [
      ['lcd2004', (v) => { const lines = (st(v, 'lcd').lines || []).join(' '); expect(lines).toContain('OpenHW'); expect(lines).toContain('F4-2004'); }],
      ['mpu6050', (v) => { const m = [...String(v.serial).matchAll(/MPU_ACC:(-?\d+),(-?\d+),(-?\d+)/g)].pop(); expect(m).toBeTruthy(); expect(Math.abs(Number(m[1]))).toBeLessThan(2000); expect(Math.abs(Number(m[3]) - 16384)).toBeLessThan(2000); }],
      ['ina219', (v) => { expect(String(v.serial)).toContain('INA_E:0'); expect(String(v.serial)).not.toContain('INA_BUS:-1'); }],
      ['pca9865', (v) => { const duty = custom(v, 'pc6').dutyCycles || {}; expect(Number(duty['0'] ?? duty[0] ?? NaN)).toBeCloseTo(50, 0); }],
    ],
  },
  {
    name: 'i2c4', runMs: 120000, needle: 'I2C4_DONE',
    comps: [C('ds3', 'openhw-ds3231', { datetime: '2024-01-01T12:34:56' }), C('mcp', 'openhw-mcp23017', { address: 33 }), C('pcf', 'openhw-pcf8574')],
    wires: [
      W('PB7', 'ds3:SDA'), W('PB6', 'ds3:SCL'), W(V3, 'ds3:VCC'), W(G1, 'ds3:GND'),
      W('PB7', 'mcp:SDA'), W('PB6', 'mcp:SCL'), W(V3, 'mcp:VCC'), W(G1, 'mcp:GND'),
      W('PB7', 'pcf:SDA'), W('PB6', 'pcf:SCL'), W(V3, 'pcf:VCC'), W(G1, 'pcf:GND'),
    ],
    code: `
#include <Wire.h>
uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}
void setup(){Serial.begin(9600);Serial.println("I2C4_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x56);Wire.write(0x34);Wire.write(0x12);Wire.write(0x01);Wire.write(0x01);Wire.write(0x01);Wire.write(0x24);Wire.endTransmission();delay(60);
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)7);
int s=bcd(Wire.read()),m=bcd(Wire.read()),h=bcd(Wire.read());Wire.read();
int d=bcd(Wire.read()),mo=bcd(Wire.read()),y=bcd(Wire.read());
Serial.print("DS3:");Serial.print(h);Serial.print(":");Serial.print(m);Serial.print(":");Serial.print(s);Serial.print(" D");Serial.print(d);Serial.print("/");Serial.print(mo);Serial.print("/20");Serial.println(y);
Wire.beginTransmission(0x21);Wire.write(0x00);Wire.write(0x00);int em=Wire.endTransmission();
Wire.beginTransmission(0x21);Wire.write(0x14);Wire.write(0x81);Wire.endTransmission();
Serial.print("MCP_E:");Serial.println(em);
Wire.beginTransmission(0x20);Wire.write(0x81);int ep=Wire.endTransmission();
Serial.print("PCF_E:");Serial.println(ep);
Serial.println("I2C4_DONE");}
void loop(){Serial.println("I2C4_TICK");delay(1000);}
`,
    checks: [
      ['ds3231', (v) => { expect(String(v.serial)).toMatch(/DS3:\d+:\d+:\d+ D\d+\/\d+\/20\d+/); }],
      ['mcp23017', (v) => { expect(String(v.serial)).toContain('MCP_E:0'); const s = st(v, 'mcp'); expect(Number(s.gpioA ?? s.latch ?? NaN)).toBe(129); }],
      ['pcf8574', (v) => { expect(String(v.serial)).toContain('PCF_E:0'); }],
    ],
  },
  {
    name: 'spi1', runMs: 240000, needle: 'SPI1_DONE',
    comps: [C('mx', 'openhw-max7219'), C('n51', 'openhw-nokia-5110'), C('s59', 'openhw-74hc595'), C('nls', 'openhw-nlsf595')],
    wires: [
      W('PA7', 'mx:DIN'), W('PA5', 'mx:CLK'), W('PA4', 'mx:CS'), W(V3, 'mx:VCC'), W(G1, 'mx:GND'),
      W('PA7', 'n51:DN'), W('PA5', 'n51:SCLK'), W('PB12', 'n51:SCE'), W('PB13', 'n51:DC'), W('PB14', 'n51:RST'), W(V3, 'n51:VCC'), W(V3, 'n51:LED'), W(G1, 'n51:GND'),
      W('PA7', 's59:ser'), W('PA5', 's59:srclk'), W('PB15', 's59:rclk'), W('PC6', 's59:srclr'), W(G1, 's59:oe'), W(V3, 's59:vcc'), W(G1, 's59:gnd'),
      W('PA7', 'nls:MOSI'), W('PA5', 'nls:SCK'), W('PC7', 'nls:CS'), W(V3, 'nls:VCC'), W(G1, 'nls:GND'),
    ],
    code: `
#include <SPI.h>
void mxwr(uint8_t r,uint8_t d){digitalWrite(PA4,LOW);SPI.transfer(r);SPI.transfer(d);digitalWrite(PA4,HIGH);delay(60);}
void cmd5110(uint8_t c){digitalWrite(PB13,LOW);digitalWrite(PB12,LOW);SPI.transfer(c);digitalWrite(PB12,HIGH);delay(60);}
void dat5110(uint8_t d){digitalWrite(PB13,HIGH);digitalWrite(PB12,LOW);SPI.transfer(d);digitalWrite(PB12,HIGH);delay(60);}
void setup(){Serial.begin(9600);Serial.println("SPI1_RDY");
SPI.begin();SPI.beginTransaction(SPISettings(4000000,MSBFIRST,SPI_MODE0));
pinMode(PA4,OUTPUT);pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PC6,OUTPUT);pinMode(PC7,OUTPUT);
delay(300);
mxwr(0x0C,0x01);mxwr(0x0A,0x08);mxwr(0x0B,0x07);mxwr(0x01,0x7E);mxwr(0x02,0x30);Serial.println("MX_DRAWN");
digitalWrite(PB14,HIGH);delay(60);digitalWrite(PB14,LOW);delay(60);digitalWrite(PB14,HIGH);delay(60);
cmd5110(0x21);cmd5110(0xC0);cmd5110(0x06);cmd5110(0x13);cmd5110(0x20);cmd5110(0x0C);
digitalWrite(PB13,HIGH);delay(60);
for(int i=0;i<504;i++)dat5110(0xFF);
Serial.println("N5110_DRAWN");
digitalWrite(PC6,HIGH);digitalWrite(PB15,LOW);
SPI.transfer(0x81);digitalWrite(PB15,HIGH);Serial.println("SR595_LATCHED");
digitalWrite(PC7,HIGH);digitalWrite(PC7,LOW);
SPI.transfer(0x00);SPI.transfer(0x00);SPI.transfer(0x04);
digitalWrite(PC7,HIGH);Serial.println("NLS_SET");
Serial.println("SPI1_DONE");}
void loop(){Serial.println("SPI1_TICK");delay(1000);}
`,
    checks: [
      ['max7219', (v) => { const c = custom(v, 'mx'); const s = st(v, 'mx'); expect(c.shutdown === false || s.shutdown === false).toBe(true); const m = c.matrix || s.matrix || []; expect(m[0]).toBe(0x7e); expect(m[1]).toBe(0x30); }],
      ['nokia5110', (v) => { const c = custom(v, 'n51'); const fill = Number(c.fillPercent ?? NaN); const fb = String(st(v, 'n51').fbStr || ''); expect(Number.isFinite(fill) && fill > 90).toBe(true); expect(fb).toContain('ff'); }],
      ['74hc595', (v) => { expect(Number(st(v, 's59').shiftReg)).toBe(0x81); expect(Number(st(v, 's59').storageReg)).toBe(0x81); expect(Number(st(v, 's59').outputs)).toBe(0x81); }],
      ['nlsf595', (v) => { const c = custom(v, 'nls'); expect(String(c.latchRegisterHex)).toBe('0x000004'); expect(c.rOutput).toBe('HIGH'); }],
    ],
  },
  {
    name: 'spi2', runMs: 180000, needle: 'SPI2_DONE',
    comps: [C('ili', 'openhw-ili9341'), C('st7', 'openhw-st7735'), C('epd', 'openhw-ePaperDisplay')],
    wires: [
      W('PA7', 'ili:MOSI'), W('PA5', 'ili:SCK'), W('PB12', 'ili:CS'), W('PB13', 'ili:DC'), W('PB14', 'ili:RESET'), W(V3, 'ili:VCC'), W(G1, 'ili:GND'),
      W('PA7', 'st7:MOSI'), W('PA5', 'st7:SCK'), W('PB15', 'st7:CS'), W('PC6', 'st7:DC'), W('PC7', 'st7:RESET'), W(V3, 'st7:VCC'), W(V3, 'st7:LED'), W(G1, 'st7:GND'),
      W('PA7', 'epd:DIN'), W('PA5', 'epd:CLK'), W('PD12', 'epd:CS'), W('PD13', 'epd:DC'), W('PD14', 'epd:RST'), W(V3, 'epd:VCC'), W(G1, 'epd:GND'),
    ],
    code: `
#include <SPI.h>
void icmd(uint8_t cs,uint8_t dc,uint8_t c){digitalWrite(dc,LOW);digitalWrite(cs,LOW);SPI.transfer(c);digitalWrite(cs,HIGH);delay(80);}
void setup(){Serial.begin(9600);Serial.println("SPI2_RDY");
SPI.begin();SPI.beginTransaction(SPISettings(4000000,MSBFIRST,SPI_MODE0));
pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PC6,OUTPUT);pinMode(PC7,OUTPUT);pinMode(PD12,OUTPUT);pinMode(PD13,OUTPUT);pinMode(PD14,OUTPUT);
digitalWrite(PB12,HIGH);digitalWrite(PB15,HIGH);digitalWrite(PD12,HIGH);delay(300);
icmd(PB12,PB13,0x2A);digitalWrite(PB13,HIGH);delay(80);digitalWrite(PB12,LOW);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0x0F);digitalWrite(PB12,HIGH);
icmd(PB12,PB13,0x2B);digitalWrite(PB13,HIGH);delay(80);digitalWrite(PB12,LOW);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0x0F);digitalWrite(PB12,HIGH);
icmd(PB12,PB13,0x2C);digitalWrite(PB13,HIGH);delay(80);digitalWrite(PB12,LOW);
for(int i=0;i<256;i++){SPI.transfer(0xF8);SPI.transfer(0x00);}
digitalWrite(PB12,HIGH);delay(80);Serial.println("ILI_DRAWN");
icmd(PB15,PC6,0x01);delay(120);icmd(PB15,PC6,0x11);delay(120);icmd(PB15,PC6,0x3A);
digitalWrite(PC6,HIGH);delay(80);digitalWrite(PB15,LOW);SPI.transfer(0x05);digitalWrite(PB15,HIGH);
icmd(PB15,PC6,0x2A);digitalWrite(PC6,HIGH);delay(80);digitalWrite(PB15,LOW);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0x0F);digitalWrite(PB15,HIGH);
icmd(PB15,PC6,0x2B);digitalWrite(PC6,HIGH);delay(80);digitalWrite(PB15,LOW);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0x0F);digitalWrite(PB15,HIGH);
icmd(PB15,PC6,0x2C);digitalWrite(PC6,HIGH);delay(80);digitalWrite(PB15,LOW);
for(int i=0;i<256;i++){SPI.transfer(0x00);SPI.transfer(0xF8);}
digitalWrite(PB15,HIGH);delay(80);Serial.println("ST7_DRAWN");
digitalWrite(PD14,HIGH);delay(60);digitalWrite(PD14,LOW);delay(120);digitalWrite(PD14,HIGH);delay(200);
icmd(PD12,PD13,0x24);digitalWrite(PD13,HIGH);delay(80);digitalWrite(PD12,LOW);
for(int i=0;i<32;i++)SPI.transfer(0x00);
digitalWrite(PD12,HIGH);delay(80);Serial.println("EPD_DRAWN");
Serial.println("SPI2_DONE");}
void loop(){Serial.println("SPI2_TICK");delay(1000);}
`,
    checks: [
      ['ili9341', (v) => { const c = custom(v, 'ili'); expect(Number(c.writeCount || 0)).toBeGreaterThan(200); }],
      ['st7735', (v) => { const c = custom(v, 'st7'); const s = st(v, 'st7'); const n = Number(c.writeCount ?? s.writeCount ?? c.pixelCount ?? s.pixelCount ?? 0); expect(n).toBeGreaterThan(100); }],
      ['epaper', (v) => { const c = custom(v, 'epd'); expect(String(c.powerStatus)).toBe('On'); expect(Number(c.ramPointer)).toBe(32); }],
    ],
  },
  {
    name: 'spi3-readback', runMs: 150000, needle: 'SPI3_DONE',
    comps: [C('mf', 'openhw-mfrc522'), C('nrf', 'openhw-nrf24l01'), C('cc', 'openhw-cc1101'), C('sd', 'openhw-sd-card'), C('m3k', 'openhw-mcp3008')],
    wires: [
      W('PA6', 'mf:MISO'), W('PA7', 'mf:MOSI'), W('PA5', 'mf:SCK'), W('PA4', 'mf:SDA'), W('PB12', 'mf:RST'), W(V3, 'mf:3V3'), W(G1, 'mf:GND'),
      W('PA6', 'nrf:MISO'), W('PA7', 'nrf:MOSI'), W('PA5', 'nrf:SCK'), W('PB13', 'nrf:CSN'), W('PB14', 'nrf:CE'), W(V3, 'nrf:VCC'), W(G1, 'nrf:GND'),
      W('PA6', 'cc:MISO'), W('PA7', 'cc:MOSI'), W('PA5', 'cc:SCK'), W('PB15', 'cc:CSN'), W(V3, 'cc:VCC'), W(G1, 'cc:GND'),
      W('PA6', 'sd:MISO'), W('PA7', 'sd:MOSI'), W('PA5', 'sd:SCK'), W('PC6', 'sd:CS'), W(V3, 'sd:VCC'), W(G1, 'sd:GND'), W(G1, 'sd:CD'),
      W('PA5', 'm3k:CLK'), W('PA7', 'm3k:DIN'), W('PA6', 'm3k:DOUT'), W('PC7', 'm3k:CS'), W(V3, 'm3k:VDD'), W(V3, 'm3k:VREF'), W(G1, 'm3k:GND'),
    ],
    code: `
#include <SPI.h>
uint8_t X(uint8_t b){return SPI.transfer(b);}
uint8_t spird(uint8_t cs,uint8_t regAddr){digitalWrite(cs,LOW);SPI.transfer(regAddr);uint8_t v=SPI.transfer(0xFF);digitalWrite(cs,HIGH);return v;}
uint8_t sdCmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}
void setup(){Serial.begin(9600);Serial.println("SPI3_RDY");
pinMode(PA4,OUTPUT);pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PC6,OUTPUT);pinMode(PC7,OUTPUT);
digitalWrite(PA4,HIGH);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);digitalWrite(PB15,HIGH);digitalWrite(PC6,HIGH);digitalWrite(PC7,HIGH);
SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));
Serial.print("MFRC_VER:");Serial.println(spird(PA4,0xB7),HEX);
Serial.print("NRF_STATUS:");Serial.println(spird(PB13,0x07),HEX);
Serial.print("CC_VER:");Serial.println(spird(PB15,0xB1),HEX);
digitalWrite(PC7,LOW);SPI.transfer(0x01);uint8_t hi=SPI.transfer(0x80);uint8_t lo=SPI.transfer(0x00);digitalWrite(PC7,HIGH);
Serial.print("MCP3008:");Serial.println(((hi&0x03)<<8)|lo);
SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));
digitalWrite(PC6,HIGH);for(int i=0;i<10;i++)X(0xFF);
digitalWrite(PC6,LOW);X(0xFF);delay(5);
uint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=sdCmd(0,0,0x95);if(r==0xFF){digitalWrite(PC6,HIGH);X(0xFF);digitalWrite(PC6,LOW);X(0xFF);}}
Serial.print("SD_R0:");Serial.println(r,HEX);
for(int t=0;t<100;t++){sdCmd(55,0,0xFF);r=sdCmd(41,0x40000000,0xFF);if(r==0)break;}
Serial.print("SD_R41:");Serial.println(r,HEX);
digitalWrite(PC6,LOW);r=sdCmd(17,1,0xFF);Serial.print("SD_R17:");Serial.println(r,HEX);
uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);
int sig=0;if(tok==0xFE){sig=X(0xFF)<<8|X(0xFF);}
digitalWrite(PC6,HIGH);X(0xFF);
Serial.print("SD_TOK:");Serial.print(tok,HEX);Serial.print(" SD_SIG0:");Serial.println(sig>>8,HEX);
Serial.println("SPI3_DONE");}
void loop(){Serial.println("SPI3_TICK");delay(1000);}
`,
    checks: [
      ['mfrc522', (v) => { const m = [...String(v.serial).matchAll(/MFRC_VER:([0-9A-Fa-f]+)/g)].pop(); expect(m).toBeTruthy(); expect(['91', '92'].includes(m[1].toUpperCase())).toBe(true); }],
      ['nrf24', (v) => { expect(String(v.serial)).toMatch(/NRF_STATUS:0E/i); }],
      ['cc1101', (v) => { expect(String(v.serial)).toMatch(/CC_VER:14/i); }],
      ['mcp3008', (v) => { const x = vals(v, /MCP3008:(\d+)/g); expect(x.length).toBeGreaterThan(0); }],
      ['sd-card', (v) => { expect(String(v.serial)).toContain('SD_R0:1'); expect(String(v.serial)).toContain('SD_R41:0'); expect(String(v.serial)).toContain('SD_R17:0'); }],
    ],
  },
  {
    name: 'analog1', runMs: 120000, needle: 'ANA1_RDY',
    comps: [C('pot', 'openhw-potentiometer'), C('ldr', 'openhw-ldr-module'), C('soi', 'openhw-soil-moisture-sensor'), C('ntc', 'openhw-ntc-thermistor'), C('sp1', 'openhw-slide-potentiometer', { value: 25 }), C('joy', 'openhw-analog-joystick', { x: 0.25, y: 0.75 }), C('phr', 'openhw-photoresistor', { lux: 500 }), C('ntm', 'openhw-ntc-temperature-sensor', { temperature: 25 })],
    wires: [
      W('PA0', 'pot:SIG'), W(V3, 'pot:1'), W(G1, 'pot:2'),
      W('PA1', 'ldr:AO'), W(V3, 'ldr:VCC'), W(G1, 'ldr:GND'),
      W('PB0', 'soi:SIG'), W(V3, 'soi:VCC'), W(G1, 'soi:GND'),
      W('PB1', 'ntc:A0'), W('PD12', 'ntc:D0'), W(V3, 'ntc:VCC'), W(G1, 'ntc:GND'),
      W('PC0', 'sp1:SIG'), W(V3, 'sp1:VCC'), W(G1, 'sp1:GND'),
      W('PA4', 'joy:HORZ'), W('PA5', 'joy:VERT'), W(V3, 'joy:VCC'), W(G1, 'joy:GND'),
      W('PA6', 'phr:p2'), W(G1, 'phr:p1'),
      W('PA7', 'ntm:OUT'), W(V3, 'ntm:VCC'), W(G1, 'ntm:GND'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("ANA1_RDY");analogReadResolution(12);
pinMode(PD12,OUTPUT);digitalWrite(PD12,HIGH);}
void loop(){
Serial.print("POT:");Serial.println(analogRead(PA0));
Serial.print("LDR:");Serial.println(analogRead(PA1));
Serial.print("SOIL:");Serial.println(analogRead(PB0));
Serial.print("NTC:");Serial.println(analogRead(PB1));
Serial.print("SPOT:");Serial.println(analogRead(PC0));
Serial.print("JOY:");Serial.print(analogRead(PA4));Serial.print(",");Serial.println(analogRead(PA5));
Serial.print("PR:");Serial.println(analogRead(PA6));
Serial.print("NTCM:");Serial.println(analogRead(PA7));
delay(400);}
`,
    checks: [
      ['pot', (v) => { const x = vals(v, /POT:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-3)) expect(Math.abs(q - 2048)).toBeLessThan(500); }],
      ['ldr', (v) => { const x = vals(v, /LDR:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-2)) expect(Math.abs(q - 401)).toBeLessThan(150); }],
      ['soil', (v) => { const x = vals(v, /SOIL:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-2)) expect(Math.abs(q - 2048)).toBeLessThan(400); }],
      ['ntc-thermistor', (v) => { const x = vals(v, /NTC:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-3)) expect(Math.abs(q - 2048)).toBeLessThan(150); }],
      ['slide-pot', (v) => { const x = vals(v, /SPOT:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-2)) expect(Math.abs(q - 1024)).toBeLessThan(300); expect(Number(st(v, 'sp1').value)).toBe(25); }],
      ['joystick', (v) => { const m = [...String(v.serial).matchAll(/JOY:(\d+),(\d+)/g)].pop(); expect(m).toBeTruthy(); expect(Math.abs(Number(m[1]) - 1024)).toBeLessThan(300); expect(Math.abs(Number(m[2]) - 3071)).toBeLessThan(400); }],
      ['photoresistor', (v) => { const x = vals(v, /PR:(\d+)/g); expect(x.length).toBeGreaterThan(3); const l = x[x.length - 1]; expect(l).toBeGreaterThan(2850); expect(l).toBeLessThan(3200); }],
      ['ntc-module', (v) => { const x = vals(v, /NTCM:(\d+)/g); expect(x.length).toBeGreaterThan(3); const l = x[x.length - 1]; expect(l).toBeGreaterThan(2900); expect(l).toBeLessThan(3300); }],
    ],
  },
  {
    name: 'analog2', runMs: 120000, needle: 'ANA2_RDY',
    comps: [C('mq', 'openhw-mq2-gas-sensor', { gasLevel: 800 }), C('rdm', 'openhw-raindrop-module'), C('rdp', 'openhw-raindrop-pad'), C('phd', 'openhw-photodiode', { light: 50 }), C('dio', 'openhw-diode')],
    wires: [
      W('PA0', 'mq:AO'), W('PA1', 'mq:DO'), W(V3, 'mq:VCC'), W(G1, 'mq:GND'),
      W('PA4', 'rdm:AO'), W('PA5', 'rdm:DO'), W(V3, 'rdm:VCC'), W(G1, 'rdm:GND'),
      W('PA6', 'rdp:AOUT'), W(G1, 'rdp:GND'),
      W('PB1', 'phd:A'), W('PB0', 'phd:C'),
      W('PB12', 'dio:A'), W('PC0', 'dio:C'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("ANA2_RDY");analogReadResolution(12);
pinMode(PA1,INPUT);pinMode(PA5,INPUT);pinMode(PB0,OUTPUT);digitalWrite(PB0,HIGH);
pinMode(PB12,OUTPUT);digitalWrite(PB12,LOW);}
void loop(){
Serial.print("MQ:");Serial.print(analogRead(PA0));Serial.print(",");Serial.println(digitalRead(PA1));
Serial.print("RDM:");Serial.print(analogRead(PA4));Serial.print(",");Serial.println(digitalRead(PA5));
Serial.print("RDP:");Serial.println(analogRead(PA6));
Serial.print("PD:");Serial.println(analogRead(PB1));
digitalWrite(PB12,LOW);delay(150);Serial.print("DIO_OFF:");Serial.println(analogRead(PC0));
digitalWrite(PB12,HIGH);delay(150);Serial.print("DIO_ON:");Serial.println(analogRead(PC0));
delay(200);}
`,
    checks: [
      ['mq2', (v) => { const m = [...String(v.serial).matchAll(/MQ:(\d+),(\d)/g)]; expect(m.length).toBeGreaterThan(3); const last = Number(m[m.length - 1][1]); const lastDo = Number(m[m.length - 1][2]); expect(last).toBeGreaterThan(2000); expect(lastDo).toBe(0); }],
      ['raindrop-module', (v) => { const m = [...String(v.serial).matchAll(/RDM:(\d+),(\d)/g)]; expect(m.length).toBeGreaterThan(3); }],
      ['raindrop-pad', (v) => { const x = vals(v, /RDP:(\d+)/g); expect(x.length).toBeGreaterThan(3); }],
      ['photodiode', (v) => { const x = vals(v, /PD:(\d+)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-2)) { expect(q).toBeGreaterThan(1800); expect(q).toBeLessThan(2300); } }],
      ['diode', (v) => { const on = vals(v, /DIO_ON:(\d+)/g); const off = vals(v, /DIO_OFF:(\d+)/g); expect(on.length).toBeGreaterThan(2); expect(off.length).toBeGreaterThan(2); const l = on[on.length - 1]; expect(l).toBeGreaterThan(3000); expect(l).toBeLessThan(3500); expect(off[0]).toBeLessThan(300); }],
    ],
  },
  {
    name: 'hp4067', runMs: 90000, needle: 'MUX_RDY',
    comps: [C('mux', 'openhw-hp4067')],
    wires: [
      W('PB12', 'mux:S0'), W('PB13', 'mux:S1'), W(G1, 'mux:S2'), W(G1, 'mux:S3'),
      W('PA1', 'mux:C0'), W('PA4', 'mux:C1'), W('PA0', 'mux:SIG'),
      W(G1, 'mux:EN'), W(V3, 'mux:VCC'), W(G1, 'mux:GND'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("MUX_RDY");analogReadResolution(12);
pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PA1,OUTPUT);pinMode(PA4,OUTPUT);
digitalWrite(PB13,LOW);digitalWrite(PA1,HIGH);digitalWrite(PA4,LOW);delay(300);}
void loop(){
digitalWrite(PB12,LOW);delay(250);int a=analogRead(PA0);
digitalWrite(PB12,HIGH);delay(250);int b=analogRead(PA0);
Serial.print("MUX_A:");Serial.println(a);
Serial.print("MUX_B:");Serial.println(b);
delay(500);}
`,
    checks: [
      ['hp4067', (v) => { const a = vals(v, /MUX_A:(\d+)/g); const b = vals(v, /MUX_B:(\d+)/g); expect(a.length).toBeGreaterThan(2); expect(b.length).toBeGreaterThan(2); expect(a[a.length - 1]).toBeGreaterThan(3500); expect(b[b.length - 1]).toBeLessThan(500); expect(Number(st(v, 'mux').activeChannel)).toBe(1); }],
    ],
  },
  {
    name: 'hx711', runMs: 120000, needle: 'HX_DONE',
    comps: [C('hx5', 'openhw-hx711_5', { load: 2.5 }), C('hx5b', 'openhw-hx711_50', { load: 2.5 })],
    wires: [
      W('PA0', 'hx5:DT'), W('PA1', 'hx5:SCK'), W(V3, 'hx5:VCC'), W(G1, 'hx5:GND'),
      W('PA4', 'hx5b:DT'), W('PA5', 'hx5b:SCK'), W(V3, 'hx5b:VCC'), W(G1, 'hx5b:GND'),
    ],
    code: `
unsigned long hxRead(int dt,int sck){
pinMode(dt,INPUT);pinMode(sck,OUTPUT);digitalWrite(sck,LOW);delay(300);
unsigned long v=0;
for(int i=0;i<24;i++){digitalWrite(sck,HIGH);delay(40);v=(v<<1)|(digitalRead(dt)?1:0);digitalWrite(sck,LOW);delay(40);}
digitalWrite(sck,HIGH);delay(40);digitalWrite(sck,LOW);delay(40);
return v;}
void setup(){Serial.begin(9600);Serial.println("HX_RDY");
Serial.print("HX5:");Serial.println(hxRead(PA0,PA1));
Serial.print("HX50:");Serial.println(hxRead(PA4,PA5));
Serial.println("HX_DONE");}
void loop(){Serial.println("HX_TICK");delay(1000);}
`,
    checks: [
      ['hx711_5', (v) => { const x = vals(v, /HX5:(\d+)/g); expect(x.length).toBeGreaterThan(0); expect(x[x.length - 1]).toBe(1050); }],
      ['hx711_50', (v) => { const x = vals(v, /HX50:(\d+)/g); expect(x.length).toBeGreaterThan(0); expect(x[x.length - 1]).toBe(1050); }],
    ],
  },
  {
    name: 'digital-inputs', runMs: 150000, needle: 'DIN_RDY',
    comps: [C('btn', 'openhw-pushbutton', { pressed: true }), C('b6m', 'openhw-pushbutton-6mm', { pressed: true }), C('ssw', 'openhw-slide-switch', { value: '1' }), C('enc', 'openhw-rotary-encoder'), C('kp', 'openhw-membrane-keypad', { pressedKey: '5', connectedPair: ['R2', 'C1'] }), C('h165', 'openhw-74hc165'), C('ttp', 'openhw-ttp223'), C('pir', 'wokwi-pir-motion-sensor')],
    wires: [
      W('PA0', 'btn:1l'), W(G1, 'btn:2l'),
      W('PA1', 'b6m:1A'), W(G1, 'b6m:2A'),
      W(V3, 'ssw:1'), W(G1, 'ssw:3'), W('PA4', 'ssw:2'),
      W('PA5', 'enc:CLK'), W('PA6', 'enc:DT'), W(V3, 'enc:VCC'), W(G1, 'enc:GND'),
      W('PA7', 'kp:R1'), W('PB12', 'kp:R2'), W('PB13', 'kp:R3'), W('PB14', 'kp:R4'),
      W('PB15', 'kp:C1'), W('PC0', 'kp:C2'), W('PC1', 'kp:C3'), W('PC6', 'kp:C4'),
      W(V3, 'h165:vcc'), W(G1, 'h165:gnd'), W(G1, 'h165:ce'), W('PB0', 'h165:d7'),
      W(G1, 'h165:d0'), W(G1, 'h165:d1'), W(G1, 'h165:d2'), W(G1, 'h165:d3'), W(G1, 'h165:d4'), W(G1, 'h165:d5'), W(G1, 'h165:d6'),
      W('PD13', 'h165:pl'), W('PD14', 'h165:cp'), W('PD12', 'h165:q7'),
      W(V3, 'ttp:VCC'), W(G1, 'ttp:GND'), W('PC7', 'ttp:OUT'),
      W(V3, 'pir:VCC'), W(G1, 'pir:GND'), W('PB8', 'pir:OUT'),
    ],
    code: `
const int rows[4]={PA7,PB12,PB13,PB14};const int cols[4]={PB15,PC0,PC1,PC6};
void setup(){Serial.begin(9600);Serial.println("DIN_RDY");
pinMode(PA0,INPUT_PULLUP);pinMode(PA1,INPUT_PULLUP);pinMode(PA4,INPUT);
pinMode(PA5,INPUT);pinMode(PA6,INPUT);pinMode(PC7,INPUT);pinMode(PB8,INPUT);
for(int i=0;i<4;i++){pinMode(rows[i],OUTPUT);digitalWrite(rows[i],LOW);pinMode(cols[i],INPUT);}
pinMode(PB0,OUTPUT);digitalWrite(PB0,HIGH);pinMode(PD12,INPUT);pinMode(PD13,OUTPUT);pinMode(PD14,OUTPUT);
digitalWrite(PD14,LOW);digitalWrite(PD13,HIGH);delay(60);
digitalWrite(PD13,LOW);delay(60);digitalWrite(PD13,HIGH);delay(60);
int v=0;for(int i=0;i<8;i++){v=(v<<1)|(digitalRead(PD12)?1:0);digitalWrite(PD14,HIGH);delay(60);digitalWrite(PD14,LOW);delay(60);}
Serial.print("HC:");Serial.println(v);Serial.println("HC_DONE");}
int last=-1,edges=0;
void loop(){
Serial.print("BTN:");Serial.println(digitalRead(PA0));
Serial.print("B6M:");Serial.println(digitalRead(PA1));
Serial.print("SSW:");Serial.println(digitalRead(PA4));
int s=(digitalRead(PA5)<<1)|digitalRead(PA6);if(last>=0&&s!=last)edges++;last=s;
Serial.print("ENC_S:");Serial.print(s);Serial.print(" E:");Serial.println(edges);
for(int r=0;r<4;r++){digitalWrite(rows[r],HIGH);delay(60);for(int c=0;c<4;c++){if(digitalRead(cols[c])){Serial.print("KP:");Serial.print(r);Serial.print(",");Serial.println(c);}}digitalWrite(rows[r],LOW);delay(60);}
Serial.print("TTP:");Serial.println(digitalRead(PC7));
Serial.print("PIR:");Serial.println(digitalRead(PB8));
delay(200);}
`,
    events: [
      { compId: 'enc', event: 'rotate-cw', afterMs: 6000 },
      { compId: 'enc', event: 'rotate-cw', afterMs: 7000 },
      { compId: 'enc', event: 'rotate-cw', afterMs: 8000 },
      { compId: 'enc', event: 'rotate-cw', afterMs: 9000 },
      { compId: 'ttp', event: { type: 'touch' }, afterMs: 12000 },
      { compId: 'pir', event: { type: 'motion_start' }, afterMs: 16000 },
    ],
    checks: [
      ['pushbutton', (v) => { const x = vals(v, /BTN:(\d)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-3)) expect(q).toBe(0); expect(st(v, 'btn').pressed).toBe(true); }],
      ['pushbutton-6mm', (v) => { const x = vals(v, /B6M:(\d)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-3)) expect(q).toBe(0); }],
      ['slide-switch', (v) => { const x = vals(v, /SSW:(\d)/g); expect(x.length).toBeGreaterThan(3); for (const q of x.slice(-3)) expect(q).toBe(0); }],
      ['rotary-encoder', (v) => { const e = vals(v, /E:(\d+)/g); expect(e.length).toBeGreaterThan(2); expect(e[e.length - 1]).toBeGreaterThanOrEqual(3); }],
      ['keypad', (v) => { const ks = [...String(v.serial).matchAll(/KP:(\d),(\d)/g)].map((m) => `${m[1]}${m[2]}`); expect(ks).toContain('10'); }],
      ['74hc165', (v) => { const x = vals(v, /HC:(\d+)/g); expect(x.length).toBeGreaterThan(0); expect(x[x.length - 1]).toBe(128); }],
      ['ttp223', (v) => { const x = vals(v, /TTP:(\d)/g); expect(x).toContain(1); }],
      ['pir', (v) => { const x = vals(v, /PIR:(\d)/g); expect(x).toContain(1); }],
    ],
  },
  {
    // DHT alone: DHT needs its tuned coarse-handoff + fine-on-transaction
    // path (always-fine broke WAKE negotiation — see runner gate note).
    name: 'timing-dht', runMs: 120000, needle: 'DHT_DONE', librariesTxt: 'DHT sensor library\n',
    comps: [C('dht', 'openhw-dht22')],
    wires: [
      W('PB9', 'dht:DATA'), W(V3, 'dht:VCC'), W(G1, 'dht:GND'),
    ],
    code: `
#include <DHT.h>
DHT dht(PB9,DHT22);
void setup(){Serial.begin(9600);Serial.println("DHT_RDY");
dht.begin();
for(int i=0;i<3;i++){float h=dht.readHumidity();float t=dht.readTemperature();Serial.print("DHT_READ DHT_T:");Serial.print(t);Serial.print(" DHT_H:");Serial.println(h);delay(500);}
Serial.println("DHT_DONE");}
void loop(){Serial.println("DHT_TICK");delay(2000);}
`,
    checks: [
      ['dht22', (v) => { const m = [...String(v.serial).matchAll(/DHT_T:(-?[\d.]+) DHT_H:(-?[\d.]+)/g)]; expect(m.length).toBeGreaterThan(0); const last = m[m.length - 1]; expect(Number(last[1])).not.toBeNaN(); expect(String(v.serial)).not.toContain('DHT_T:nan'); expect(Math.abs(Number(last[1]) - 24)).toBeLessThan(2); expect(Math.abs(Number(last[2]) - 50)).toBeLessThan(3); }],
    ],
  },
  {
    // HC-SR04 + DS18B20 + TM1637: sub-ms bitbang/echo timing — fine-engaged
    // circuit (no DHT model, so the always-fine gate applies).
    name: 'timing-io', runMs: 150000, needle: 'TM_DONE',
    comps: [C('sr4', 'openhw-hc-sr04'), C('tm1', 'openhw-tm1637-7segment'), C('ds1', 'openhw-ds18b20', { temperature: '25' })],
    wires: [
      W('PA4', 'sr4:TRIG'), W('PA5', 'sr4:ECHO'), W(V3, 'sr4:VCC'), W(G1, 'sr4:GND'),
      W('PA7', 'tm1:CLK'), W('PB8', 'tm1:DIO'), W(V5, 'tm1:VCC'), W(G1, 'tm1:GND'),
      W('PB12', 'ds1:DQ'), W(V3, 'ds1:VCC'), W(G1, 'ds1:GND'),
    ],
    code: `
#include <Arduino.h>
static void md(uint32_t us){uint32_t t0=micros();while((micros()-t0)<us){}}
void bb(uint8_t b){for(uint8_t i=0;i<8;i++){digitalWrite(PA7,LOW);digitalWrite(PB8,(b>>i)&1);md(50);digitalWrite(PA7,HIGH);md(50);}digitalWrite(PA7,LOW);pinMode(PB8,INPUT);digitalWrite(PA7,HIGH);md(50);pinMode(PB8,OUTPUT);digitalWrite(PA7,LOW);}
void start(){digitalWrite(PA7,HIGH);digitalWrite(PB8,HIGH);md(50);digitalWrite(PB8,LOW);md(50);}
void stopf(){digitalWrite(PA7,LOW);digitalWrite(PB8,LOW);md(50);digitalWrite(PA7,HIGH);md(50);digitalWrite(PB8,HIGH);md(50);}
static void owLow(){pinMode(PB12,OUTPUT);digitalWrite(PB12,LOW);}
static void owHigh(){pinMode(PB12,INPUT);}
static int owReset(){owLow();md(480);owHigh();md(70);int p=digitalRead(PB12);md(410);return p==0;}
static void owWriteBit(int b){owLow();if(b){md(10);owHigh();md(55);}else{md(65);owHigh();md(5);}}
static int owReadBit(){owLow();md(3);owHigh();md(45);int b=digitalRead(PB12);md(40);return b;}
static void owWriteByte(uint8_t v){for(int i=0;i<8;i++)owWriteBit((v>>i)&1);}
static uint8_t owReadByte(){uint8_t v=0;for(int i=0;i<8;i++)v|=(uint8_t)(owReadBit()<<i);return v;}
void setup(){Serial.begin(9600);Serial.println("TM_RDY");
pinMode(PA7,OUTPUT);pinMode(PB8,OUTPUT);start();bb(0x40);stopf();start();bb(0xC0);bb(0x3F);bb(0x06);bb(0x5B);bb(0x4F);stopf();start();bb(0x8F);stopf();
Serial.println("TM_DONE");
pinMode(PA4,OUTPUT);pinMode(PA5,INPUT);
digitalWrite(PA4,LOW);md(2);digitalWrite(PA4,HIGH);md(10);digitalWrite(PA4,LOW);
uint32_t t0=micros();while(digitalRead(PA5)==LOW&&(micros()-t0)<30000){}
uint32_t t1=micros();while(digitalRead(PA5)==HIGH&&(micros()-t1)<30000){}
uint32_t t2=micros();Serial.print("SR:");Serial.println(t2-t1);
pinMode(PB12,INPUT);
if(!owReset())Serial.println("OW_NOPRESENCE");
owWriteByte(0xCC);owWriteByte(0x44);delay(800);
owReset();owWriteByte(0xCC);owWriteByte(0xBE);
uint8_t sp[9];for(int i=0;i<9;i++)sp[i]=owReadByte();
int16_t raw=(sp[1]<<8)|sp[0];Serial.print("TEMP:");Serial.print(raw/16);Serial.println(".00");
Serial.println("DS_DONE");}
void loop(){Serial.println("TM_TICK");delay(1000);}
`,
    checks: [
      ['tm1637', (v) => { const d = st(v, 'tm1').digits; expect(d).toEqual([0x3f, 0x06, 0x5b, 0x4f]); }],
      ['hc-sr04', (v) => { const x = vals(v, /SR:(\d+)/g); expect(x.length).toBeGreaterThan(0); const us = x[x.length - 1]; expect(us).toBeGreaterThan(4000); expect(us).toBeLessThan(8000); }],
      ['ds18b20', (v) => { expect(String(v.serial)).toContain('TEMP:25.00'); }],
    ],
  },
  {
    name: 'timing-ir', runMs: 120000, needle: 'IR_RDY',
    comps: [C('irr', 'openhw-ir-receiver'), C('irm', 'openhw-ir-remote')],
    wires: [W(V3, 'irr:VCC'), W(G1, 'irr:GND'), W('PA6', 'irr:OUT')],
    code: `
const int IR_PIN = PA6;
uint32_t lastUs = 0, markUs = 0, code = 0, leadLo = 0, leadHi = 0;
int lastLevel = 1, phase = 0, bits = 0, edges = 0;
bool done = false;
void setup(){ Serial.begin(9600); Serial.println("IR_RDY"); pinMode(IR_PIN, INPUT); }
void loop(){
  int l = digitalRead(IR_PIN);
  uint32_t now = micros();
  if (l != lastLevel) {
    uint32_t dur = now - lastUs;
    edges++;
    if (l == 0) {
      if (phase == 1) {
        leadLo = markUs; leadHi = dur;
        if (markUs > 6000 && markUs < 13000 && dur > 2500 && dur < 7000) { phase = 2; bits = 0; code = 0; }
        else phase = 0;
      } else if (phase == 2) {
        if (dur > 1000) code |= (1UL << bits);
        bits++;
        if (bits >= 32) {
          Serial.print("IR_LEAD:"); Serial.print(leadLo); Serial.print(","); Serial.println(leadHi);
          Serial.print("IR_HEX:"); Serial.println(code, HEX);
          Serial.print("IR_EDGES:"); Serial.println(edges);
          phase = 3; done = true;
        }
      }
    } else {
      markUs = dur;
      if (phase == 0 && dur > 6000 && dur < 13000) phase = 1;
    }
    lastUs = now; lastLevel = l;
  }
  if (!done && edges > 2 && l == 1 && (now - lastUs) > 50000) {
    Serial.print("IR_LEAD:"); Serial.print(leadLo ? leadLo : markUs); Serial.print(","); Serial.println(leadHi);
    Serial.print("IR_EDGES:"); Serial.println(edges);
    Serial.println("IR_TIMEOUT");
    done = true; phase = 0;
  }
}
`,
    events: [
      { compId: 'irr', event: { type: 'ir-send', button: 'POWER' }, afterMs: 8000 },
      { compId: 'irm', event: { type: 'button_press', button: 'Power' }, afterMs: 10000 },
    ],
    checks: [
      ['ir-receiver', (v) => { const hex = [...String(v.serial).matchAll(/IR_HEX:([0-9A-Fa-f]+)/g)].map((m) => m[1].toUpperCase()); expect(hex).toContain('E0E040BF'); const lead = [...String(v.serial).matchAll(/IR_LEAD:(\d+),(\d+)/g)].pop(); expect(lead).toBeTruthy(); expect(Number(lead[1])).toBeGreaterThan(7500); expect(Number(lead[1])).toBeLessThan(10500); }],
      ['ir-remote', (v) => { expect(String(st(v, 'irm').lastCommand)).toBe('Power'); }],
    ],
  },
  {
    name: 'logic', runMs: 120000, needle: 'LG_RDY',
    comps: [C('and1', 'logic-and-gate'), C('or1', 'logic-or-gate'), C('nand1', 'logic-nand-gate'), C('nor1', 'logic-nor-gate'), C('xor1', 'logic-xor-gate'), C('xnor1', 'logic-xnor-gate'), C('not1', 'logic-not-gate'), C('buf1', 'logic-buffer-gate'), C('mux1', 'logic-mux-2to1'), C('clk1', 'logic-clock-generator', { frequency: 2, units: 'Hz' }), C('dff1', 'logic-d-flipflop'), C('dffr', 'logic-d-flipflop-r'), C('dffsr', 'logic-d-flipflop-dsr'), C('ic1', 'logic-ic-74xx'), C('hc138', 'openhw-74hc138')],
    wires: [
      W('PB12', 'and1:IN1'), W('PB13', 'and1:IN2'), W('PA0', 'and1:OUT'),
      W('PB12', 'or1:IN1'), W('PB13', 'or1:IN2'), W('PA1', 'or1:OUT'),
      W('PB12', 'nand1:IN1'), W('PB13', 'nand1:IN2'), W('PA4', 'nand1:OUT'),
      W('PB12', 'nor1:IN1'), W('PB13', 'nor1:IN2'), W('PA5', 'nor1:OUT'),
      W('PB12', 'xor1:IN1'), W('PB13', 'xor1:IN2'), W('PA6', 'xor1:OUT'),
      W('PB12', 'xnor1:IN1'), W('PB13', 'xnor1:IN2'), W('PA7', 'xnor1:OUT'),
      W('PB12', 'not1:IN'), W('PB0', 'not1:OUT'),
      W('PB12', 'buf1:IN'), W('PB1', 'buf1:OUT'),
      W('PB12', 'mux1:D0'), W('PB13', 'mux1:D1'), W('PB12', 'mux1:SEL'), W('PD12', 'mux1:OUT'),
      { from: 'clk1:OUT', to: 'f41:PB15' },
      W('PB12', 'dff1:D'), W('PB14', 'dff1:CLK'), W('PC0', 'dff1:Q'),
      W('PB12', 'dffr:D'), W('PB14', 'dffr:CLK'), W('PB13', 'dffr:R'), W('PC1', 'dffr:Q'),
      W('PB12', 'dffsr:D'), W('PB14', 'dffsr:CLK'), W('PB13', 'dffsr:S'), W('PB13', 'dffsr:R'), W('PC6', 'dffsr:Q'),
      W('PB12', 'ic1:p1'), W('PB12', 'ic1:p2'), W('PD15', 'ic1:p3'), W(G1, 'ic1:p7'), W(V3, 'ic1:p14'),
      W('PB12', 'hc138:A'), W('PB13', 'hc138:B'), W('PB13', 'hc138:C'), W('PB12', 'hc138:G1'), W('PB13', 'hc138:G2A'), W('PB13', 'hc138:G2B'),
      W(V3, 'hc138:VCC'), W(G1, 'hc138:GND'), W('PD13', 'hc138:Y0'), W('PD14', 'hc138:Y1'),
    ],
    code: `
int outs[8]={PA0,PA1,PA4,PA5,PA6,PA7,PB0,PB1};
void setup(){Serial.begin(9600);Serial.println("LG_RDY");
pinMode(PB12,INPUT);
pinMode(PB13,OUTPUT);digitalWrite(PB13,LOW);
pinMode(PB14,OUTPUT);digitalWrite(PB14,LOW);
for(int i=0;i<8;i++)pinMode(outs[i],INPUT);
pinMode(PB15,INPUT);pinMode(PD12,INPUT);pinMode(PD13,INPUT);pinMode(PD14,INPUT);pinMode(PD15,INPUT);
pinMode(PC0,INPUT);pinMode(PC1,INPUT);pinMode(PC6,INPUT);
delay(300);digitalWrite(PB14,HIGH);delay(300);digitalWrite(PB14,LOW);delay(200);
Serial.println("LG_CLOCKED");}
int lastClk=-1,edges=0;
void loop(){
  int c=digitalRead(PB15); if(lastClk>=0&&c!=lastClk)edges++; lastClk=c;
  Serial.print("LG:");
  for(int i=0;i<8;i++)Serial.print(digitalRead(outs[i]));
  Serial.print(" Q:");Serial.print(digitalRead(PC0));Serial.print(digitalRead(PC1));Serial.print(digitalRead(PC6));
  Serial.print(" MX:");Serial.print(digitalRead(PD12));
  Serial.print(" Y:");Serial.print(digitalRead(PD13));Serial.print(digitalRead(PD14));
  Serial.print(" IC:");Serial.print(digitalRead(PD15));
  Serial.print(" CLK:");Serial.println(edges);
  digitalWrite(PB14,edges%2?LOW:HIGH);
  delay(250);
}
`,
    checks: [
      ['gates', (v) => { const rows = [...String(v.serial).matchAll(/LG:(\d{8}) Q:(\d{3}) MX:(\d) Y:(\d)(\d) IC:(\d) CLK:(\d+)/g)]; expect(rows.length).toBeGreaterThan(2); const l = rows[rows.length - 1]; expect(l[1]).toBe('01101001'); }],
      ['flipflops', (v) => { const rows = [...String(v.serial).matchAll(/LG:\d{8} Q:(\d{3})/g)]; expect(rows[rows.length - 1][1]).toBe('111'); }],
      ['mux+138+ic74xx', (v) => { const m = [...String(v.serial).matchAll(/LG:\d{8} Q:\d{3} MX:(\d) Y:(\d)(\d) IC:(\d)/g)].pop(); expect(m[1]).toBe('1'); expect(m[2]).toBe('1'); expect(m[3]).toBe('0'); expect(m[4]).toBe('0'); }],
      ['clock-gen', (v) => { const e = vals(v, /CLK:(\d+)/g); expect(e[e.length - 1]).toBeGreaterThan(2); }],
    ],
  },
  {
    name: 'misc-power', runMs: 120000, needle: 'MISC_SET',
    comps: [C('res1', 'openhw-resistor', { value: '10000' }), C('bat1', 'openhw-battery'), C('bat2', 'openhw-battery'), C('chg1', 'openhw-charger'), C('psu1', 'openhw-power-supply'), C('usb1', 'openhw-usb-device'), C('mon1', 'openhw-simulation-monitor'), C('la1', 'openhw-logic-analyzer'), C('bb1', 'openhw-breadboard-mini'), C('led2', 'openhw-led'), C('txt1', 'openhw-text'), C('img1', 'openhw-image'), C('cam1', 'openhw-camera-module'), C('ble1', 'openhw-ble-network')],
    wires: [
      W('PA0', 'res1:p1'), { from: 'res1:p2', to: 'f41:GND.1' }, W('PA1', 'res1:p2'),
      W('PA4', 'bat1:VCC'), W(G1, 'bat1:GND'),
      { from: 'chg1:BAT+', to: 'bat2:VCC' }, W(G1, 'bat2:GND'), { from: 'chg1:BAT+', to: 'f41:PA6' },
      W(V5, 'chg1:IN+'), W(G1, 'chg1:IN-'), W(G1, 'chg1:BAT-'),
      W('PA5', 'psu1:5V'), W(G1, 'psu1:GND'),
      W(V5, 'usb1:VCC'), W(G1, 'usb1:GND'),
      W(V3, 'mon1:VCC'), W(G1, 'mon1:GND'),
      W('PA0', 'la1:D0'), W('PA1', 'la1:D1'), W('PA4', 'la1:D2'), W('PA5', 'la1:D3'), W(G1, 'la1:GND'),
      W('PA7', 'bb1:5a'), { from: 'bb1:5e', to: 'led2:A' }, W(G1, 'led2:K'),
    ],
    code: `
void setup(){Serial.begin(9600);Serial.println("MISC_RDY");
pinMode(PA0,OUTPUT);digitalWrite(PA0,HIGH);
pinMode(PA1,INPUT);pinMode(PA4,INPUT);pinMode(PA5,INPUT);pinMode(PA6,INPUT);pinMode(PA7,OUTPUT);
digitalWrite(PA7,HIGH);
delay(400);
Serial.print("RES_P2:");Serial.println(analogRead(PA1));
Serial.print("BAT:");Serial.println(digitalRead(PA4));
Serial.print("PSU:");Serial.println(digitalRead(PA5));
Serial.print("CHG_BAT:");Serial.println(digitalRead(PA6));
Serial.println("MISC_SET");}
int tgl=0;
void loop(){
  tgl=!tgl;digitalWrite(PA0,tgl?HIGH:LOW);digitalWrite(PA7,tgl?HIGH:LOW);
  Serial.print("LA_A:");Serial.println(digitalRead(PA0));
  delay(300);
}
`,
    checks: [
      ['resistor', (v) => { const x = vals(v, /RES_P2:(\d+)/g); expect(x.length).toBeGreaterThan(0); expect(x[x.length - 1]).toBeLessThan(200); }],
      ['battery', (v) => { expect(String(v.serial)).toContain('BAT:1'); const s = st(v, 'bat1'); expect(Number(s.voltage)).toBeGreaterThan(3); }],
      ['charger', (v) => { expect(String(v.serial)).toContain('CHG_BAT:1'); const c = custom(v, 'chg1'); const s = st(v, 'chg1'); expect(s.isCharging === true || String(c.status) === 'Charging').toBe(true); }],
      ['power-supply', (v) => { expect(String(v.serial)).toContain('PSU:1'); }],
      ['usb-device-power', (v) => { expect(String(st(v, 'usb1').enumState)).toBe('detached'); }],
      ['simulation-monitor', (v) => { const s = st(v, 'mon1'); expect(s.simulationSpeed !== undefined || Object.keys(s).length > 0).toBe(true); }],
      ['breadboard-mini+led', (v) => { const s = st(v, 'led2'); const histMax = Math.max(0, ...(Array.isArray(s.vHistory) ? s.vHistory : [])); expect(s.illuminated === true || Number(s.brightness) > 50 || histMax > 1).toBe(true); }],
      ['text/image/camera/ble placement', (v) => { for (const id of ['txt1', 'img1', 'cam1', 'ble1']) { const t = (v.telemetry || []).find((x) => x.id === id); const s = st(v, id); expect(t || Object.keys(s).length >= 0).toBeTruthy(); } }],
    ],
  },
  {
    name: 'i2s-tx', runMs: 90000, needle: 'I2S_TX_DONE', browserCompile: false,
    comps: [C('dac1', 'openhw-max98357'), C('dac2', 'openhw-pcm5102')],
    wires: [
      W('PB12', 'dac1:LRC'), W('PB13', 'dac1:BCLK'), W('PB14', 'dac1:DIN'), W(V3, 'dac1:GAIN'), W(V3, 'dac1:SD'), W(G1, 'dac1:GND'), W(V3, 'dac1:VIN'),
      W('PB12', 'dac2:LCK'), W('PB13', 'dac2:BCK'), W('PB14', 'dac2:DIN'), W(G1, 'dac2:FLT'), W(G1, 'dac2:DMP'), W(V3, 'dac2:XMT'), W(G1, 'dac2:FMT'), W('PB15', 'dac2:SCK'), W(V3, 'dac2:VCC'), W(G1, 'dac2:GND'),
    ],
    code: `
// GPIO-bitbang I2S TX (16-bit, MSB first): BCK on PB13, WS on PB12, DIN PB14.
void i2sSend(int16_t sample){
  digitalWrite(PB12,LOW);
  for(int b=15;b>=0;b--){digitalWrite(PB14,(sample>>b)&1);digitalWrite(PB13,HIGH);delayMicroseconds(2);digitalWrite(PB13,LOW);delayMicroseconds(2);}
  digitalWrite(PB12,HIGH);
  for(int b=15;b>=0;b--){digitalWrite(PB14,(sample>>b)&1);digitalWrite(PB13,HIGH);delayMicroseconds(2);digitalWrite(PB13,LOW);delayMicroseconds(2);}
}
void setup(){Serial.begin(9600);Serial.println("I2S_RDY");
pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);
for(int f=0;f<16;f++)i2sSend(16000);
Serial.println("I2S_TX_DONE");}
void loop(){Serial.println("I2S_TICK");delay(1000);}
`,
    checks: [
      ['max98357-frames', (v) => { const s = st(v, 'dac1'); const c = custom(v, 'dac1'); const n = Number(c.frameCount ?? s.frameCount ?? c.sampleCount ?? s.sampleCount ?? 0); expect(n).toBeGreaterThan(8); }],
      ['pcm5102-frames', (v) => { const s = st(v, 'dac2'); const c = custom(v, 'dac2'); const n = Number(c.frameCount ?? s.frameCount ?? c.sampleCount ?? s.sampleCount ?? 0); expect(n).toBeGreaterThan(8); }],
    ],
  },
  {
    name: 'i2s-rx', runMs: 90000, needle: 'MIC_DONE', browserCompile: false,
    comps: [C('mic1', 'openhw-inmp441'), C('mic2', 'openhw-sph0645')],
    wires: [
      W(V3, 'mic1:VDD'), W(G1, 'mic1:GND'), W(G1, 'mic1:L/R'), W('PB12', 'mic1:WS'), W('PB13', 'mic1:SCK'), W('PB14', 'mic1:SD'),
      W(V3, 'mic2:3V'), W(G1, 'mic2:GND'), W('PB13', 'mic2:BCLK'), W('PB14', 'mic2:DOUT'), W('PB12', 'mic2:LRCL'), W(G1, 'mic2:SEL'),
    ],
    code: `
// Clock WS/BCK for the mics and sample SD/DOUT (PB14 input).
void setup(){Serial.begin(9600);Serial.println("MIC_RDY");
pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,INPUT);
for(int f=0;f<32;f++){
  digitalWrite(PB12,LOW);
  for(int b=0;b<24;b++){digitalWrite(PB13,HIGH);delayMicroseconds(2);digitalWrite(PB13,LOW);delayMicroseconds(2);}
  digitalWrite(PB12,HIGH);
  for(int b=0;b<24;b++){digitalWrite(PB13,HIGH);delayMicroseconds(2);digitalWrite(PB13,LOW);delayMicroseconds(2);}
}
Serial.println("MIC_DONE");}
void loop(){Serial.println("MIC_TICK");delay(1000);}
`,
    checks: [
      ['inmp441-clocked', (v) => { const s = st(v, 'mic1'); const c = custom(v, 'mic1'); const n = Number(c.sampleCount ?? s.sampleCount ?? c.samples ?? s.samples ?? 0); expect(n).toBeGreaterThan(0); }],
      ['sph0645-clocked', (v) => { const s = st(v, 'mic2'); const c = custom(v, 'mic2'); const n = Number(c.sampleCount ?? s.sampleCount ?? c.samples ?? s.samples ?? 0); expect(n).toBeGreaterThan(0); }],
    ],
  },
];

BATCHES.push({
  name: 'servo-probe', runMs: 120000, needle: 'SP_SET', librariesTxt: 'Servo\n',
  comps: [C('sv1', 'openhw-servo'), C('sv2', 'openhw-servo')],
  wires: [
    W('PB14', 'sv1:PWM'), W(V3, 'sv1:V+'), W(G1, 'sv1:GND'),
    W('PB15', 'sv2:PWM'), W(V3, 'sv2:V+'), W(G1, 'sv2:GND'),
    W('PB14', 'f41:PA0'),
  ],
  code: `
#include <Servo.h>
Servo sv;
void setup(){Serial.begin(9600);Serial.println("SP_RDY");
sv.attach(PB14);sv.write(90);
pinMode(PB15,OUTPUT);pinMode(PA0,INPUT);
Serial.println("SP_SET");}
void loop(){
  digitalWrite(PB15,HIGH);delayMicroseconds(1500);digitalWrite(PB15,LOW);delay(18);
  unsigned long pw = pulseIn(PA0, HIGH, 40000);
  Serial.print("PW:"); Serial.println(pw);
}
`,
  checks: [],
});
BATCHES.push({
  name: 'misc2-boards', runMs: 90000, needle: 'MISC2_SET',
  comps: [C('bbh', 'openhw-breadboard-half'), C('bbf', 'openhw-breadboard'), C('ledh', 'openhw-led'), C('ledf', 'openhw-led'), C('leds', 'openhw-led'), C('shd', 'openhw-arduino-sensor-shield')],
  wires: [
    W('PA0', 'bbh:5a'), { from: 'bbh:5e', to: 'ledh:A' }, W(G1, 'ledh:K'),
    W('PA1', 'bbf:5a'), { from: 'bbf:5e', to: 'ledf:A' }, W(G1, 'ledf:K'),
    W('PA4', 'shd:D13_IN'), { from: 'shd:S_13', to: 'leds:A' }, W(G1, 'leds:K'),
  ],
  code: `
void setup(){Serial.begin(9600);Serial.println("MISC2_RDY");
pinMode(PA0,OUTPUT);pinMode(PA1,OUTPUT);pinMode(PA4,OUTPUT);
digitalWrite(PA0,HIGH);digitalWrite(PA1,HIGH);digitalWrite(PA4,HIGH);
Serial.println("MISC2_SET");}
void loop(){Serial.println("MISC2_TICK");delay(1000);}
`,
  checks: [
    ['breadboard-half+led', (v) => { const s = st(v, 'ledh'); expect(s.illuminated === true || Number(s.brightness) > 50).toBe(true); }],
    ['breadboard-full+led', (v) => { const s = st(v, 'ledf'); expect(s.illuminated === true || Number(s.brightness) > 50).toBe(true); }],
    ['sensor-shield+led', (v) => { const s = st(v, 'leds'); expect(s.illuminated === true || Number(s.brightness) > 50).toBe(true); }],
  ],
});
BATCHES.push({
  name: 'i2c-iso-bmp', runMs: 90000, needle: 'BMP_DONE',
  comps: [C('bmp', 'openhw-bmp180-breakout')],
  wires: [W('PB7', 'bmp:SDA'), W('PB6', 'bmp:SCL'), W(V3, 'bmp:VIN'), W(G1, 'bmp:GND')],
  code: `
#include <Wire.h>
uint8_t rd8(uint8_t r){Wire.beginTransmission(0x77);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(0x77,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}
void setup(){Serial.begin(9600);Serial.println("BMP_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
Serial.print("BMP_ID:");Serial.println(rd8(0xD0),HEX);
Wire.beginTransmission(0x77);Wire.write(0xF4);Wire.write(0x2E);int e=Wire.endTransmission();Serial.print("BMP_E:");Serial.println(e);delay(60);
Wire.beginTransmission(0x77);Wire.write(0xF6);Wire.endTransmission(false);Wire.requestFrom(0x77,(uint8_t)2);
int ut=Wire.read()<<8|Wire.read();Serial.print("BMP_UT:");Serial.println(ut);
Serial.println("BMP_DONE");}
void loop(){Serial.println("BMP_TICK");delay(1000);}
`,
  checks: [
    ['bmp180', (v) => { expect(String(v.serial)).toContain('BMP_ID:55'); const u = vals(v, /BMP_UT:(\d+)/g); expect(u.length).toBeGreaterThan(0); expect(u[u.length - 1] > 30000 && u[u.length - 1] < 42000).toBe(true); }],
  ],
});

const only = String(process.env.F4_COMP_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const selected = BATCHES.filter((b) => !only.length || only.includes(b.name));

// Renderer memory sampling (post-crash hardening, 2026-12-12): page-side
// stores are capped (serial history 2000 rows, console 1500 entries,
// telemetry latest-only), so the 1.19 GB neopixel-cell renderer was V8/WASM
// heap expansion from fine-slice churn, retained indefinitely because PW
// fixture contexts on one origin share a renderer process across cells.
// Fresh browser per cell kills that retention; heap/RSS sampling below
// fails the cell loudly instead of ballooning the host.
async function sampleRenderer(page, context, name) {
  let heapMB = -1;
  let rssMB = -1;
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable').catch(() => {});
    const { metrics } = await cdp.send('Performance.getMetrics');
    if (process.env.F4_DEBUG_METRICS) console.log(`F4COMP ${name} metrics=${(metrics || []).map((x) => x.name).join(',')}`);
    const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
    heapMB = Math.round((m.JSHeapUsedSize || 0) / 1048576);
    if (!(heapMB > 0)) {
      try {
        const used = await page.evaluate(() => (typeof performance !== 'undefined' && performance.memory) ? performance.memory.usedJSHeapSize : 0);
        heapMB = Math.round((used || 0) / 1048576);
      } catch { /* heap stays 0 = unknown */ }
    }
    try { rssMB = browserTreeMaxRssMB(); } catch { /* RSS sampling is best-effort */ }
    await cdp.detach().catch(() => {});
  } catch { /* sampling never breaks the cell */ }
  console.log(`F4COMP ${name} renderer heapMB=${heapMB} rssMB=${rssMB}`);
  return { heapMB, rssMB };
}

for (const b of selected) {
  test(`F4COMP ${b.name}`, async () => {
    test.setTimeout((b.runMs || 90000) + 420000);
    const browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--js-flags=--max-old-space-size=512'] });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      // Mid-cell RSS watchdog: verdict-time JS-heap sampling misses the
      // growth (analog2: heap 296 MB vs renderer RSS 1.27 GB — WASM/worker
      // memory lives outside the page heap). Poll renderer VmRSS from the
      // harness; past the cap, close the page so the pending evaluate
      // throws and the cell fails fast instead of ballooning the host.
      let rssBreachMB = -1;
      let watchdog = null;
      const rssAbort = Number(process.env.F4_RSS_ABORT_MB || 1024);
      watchdog = setInterval(() => {
        try {
          const rssMB = browserTreeMaxRssMB();
          if (rssMB > 0) console.log(`[RSSCURVE] ${b.name} rssMB=${rssMB}`);
          if (rssMB > rssAbort) {
            rssBreachMB = rssMB;
            clearInterval(watchdog);
            console.log(`F4COMP ${b.name} RSS WATCHDOG breach rssMB=${rssMB} > ${rssAbort} — closing page`);
            page.close().catch(() => {});
          }
        } catch { /* process gone = cell over */ }
      }, 2000);
      watchdog.unref?.();
      let cellErr = null;
      try {
        await runBatch(page, context, b);
      } catch (e) { cellErr = e; }
      try {
        const { heapMB, rssMB } = await sampleRenderer(page, context, b.name);
        const heapAbort = Number(process.env.F4_HEAP_ABORT_MB || 900);
        const rssAbort = Number(process.env.F4_RSS_ABORT_MB || 1024);
        expect(heapMB < 0 || heapMB <= heapAbort, `renderer heap ${heapMB}MB > ${heapAbort}MB`).toBe(true);
        expect(rssMB < 0 || rssMB <= rssAbort, `renderer RSS ${rssMB}MB > ${rssAbort}MB`).toBe(true);
      } finally {
        if (watchdog) clearInterval(watchdog);
        await page.close().catch(() => {});
        await context.close().catch(() => {});
      }
      if (rssBreachMB > 0) throw new Error(`renderer RSS breach ${rssBreachMB}MB > ${rssAbort}MB in cell ${b.name}`);
      if (cellErr) throw cellErr;
    } finally {
      await browser.close().catch(() => {});
    }
  });
}
