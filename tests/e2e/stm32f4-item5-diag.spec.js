import { test, expect } from '@playwright/test';

// Item5 diag: F401 combo — print rtc1/sd1/hx1 live state to discriminate
// tap-shadow (JS model saw bytes) vs regfile-only vs no-device.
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

const BOARDS = [
  { tag: 'F401', type: 'openhw-stm32f401', id: 'f401' },
  { tag: 'F429', type: 'openhw-stm32f429', id: 'f429' },
];

for (const V of BOARDS) {
  test(`item5 diag ${V.tag} combo`, async ({ page }) => {
    test.setTimeout(420000);
    const logs = [];
    page.on('console', (m) => { const t = m.text(); if (/I2C|error|Error|warn/i.test(t)) logs.push(`console.${m.type()}: ${t.slice(0, 200)}`); });
    page.on('pageerror', (e) => logs.push(`pageerror: ${String(e).slice(0, 200)}`));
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
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(10000);
    const B = (pin) => `${V.id}:${pin}`;
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: [
        { id: V.id, type: V.type, attrs: {}, x: 100, y: 100 },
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
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, serialNeedle: 'VB_DONE', selectTelemetry: ['rtc1', 'mx1', 'sd1', 'hx1'], telemetryMode: 'detail',
    }));
    const st = (id) => (verdict.liveOop || {})[id] || {};
    console.log(`DIAG5 ${V.tag} pass=${verdict.pass} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 260))}`);
    console.log(`DIAG5 ${V.tag} rtc1=${JSON.stringify(st('rtc1')).slice(0, 600)}`);
    console.log(`DIAG5 ${V.tag} sd1=${JSON.stringify(st('sd1')).slice(0, 400)}`);
    console.log(`DIAG5 ${V.tag} hx1=${JSON.stringify(st('hx1')).slice(0, 400)}`);
    console.log(`DIAG5 ${V.tag} logs=${logs.slice(-12).join(' | ')}`);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
}
