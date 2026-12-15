import { test, expect } from '@playwright/test';

// Diagnostic (round-6 B): F411 full combo sketch (variant spec BUS_CODE).
// Poll snapshot while run() pending; logs survive a renderer death.
const BUS_CODE = `
#include <Wire.h>
#include <SPI.h>
uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}
void mxwr(uint8_t r,uint8_t d){digitalWrite(PA4,LOW);SPI.transfer(r);SPI.transfer(d);digitalWrite(PA4,HIGH);delay(60);}
uint8_t X(uint8_t b){return SPI.transfer(b);}
uint8_t sdCmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}
unsigned long hxRead(){
pinMode(PA0,INPUT);pinMode(PA1,OUTPUT);digitalWrite(PA1,LOW);delay(300);
unsigned long v=0;
for(int i=0;i<24;i++){digitalWrite(PA1,HIGH);delay(40);v=(v<<1)|(digitalRead(PA0)?1:0);digitalWrite(PA1,LOW);delay(40);}
digitalWrite(PA1,HIGH);delay(40);digitalWrite(PA1,LOW);delay(40);
return v;}
void setup(){Serial.begin(9600);Serial.println("VB_RDY");
Wire.setSDA(PB7);Wire.setSCL(PB6);Wire.begin();
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x56);Wire.write(0x34);Wire.write(0x12);Wire.write(0x01);Wire.write(0x01);Wire.write(0x01);Wire.write(0x24);Wire.endTransmission();delay(60);
Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)7);
int s=bcd(Wire.read()),m=bcd(Wire.read()),h=bcd(Wire.read());Wire.read();
int d=bcd(Wire.read()),mo=bcd(Wire.read()),y=bcd(Wire.read());
Serial.print("RTC:");Serial.print(h);Serial.print(":");Serial.print(m);Serial.print(":");Serial.print(s);Serial.print(" D");Serial.print(d);Serial.print("/");Serial.print(mo);Serial.print("/20");Serial.println(y);
SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));
pinMode(PA4,OUTPUT);pinMode(PC_6,OUTPUT);digitalWrite(PA4,HIGH);digitalWrite(PC_6,HIGH);delay(120);
mxwr(0x0C,0x01);mxwr(0x0A,0x08);mxwr(0x0B,0x07);mxwr(0x01,0x7E);mxwr(0x02,0x30);Serial.println("MX_DRAWN");
SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));
digitalWrite(PC_6,HIGH);for(int i=0;i<10;i++)X(0xFF);
digitalWrite(PC_6,LOW);X(0xFF);delay(5);
uint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=sdCmd(0,0,0x95);if(r==0xFF){digitalWrite(PC_6,HIGH);X(0xFF);digitalWrite(PC_6,LOW);X(0xFF);}}
Serial.print("SD_R0:");Serial.println(r,HEX);
for(int t=0;t<100;t++){sdCmd(55,0,0xFF);r=sdCmd(41,0x40000000,0xFF);if(r==0)break;}
Serial.print("SD_R41:");Serial.println(r,HEX);
digitalWrite(PC_6,HIGH);X(0xFF);
Serial.print("HX:");Serial.println(hxRead());
Serial.println("VB_DONE");}
void loop(){Serial.println("VB_TICK");delay(1000);}
`;

test.describe('F411 combo diag', () => {
  test.setTimeout(420000);
  test('combo sketch diag', async ({ page }) => {
    const logs = [];
    page.on('console', (m) => logs.push(`console.${m.type()}: ${m.text().slice(0, 250)}`));
    page.on('pageerror', (e) => logs.push(`pageerror: ${String(e).slice(0, 250)}`));
    page.on('framenavigated', (f) => logs.push(`nav: ${f.url().slice(0, 140)}`));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 120000 });
    await page.waitForTimeout(10000);
    const B = (pin) => `f411:${pin}`;
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: [
        { id: 'f411', type: 'openhw-stm32f411', attrs: {}, x: 100, y: 100 },
        { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 450, y: 120 },
        { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 450, y: 260 },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 400 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: 2.5 }, x: 450, y: 540 },
      ],
      wires: [
        { from: B('PB7'), to: 'rtc1:SDA' }, { from: B('PB6'), to: 'rtc1:SCL' }, { from: B('3V3'), to: 'rtc1:VCC' }, { from: B('GND.1'), to: 'rtc1:GND' },
        { from: B('PA7'), to: 'mx1:DIN' }, { from: B('PA5'), to: 'mx1:CLK' }, { from: B('PA4'), to: 'mx1:CS' }, { from: B('3V3'), to: 'mx1:VCC' }, { from: B('GND.1'), to: 'mx1:GND' },
        { from: B('PA6'), to: 'sd1:MISO' }, { from: B('PA7'), to: 'sd1:MOSI' }, { from: B('PA5'), to: 'sd1:SCK' }, { from: B('PC6'), to: 'sd1:CS' }, { from: B('3V3'), to: 'sd1:VCC' }, { from: B('GND.1'), to: 'sd1:GND' }, { from: B('GND.2'), to: 'sd1:CD' },
        { from: B('PA0'), to: 'hx1:DT' }, { from: B('PA1'), to: 'hx1:SCK' }, { from: B('3V3'), to: 'hx1:VCC' }, { from: B('GND.1'), to: 'hx1:GND' },
      ],
      code: BUS_CODE,
    });
    console.log('DIAG2 setup=', JSON.stringify(setup).slice(0, 300));
    let verdict = null, verdictErr = null;
    const runP = page.evaluate(() => window.OpenHWE2E.run({ forMs: 90000, serialNeedle: 'VB_DONE', telemetryMode: 'detail' }))
      .then((v) => { verdict = v; }).catch((e) => { verdictErr = String(e).slice(0, 200); });
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(5000);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot?.() || null).catch((e) => ({ err: String(e).slice(0, 120) }));
      console.log(`DIAG2 poll${i} verdict=${verdict ? 'done' : (verdictErr ? 'err' : 'pending')} serial=${JSON.stringify(String(snap?.serialText || snap?.err || '').slice(0, 200))}`);
      if (verdict || verdictErr) break;
    }
    console.log('DIAG2 verdict=', JSON.stringify(verdict).slice(0, 500), 'err=', verdictErr);
    console.log('DIAG2 pagelogs=\n' + logs.slice(-25).join('\n'));
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    expect(setup.ok).toBe(true);
  });
});
