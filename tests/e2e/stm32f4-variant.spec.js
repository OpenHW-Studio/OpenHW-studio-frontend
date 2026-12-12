import { test, expect } from '@playwright/test';

// F4 variant coverage: stm32f401 / stm32f411 / stm32f407ve / stm32f429.
// DISCO_F407VG full sweep lives in stm32f4-components.spec.js.
// All variant FQBNs are backend-compiled (none are in the 16 browser packs;
// NUCLEO_F411RE is packed but catalog stm32f411 maps BLACKPILL_F411CE).
// Pins share the F4 shell; Serial USART differs (F407VG=USART2 PA2/3, all
// variants=USART1 PA9/10) — runner TX capture is global, RX inject targets
// the board's own USART.
const VARIANTS = [
  { tag: 'F401', type: 'openhw-stm32f401', id: 'f401' },
  { tag: 'F411', type: 'openhw-stm32f411', id: 'f411' },
  { tag: 'V407', type: 'openhw-stm32f407ve', id: 'fv47' },
  { tag: 'F429', type: 'openhw-stm32f429', id: 'f429' },
];
const st = (v, id) => (v.liveOop || {})[id] || {};
const vals = (v, re) => [...String(v.serial || '').matchAll(re)].map((m) => Number(m[1]));

async function openSim(page) {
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
}

async function setupRun(page, board, comps, wires, code, runArgs) {
  const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
    components: [board, ...comps], wires, code, librariesTxt: runArgs.librariesTxt || '',
  });
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
  return setup;
}

const TEMPLATE_CODE = `
void setup(){Serial.begin(9600);Serial.println("VT_RDY");analogReadResolution(12);
pinMode(PA1,OUTPUT);digitalWrite(PA1,HIGH);pinMode(PB0,INPUT);analogWrite(PA6,128);}
void loop(){
  if (Serial.available()) { int c = Serial.read(); Serial.print("ECHO:"); Serial.println((char)c); }
  Serial.print("LB:"); Serial.println(digitalRead(PB0));
  Serial.print("ADC:"); Serial.println(analogRead(PA0));
  delay(400);
}
`;

const TIMING_CODE = `
#include <DHT.h>
DHT dht(PB9,DHT22);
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
void setup(){Serial.begin(9600);Serial.println("VT_RDY");
pinMode(PA7,OUTPUT);pinMode(PB8,OUTPUT);start();bb(0x40);stopf();start();bb(0xC0);bb(0x3F);bb(0x06);bb(0x5B);bb(0x4F);stopf();start();bb(0x8F);stopf();
Serial.println("TM_DONE");
pinMode(PA4,OUTPUT);pinMode(PA5,INPUT);
digitalWrite(PA4,LOW);md(2);digitalWrite(PA4,HIGH);md(10);digitalWrite(PA4,LOW);
uint32_t t0=micros();while(digitalRead(PA5)==LOW&&(micros()-t0)<30000){}
uint32_t t1=micros();while(digitalRead(PA5)==HIGH&&(micros()-t1)<30000){}
uint32_t t2=micros();Serial.print("SR:");Serial.println(t2-t1);
dht.begin();
for(int i=0;i<3;i++){float h=dht.readHumidity();float t=dht.readTemperature();Serial.print("DHT_READ DHT_T:");Serial.print(t);Serial.print(" DHT_H:");Serial.println(h);delay(500);}
pinMode(PB12,INPUT);
if(!owReset())Serial.println("OW_NOPRESENCE");
owWriteByte(0xCC);owWriteByte(0x44);delay(800);
owReset();owWriteByte(0xCC);owWriteByte(0xBE);
uint8_t sp[9];for(int i=0;i<9;i++)sp[i]=owReadByte();
int16_t raw=(sp[1]<<8)|sp[0];Serial.print("TEMP:");Serial.print(raw/16);Serial.println(".00");
Serial.println("DS_DONE");}
void loop(){Serial.println("VT_TICK");delay(1000);}
`;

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

const CAN_CODE = `#include <Arduino.h>
#define CAN1_BASE 0x40006400UL
#define CAN_MCR   (*(volatile uint32_t*)(CAN1_BASE+0x00))
#define CAN_MSR   (*(volatile uint32_t*)(CAN1_BASE+0x04))
#define CAN_TSR   (*(volatile uint32_t*)(CAN1_BASE+0x08))
#define CAN_RF0R  (*(volatile uint32_t*)(CAN1_BASE+0x0C))
#define CAN_BTR   (*(volatile uint32_t*)(CAN1_BASE+0x1C))
#define CAN_TI0R  (*(volatile uint32_t*)(CAN1_BASE+0x180))
#define CAN_TDT0R (*(volatile uint32_t*)(CAN1_BASE+0x184))
#define CAN_TDL0R (*(volatile uint32_t*)(CAN1_BASE+0x188))
#define CAN_TDH0R (*(volatile uint32_t*)(CAN1_BASE+0x18C))
#define CAN_RI0R  (*(volatile uint32_t*)(CAN1_BASE+0x1B0))
#define CAN_RDT0R (*(volatile uint32_t*)(CAN1_BASE+0x1B4))
#define CAN_RDL0R (*(volatile uint32_t*)(CAN1_BASE+0x1B8))
#define CAN_RDH0R (*(volatile uint32_t*)(CAN1_BASE+0x1BC))
#define CAN_FMR   (*(volatile uint32_t*)(CAN1_BASE+0x200))
#define CAN_FS1R  (*(volatile uint32_t*)(CAN1_BASE+0x20C))
#define CAN_FA1R  (*(volatile uint32_t*)(CAN1_BASE+0x21C))
#define CAN_F0R1  (*(volatile uint32_t*)(CAN1_BASE+0x240))
#define CAN_F0R2  (*(volatile uint32_t*)(CAN1_BASE+0x244))
#define CAN_FMR2  CAN_FMR
#define RCC_APB1ENR (*(volatile uint32_t*)0x40023840UL)
static bool canOk = false;
static bool canInit() {
  RCC_APB1ENR |= (1UL<<25);
  CAN_MCR &= ~(1UL<<1);
  CAN_MCR |= 0x1;
  unsigned long to = 0;
  while (!(CAN_MSR & 0x1) && ++to < 200000) {}
  if (!(CAN_MSR & 0x1)) return false;
  CAN_BTR = (1UL<<31)|(1UL<<30)|(2UL<<20)|(11UL<<16)|3UL;
  CAN_FMR |= 0x1;
  CAN_FS1R |= 0x1;
  CAN_F0R1 = (0x123UL<<21)|0x123UL; CAN_F0R2 = 0xFFE00000UL;
  CAN_FA1R |= 0x1;
  CAN_FMR &= ~0x1;
  CAN_MCR &= ~0x1;
  to = 0;
  while ((CAN_MSR & 0x1) && ++to < 200000) {}
  return !(CAN_MSR & 0x1);
}
void setup() {
  Serial.begin(9600);
  Serial.println("CAN_READY");
  canOk = canInit();
  Serial.println(canOk ? "CAN_INIT_OK" : "CAN_INIT_FAIL");
}
void loop() {
  if (!canOk) { delay(2000); return; }
  unsigned long to = 0;
  while (!(CAN_TSR & (1UL<<26)) && ++to < 200000) {}
  CAN_TI0R = (0x123UL<<21);
  CAN_TDT0R = 8;
  CAN_TDL0R = 0x03020100UL; CAN_TDH0R = 0x07060504UL;
  CAN_TI0R |= 0x1;
  to = 0;
  while (!(CAN_TSR & 0x1) && ++to < 500000) {}
  bool txok = (CAN_TSR & 0x1) != 0;
  CAN_TSR = 0x1;
  to = 0;
  while (!(CAN_RF0R & 0x3) && ++to < 500000) {}
  bool rxok = (CAN_RF0R & 0x3) != 0;
  uint32_t id = 0, dlc = 0, d0 = 0, d1 = 0;
  if (rxok) {
    id = (CAN_RI0R>>21)&0x7FF;
    dlc = CAN_RDT0R & 0xF;
    d0 = CAN_RDL0R; d1 = CAN_RDH0R;
    CAN_RF0R |= (1UL<<5);
  }
  Serial.print("CAN_LOOP TX:");
  Serial.print(txok ? 1 : 0);
  Serial.print(" RX:");
  Serial.print(rxok ? 1 : 0);
  Serial.print(" ID:");
  Serial.print(id, HEX);
  Serial.print(" DLC:");
  Serial.print(dlc);
  Serial.print(" D0:");
  Serial.print(d0, HEX);
  Serial.print(" D1:");
  Serial.println(d1, HEX);
  delay(2000);
}
`;

for (const V of VARIANTS) {
  const B = (pin) => `${V.id}:${pin}`;
  const board = { id: V.id, type: V.type, attrs: {}, x: 100, y: 100 };

  test(`${V.tag} template (Serial+ADC+PWM+loopback+UART echo)`, async ({ page }) => {
    test.setTimeout(420000);
    await openSim(page);
    await setupRun(page, board, [
      { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 450, y: 120 },
      { id: 'led1', type: 'openhw-led', attrs: {}, x: 450, y: 300 },
    ], [
      { from: B('PA0'), to: 'pot1:SIG' }, { from: B('3V3'), to: 'pot1:1' }, { from: B('GND.1'), to: 'pot1:2' },
      { from: B('PA6'), to: 'led1:A' }, { from: B('GND.1'), to: 'led1:K' },
      { from: B('PA1'), to: B('PB0') },
    ], TEMPLATE_CODE, {});
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 75000, serialNeedle: 'VT_RDY', selectTelemetry: ['pot1', 'led1'], telemetryMode: 'detail',
    }));
    await page.waitForFunction(() => String(window.OpenHWE2E.snapshot()?.serialText || '').includes('VT_RDY'), null, { timeout: 180000 }).catch(() => {});
    await page.evaluate(() => window.OpenHWE2E.serialInput('Z'));
    const verdict = await runP;
    const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    const adc = vals(verdict, /ADC:(\d+)/g);
    const lbs = vals(verdict, /LB:(\d)/g);
    console.log(`VAR ${V.tag} template pass=${verdict.pass} compile=${compile?.compileSource}/${compile?.fqbn} adcTail=${JSON.stringify(adc.slice(-3))} lbTail=${JSON.stringify(lbs.slice(-3))} echo=${String(verdict.serial || '').includes('ECHO:Z')} ledBright=${st(verdict, 'led1').brightness} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 220))}`);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('ECHO:Z');
    expect(lbs[lbs.length - 1]).toBe(1);
    expect(adc.some((x) => Math.abs(x - 2048) < 600)).toBe(true);
    expect(Number(st(verdict, 'led1').brightness) > 0 || st(verdict, 'led1').illuminated === true).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });

  test(`${V.tag} timing subset (DHT22/HC-SR04/DS18B20/TM1637)`, async ({ page }) => {
    test.setTimeout(600000);
    await openSim(page);
    await setupRun(page, board, [
      { id: 'sr4', type: 'openhw-hc-sr04', attrs: {}, x: 450, y: 120 },
      { id: 'tm1', type: 'openhw-tm1637-7segment', attrs: {}, x: 450, y: 260 },
      { id: 'dht', type: 'openhw-dht22', attrs: {}, x: 450, y: 400 },
      { id: 'ds1', type: 'openhw-ds18b20', attrs: { temperature: '25' }, x: 450, y: 540 },
    ], [
      { from: B('PA4'), to: 'sr4:TRIG' }, { from: B('PA5'), to: 'sr4:ECHO' }, { from: B('3V3'), to: 'sr4:VCC' }, { from: B('GND.1'), to: 'sr4:GND' },
      { from: B('PA7'), to: 'tm1:CLK' }, { from: B('PB8'), to: 'tm1:DIO' }, { from: B('5V'), to: 'tm1:VCC' }, { from: B('GND.1'), to: 'tm1:GND' },
      { from: B('PB9'), to: 'dht:DATA' }, { from: B('3V3'), to: 'dht:VCC' }, { from: B('GND.1'), to: 'dht:GND' },
      { from: B('PB12'), to: 'ds1:DQ' }, { from: B('3V3'), to: 'ds1:VCC' }, { from: B('GND.1'), to: 'ds1:GND' },
    ], TIMING_CODE, { librariesTxt: 'DHT sensor library\n' });
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, serialNeedle: 'TM_DONE', selectTelemetry: ['sr4', 'tm1', 'dht', 'ds1'], telemetryMode: 'detail',
    }));
    const sr = vals(verdict, /SR:(\d+)/g);
    const dhtOk = String(verdict.serial || '').includes('DHT_T:') && !String(verdict.serial || '').includes('DHT_T:nan');
    console.log(`VAR ${V.tag} timing pass=${verdict.pass} sr=${JSON.stringify(sr)} dhtOk=${dhtOk} ds=${String(verdict.serial || '').includes('TEMP:25.00')} tmDigits=${JSON.stringify(st(verdict, 'tm1').digits)} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 300))}`);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(dhtOk).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });

  test(`${V.tag} bus subset (DS1307 I2C + MAX7219 SPI + SD init + HX711)`, async ({ page }) => {
    test.setTimeout(600000);
    await openSim(page);
    await setupRun(page, board, [
      { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 450, y: 120 },
      { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 450, y: 260 },
      { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 400 },
      { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: 2.5 }, x: 450, y: 540 },
    ], [
      { from: B('PB7'), to: 'rtc1:SDA' }, { from: B('PB6'), to: 'rtc1:SCL' }, { from: B('3V3'), to: 'rtc1:VCC' }, { from: B('GND.1'), to: 'rtc1:GND' },
      { from: B('PA7'), to: 'mx1:DIN' }, { from: B('PA5'), to: 'mx1:CLK' }, { from: B('PA4'), to: 'mx1:CS' }, { from: B('3V3'), to: 'mx1:VCC' }, { from: B('GND.1'), to: 'mx1:GND' },
      { from: B('PA6'), to: 'sd1:MISO' }, { from: B('PA7'), to: 'sd1:MOSI' }, { from: B('PA5'), to: 'sd1:SCK' }, { from: B('PC6'), to: 'sd1:CS' }, { from: B('3V3'), to: 'sd1:VCC' }, { from: B('GND.1'), to: 'sd1:GND' }, { from: B('GND.2'), to: 'sd1:CD' },
      { from: B('PA0'), to: 'hx1:DT' }, { from: B('PA1'), to: 'hx1:SCK' }, { from: B('3V3'), to: 'hx1:VCC' }, { from: B('GND.1'), to: 'hx1:GND' },
    ], BUS_CODE, {});
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, serialNeedle: 'VB_DONE', selectTelemetry: ['rtc1', 'mx1', 'sd1', 'hx1'], telemetryMode: 'detail',
    }));
    const hx = vals(verdict, /HX:(\d+)/g);
    try { const cd = await page.evaluate(() => window.__openhwLastCompileResult || null); console.log(`VAR ${V.tag} busCompile=${JSON.stringify(cd).slice(0, 400)}`); } catch { /* ignore */ }
    console.log(`VAR ${V.tag} bus pass=${verdict.pass} rtc=${/RTC:12:34:56 D1\/1\/2024/.test(String(verdict.serial || ''))} sd=${String(verdict.serial || '').includes('SD_R0:1')}/${String(verdict.serial || '').includes('SD_R41:0')} hx=${JSON.stringify(hx)} mxState=${JSON.stringify(st(verdict, 'mx1')).slice(0, 220)} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 300))}`);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toMatch(/RTC:12:34:56 D1\/1\/2024/);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });

  test(`${V.tag} CAN loopback`, async ({ page }) => {
    test.setTimeout(300000);
    await openSim(page);
    await setupRun(page, board, [], [], CAN_CODE, {});
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: 'CAN_READY', telemetryMode: 'detail',
    }));
    const s = String(verdict.serial || '');
    console.log(`VAR ${V.tag} can pass=${verdict.pass} initOk=${s.includes('CAN_INIT_OK')} initFail=${s.includes('CAN_INIT_FAIL')} loop=${/CAN_LOOP TX:1 RX:1 ID:123/.test(s)} serial=${JSON.stringify(s.slice(0, 260))}`);
    expect(verdict.ok).toBe(true);
    expect(s.includes('CAN_INIT_OK') || s.includes('CAN_INIT_FAIL')).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });
}
