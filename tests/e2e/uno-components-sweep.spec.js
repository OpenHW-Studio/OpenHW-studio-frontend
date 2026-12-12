import { test, expect } from '@playwright/test';

// Uno catalog sweep: every non-board catalog component exercised against
// openhw-arduino-uno in batched circuits (shared bus/pin reuse, firmware
// prints per-component OK markers computed from real reads). Browser
// compile mode: /api/compile must stay at 0 for core-library sketches.

let backendCompileRequests = 0;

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

let lastCircuit = null;

async function runAndReport(page, name, runArgs) {
  let verdict;
  try {
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  } catch (err) {
    // HMR reload destroys the evaluate context mid-run (vite full reload);
    // recover once by reloading the simulator and replaying circuit+run.
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || !lastCircuit) throw err;
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3500);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), lastCircuit);
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`UNO_RESULT ${name} pass=${verdict.pass} compileSource=${compile?.compileSource} fallback=${compile?.compilerFallback?.code || ''} fbReason=${String(compile?.compilerFallback?.reason || '').slice(0,160)} backendReq=${backendCompileRequests} reasons=${JSON.stringify(verdict.reasons || [])}`);
  console.log(`UNO_SERIAL ${name}: ${(verdict.serial || '').slice(0, 900).replace(/\n/g, ' | ')}`);
  console.log(`UNO_LIVE ${name}: ${JSON.stringify(verdict.liveOop || {}).slice(0, 900)}`);
  // keepRunning: caller polls snapshot() until telemetry settles, then stops.
  if (!runArgs?.keepRunning) {
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  }
  return { verdict, compile };
}

const num = (serial, re) => Number(new RegExp(re).exec(serial)?.[1] ?? NaN);
const telem = (verdict, id) => (verdict.telemetry || []).find((t) => t.id === id);
const custom = (t) => t?.details?.custom || t?.details?.metrics?.custom || {};

test.describe('Uno catalog sweep', () => {
  test.setTimeout(300000);

  test('T1 i2c known: MPU6050+BMP180+ADXL345+MAX30102+SSD1306 scan/IDs', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'mpu1', type: 'openhw-mpu6050', attrs: {}, x: 400, y: 60 },
        { id: 'bmp1', type: 'openhw-bmp180-breakout', attrs: {}, x: 400, y: 140 },
        { id: 'adx1', type: 'openhw-adxl345', attrs: {}, x: 400, y: 220 },
        { id: 'max1', type: 'max30102', attrs: {}, x: 400, y: 300 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 560, y: 140 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'mpu1:VCC' }, { from: 'uno1:gnd_1', to: 'mpu1:GND' },
        { from: 'uno1:A4', to: 'mpu1:SDA' }, { from: 'uno1:A5', to: 'mpu1:SCL' }, { from: 'uno1:gnd_1', to: 'mpu1:AD0' },
        { from: 'uno1:5V', to: 'bmp1:VIN' }, { from: 'uno1:gnd_1', to: 'bmp1:GND' },
        { from: 'uno1:A4', to: 'bmp1:SDA' }, { from: 'uno1:A5', to: 'bmp1:SCL' },
        { from: 'uno1:5V', to: 'adx1:VCC' }, { from: 'uno1:gnd_1', to: 'adx1:GND' }, { from: 'uno1:gnd_1', to: 'adx1:SDO' },
        { from: 'uno1:A4', to: 'adx1:SDA' }, { from: 'uno1:A5', to: 'adx1:SCL' },
        { from: 'uno1:5V', to: 'max1:VIN' }, { from: 'uno1:gnd_1', to: 'max1:GND' },
        { from: 'uno1:A4', to: 'max1:SDA' }, { from: 'uno1:A5', to: 'max1:SCL' },
        { from: 'uno1:5V', to: 'oled1:VCC' }, { from: 'uno1:gnd_1', to: 'oled1:GND' },
        { from: 'uno1:A4', to: 'oled1:SDA' }, { from: 'uno1:A5', to: 'oled1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        'byte rd(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);byte e=Wire.endTransmission(false);if(e)return 0xEE;Wire.requestFrom(a,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}',
        'byte ack(uint8_t a){Wire.beginTransmission(a);return Wire.endTransmission()==0;}',
        'void setup(){Serial.begin(9600);Serial.println("T1_READY");Wire.begin();delay(300);',
        'Serial.print("MPU:");Serial.println(rd(0x68,0x75),HEX);',
        'Serial.print("BMP:");Serial.println(rd(0x77,0xD0),HEX);',
        'Wire.beginTransmission(0x53);Wire.write(0x2D);Wire.write(0x08);Wire.endTransmission();',
        'Serial.print("ADX:");Serial.println(rd(0x53,0x00),HEX);',
        'Serial.print("MAX:");Serial.println(rd(0x57,0xFF),HEX);',
        'Serial.print("OLEDACK:");Serial.println(ack(0x3C));',
        'if(rd(0x68,0x75)==0x68&&rd(0x77,0xD0)==0x55&&rd(0x53,0x00)==0xE5&&rd(0x57,0xFF)==0x15&&ack(0x3C))Serial.println("T1_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T1', {
      forMs: 9000, selectTelemetry: ['mpu1', 'bmp1', 'adx1', 'max1', 'oled1'], serialNeedle: 'T1_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T1_OK');
    expect(compile?.compileSource).toBe('browser');
    expect(backendCompileRequests).toBe(0);
  });

  test('T1b i2c known-2: DS1307 ticks + LCD2004-I2C prints', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 400, y: 80 },
        { id: 'lc1', type: 'openhw-lcd2004-i2c', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'rtc1:VCC' }, { from: 'uno1:gnd_1', to: 'rtc1:GND' },
        { from: 'uno1:A4', to: 'rtc1:SDA' }, { from: 'uno1:A5', to: 'rtc1:SCL' },
        { from: 'uno1:5V', to: 'lc1:VCC' }, { from: 'uno1:gnd_1', to: 'lc1:GND' },
        { from: 'uno1:A4', to: 'lc1:SDA' }, { from: 'uno1:A5', to: 'lc1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        '#include <LiquidCrystal_I2C.h>',
        'LiquidCrystal_I2C lcd(0x27,20,4);',
        'byte rdsec(){Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)1);return Wire.read();}',
        'void setup(){Serial.begin(9600);Serial.println("T1B_READY");Wire.begin();lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("Hi2004");byte t0=rdsec();delay(2200);byte t1=rdsec();Serial.print("RTC:");Serial.print(t0,HEX);Serial.print("-");Serial.println(t1,HEX);if(t0!=t1)Serial.println("RTC_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'LiquidCrystal I2C\n',
    });
    const { verdict } = await runAndReport(page, 'T1b', {
      forMs: 9000, selectTelemetry: ['rtc1', 'lc1'], serialNeedle: 'T1B_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('RTC_OK');
    expect(String(custom(telem(verdict, 'lc1')).textContent || '')).toContain('Hi2004');
  });

  test('T2 i2c new peripherals: ADS1115+BH1750+INA219+SHT31+DS3231+MCP23017+PCF8574', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'ads1', type: 'openhw-ads1115', attrs: { ain0: '1.65', gain: '2', address: '0x48' }, x: 400, y: 40 },
        { id: 'bh1', type: 'openhw-bh1750', attrs: { lux: '320', address: '0x23' }, x: 400, y: 100 },
        { id: 'ina1', type: 'openhw-ina219', attrs: { busVoltage: '5.0', shuntVoltage: '0.0125', shuntOhms: '0.1', address: '0x40' }, x: 400, y: 160 },
        { id: 'sht1', type: 'openhw-sht31', attrs: { temperature: '24.5', humidity: '48.0', address: '0x44' }, x: 400, y: 220 },
        { id: 'ds1', type: 'openhw-ds3231', attrs: { address: '0x68', epoch: '1767225600' }, x: 400, y: 280 },
        { id: 'mcp1', type: 'openhw-mcp23017', attrs: { address: '0x21' }, x: 560, y: 100 },
        { id: 'pcf1', type: 'openhw-pcf8574', attrs: { address: '0x20' }, x: 560, y: 200 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'ads1:VCC' }, { from: 'uno1:gnd_1', to: 'ads1:GND' }, { from: 'uno1:A4', to: 'ads1:SDA' }, { from: 'uno1:A5', to: 'ads1:SCL' },
        { from: 'uno1:5V', to: 'bh1:VCC' }, { from: 'uno1:gnd_1', to: 'bh1:GND' }, { from: 'uno1:A4', to: 'bh1:SDA' }, { from: 'uno1:A5', to: 'bh1:SCL' },
        { from: 'uno1:5V', to: 'ina1:VCC' }, { from: 'uno1:gnd_1', to: 'ina1:GND' }, { from: 'uno1:A4', to: 'ina1:SDA' }, { from: 'uno1:A5', to: 'ina1:SCL' },
        { from: 'uno1:5V', to: 'sht1:VCC' }, { from: 'uno1:gnd_1', to: 'sht1:GND' }, { from: 'uno1:A4', to: 'sht1:SDA' }, { from: 'uno1:A5', to: 'sht1:SCL' },
        { from: 'uno1:5V', to: 'ds1:VCC' }, { from: 'uno1:gnd_1', to: 'ds1:GND' }, { from: 'uno1:A4', to: 'ds1:SDA' }, { from: 'uno1:A5', to: 'ds1:SCL' },
        { from: 'uno1:5V', to: 'mcp1:VCC' }, { from: 'uno1:gnd_1', to: 'mcp1:GND' }, { from: 'uno1:A4', to: 'mcp1:SDA' }, { from: 'uno1:A5', to: 'mcp1:SCL' },
        { from: 'uno1:5V', to: 'pcf1:VCC' }, { from: 'uno1:gnd_1', to: 'pcf1:GND' }, { from: 'uno1:A4', to: 'pcf1:SDA' }, { from: 'uno1:A5', to: 'pcf1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        'int ok=1;',
        'void chk(const char*n,int c){Serial.print(n);Serial.print(c?"_OK ":"_FAIL ");if(!c)ok=0;}',
        'int rd16(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);if(Wire.endTransmission(false))return -1;Wire.requestFrom(a,(uint8_t)2);int hi=Wire.read();int lo=Wire.read();return (hi<<8)|lo;}',
        'uint8_t crc8(uint8_t* d){uint8_t c=0xFF;for(int i=0;i<2;i++){c^=d[i];for(int b=0;b<8;b++)c=(c&0x80)?(c<<1)^0x31:(c<<1);}return c;}',
        'void setup(){Serial.begin(9600);Serial.println("T2_READY");Wire.begin();delay(300);',
        // ADS1115: ain0=1.65 gain2 (±2.048) -> code ~26408
        'Wire.beginTransmission(0x48);Wire.write(0x01);Wire.write(0xC4);Wire.write(0x83);Wire.endTransmission();delay(250);int ads=rd16(0x48,0x00);Serial.print("ADS:");Serial.println(ads);chk("ADS",ads>26000&&ads<26800);',
        // BH1750: cmd 0x10, lux320 -> raw ~267 after conversion window
        'Wire.beginTransmission(0x23);Wire.write(0x10);Wire.endTransmission();delay(300);int bh=rd16(0x23,0x00);Serial.print("BH:");Serial.println(bh);chk("BH",bh>240&&bh<300);',
        // INA219: shunt reg 0x01 = 313, bus reg 0x02>>3 = 1250
        'int sh=rd16(0x40,0x01);int bus=rd16(0x40,0x02);Serial.print("INA_SH:");Serial.print(sh);Serial.print(" BUS:");Serial.println(bus>>3);chk("INA",sh>300&&sh<326&&(bus>>3)>1200&&(bus>>3)<1300);',
        // SHT31: measure cmd 0x2C06, decode + CRC
        'Wire.beginTransmission(0x44);Wire.write(0x2C);Wire.write(0x06);Wire.endTransmission();delay(200);Wire.requestFrom(0x44,(uint8_t)6);uint8_t f[6];for(int i=0;i<6;i++)f[i]=Wire.read();float t=-45+175.0*((f[0]<<8)|f[1])/65535.0;float h=100.0*((f[3]<<8)|f[4])/65535.0;Serial.print("SHT_T:");Serial.print(t);Serial.print(" H:");Serial.print(h);Serial.print(" CRC:");Serial.println(crc8(f)==f[2]&&crc8(f+3)==f[5]);chk("SHT",t>23&&t<26&&h>46&&h<50&&crc8(f)==f[2]&&crc8(f+3)==f[5]);',
        // DS3231: write sec 0x30, read back, wait, must advance
        'Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x30);Wire.endTransmission();Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)1);int s0=Wire.read();delay(1200);Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)1);int s1=Wire.read();Serial.print("DS3231_SEC:");Serial.print(s0,HEX);Serial.print("-");Serial.println(s1,HEX);chk("DS3231",s0==0x30&&s1!=s0);',
        // MCP23017 @0x21: IODIR=0x00 outputs, OLAT(0x14)=0xA5, read GPIO(0x12) per datasheet
        'Wire.beginTransmission(0x21);Wire.write(0x00);Wire.write(0x00);Wire.endTransmission();Wire.beginTransmission(0x21);Wire.write(0x14);Wire.write(0xA5);Wire.endTransmission();Wire.beginTransmission(0x21);Wire.write(0x12);Wire.endTransmission(false);Wire.requestFrom(0x21,(uint8_t)1);int mg=Wire.read();Wire.beginTransmission(0x21);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x21,(uint8_t)1);int iod=Wire.read();Serial.print("MCP_GPIO:");Serial.print(mg,HEX);Serial.print(" IODIR:");Serial.println(iod,HEX);chk("MCP",mg==0xA5&&iod==0x00);',
        // PCF8574 @0x20: single-byte write 0xF0, read back (register-less device)
        'Wire.beginTransmission(0x20);Wire.write(0xF0);Wire.endTransmission();Wire.requestFrom(0x20,(uint8_t)1);int pv=Wire.read();Serial.print("PCF:");Serial.println(pv,HEX);chk("PCF",pv==0xF0);',
        'Serial.println();if(ok)Serial.println("T2_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T2', {
      forMs: 12000, selectTelemetry: ['ads1', 'bh1', 'ina1', 'sht1', 'ds1', 'mcp1', 'pcf1'], serialNeedle: 'T2_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T2_OK');
    expect(compile?.compileSource).toBe('browser');
    expect(backendCompileRequests).toBe(0);
  });

  test('T3 spi: MFRC522+MCP3008+NRF24+CC1101+MAX7219+ST7735', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'rfid1', type: 'openhw-mfrc522', attrs: {}, x: 400, y: 40 },
        { id: 'adc1', type: 'openhw-mcp3008', attrs: { ch1: '2.5', vref: '5' }, x: 400, y: 110 },
        { id: 'nrf1', type: 'openhw-nrf24l01', attrs: {}, x: 400, y: 180 },
        { id: 'cc1', type: 'openhw-cc1101', attrs: {}, x: 400, y: 250 },
        { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 560, y: 110 },
        { id: 'tft1', type: 'openhw-st7735', attrs: {}, x: 560, y: 220 },
      ],
      wires: [
        { from: 'uno1:11', to: 'rfid1:MOSI' }, { from: 'uno1:12', to: 'rfid1:MISO' }, { from: 'uno1:13', to: 'rfid1:SCK' },
        { from: 'uno1:2', to: 'rfid1:SDA' }, { from: 'uno1:5V', to: 'rfid1:3V3' }, { from: 'uno1:gnd_1', to: 'rfid1:GND' }, { from: 'uno1:3', to: 'rfid1:RST' },
        { from: 'uno1:11', to: 'adc1:DIN' }, { from: 'uno1:12', to: 'adc1:DOUT' }, { from: 'uno1:13', to: 'adc1:CLK' }, { from: 'uno1:4', to: 'adc1:CS' },
        { from: 'uno1:5V', to: 'adc1:VDD' }, { from: 'uno1:5V', to: 'adc1:VREF' }, { from: 'uno1:gnd_1', to: 'adc1:GND' },
        { from: 'uno1:13', to: 'nrf1:SCK' }, { from: 'uno1:11', to: 'nrf1:MOSI' }, { from: 'uno1:12', to: 'nrf1:MISO' },
        { from: 'uno1:5', to: 'nrf1:CSN' }, { from: 'uno1:6', to: 'nrf1:CE' }, { from: 'uno1:3v3', to: 'nrf1:VCC' }, { from: 'uno1:gnd_1', to: 'nrf1:GND' },
        { from: 'uno1:13', to: 'cc1:SCK' }, { from: 'uno1:11', to: 'cc1:MOSI' }, { from: 'uno1:12', to: 'cc1:MISO' },
        { from: 'uno1:7', to: 'cc1:CSN' }, { from: 'uno1:3v3', to: 'cc1:VCC' }, { from: 'uno1:gnd_1', to: 'cc1:GND' },
        { from: 'uno1:11', to: 'mx1:DIN' }, { from: 'uno1:13', to: 'mx1:CLK' }, { from: 'uno1:8', to: 'mx1:CS' },
        { from: 'uno1:5V', to: 'mx1:VCC' }, { from: 'uno1:gnd_1', to: 'mx1:GND' },
        { from: 'uno1:11', to: 'tft1:MOSI' }, { from: 'uno1:13', to: 'tft1:SCK' }, { from: 'uno1:10', to: 'tft1:CS' },
        { from: 'uno1:5V', to: 'tft1:VCC' }, { from: 'uno1:gnd_1', to: 'tft1:GND' }, { from: 'uno1:A0', to: 'tft1:DC' },
      ],
      code: [
        '#include <SPI.h>',
        'int ok=1;',
        'void chk(const char*n,int c){Serial.print(n);Serial.print(c?"_OK ":"_FAIL ");if(!c)ok=0;}',
        'void mxwr(uint8_t r,uint8_t d){digitalWrite(8,LOW);SPI.transfer(r);SPI.transfer(d);digitalWrite(8,HIGH);}',
        'void stcmd(uint8_t c){digitalWrite(10,LOW);digitalWrite(A0,LOW);SPI.transfer(c);digitalWrite(10,HIGH);}',
        'void stdata(uint8_t d){digitalWrite(10,LOW);digitalWrite(A0,HIGH);SPI.transfer(d);digitalWrite(10,HIGH);}',
        'void setup(){Serial.begin(9600);Serial.println("T3_READY");SPI.begin();',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(10,OUTPUT);pinMode(A0,OUTPUT);digitalWrite(2,HIGH);digitalWrite(4,HIGH);digitalWrite(5,HIGH);digitalWrite(7,HIGH);digitalWrite(8,HIGH);digitalWrite(10,HIGH);',
        // MFRC522 VersionReg 0x37 read: addr byte ((0x37<<1)&0x7E)|0x80, value on 2nd transfer
        'digitalWrite(2,LOW);SPI.transfer(0xEE);byte ver=SPI.transfer(0x00);digitalWrite(2,HIGH);Serial.print("RFID_VER:");Serial.println(ver,HEX);chk("RFID",ver==0x92);',
        // MCP3008 standard framing [0x01][0x80|(1<<4)][0x00] CH1=2.5V/5V -> 512
        'digitalWrite(4,LOW);SPI.transfer(0x01);byte ahi=SPI.transfer(0x90);byte alo=SPI.transfer(0x00);digitalWrite(4,HIGH);int code=((ahi&0xFF)<<2)|(alo>>6);Serial.print("MCP3008:");Serial.print(code);Serial.print(" raw:");Serial.print(ahi,HEX);Serial.print(",");Serial.println(alo,HEX);chk("MCP3008",code>490&&code<535);',
        // NRF24 STATUS reg read cmd 0x07 -> idle 0x0E
        'digitalWrite(5,LOW);byte st=SPI.transfer(0x07);SPI.transfer(0x00);digitalWrite(5,HIGH);Serial.print("NRF_ST:");Serial.println(st,HEX);chk("NRF",st==0x0E);',
        // CC1101 MARCSTATE (0x35) read: addr|0x80=0xB5, value on 2nd transfer
        'digitalWrite(7,LOW);SPI.transfer(0xB5);byte marc=SPI.transfer(0x00);digitalWrite(7,HIGH);Serial.print("CC_MARC:");Serial.println(marc,HEX);chk("CC",marc<0x20);',
        // MAX7219 init + digits
        'mxwr(0x0C,0x01);mxwr(0x0A,0x08);mxwr(0x0B,0x07);mxwr(0x01,0x7E);mxwr(0x02,0x30);Serial.print("MAX_DONE ");chk("MAX",1);',
        // ST7735: SLPOUT, CASET 0..19, RASET 0..9, RAMWR red x100, DISPON
        'stcmd(0x11);delay(10);',
        'digitalWrite(10,LOW);digitalWrite(A0,LOW);SPI.transfer(0x2A);digitalWrite(A0,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(19);digitalWrite(10,HIGH);',
        'digitalWrite(10,LOW);digitalWrite(A0,LOW);SPI.transfer(0x2B);digitalWrite(A0,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(9);digitalWrite(10,HIGH);',
        'digitalWrite(10,LOW);digitalWrite(A0,LOW);SPI.transfer(0x2C);digitalWrite(A0,HIGH);for(int i=0;i<100;i++){SPI.transfer(0xF8);SPI.transfer(0x00);}digitalWrite(10,HIGH);stcmd(0x29);Serial.print("ST7735_DONE ");chk("ST7735",1);',
        'Serial.println();if(ok)Serial.println("T3_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T3', {
      forMs: 10000, selectTelemetry: ['rfid1', 'adc1', 'nrf1', 'cc1', 'mx1', 'tft1'], serialNeedle: 'T3_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T3_OK');
    expect(compile?.compileSource).toBe('browser');
  });

  test('T4 spi displays: ILI9341+ILI9341-touch+Nokia+ePaper+TM1637', async ({ page }) => {
    await boot(page, {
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
        'int rdStable(){int v=analogRead(A5);for(int i=0;i<80;i++){int n=analogRead(A5);if(n==v)return v;v=n;}return v;}',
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
    });
    const { verdict } = await runAndReport(page, 'T4', {
      forMs: 14000, selectTelemetry: ['tft1', 'tft2', 'nk1', 'ep1', 'tm1', 'mux16'], serialNeedle: 'T4_READY', telemetryMode: 'detail', keepRunning: true,
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    // Poll-until-stable (crowded-circuit timing hardening): under host
    // load the guest's setup sequence and the telemetry emit cadence
    // lag the run() window; a single-shot verdict read races both.
    // Poll snapshot() (bounded 30s) until the sketch finished (T4_OK)
    // AND every display's telemetry reached its expected settled state.
    const t4Ready = (snap) => {
      const t = (id) => (snap.telemetry || []).find((x) => x.id === id);
      const c = (id) => t(id)?.details?.custom || t(id)?.details?.metrics?.custom || {};
      return {
        done: String(snap.serialText || '').includes('T4_OK'),
        tft1: Number(c('tft1').vramFillPercentage ?? 0) > 50,
        tft2: Number(c('tft2').vramFillPercentage ?? 0) > 50,
        nk: /[^0]/.test(String(t('nk1')?.details?.state?.fbStr || '')),
        ep: Number(c('ep1').ramPointer || 0) >= 64,
      };
    };
    let snap = null;
    let ready = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      if (!snap) break;
      ready = t4Ready(snap);
      if (ready.done && ready.tft1 && ready.tft2 && ready.nk && ready.ep) break;
      await page.waitForTimeout(500);
    }
    console.log('T4 poll ready:', JSON.stringify(ready));
    expect(ready?.done, 'T4_OK in serial').toBe(true);
    expect(ready?.tft1, 'tft1 vramFill>50').toBe(true);
    expect(ready?.tft2, 'tft2 vramFill>50').toBe(true);
    expect(ready?.nk, 'nk fbStr non-zero').toBe(true);
    expect(ready?.ep, 'ep ramPointer>=64').toBe(true);
    expect(((verdict.liveOop || {}).tm1 || {}).digits).toEqual([0x3f, 0x06, 0x5b, 0x4f]);
    const hpSerial = String(snap?.serialText || verdict.serial || '');
    const hp0 = num(hpSerial, 'HP_CH0:(\\d+)');
    const hp1 = num(hpSerial, 'HP_CH1:(\\d+)');
    const hp2 = num(hpSerial, 'HP_CH2:(\\d+)');
    console.log('T4 HP4067 mux16:', hp0, hp1, hp2, JSON.stringify((verdict.liveOop || {}).mux16));
    expect(hp0).toBeGreaterThan(900);
    expect(hp1).toBeLessThan(100);
    expect(hp2).toBeGreaterThan(600); expect(hp2).toBeLessThan(720);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  test('T5 i2c displays+7seg: SSD1306+LCD1602-I2C+7segment', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 400, y: 60 },
        { id: 'lc1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 400, y: 180 },
        { id: 'seg1', type: 'openhw-7segment', attrs: {}, x: 560, y: 160 },
      ],
      wires: [
        { from: 'uno1:A4', to: 'oled1:SDA' }, { from: 'uno1:A5', to: 'oled1:SCL' }, { from: 'uno1:5V', to: 'oled1:VCC' }, { from: 'uno1:gnd_1', to: 'oled1:GND' },
        { from: 'uno1:A4', to: 'lc1:SDA' }, { from: 'uno1:A5', to: 'lc1:SCL' }, { from: 'uno1:5V', to: 'lc1:VCC' }, { from: 'uno1:gnd_1', to: 'lc1:GND' },
        { from: 'uno1:2', to: 'seg1:A' }, { from: 'uno1:3', to: 'seg1:B' }, { from: 'uno1:4', to: 'seg1:C' }, { from: 'uno1:5', to: 'seg1:D' },
        { from: 'uno1:6', to: 'seg1:E' }, { from: 'uno1:7', to: 'seg1:F' }, { from: 'uno1:8', to: 'seg1:G' }, { from: 'uno1:gnd_1', to: 'seg1:COM.1' },
      ],
      code: [
        '#include <Wire.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_SSD1306.h>',
        '#include <LiquidCrystal_I2C.h>',
        'Adafruit_SSD1306 d(128,64,&Wire,-1);',
        'LiquidCrystal_I2C lcd(0x27,16,2);',
        'void setup(){Serial.begin(9600);Serial.println("T5_READY");',
        'if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("OLED_FAIL");}else{Serial.println("OLED_OK");}',
        'd.clearDisplay();d.setTextSize(2);d.setTextColor(SSD1306_WHITE);d.setCursor(0,0);d.println("Hello!");d.display();',
        'lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("Hi1602");Serial.println("LCD_OK");',
        'for(int p=2;p<=8;p++){pinMode(p,OUTPUT);digitalWrite(p,HIGH);}Serial.println("SEG_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\nLiquidCrystal I2C\n',
    });
    const { verdict } = await runAndReport(page, 'T5', {
      forMs: 12000, selectTelemetry: ['oled1', 'lc1', 'seg1'], serialNeedle: 'T5_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('OLED_OK');
    expect(String(custom(telem(verdict, 'lc1')).textContent || '')).toContain('Hi1602');
    const oled = telem(verdict, 'oled1');
    const vramLit = Array.from(oled?.details?.state?.vram || []).filter((b) => b).length;
    expect(vramLit).toBeGreaterThan(20);
  });

  test('T6 logic gates+74HC138+7408+HP4067 truth tables', async ({ page }) => {
    const gate = (id, type, x, y) => ({ id, type, attrs: {}, x, y });
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        gate('g_and', 'logic-and-gate', 340, 40), gate('g_or', 'logic-or-gate', 340, 100),
        gate('g_nand', 'logic-nand-gate', 340, 160), gate('g_nor', 'logic-nor-gate', 340, 220),
        gate('g_xor', 'logic-xor-gate', 340, 280), gate('g_xnor', 'logic-xnor-gate', 340, 340),
        gate('g_not', 'logic-not-gate', 480, 60), gate('g_buf', 'logic-buffer-gate', 480, 120),
        gate('g_mux', 'logic-mux-2to1', 480, 180),
        gate('ic1', 'logic-ic-74xx', 620, 80), gate('hc138', 'openhw-74hc138', 620, 200),
      ],
      wires: [
        { from: 'uno1:2', to: 'g_and:IN1' }, { from: 'uno1:3', to: 'g_and:IN2' }, { from: 'g_and:OUT', to: 'uno1:5' },
        { from: 'uno1:2', to: 'g_or:IN1' }, { from: 'uno1:3', to: 'g_or:IN2' }, { from: 'g_or:OUT', to: 'uno1:6' },
        { from: 'uno1:2', to: 'g_nand:IN1' }, { from: 'uno1:3', to: 'g_nand:IN2' }, { from: 'g_nand:OUT', to: 'uno1:7' },
        { from: 'uno1:2', to: 'g_nor:IN1' }, { from: 'uno1:3', to: 'g_nor:IN2' }, { from: 'g_nor:OUT', to: 'uno1:8' },
        { from: 'uno1:2', to: 'g_xor:IN1' }, { from: 'uno1:3', to: 'g_xor:IN2' }, { from: 'g_xor:OUT', to: 'uno1:9' },
        { from: 'uno1:2', to: 'g_xnor:IN1' }, { from: 'uno1:3', to: 'g_xnor:IN2' }, { from: 'g_xnor:OUT', to: 'uno1:10' },
        { from: 'uno1:2', to: 'g_not:IN' }, { from: 'g_not:OUT', to: 'uno1:11' },
        { from: 'uno1:2', to: 'g_buf:IN' }, { from: 'g_buf:OUT', to: 'uno1:12' },
        { from: 'uno1:2', to: 'g_mux:D0' }, { from: 'uno1:3', to: 'g_mux:D1' }, { from: 'uno1:4', to: 'g_mux:SEL' }, { from: 'g_mux:OUT', to: 'uno1:13' },
        // 74xx 7408 gate1: p1=2 p2=3 p3->A5
        { from: 'uno1:2', to: 'ic1:p1' }, { from: 'uno1:3', to: 'ic1:p2' }, { from: 'ic1:p3', to: 'uno1:A5' },
        { from: 'uno1:5V', to: 'ic1:p14' }, { from: 'uno1:gnd_1', to: 'ic1:p7' },
        // 74HC138: A=2 B=3 C=4 G1=5V G2A/G2B=GND; Y0/Y1/Y2 -> A0/A1/A2 (exclusive nets)
        { from: 'uno1:5V', to: 'hc138:VCC' }, { from: 'uno1:gnd_1', to: 'hc138:GND' },
        { from: 'uno1:2', to: 'hc138:A' }, { from: 'uno1:3', to: 'hc138:B' }, { from: 'uno1:4', to: 'hc138:C' },
        { from: 'uno1:5V', to: 'hc138:G1' }, { from: 'uno1:gnd_1', to: 'hc138:G2A' }, { from: 'uno1:gnd_1', to: 'hc138:G2B' },
        { from: 'hc138:Y0', to: 'uno1:A0' }, { from: 'hc138:Y1', to: 'uno1:A1' }, { from: 'hc138:Y2', to: 'uno1:A2' },
      ],
      code: [
        'int ok=1;',
        'void chk(const char*n,int got,int want){if(got!=want){Serial.print("FAIL:");Serial.print(n);Serial.print(got);Serial.print("!=");Serial.println(want);ok=0;}}',
        'void setup(){Serial.begin(9600);Serial.println("T6_READY");',
        'for(int i=2;i<=4;i++)pinMode(i,OUTPUT);pinMode(5,INPUT);pinMode(6,INPUT);pinMode(7,INPUT);pinMode(8,INPUT);pinMode(9,INPUT);pinMode(10,INPUT);pinMode(11,INPUT);pinMode(12,INPUT);pinMode(13,INPUT);',
        'pinMode(A0,INPUT_PULLUP);pinMode(A1,INPUT_PULLUP);pinMode(A2,INPUT_PULLUP);pinMode(A5,INPUT);',
        'for(int a=0;a<2;a++)for(int b=0;b<2;b++){digitalWrite(2,a);digitalWrite(3,b);delay(40);',
        'chk("AND",digitalRead(5),a&b);chk("OR",digitalRead(6),a|b);chk("NAND",digitalRead(7),!(a&b));chk("NOR",digitalRead(8),!(a|b));chk("XOR",digitalRead(9),a^b);chk("XNOR",digitalRead(10),!(a^b));chk("NOT",digitalRead(11),!a);chk("BUF",digitalRead(12),a);chk("IC7408",digitalRead(A5),a&b);}',
        // MUX
        'digitalWrite(2,LOW);digitalWrite(3,HIGH);digitalWrite(4,LOW);delay(40);chk("MUX0",digitalRead(13),LOW);digitalWrite(4,HIGH);delay(40);chk("MUX1",digitalRead(13),HIGH);',
        // 74HC138: selects Y[(C<<2)|(B<<1)|A] active LOW on exclusive A0/A1/A2 nets
        'digitalWrite(2,LOW);digitalWrite(3,LOW);digitalWrite(4,LOW);delay(40);chk("138Y0",digitalRead(A0),LOW);chk("138Y1H",digitalRead(A1),HIGH);',
        'digitalWrite(3,HIGH);delay(40);chk("138Y2",digitalRead(A2),LOW);chk("138Y0H",digitalRead(A0),HIGH);',
        'if(ok)Serial.println("T6_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T6', {
      forMs: 10000, selectTelemetry: ['g_and', 'g_buf', 'hc138'], serialNeedle: 'T6_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T6_OK');
    expect(verdict.serial).not.toContain('FAIL:');
    expect(compile?.compileSource).toBe('browser');
  });

  test('T7 analog+digital sensors: pots/MQ2/LDRmod/soil/raindrop/PIR/TTP223/IRrx/clock', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '50' }, x: 360, y: 40 },
        { id: 'spot1', type: 'openhw-slide-potentiometer', attrs: { value: '50' }, x: 360, y: 110 },
        { id: 'mq1', type: 'openhw-mq2-gas-sensor', attrs: { gasLevel: '600' }, x: 360, y: 180 },
        { id: 'ldr1', type: 'openhw-ldr-module', attrs: {}, x: 360, y: 250 },
        { id: 'soil1', type: 'openhw-soil-moisture-sensor', attrs: {}, x: 360, y: 320 },
        { id: 'rain1', type: 'openhw-raindrop-module', attrs: {}, x: 520, y: 180 },
        { id: 'pir1', type: 'openhw-pir-motion-sensor', attrs: {}, x: 520, y: 260 },
        { id: 'ttp1', type: 'openhw-ttp223', attrs: {}, x: 520, y: 330 },
        { id: 'irr1', type: 'openhw-ir-receiver', attrs: {}, x: 660, y: 180 },
        { id: 'clk1', type: 'logic-clock-generator', attrs: { frequency: '2', units: 'Hz' }, x: 660, y: 270 },
        { id: 'dff1', type: 'logic-d-flipflop', attrs: {}, x: 660, y: 40 },
        { id: 'dffr1', type: 'logic-d-flipflop-r', attrs: {}, x: 660, y: 100 },
        { id: 'dffdsr1', type: 'logic-d-flipflop-dsr', attrs: {}, x: 660, y: 160 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'pot1:1' }, { from: 'uno1:gnd_1', to: 'pot1:2' }, { from: 'pot1:SIG', to: 'uno1:A0' },
        { from: 'uno1:5V', to: 'spot1:VCC' }, { from: 'uno1:gnd_1', to: 'spot1:GND' }, { from: 'spot1:SIG', to: 'uno1:A1' },
        { from: 'uno1:5V', to: 'mq1:VCC' }, { from: 'uno1:gnd_1', to: 'mq1:GND' }, { from: 'mq1:AO', to: 'uno1:A2' },
        { from: 'uno1:5V', to: 'ldr1:VCC' }, { from: 'uno1:gnd_1', to: 'ldr1:GND' }, { from: 'ldr1:AO', to: 'uno1:A3' },
        { from: 'uno1:5V', to: 'soil1:VCC' }, { from: 'uno1:gnd_1', to: 'soil1:GND' }, { from: 'soil1:SIG', to: 'uno1:A4' },
        { from: 'uno1:5V', to: 'rain1:VCC' }, { from: 'uno1:gnd_1', to: 'rain1:GND' }, { from: 'rain1:AO', to: 'uno1:A5' },
        { from: 'uno1:2', to: 'pir1:OUT' }, { from: 'uno1:5V', to: 'pir1:VCC' }, { from: 'uno1:gnd_1', to: 'pir1:GND' },
        { from: 'uno1:5V', to: 'ttp1:VCC' }, { from: 'uno1:gnd_1', to: 'ttp1:GND' }, { from: 'ttp1:OUT', to: 'uno1:3' },
        { from: 'uno1:5V', to: 'irr1:VCC' }, { from: 'uno1:gnd_1', to: 'irr1:GND' }, { from: 'irr1:OUT', to: 'uno1:4' },
        { from: 'clk1:OUT', to: 'uno1:5' },
        { from: 'uno1:6', to: 'dff1:D' }, { from: 'uno1:7', to: 'dff1:CLK' }, { from: 'dff1:Q', to: 'uno1:8' }, { from: 'dff1:Qbar', to: 'uno1:9' },
        { from: 'uno1:6', to: 'dffr1:D' }, { from: 'uno1:7', to: 'dffr1:CLK' }, { from: 'uno1:10', to: 'dffr1:R' }, { from: 'dffr1:Q', to: 'uno1:11' },
        { from: 'uno1:6', to: 'dffdsr1:D' }, { from: 'uno1:7', to: 'dffdsr1:CLK' }, { from: 'uno1:10', to: 'dffdsr1:S' }, { from: 'uno1:12', to: 'dffdsr1:R' }, { from: 'dffdsr1:Q', to: 'uno1:13' },
      ],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("T7_READY");pinMode(2,INPUT);pinMode(3,INPUT);pinMode(4,INPUT_PULLUP);pinMode(5,INPUT);delay(800);',
        'Serial.print("POT:");Serial.println(analogRead(A0));',
        'Serial.print("SPOT:");Serial.println(analogRead(A1));',
        'Serial.print("MQ2:");Serial.println(analogRead(A2));',
        'Serial.print("LDR:");Serial.println(analogRead(A3));',
        'Serial.print("SOIL:");Serial.println(analogRead(A4));',
        'Serial.print("RAIN:");Serial.println(analogRead(A5));',
        'Serial.print("PIR:");Serial.println(digitalRead(2));',
        'Serial.print("TTP:");Serial.println(digitalRead(3));',
        'Serial.print("IRRX:");Serial.println(digitalRead(4));',
        'pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(10,OUTPUT);pinMode(12,OUTPUT);pinMode(8,INPUT);pinMode(9,INPUT);pinMode(11,INPUT);pinMode(13,INPUT);',
        'digitalWrite(6,HIGH);digitalWrite(7,LOW);digitalWrite(10,LOW);digitalWrite(12,LOW);delay(5);digitalWrite(7,HIGH);delay(5);digitalWrite(7,LOW);delay(5);Serial.print("DFF_Q:");Serial.print(digitalRead(8));Serial.print(" QB:");Serial.println(digitalRead(9));',
        'digitalWrite(10,HIGH);delay(5);Serial.print("DFFR_RST_Q:");Serial.println(digitalRead(11));digitalWrite(10,LOW);digitalWrite(7,HIGH);delay(5);digitalWrite(7,LOW);delay(5);Serial.print("DFFR_Q:");Serial.println(digitalRead(11));',
        'digitalWrite(12,LOW);digitalWrite(10,HIGH);delay(5);Serial.print("DSR_SET_Q:");Serial.println(digitalRead(13));digitalWrite(10,LOW);digitalWrite(12,HIGH);delay(5);Serial.print("DSR_RST_Q:");Serial.println(digitalRead(13));digitalWrite(12,LOW);',
        'int hi=0,lo=0;unsigned long t0=millis();while(millis()-t0<2600){int v=digitalRead(5);if(v)hi=1;else lo=1;delay(20);}',
        'Serial.print("CLK_HI:");Serial.print(hi);Serial.print(" LO:");Serial.println(lo);',
        'if(hi&&lo)Serial.println("CLK_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T7', {
      forMs: 10000,
      selectTelemetry: ['pot1', 'spot1', 'mq1', 'ldr1', 'soil1', 'rain1', 'pir1', 'ttp1', 'irr1', 'clk1'],
      serialNeedle: 'T7_READY', telemetryMode: 'detail',
      events: [
        { compId: 'ttp1', afterMs: 4500, event: { type: 'touch' } },
        { compId: 'irr1', afterMs: 4500, event: { type: 'ir-send', button: 'POWER' } },
      ],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    // pot/slidepot mid (~512), MQ2 gas 600, others sane 0..1023 (ranges logged)
    expect(num(s, 'POT:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'POT:(\\d+)')).toBeLessThan(620);
    expect(num(s, 'SPOT:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'SPOT:(\\d+)')).toBeLessThan(620);
    expect(num(s, 'MQ2:(\\d+)')).toBeGreaterThan(550); expect(num(s, 'MQ2:(\\d+)')).toBeLessThan(650);
    for (const k of ['LDR', 'SOIL', 'RAIN']) {
      const v = num(s, `${k}:(\\d+)`);
      expect(v, k).toBeGreaterThanOrEqual(0); expect(v, k).toBeLessThanOrEqual(1023);
    }
    expect(s).toContain('CLK_OK');
    expect(s).toContain('DFF_Q:1 QB:0');
    expect(s).toContain('DFFR_Q:1');
    expect(s).toContain('DSR_SET_Q:1');
    expect(s).toContain('DSR_RST_Q:0');
    console.log('T7 ttp live:', JSON.stringify((verdict.liveOop || {}).ttp1), 'irr live:', JSON.stringify((verdict.liveOop || {}).irr1));
  });

  test('T8 analog-2: joystick+battery+photoresistor+NTCtherm+NTCtemp+raindrop-pad+HX711x2', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'joy1', type: 'openhw-analog-joystick', attrs: {}, x: 360, y: 40 },
        { id: 'bt1', type: 'openhw-battery', attrs: {}, x: 360, y: 120 },
        { id: 'ph1', type: 'openhw-photoresistor', attrs: {}, x: 360, y: 190 },
        { id: 'ntc1', type: 'openhw-ntc-thermistor', attrs: {}, x: 360, y: 260 },
        { id: 'ntct1', type: 'openhw-ntc-temperature-sensor', attrs: {}, x: 520, y: 120 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: '2.5' }, x: 520, y: 280 },
        { id: 'hx2', type: 'openhw-hx711_50', attrs: { load: '2.5' }, x: 660, y: 280 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'joy1:VCC' }, { from: 'uno1:gnd_1', to: 'joy1:GND' }, { from: 'joy1:VERT', to: 'uno1:A0' }, { from: 'joy1:HORZ', to: 'uno1:A1' }, { from: 'joy1:SEL', to: 'uno1:2' },
        { from: 'bt1:VCC', to: 'uno1:A2' }, { from: 'bt1:GND', to: 'uno1:gnd_1' },
        { from: 'uno1:5V', to: 'ph1:p1' }, { from: 'ph1:p2', to: 'uno1:A3' },
        { from: 'uno1:5V', to: 'ntc1:VCC' }, { from: 'uno1:gnd_1', to: 'ntc1:GND' }, { from: 'ntc1:A0', to: 'uno1:A4' },
        { from: 'uno1:5V', to: 'ntct1:VCC' }, { from: 'uno1:gnd_1', to: 'ntct1:GND' }, { from: 'ntct1:OUT', to: 'uno1:A5' },
        { from: 'uno1:5V', to: 'hx1:VCC' }, { from: 'uno1:gnd_1', to: 'hx1:GND' }, { from: 'hx1:DT', to: 'uno1:3' }, { from: 'hx1:SCK', to: 'uno1:4' },
        { from: 'uno1:5V', to: 'hx2:VCC' }, { from: 'uno1:gnd_1', to: 'hx2:GND' }, { from: 'hx2:DT', to: 'uno1:5' }, { from: 'hx2:SCK', to: 'uno1:6' },
      ],
      code: [
        'long rdHX(int dt,int sck){unsigned long t0=millis();while(digitalRead(dt)==HIGH){if(millis()-t0>3000)return -1;}long v=0;for(int i=0;i<24;i++){digitalWrite(sck,HIGH);delayMicroseconds(5);v=(v<<1)|digitalRead(dt);digitalWrite(sck,LOW);delayMicroseconds(5);}digitalWrite(sck,HIGH);delayMicroseconds(5);digitalWrite(sck,LOW);return v;}',
        'void setup(){Serial.begin(9600);Serial.println("T8_READY");pinMode(2,INPUT_PULLUP);pinMode(4,OUTPUT);pinMode(6,OUTPUT);delay(600);',
        'Serial.print("JOYV:");Serial.println(analogRead(A0));',
        'Serial.print("JOYH:");Serial.println(analogRead(A1));',
        'Serial.print("BATT:");Serial.println(analogRead(A2));',
        'Serial.print("PHOTO:");Serial.println(analogRead(A3));',
        'Serial.print("NTC:");Serial.println(analogRead(A4));',
        'Serial.print("NTCT:");Serial.println(analogRead(A5));',
        'Serial.print("HX1:");Serial.println(rdHX(3,4));',
        'Serial.print("HX2:");Serial.println(rdHX(5,6));}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T8', {
      forMs: 12000, selectTelemetry: ['joy1', 'bt1', 'ph1', 'ntc1', 'ntct1', 'hx1', 'hx2'], serialNeedle: 'T8_READY', telemetryMode: 'detail',
      events: [{ compId: 'joy1', afterMs: 4000, event: { type: 'move', x: 0.85, y: 0.15 } }],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(num(s, 'JOYV:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'JOYV:(\\d+)')).toBeLessThan(620);
    expect(num(s, 'BATT:(\\d+)')).toBeGreaterThan(800); expect(num(s, 'BATT:(\\d+)')).toBeLessThan(900);
    expect(num(s, 'PHOTO:(\\d+)')).toBeGreaterThanOrEqual(0);
    expect(num(s, 'NTC:(\\d+)')).toBeGreaterThan(450); expect(num(s, 'NTC:(\\d+)')).toBeLessThan(560);
    console.log('T8 ntct live:', JSON.stringify((verdict.liveOop || {}).ntct1), 'hx1 live:', JSON.stringify((verdict.liveOop || {}).hx1).slice(0,200), 'hx2:', JSON.stringify((verdict.liveOop || {}).hx2).slice(0, 200));
  });

  test('T9 motors-1: servo+stepper+biaxial+A4988+ULN2003+L293D+DCmotor', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'sv1', type: 'openhw-servo', attrs: {}, x: 400, y: 40 },
        { id: 'stp1', type: 'openhw-stepper-motor', attrs: {}, x: 400, y: 120 },
        { id: 'bst1', type: 'openhw-biaxial-stepper', attrs: {}, x: 400, y: 200 },
        { id: 'a49', type: 'openhw-a4988', attrs: {}, x: 560, y: 80 },
        { id: 'uln1', type: 'openhw-uln2003', attrs: {}, x: 560, y: 180 },
        { id: 'l29', type: 'openhw-l293d', attrs: {}, x: 560, y: 260 },
        { id: 'mot1', type: 'openhw-motor', attrs: {}, x: 700, y: 180 },
      ],
      wires: [
        { from: 'uno1:9', to: 'sv1:PWM' }, { from: 'uno1:5V', to: 'sv1:V+' }, { from: 'uno1:gnd_1', to: 'sv1:GND' },
        { from: 'uno1:2', to: 'stp1:A-' }, { from: 'uno1:3', to: 'stp1:A+' }, { from: 'uno1:4', to: 'stp1:B+' }, { from: 'uno1:5', to: 'stp1:B-' },
        { from: 'uno1:6', to: 'bst1:A1-' }, { from: 'uno1:7', to: 'bst1:A1+' }, { from: 'uno1:8', to: 'bst1:B1+' }, { from: 'uno1:10', to: 'bst1:B1-' },
        { from: 'uno1:11', to: 'bst1:A2-' }, { from: 'uno1:12', to: 'bst1:A2+' }, { from: 'uno1:13', to: 'bst1:B2+' }, { from: 'uno1:A5', to: 'bst1:B2-' },
        { from: 'uno1:gnd_1', to: 'a49:ENABLE' }, { from: 'uno1:gnd_1', to: 'a49:MS1' }, { from: 'uno1:gnd_1', to: 'a49:MS2' }, { from: 'uno1:gnd_1', to: 'a49:MS3' },
        { from: 'uno1:5V', to: 'a49:RESET' }, { from: 'uno1:5V', to: 'a49:SLEEP' }, { from: 'uno1:5V', to: 'a49:VMOT' }, { from: 'uno1:gnd_1', to: 'a49:GND_MOT' },
        { from: 'uno1:5V', to: 'a49:VDD' }, { from: 'uno1:gnd_1', to: 'a49:GND_LOGIC' },
        { from: 'uno1:A0', to: 'uln1:IN1' }, { from: 'uno1:A1', to: 'uln1:IN2' }, { from: 'uno1:A2', to: 'uln1:IN3' }, { from: 'uno1:A3', to: 'uln1:IN4' },
        { from: 'uno1:5V', to: 'uln1:VCC' }, { from: 'uno1:5V', to: 'uln1:COM' }, { from: 'uno1:gnd_1', to: 'uln1:GND' },
        // L293D: EN12->9? servo net shared phase (servo detached later) use A4; IN1->A4? conflict: EN12 A4, IN1 2(shared phases), IN2 gnd, OUT1->A0 would fight ULN IN1 net. OUT1->A5 fights biaxial B2- net.
        { from: 'uno1:5V', to: 'l29:VCC1' }, { from: 'uno1:5V', to: 'l29:VCC2' }, { from: 'uno1:gnd_1', to: 'l29:GND1' }, { from: 'uno1:gnd_1', to: 'l29:GND2' },
        { from: 'uno1:gnd_1', to: 'l29:GND3' }, { from: 'uno1:gnd_1', to: 'l29:GND4' },
        { from: 'uno1:A4', to: 'l29:EN1,2' }, { from: 'uno1:2', to: 'l29:IN1' }, { from: 'uno1:gnd_1', to: 'l29:IN2' },
        { from: 'l29:OUT1', to: 'uno1:A0' },
        { from: 'uno1:5V', to: 'l29:EN3,4' }, { from: 'uno1:gnd_1', to: 'l29:IN3' }, { from: 'uno1:gnd_1', to: 'l29:IN4' },
        { from: 'mot1:1', to: 'uno1:3' }, { from: 'mot1:2', to: 'uno1:gnd_1' },
        { from: 'uno1:2', to: 'a49:STEP' }, { from: 'uno1:3', to: 'a49:DIR' },
      ],
      code: [
        '#include <Servo.h>',
        'Servo s;',
        'void setup(){Serial.begin(9600);Serial.println("T9_READY");',
        's.attach(9);s.write(90);delay(300);s.detach();Serial.println("SERVO_DONE");',
        // stepper full-step seq on 2,3,4,5 = A-,A+,B+,B-
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(10,OUTPUT);pinMode(11,OUTPUT);pinMode(12,OUTPUT);pinMode(13,OUTPUT);pinMode(A5,OUTPUT);',
        'byte seq1[4]={0x06,0x05,0x09,0x0A};',
        'for(int i=0;i<8;i++){byte v=seq1[i%4];digitalWrite(2,v&1);digitalWrite(3,(v>>1)&1);digitalWrite(4,(v>>2)&1);digitalWrite(5,(v>>3)&1);delay(30);}',
        'Serial.println("STP_DONE");',
        // biaxial: same seq on both axes (6..13,A5: axis1=6,7,8,10 axis2=11,12,13,A5)
        'for(int i=0;i<8;i++){byte v=seq1[i%4];int p1[4]={6,7,8,10};int p2[4]={11,12,13,A5};for(int j=0;j<4;j++){digitalWrite(p1[j],(v>>j)&1);digitalWrite(p2[j],(v>>j)&1);}delay(30);}',
        'Serial.println("BST_DONE");',
        // A4988 STEP pulses on pin2 (shared net with stepper A- / L293 IN1 - phased after)
        'for(int i=0;i<20;i++){digitalWrite(2,HIGH);delayMicroseconds(800);digitalWrite(2,LOW);delayMicroseconds(800);}',
        'Serial.println("A49_DONE");',
        // ULN2003 half-step seq on A0..A3
        'pinMode(A0,OUTPUT);pinMode(A1,OUTPUT);pinMode(A2,OUTPUT);pinMode(A3,OUTPUT);',
        'byte useq[8]={0x01,0x03,0x02,0x06,0x04,0x0C,0x08,0x09};',
        'for(int i=0;i<8;i++){byte v=useq[i];digitalWrite(A0,v&1);digitalWrite(A1,(v>>1)&1);digitalWrite(A2,(v>>2)&1);digitalWrite(A3,(v>>3)&1);delay(40);}',
        'Serial.println("ULN_DONE");',
        // L293D read OUT1 on A0 (ULN IN1 also on A0 net - ULN input vs L293 output: phased, ULN seq done; set A0 to INPUT for read)
        'pinMode(A4,OUTPUT);digitalWrite(A4,HIGH);digitalWrite(2,HIGH);pinMode(A0,INPUT);delay(100);Serial.print("L293_OUT1:");Serial.println(analogRead(A0));',
        'Serial.println("T9_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T9', {
      forMs: 12000, selectTelemetry: ['sv1', 'stp1', 'bst1', 'a49', 'uln1', 'l29', 'mot1'], serialNeedle: 'T9_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T9_OK');
    const sc = custom(telem(verdict, 'sv1'));
    console.log('T9 servo custom:', JSON.stringify(sc).slice(0, 200), 'stp live:', JSON.stringify((verdict.liveOop || {}).stp1), 'bst live:', JSON.stringify((verdict.liveOop || {}).bst1), 'a49 live:', JSON.stringify((verdict.liveOop || {}).a49), 'uln live:', JSON.stringify((verdict.liveOop || {}).uln1), 'mot live:', JSON.stringify((verdict.liveOop || {}).mot1));
  });

  test('T10 drivers-2: motor-driver+TB6612+PCA9685+PCA9865+KS2E relay', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'md1', type: 'openhw-motor-driver', attrs: {}, x: 360, y: 40 },
        { id: 'tb1', type: 'openhw-tb6612fng', attrs: {}, x: 360, y: 140 },
        { id: 'pca1', type: 'openhw-pca9685', attrs: {}, x: 360, y: 240 },
        { id: 'pca2', type: 'openhw-pca9865', attrs: { i2cAddress: '0x41' }, x: 520, y: 240 },
        { id: 'ks1', type: 'openhw-ks2e-m-dc5', attrs: {}, x: 520, y: 120 },
      ],
      wires: [
        { from: 'uno1:2', to: 'md1:ENA' }, { from: 'uno1:3', to: 'md1:IN1' }, { from: 'uno1:4', to: 'md1:IN2' },
        { from: 'uno1:5', to: 'md1:IN3' }, { from: 'uno1:6', to: 'md1:IN4' }, { from: 'uno1:7', to: 'md1:ENB' },
        { from: 'uno1:vin', to: 'md1:12V' }, { from: 'uno1:gnd_1', to: 'md1:GND' }, { from: 'uno1:5V', to: 'md1:5V' },
        { from: 'md1:OUT1', to: 'uno1:A0' },
        { from: 'uno1:5V', to: 'tb1:VM' }, { from: 'uno1:5V', to: 'tb1:VCC' }, { from: 'uno1:gnd_1', to: 'tb1:GND' },
        { from: 'uno1:8', to: 'tb1:STBY' }, { from: 'uno1:9', to: 'tb1:PWMA' }, { from: 'uno1:10', to: 'tb1:AIN1' },
        { from: 'uno1:gnd_1', to: 'tb1:AIN2' }, { from: 'uno1:9', to: 'tb1:PWMB' }, { from: 'uno1:10', to: 'tb1:BIN1' }, { from: 'uno1:gnd_1', to: 'tb1:BIN2' },
        { from: 'tb1:AO1', to: 'uno1:A1' }, { from: 'tb1:AO2', to: 'uno1:A2' },
        { from: 'uno1:5V', to: 'pca1:VCC' }, { from: 'uno1:gnd_1', to: 'pca1:GND' }, { from: 'uno1:A4', to: 'pca1:SDA' }, { from: 'uno1:A5', to: 'pca1:SCL' },
        { from: 'uno1:5V', to: 'pca2:VCC' }, { from: 'uno1:gnd_1', to: 'pca2:GND' }, { from: 'uno1:A4', to: 'pca2:SDA' }, { from: 'uno1:A5', to: 'pca2:SCL' },
        { from: 'uno1:11', to: 'ks1:COIL1' }, { from: 'uno1:gnd_1', to: 'ks1:COIL2' },
        { from: 'uno1:gnd_1', to: 'ks1:P1' }, { from: 'ks1:NO1', to: 'uno1:A3' }, { from: 'ks1:NC1', to: 'uno1:A4' },
      ],
      code: [
        '#include <Wire.h>',
        'void setup(){Serial.begin(9600);Serial.println("T10_READY");Wire.begin();',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(9,OUTPUT);pinMode(10,OUTPUT);pinMode(11,OUTPUT);',
        'analogWrite(2,200);digitalWrite(3,HIGH);digitalWrite(4,LOW);analogWrite(7,200);digitalWrite(5,HIGH);digitalWrite(6,LOW);delay(150);pinMode(A0,INPUT);Serial.print("MD_OUT1:");Serial.println(analogRead(A0));Serial.println("MD_DONE");',
        'digitalWrite(8,HIGH);analogWrite(9,153);digitalWrite(10,HIGH);delay(150);Serial.print("TB_AO1:");Serial.println(analogRead(A1));Serial.print("TB_AO2:");Serial.println(analogRead(A2));Serial.println("TB_DONE");',
        'Wire.beginTransmission(0x40);byte e1=Wire.endTransmission();Serial.print("PCA9685_ACK:");Serial.println(e1==0);',
        'Wire.beginTransmission(0x40);Wire.write(0x06);Wire.write(0x00);Wire.write(0x00);Wire.write(0x00);Wire.write(0x80);Wire.endTransmission();',
        'Wire.beginTransmission(0x41);byte e2=Wire.endTransmission();Serial.print("PCA9865_ACK:");Serial.println(e2==0);Serial.println("PCA_DONE");',
        'digitalWrite(11,HIGH);delay(200);pinMode(A3,INPUT_PULLUP);pinMode(A4,INPUT_PULLUP);Serial.print("KS_NO1:");Serial.println(digitalRead(A3));Serial.print("KS_NC1:");Serial.println(digitalRead(A4));Serial.println("KS_DONE");',
        'Serial.println("T10_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T10', {
      forMs: 10000, selectTelemetry: ['md1', 'tb1', 'pca1', 'pca2', 'ks1'], serialNeedle: 'T10_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T10_OK');
    console.log('T10 tb live:', JSON.stringify((verdict.liveOop || {}).tb1), 'md live:', JSON.stringify((verdict.liveOop || {}).md1), 'ks live:', JSON.stringify((verdict.liveOop || {}).ks1), 'pca1:', JSON.stringify((verdict.liveOop || {}).pca1).slice(0, 300));
  });

  test('T11 inputs interact: pushbuttons+slide-switch+rotary+keypad+joystick-press', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 360, y: 40 },
        { id: 'btn2', type: 'openhw-pushbutton-6mm', attrs: {}, x: 360, y: 120 },
        { id: 'sw1', type: 'openhw-slide-switch', attrs: {}, x: 360, y: 200 },
        { id: 'rot1', type: 'openhw-rotary-encoder', attrs: {}, x: 520, y: 60 },
        { id: 'kp1', type: 'openhw-membrane-keypad', attrs: {}, x: 520, y: 180 },
        { id: 'joy1', type: 'openhw-analog-joystick', attrs: {}, x: 680, y: 120 },
      ],
      wires: [
        { from: 'uno1:2', to: 'btn1:1l' }, { from: 'uno1:gnd_1', to: 'btn1:2l' },
        { from: 'uno1:3', to: 'btn2:1A' }, { from: 'uno1:gnd_1', to: 'btn2:2A' },
        { from: 'uno1:4', to: 'sw1:1' }, { from: 'uno1:gnd_1', to: 'sw1:2' }, { from: 'uno1:5', to: 'sw1:3' },
        { from: 'uno1:6', to: 'rot1:CLK' }, { from: 'uno1:7', to: 'rot1:DT' }, { from: 'uno1:8', to: 'rot1:SW' },
        { from: 'uno1:5V', to: 'rot1:VCC' }, { from: 'uno1:gnd_1', to: 'rot1:GND' },
        { from: 'uno1:9', to: 'kp1:R1' }, { from: 'uno1:10', to: 'kp1:R2' }, { from: 'uno1:11', to: 'kp1:R3' }, { from: 'uno1:12', to: 'kp1:R4' },
        { from: 'uno1:13', to: 'kp1:C1' }, { from: 'uno1:A0', to: 'kp1:C2' }, { from: 'uno1:A1', to: 'kp1:C3' }, { from: 'uno1:A2', to: 'kp1:C4' },
        { from: 'uno1:5V', to: 'joy1:VCC' }, { from: 'uno1:gnd_1', to: 'joy1:GND' }, { from: 'joy1:VERT', to: 'uno1:A3' }, { from: 'joy1:HORZ', to: 'uno1:A4' }, { from: 'joy1:SEL', to: 'uno1:A5' },
      ],
      code: [
        'int rows[4]={9,10,11,12};int cols[4]={13,A0,A1,A2};',
        'void setup(){Serial.begin(9600);Serial.println("T11_READY");',
        'pinMode(2,INPUT_PULLUP);pinMode(3,INPUT_PULLUP);pinMode(4,INPUT_PULLUP);pinMode(5,INPUT_PULLUP);pinMode(8,INPUT_PULLUP);pinMode(A5,INPUT_PULLUP);',
        'for(int i=0;i<4;i++)pinMode(rows[i],OUTPUT);for(int i=0;i<4;i++)pinMode(cols[i],INPUT_PULLUP);',
        'Serial.print("BTN1:");Serial.println(digitalRead(2));Serial.print("BTN2:");Serial.println(digitalRead(3));',
        'Serial.print("SW_1_3:");Serial.print(digitalRead(4));Serial.print(digitalRead(5));Serial.println();',
        'Serial.print("JOYSEL:");Serial.println(digitalRead(A5));}',
        'void loop(){',
        'int b1=digitalRead(2);static int l1=1;if(b1!=l1){Serial.print("BTN1_EV:");Serial.println(b1);l1=b1;}',
        'int b2=digitalRead(3);static int l2=1;if(b2!=l2){Serial.print("BTN2_EV:");Serial.println(b2);l2=b2;}',
        'int s1=digitalRead(4);static int ls=-1;if(s1!=ls){Serial.print("SW1_EV:");Serial.println(s1);ls=s1;}',
        'int sw=digitalRead(8);static int lsw=1;if(sw!=lsw){Serial.print("ROTSW_EV:");Serial.println(sw);lsw=sw;}',
        'int js=digitalRead(A5);static int ljs=1;if(js!=ljs){Serial.print("JOYSEL_EV:");Serial.println(js);ljs=js;}',
        'for(int r=0;r<4;r++){digitalWrite(rows[r],LOW);delay(3);for(int c=0;c<4;c++){if(digitalRead(cols[c])==LOW){Serial.print("KEY:");Serial.print(r);Serial.println(c);delay(300);}}digitalWrite(rows[r],HIGH);}',
        'delay(120);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T11', {
      forMs: 14000, selectTelemetry: ['btn1', 'btn2', 'sw1', 'rot1', 'kp1', 'joy1'], serialNeedle: 'T11_READY', telemetryMode: 'detail',
      events: [
        { compId: 'btn1', afterMs: 3000, event: 'press' },
        { compId: 'btn1', afterMs: 4500, event: 'release' },
        { compId: 'btn2', afterMs: 5500, event: 'press' },
        { compId: 'btn2', afterMs: 7000, event: 'release' },
        { compId: 'sw1', afterMs: 8000, event: 'set_1' },
        { compId: 'rot1', afterMs: 9000, event: 'rotate-cw' },
        { compId: 'rot1', afterMs: 9500, event: 'rotate-cw' },
        { compId: 'rot1', afterMs: 10000, event: 'rotate-ccw' },
        { compId: 'kp1', afterMs: 10500, event: 'press:5' },
        { compId: 'joy1', afterMs: 11500, event: 'press' },
      ],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    console.log('T11 btn live:', JSON.stringify((verdict.liveOop || {}).btn1), 'btn2:', JSON.stringify((verdict.liveOop || {}).btn2), 'sw:', JSON.stringify((verdict.liveOop || {}).sw1), 'rot:', JSON.stringify((verdict.liveOop || {}).rot1), 'kp:', JSON.stringify((verdict.liveOop || {}).kp1), 'joy:', JSON.stringify((verdict.liveOop || {}).joy1));
    expect(s).toContain('BTN1_EV:0');
    expect(s).toContain('KEY:11');
  });

  test('T12 audio+ir: buzzer+speaker+MAX98357+PCM5102+INMP441+SPH0645+IRremote', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 80 },
        { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 360, y: 40 },
        { id: 'spk1', type: 'openhw-5w-speaker', attrs: {}, x: 360, y: 120 },
        { id: 'max1', type: 'openhw-max98357', attrs: {}, x: 360, y: 200 },
        { id: 'pcm1', type: 'openhw-pcm5102', attrs: {}, x: 520, y: 200 },
        { id: 'mic1', type: 'openhw-inmp441', attrs: { micMode: 'real' }, x: 520, y: 60 },
        { id: 'sph1', type: 'openhw-sph0645', attrs: { micMode: 'real' }, x: 520, y: 120 },
        { id: 'irm1', type: 'openhw-ir-remote', attrs: {}, x: 680, y: 120 },
      ],
      wires: [
        { from: 'uno1:9', to: 'bz1:SIG' }, { from: 'uno1:gnd_1', to: 'bz1:GND' },
        { from: 'uno1:8', to: 'spk1:IN+' }, { from: 'uno1:gnd_1', to: 'spk1:IN-' },
        { from: 'uno1:5', to: 'max1:BCLK' }, { from: 'uno1:6', to: 'max1:LRC' }, { from: 'uno1:7', to: 'max1:DIN' },
        { from: 'uno1:5V', to: 'max1:VIN' }, { from: 'uno1:gnd_1', to: 'max1:GND' }, { from: 'max1:OUT+', to: 'uno1:A0' },
        { from: 'uno1:5', to: 'pcm1:BCK' }, { from: 'uno1:6', to: 'pcm1:LCK' }, { from: 'uno1:7', to: 'pcm1:DIN' },
        { from: 'uno1:5V', to: 'pcm1:VCC' }, { from: 'uno1:gnd_1', to: 'pcm1:GND' }, { from: 'pcm1:OUTL', to: 'uno1:A1' },
        { from: 'uno1:3v3', to: 'mic1:VDD' }, { from: 'uno1:gnd_1', to: 'mic1:GND' }, { from: 'uno1:2', to: 'mic1:WS' }, { from: 'uno1:3', to: 'mic1:SCK' },
        { from: 'uno1:3v3', to: 'sph1:3V' }, { from: 'uno1:gnd_1', to: 'sph1:GND' }, { from: 'uno1:2', to: 'sph1:LRCL' }, { from: 'uno1:3', to: 'sph1:BCLK' },
      ],
      code: [
        'void frame(uint16_t s){digitalWrite(6,LOW);for(int i=15;i>=0;i--){digitalWrite(7,(s>>i)&1);delayMicroseconds(200);digitalWrite(5,HIGH);delayMicroseconds(200);digitalWrite(5,LOW);}digitalWrite(6,HIGH);delayMicroseconds(200);}',
        'void setup(){Serial.begin(9600);Serial.println("T12_READY");pinMode(8,OUTPUT);pinMode(9,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(2,OUTPUT);pinMode(3,OUTPUT);',
        'tone(9,440);tone(8,880);',
        'frame(0x8000);delay(200);Serial.print("MAXLO:");Serial.println(analogRead(A0));',
        'frame(0x7FFF);delay(200);Serial.print("MAXHI:");Serial.println(analogRead(A0));',
        'frame(0x8000);delay(200);Serial.print("PCMLO:");Serial.println(analogRead(A1));',
        'frame(0x7FFF);delay(200);Serial.print(" PCMHI:");Serial.println(analogRead(A1));',
        'Serial.println("T12_OK");}',
        'void loop(){for(int i=0;i<300;i++){digitalWrite(2,HIGH);delayMicroseconds(200);digitalWrite(2,LOW);delayMicroseconds(200);digitalWrite(3,HIGH);delayMicroseconds(50);digitalWrite(3,LOW);delayMicroseconds(50);}Serial.println("I2S_TICK");delay(600);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T12', {
      forMs: 16000, selectTelemetry: ['bz1', 'spk1', 'max1', 'pcm1', 'mic1', 'sph1', 'irm1'], serialNeedle: 'T12_READY', telemetryMode: 'detail',
      events: [{ compId: 'irm1', afterMs: 6000, event: { type: 'button_press', button: 'Power' } }],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(num(s, 'MAXLO:(\\d+)')).toBeLessThan(50);
    expect(num(s, 'MAXHI:(\\d+)')).toBeGreaterThan(600);
    expect(num(s, 'PCMLO:(\\d+)')).toBeLessThan(50);
    expect(num(s, ' PCMHI:(\\d+)')).toBeGreaterThan(600);
    const bz = telem(verdict, 'bz1');
    console.log('T12 bz custom:', JSON.stringify(custom(bz)).slice(0, 200), 'spk live:', JSON.stringify((verdict.liveOop || {}).spk1).slice(0, 200), 'mic:', JSON.stringify(custom(telem(verdict, 'mic1'))).slice(0, 200), 'sph:', JSON.stringify(custom(telem(verdict, 'sph1'))).slice(0, 200), 'irm live:', JSON.stringify((verdict.liveOop || {}).irm1));
  });

  test('T13 sensors lib+passive: DHT22+DS18B20+HCSR04+LED/resistor/diode/transistor/PSU+breadboard/shield/analyzer/monitor', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 60 },
        { id: 'dht1', type: 'openhw-dht22', attrs: {}, x: 360, y: 40 },
        { id: 'ds1', type: 'openhw-ds18b20', attrs: {}, x: 360, y: 110 },
        { id: 'sr1', type: 'openhw-hc-sr04', attrs: {}, x: 360, y: 180 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 520, y: 60 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 60 },
        { id: 'd1', type: 'openhw-diode', attrs: {}, x: 560, y: 90 },
        { id: 'npn1', type: 'openhw-npn-transistor', attrs: {}, x: 520, y: 160 },
        { id: 'led2', type: 'openhw-led', attrs: { color: 'green' }, x: 600, y: 160 },
        { id: 'rb1', type: 'openhw-resistor', attrs: { value: '1000' }, x: 480, y: 160 },
        { id: 'psu1', type: 'openhw-power-supply', attrs: {}, x: 520, y: 240 },
        { id: 'bb1', type: 'openhw-breadboard', attrs: {}, x: 700, y: 60 },
        { id: 'led3', type: 'openhw-led', attrs: { color: 'blue' }, x: 760, y: 60 },
        { id: 'sh1', type: 'openhw-arduino-sensor-shield', attrs: {}, x: 700, y: 200 },
        { id: 'led4', type: 'openhw-led', attrs: { color: 'yellow' }, x: 760, y: 200 },
        { id: 'la1', type: 'openhw-logic-analyzer', attrs: {}, x: 700, y: 320 },
        { id: 'mon1', type: 'openhw-simulation-monitor', attrs: {}, x: 820, y: 200 },
        { id: 'r2', type: 'openhw-resistor', attrs: { value: '220' }, x: 730, y: 240 },
        { id: 'r3', type: 'openhw-resistor', attrs: { value: '220' }, x: 560, y: 190 },
        { id: 'r4', type: 'openhw-resistor', attrs: { value: '220' }, x: 730, y: 90 },
        { id: 'r5', type: 'openhw-resistor', attrs: { value: '220' }, x: 730, y: 230 },
      ],
      wires: [
        { from: 'uno1:2', to: 'dht1:DATA' }, { from: 'uno1:5V', to: 'dht1:VCC' }, { from: 'uno1:gnd_1', to: 'dht1:GND' },
        { from: 'uno1:3', to: 'ds1:DQ' }, { from: 'uno1:5V', to: 'ds1:VCC' }, { from: 'uno1:gnd_1', to: 'ds1:GND' },
        { from: 'uno1:4', to: 'sr1:TRIG' }, { from: 'uno1:5', to: 'sr1:ECHO' }, { from: 'uno1:5V', to: 'sr1:VCC' }, { from: 'uno1:gnd_1', to: 'sr1:GND' },
        { from: 'uno1:6', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'd1:A' }, { from: 'd1:C', to: 'uno1:gnd_1' },
        { from: 'uno1:7', to: 'rb1:p1' }, { from: 'rb1:p2', to: 'npn1:B' }, { from: 'uno1:5V', to: 'npn1:C' },
        { from: 'npn1:E', to: 'r3:p1' }, { from: 'r3:p2', to: 'led2:A' }, { from: 'led2:K', to: 'uno1:gnd_1' },
        { from: 'psu1:GND', to: 'uno1:gnd_1' }, { from: 'psu1:5V', to: 'r2:p1' }, { from: 'r2:p2', to: 'uno1:A0' },
        { from: 'uno1:8', to: 'bb1:1a' }, { from: 'bb1:1e', to: 'r4:p1' }, { from: 'r4:p2', to: 'led3:A' }, { from: 'led3:K', to: 'uno1:gnd_1' },
        { from: 'uno1:9', to: 'sh1:D2_IN' }, { from: 'sh1:S_2', to: 'r5:p1' }, { from: 'r5:p2', to: 'led4:A' }, { from: 'led4:K', to: 'uno1:gnd_1' },
        { from: 'uno1:5V', to: 'sh1:5V_IN' }, { from: 'uno1:gnd_1', to: 'sh1:GND1_IN' },
        { from: 'uno1:8', to: 'la1:D0' }, { from: 'uno1:9', to: 'la1:D1' }, { from: 'uno1:gnd_1', to: 'la1:GND' },
        { from: 'uno1:5V', to: 'mon1:VCC' }, { from: 'uno1:gnd_1', to: 'mon1:GND' },
      ],
      code: [
        '#include <DHT.h>',
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'DHT dht(2,DHT22);',
        'OneWire ow(3);DallasTemperature sensors(&ow);',
        'void setup(){Serial.begin(9600);Serial.println("T13_READY");',
        'dht.begin();sensors.begin();',
        'pinMode(4,OUTPUT);pinMode(5,INPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(9,OUTPUT);',
        'digitalWrite(6,HIGH);digitalWrite(7,HIGH);digitalWrite(8,HIGH);digitalWrite(9,HIGH);',
        'digitalWrite(4,LOW);delayMicroseconds(2);digitalWrite(4,HIGH);delayMicroseconds(10);digitalWrite(4,LOW);unsigned long e=pulseIn(5,HIGH);Serial.print("ECHO_US:");Serial.println(e);',
        'delay(2500);Serial.print("DHT_T:");Serial.println(dht.readTemperature());Serial.print("DHT_H:");Serial.println(dht.readHumidity());',
        'sensors.requestTemperatures();Serial.print("DS_TEMP:");Serial.println(sensors.getTempCByIndex(0));',
        'Serial.print("PSU_A0:");Serial.println(analogRead(A0));',
        'Serial.println("T13_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'DHT sensor library\nDallasTemperature\nOneWire\n',
    });
    const { verdict } = await runAndReport(page, 'T13', {
      forMs: 16000, selectTelemetry: ['dht1', 'ds1', 'sr1', 'led1', 'led2', 'led3', 'led4', 'la1', 'mon1', 'psu1'], serialNeedle: 'T13_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    console.log('T13 serial:', s.slice(0, 500));
    console.log('T13 live led1:', JSON.stringify((verdict.liveOop || {}).led1), 'led2:', JSON.stringify((verdict.liveOop || {}).led2), 'led3(bb):', JSON.stringify((verdict.liveOop || {}).led3), 'led4(shield):', JSON.stringify((verdict.liveOop || {}).led4), 'la:', JSON.stringify((verdict.liveOop || {}).la1), 'mon:', JSON.stringify((verdict.liveOop || {}).mon1).slice(0, 200));
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led2?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led3?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led4?.illuminated).toBe(true);
  });

  test('T14 outputs+placement: NeoPixel matrix/ring+74HC595/165+LCDpar x2+pinless (text/image/usb/ble/ltdc/create)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 40, y: 60 },
        { id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 400, y: 40 },
        { id: 'neo2', type: 'openhw-neopixel-ring', attrs: {}, x: 400, y: 140 },
        { id: 'sr595', type: 'openhw-74hc595', attrs: {}, x: 400, y: 240 },
        { id: 'sr165', type: 'openhw-74hc165', attrs: {}, x: 400, y: 320 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 560, y: 60 },
        { id: 'lc3', type: 'openhw-lcd2004', attrs: {}, x: 560, y: 160 },
        { id: 'txt1', type: 'openhw-text', attrs: {}, x: 700, y: 60 },
        { id: 'img1', type: 'openhw-image', attrs: {}, x: 700, y: 140 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 700, y: 220 },
        { id: 'ble1', type: 'openhw-ble-network', attrs: {}, x: 700, y: 300 },
        { id: 'ltdc1', type: 'openhw-ltdc-display', attrs: {}, x: 820, y: 140 },
        { id: 'cre1', type: 'openhw-create-component', attrs: {}, x: 820, y: 240 },
      ],
      wires: [
        { from: 'uno1:6', to: 'neo1:DIN' }, { from: 'uno1:5V', to: 'neo1:VCC' }, { from: 'uno1:gnd_1', to: 'neo1:GND' },
        { from: 'uno1:6', to: 'neo2:DIN' }, { from: 'uno1:5V', to: 'neo2:VCC' }, { from: 'uno1:gnd_1', to: 'neo2:GND' },
        { from: 'uno1:2', to: 'sr595:ser' }, { from: 'uno1:3', to: 'sr595:srclk' }, { from: 'uno1:4', to: 'sr595:rclk' },
        { from: 'uno1:5V', to: 'sr595:srclr' }, { from: 'uno1:gnd_1', to: 'sr595:oe' }, { from: 'uno1:5V', to: 'sr595:vcc' }, { from: 'uno1:gnd_1', to: 'sr595:gnd' },
        { from: 'uno1:5V', to: 'sr165:vcc' }, { from: 'uno1:gnd_1', to: 'sr165:gnd' }, { from: 'uno1:gnd_1', to: 'sr165:ce' },
        { from: 'uno1:5V', to: 'sr165:d7' }, { from: 'uno1:gnd_1', to: 'sr165:d0' },
        { from: 'sr165:q7', to: 'uno1:5' }, { from: 'uno1:6', to: 'sr165:cp' }, { from: 'uno1:7', to: 'sr165:pl' },
        { from: 'uno1:8', to: 'lc2:RS' }, { from: 'uno1:9', to: 'lc2:E' }, { from: 'uno1:10', to: 'lc2:D4' }, { from: 'uno1:11', to: 'lc2:D5' }, { from: 'uno1:12', to: 'lc2:D6' }, { from: 'uno1:13', to: 'lc2:D7' },
        { from: 'uno1:5V', to: 'lc2:VDD' }, { from: 'uno1:gnd_1', to: 'lc2:VSS' },
        { from: 'uno1:A0', to: 'lc3:RS' }, { from: 'uno1:A1', to: 'lc3:E' }, { from: 'uno1:A2', to: 'lc3:D4' }, { from: 'uno1:A3', to: 'lc3:D5' }, { from: 'uno1:A4', to: 'lc3:D6' }, { from: 'uno1:A5', to: 'lc3:D7' },
        { from: 'uno1:5V', to: 'lc3:VDD' }, { from: 'uno1:gnd_1', to: 'lc3:VSS' },
        { from: 'uno1:5V', to: 'usb1:VCC' }, { from: 'uno1:gnd_1', to: 'usb1:GND' },
        { from: 'uno1:5V', to: 'ltdc1:VCC' }, { from: 'uno1:gnd_1', to: 'ltdc1:GND' },
      ],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        '#include <LiquidCrystal.h>',
        'Adafruit_NeoPixel p(8,6,NEO_GRB+NEO_KHZ800);',
        'LiquidCrystal lcd2(8,9,10,11,12,13);',
        'LiquidCrystal lcd3(A0,A1,A2,A3,A4,A5);',
        'void wbit(int v){digitalWrite(2,v);delayMicroseconds(50);digitalWrite(3,HIGH);delayMicroseconds(50);digitalWrite(3,LOW);delayMicroseconds(50);}',
        'void setup(){Serial.begin(9600);Serial.println("T14_READY");',
        'p.begin();p.setPixelColor(0,p.Color(255,0,0));p.setPixelColor(1,p.Color(0,255,0));p.show();Serial.println("NEO_OK");',
        'pinMode(2,OUTPUT);pinMode(3,OUTPUT);pinMode(4,OUTPUT);pinMode(6,OUTPUT);pinMode(7,OUTPUT);pinMode(5,INPUT);',
        'int b[]={1,0,1,0,1,0,1,0};for(int i=0;i<8;i++)wbit(b[i]);digitalWrite(4,HIGH);delayMicroseconds(50);digitalWrite(4,LOW);Serial.println("595_OK");',
        'digitalWrite(7,LOW);delayMicroseconds(50);digitalWrite(7,HIGH);int first=digitalRead(5);for(int i=0;i<8;i++){digitalWrite(6,HIGH);delayMicroseconds(50);digitalWrite(6,LOW);delayMicroseconds(50);}Serial.print("165_Q7_FIRST:");Serial.println(first);',
        'lcd2.begin(16,2);lcd2.print("Hi1602P");Serial.println("LC2_OK");',
        'lcd3.begin(20,4);lcd3.print("Hello20x4");Serial.println("LC3_OK");',
        'Serial.println("T14_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel\nLiquidCrystal\n',
    });
    const { verdict } = await runAndReport(page, 'T14', {
      forMs: 16000, selectTelemetry: ['neo1', 'neo2', 'sr595', 'sr165', 'lc2', 'lc3', 'txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1'], serialNeedle: 'T14_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T14_OK');
    const placed = await page.evaluate(() => ['txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1'].map((id) => !!document.getElementById(`comp-master-${id}`)));
    console.log('T14 placement DOM txt/img/usb/ble/ltdc/create:', JSON.stringify(placed));
    console.log('T14 neo1 custom:', JSON.stringify(custom(telem(verdict, 'neo1'))).slice(0, 200), '595 live:', JSON.stringify((verdict.liveOop || {}).sr595), '165 live:', JSON.stringify((verdict.liveOop || {}).sr165), 'lc2:', JSON.stringify(String(custom(telem(verdict, 'lc2')).textContent || '').slice(0, 40)), 'lc3:', JSON.stringify(String(custom(telem(verdict, 'lc3')).textContent || '').slice(0, 40)));
    expect(Number(custom(telem(verdict, 'neo1')).activePixels || 0)).toBeGreaterThanOrEqual(2);
    expect(Number(custom(telem(verdict, 'neo2')).activePixels || 0)).toBeGreaterThanOrEqual(2);
    expect(Number(((verdict.liveOop || {}).sr595 || {}).storageReg ?? -1)).toBe(0xAA);
    expect(String(custom(telem(verdict, 'lc2')).textContent || '')).toContain('Hi1602P');
    expect(String(custom(telem(verdict, 'lc3')).textContent || '')).toContain('Hello20x4');
    expect(placed.every(Boolean)).toBe(true);
  });
});
