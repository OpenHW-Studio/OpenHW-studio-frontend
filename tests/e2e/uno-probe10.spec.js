import { test, expect } from '@playwright/test';

const CIRCUIT = {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'tft1', type: 'openhw-ili9341', attrs: {}, x: 400, y: 40 },
        { id: 'tft2', type: 'openhw-ili9341-touch', attrs: {}, x: 400, y: 140 },
        { id: 'nk1', type: 'openhw-nokia-5110', attrs: {}, x: 400, y: 240 },
        { id: 'ep1', type: 'openhw-ePaperDisplay', attrs: {}, x: 560, y: 140 },
        { id: 'tm1', type: 'openhw-tm1637-7segment', attrs: {}, x: 560, y: 240 },
        { id: 'mux16', type: 'openhw-hp4067', attrs: {}, x: 700, y: 200 },
      ],
      wires: [
        { from: 'uno1:10', to: 'tft1:CS' }, { from: 'uno1:9', to: 'tft1:DC' }, { from: 'uno1:8', to: 'tft1:RESET' },
        { from: 'uno1:11', to: 'tft1:MOSI' }, { from: 'uno1:13', to: 'tft1:SCK' }, { from: 'uno1:5V', to: 'tft1:LED' },
        { from: 'uno1:5V', to: 'tft1:VCC' }, { from: 'uno1:gnd_1', to: 'tft1:GND' },
        { from: 'uno1:7', to: 'tft2:CS' }, { from: 'uno1:6', to: 'tft2:DC' }, { from: 'uno1:5', to: 'tft2:RESET' },
        { from: 'uno1:11', to: 'tft2:MOSI' }, { from: 'uno1:13', to: 'tft2:SCK' }, { from: 'uno1:5V', to: 'tft2:LED' },
        { from: 'uno1:5V', to: 'tft2:VCC' }, { from: 'uno1:gnd_1', to: 'tft2:GND' },
        { from: 'uno1:11', to: 'nk1:DN' }, { from: 'uno1:13', to: 'nk1:SCLK' }, { from: 'uno1:4', to: 'nk1:SCE' },
        { from: 'uno1:3', to: 'nk1:DC' }, { from: 'uno1:2', to: 'nk1:RST' }, { from: 'uno1:5V', to: 'nk1:VCC' }, { from: 'uno1:gnd_1', to: 'nk1:GND' },
        { from: 'uno1:11', to: 'ep1:DIN' }, { from: 'uno1:13', to: 'ep1:CLK' }, { from: 'uno1:A0', to: 'ep1:CS' },
        { from: 'uno1:A1', to: 'ep1:DC' }, { from: 'uno1:A2', to: 'ep1:RST' }, { from: 'uno1:5V', to: 'ep1:VCC' }, { from: 'uno1:gnd_1', to: 'ep1:GND' },
        { from: 'uno1:A3', to: 'tm1:CLK' }, { from: 'uno1:A4', to: 'tm1:DIO' }, { from: 'uno1:5V', to: 'tm1:VCC' }, { from: 'uno1:gnd_1', to: 'tm1:GND' },
        { from: 'uno1:gnd_1', to: 'mux16:GND' }, { from: 'uno1:5V', to: 'mux16:VCC' }, { from: 'uno1:gnd_1', to: 'mux16:EN' },
        { from: 'uno1:A0', to: 'mux16:S0' }, { from: 'uno1:A1', to: 'mux16:S1' }, { from: 'uno1:A2', to: 'mux16:S2' }, { from: 'uno1:gnd_1', to: 'mux16:S3' },
        { from: 'mux16:SIG', to: 'uno1:A5' }, { from: 'uno1:5V', to: 'mux16:C0' }, { from: 'uno1:gnd_1', to: 'mux16:C1' }, { from: 'uno1:3v3', to: 'mux16:C2' },
      ],
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_ILI9341.h>',
        'Adafruit_ILI9341 tft(10,9,8);',
        'Adafruit_ILI9341 tft2(7,6,5);',
        'void nkcmd(uint8_t c){digitalWrite(3,LOW);digitalWrite(4,LOW);SPI.transfer(c);digitalWrite(4,HIGH);}',
        'void wcmd(uint8_t c){digitalWrite(A1,LOW);digitalWrite(A0,LOW);SPI.transfer(c);digitalWrite(A0,HIGH);}',
        'void wdat(uint8_t d){digitalWrite(A1,HIGH);digitalWrite(A0,LOW);SPI.transfer(d);digitalWrite(A0,HIGH);}',
        'void bb(uint8_t b){for(uint8_t i=0;i<8;i++){digitalWrite(A3,LOW);digitalWrite(A4,(b>>i)&1);delayMicroseconds(50);digitalWrite(A3,HIGH);delayMicroseconds(50);}digitalWrite(A3,LOW);pinMode(A4,INPUT);digitalWrite(A3,HIGH);delayMicroseconds(50);pinMode(A4,OUTPUT);digitalWrite(A3,LOW);}',
        'void tmstart(){digitalWrite(A3,HIGH);digitalWrite(A4,HIGH);delayMicroseconds(50);digitalWrite(A4,LOW);delayMicroseconds(50);}',
        'void tmstop(){digitalWrite(A3,LOW);digitalWrite(A4,LOW);delayMicroseconds(50);digitalWrite(A3,HIGH);delayMicroseconds(50);digitalWrite(A4,HIGH);delayMicroseconds(50);}',
        'int rdStable(){int v=analogRead(A5);for(int i=0;i<80;i++){delay(10);int n=analogRead(A5);if(n==v)return v;v=n;}return v;}',
        'void setup(){Serial.begin(9600);Serial.println("T4_READY");SPI.begin();',
        'tft.begin();tft.fillScreen(ILI9341_RED);Serial.println("ILI_DONE");',
        'tft2.begin();tft2.fillScreen(ILI9341_GREEN);Serial.println("TOUCH_DONE");',
        'pinMode(4,OUTPUT);pinMode(3,OUTPUT);pinMode(2,OUTPUT);digitalWrite(2,LOW);delay(10);digitalWrite(2,HIGH);nkcmd(0x21);nkcmd(0xB8);nkcmd(0x04);nkcmd(0x14);nkcmd(0x20);nkcmd(0x0C);digitalWrite(3,HIGH);digitalWrite(4,LOW);for(int i=0;i<504;i++)SPI.transfer(0xFF);digitalWrite(4,HIGH);Serial.println("NK_DONE");',
        // HP4067 phase BEFORE ePaper: mux S2 shares A2 with ePaper RST.
        // Holding S2 LOW for HP reads would hold the ePaper in reset
        // (ramPointer=0) if ePaper ran first. rdStable polls the ADC
        // until two consecutive reads agree (mux model updates on the
        // runner tick, which lags guest cycles under load).
        'pinMode(A0,OUTPUT);pinMode(A1,OUTPUT);pinMode(A2,OUTPUT);digitalWrite(A0,LOW);digitalWrite(A1,LOW);digitalWrite(A2,LOW);delay(40);Serial.print("HP_CH0:");Serial.println(rdStable());digitalWrite(A0,HIGH);delay(40);Serial.print("HP_CH1:");Serial.println(rdStable());digitalWrite(A0,LOW);digitalWrite(A1,HIGH);delay(40);Serial.print("HP_CH2:");Serial.println(rdStable());',
        'pinMode(A0,OUTPUT);pinMode(A1,OUTPUT);pinMode(A2,OUTPUT);digitalWrite(A2,LOW);delay(10);digitalWrite(A2,HIGH);wcmd(0x24);for(int i=0;i<64;i++)wdat(0x00);Serial.println("EP_DONE");',
        'pinMode(A3,OUTPUT);pinMode(A4,OUTPUT);tmstart();bb(0x40);tmstop();tmstart();bb(0xC0);bb(0x3F);bb(0x06);bb(0x5B);bb(0x4F);tmstop();tmstart();bb(0x8F);tmstop();Serial.println("TM_DONE");',
        'Serial.println("T4_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\n',
    };

test('probe T4 HP_CH2 trace', async ({ page }) => {
  test.setTimeout(300000);
  const logs = [];
  page.on('console', (m) => { const t = m.text(); if (t.includes('HPDBG')) logs.push(t.slice(0, 300)); });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 180000 });
  await page.waitForTimeout(5000);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), CIRCUIT);
  console.log('PROBE10_SETUP:', JSON.stringify(setup));
  let verdict;
  try {
    verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 16000, selectTelemetry: ['mux16', 'ep1'], serialNeedle: 'T4_READY', telemetryMode: 'detail' }));
  } catch (e) {
    console.log('PROBE10_HMR_RETRY:', String(e?.message || e).slice(0, 120));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 180000 });
    await page.waitForTimeout(5000);
    await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), CIRCUIT);
    verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 16000, selectTelemetry: ['mux16', 'ep1'], serialNeedle: 'T4_READY', telemetryMode: 'detail' }));
  }
  console.log('PROBE10_SERIAL:', String(verdict.serial || '').slice(0, 900));
  console.log('PROBE10_MUXLIVE:', JSON.stringify((verdict.liveOop || {}).mux16));
  console.log('PROBE10_SYNC:', JSON.stringify(logs.filter((l) => l.includes('sync pin=S0') || l.includes('sync pin=S1')).slice(0, 40), null, 1).slice(0, 6000));
  console.log('PROBE10_POLL:', JSON.stringify(logs.filter((l) => l.includes('upd ch2') || l.includes('poll A5')), null, 1).slice(0, 6000));
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  expect(setup.ok).toBe(true);
});
