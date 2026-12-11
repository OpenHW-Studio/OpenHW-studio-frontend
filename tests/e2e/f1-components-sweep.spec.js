import { test, expect } from '@playwright/test';

// STM32F1 (Bluepill F103C8, openhw-stm32-bluepill) catalog sweep.
// Every non-board catalog component exercised against the Bluepill in
// batched circuits (adapted from the Uno sweep patterns to F1 pins:
// I2C1 PB7/PB6, SPI1 PA7/PA6/PA5, ADC PA0-PA7/PB0/PB1, 3V3.1/GND.1).
// Browser compile primary: /api/compile blocked+counted, compileSource
// must be 'browser'. Documented F1 engine quirks accommodated by
// priming (repeat reads, assert the settled value):
//  - SPI MISO response lands one clock late (stm32f1-spi-miso.spec.js)
//  - I2C first single-byte reads lag (stm32-mpu6050.spec.js note)
//  - INPUT_PULLUP ignored by engine -> external 10k pull-ups where needed
//    (stm32f1-inputs.spec.js keypad cell)
let backendCompileRequests = 0;
let lastCircuit = null;
let blockCompile = true;

async function boot(page, circuit, { block = true } = {}) {
  lastCircuit = circuit;
  blockCompile = block;
  backendCompileRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/compile')) backendCompileRequests += 1;
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
    window.__f1WorkerResults = [];
    const OrigWorker = window.Worker;
    window.Worker = function (...args) {
      const w = new OrigWorker(...args);
      w.addEventListener('message', (event) => {
        try {
          const d = event.data || {};
          if (d.type === 'result') {
            window.__f1WorkerResults.push({
              ok: d.ok, mode: d.mode, fqbn: d.fqbn || d.target, error: d.error || null,
              steps: (d.steps || []).map((s) => ({
                name: s.name, tool: s.tool, exit: s.exit, trapped: s.trapped,
                stderr: String(s.stderr || s.thrown || '').slice(0, 3000),
              })),
            });
          }
        } catch { /* ignore */ }
      });
      return w;
    };
  });
  if (block) {
    await page.route('**/api/compile**', (route) => route.abort());
  }
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(3500);
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok, JSON.stringify(setup)).toBe(true);
}

async function runAndReport(page, name, runArgs) {
  const t0 = Date.now();
  let verdict;
  try {
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  } catch (err) {
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || !lastCircuit) throw err;
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3500);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), lastCircuit);
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), runArgs);
  }
  const wallMs = Date.now() - t0;
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
  console.log(`F1_RESULT ${name} pass=${verdict.pass} wallMs=${wallMs} compileSource=${compile?.compileSource} fallback=${compile?.compilerFallback?.code || ''} backendReq=${backendCompileRequests} reasons=${JSON.stringify(verdict.reasons || [])}`);
  console.log(`F1_SERIAL ${name}: ${(verdict.serial || '').slice(0, 1200).replace(/\n/g, ' | ')}`);
  console.log(`F1_LIVE ${name}: ${JSON.stringify(verdict.liveOop || {}).slice(0, 1200)}`);
  console.log(`F1_COMPILE ${name}: ${JSON.stringify(compile || null).slice(0, 3000)}`);
  try { console.log(`F1_ERRS ${name}: ${JSON.stringify(verdict.errors || []).slice(0, 600)}`); } catch {}
  try {
    const wr = await page.evaluate(() => window.__f1WorkerResults || []).catch(() => []);
    const failedSteps = (wr[0]?.steps || []).filter((s) => s.exit !== 0 || s.trapped);
    if (failedSteps.length || !verdict.pass) console.log(`F1_WORKER ${name}: ${JSON.stringify({ ok: wr[0]?.ok, error: wr[0]?.error, failedSteps, stepNames: (wr[0]?.steps || []).map((s) => s.name) }).slice(0, 6000)}`);
  } catch {}
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1200);
  return { verdict, compile, wallMs };
}

const num = (serial, re) => Number(new RegExp(re).exec(serial)?.[1] ?? NaN);
const telem = (verdict, id) => (verdict.telemetry || []).find((t) => t.id === id);
const custom = (t) => t?.details?.custom || t?.details?.metrics?.custom || {};
const BP = 'openhw-stm32-bluepill';
const V3 = '3V3.1';
const GND = 'GND.1';

test.describe('STM32F1 catalog sweep', () => {
  test.setTimeout(360000);

  test('T1 i2c known: MPU6050+BMP180+MAX30102+SSD1306 primed reads', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'mpu1', type: 'openhw-mpu6050', attrs: {}, x: 400, y: 60 },
        { id: 'bmp1', type: 'openhw-bmp180-breakout', attrs: {}, x: 400, y: 140 },
        { id: 'max1', type: 'max30102', attrs: {}, x: 400, y: 220 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 560, y: 140 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'mpu1:VCC' }, { from: `bp1:${GND}`, to: 'mpu1:GND' },
        { from: 'bp1:PB7', to: 'mpu1:SDA' }, { from: 'bp1:PB6', to: 'mpu1:SCL' }, { from: `bp1:${GND}`, to: 'mpu1:AD0' },
        { from: `bp1:${V3}`, to: 'bmp1:VIN' }, { from: `bp1:${GND}`, to: 'bmp1:GND' },
        { from: 'bp1:PB7', to: 'bmp1:SDA' }, { from: 'bp1:PB6', to: 'bmp1:SCL' },
        { from: `bp1:${V3}`, to: 'max1:VIN' }, { from: `bp1:${GND}`, to: 'max1:GND' },
        { from: 'bp1:PB7', to: 'max1:SDA' }, { from: 'bp1:PB6', to: 'max1:SCL' },
        { from: `bp1:${V3}`, to: 'oled1:VCC' }, { from: `bp1:${GND}`, to: 'oled1:GND' },
        { from: 'bp1:PB7', to: 'oled1:SDA' }, { from: 'bp1:PB6', to: 'oled1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_SSD1306.h>',
        'Adafruit_SSD1306 d(128,64,&Wire,-1);',
        'byte rd(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);byte e=Wire.endTransmission(false);if(e)return 0xEE;Wire.requestFrom(a,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}',
        'byte ack(uint8_t a){Wire.beginTransmission(a);return Wire.endTransmission()==0;}',
        'void setup(){Serial.begin(9600);Serial.println("T1_READY");Wire.begin();delay(300);',
        // priming reads x3, settle value printed last
        'rd(0x68,0x75);rd(0x68,0x75);Serial.print("MPU:");Serial.println(rd(0x68,0x75),HEX);',
        'rd(0x77,0xD0);rd(0x77,0xD0);',
        // BMP180 temp burst (UT): repeated, settled prints in loop style here
        'Wire.beginTransmission(0x77);Wire.write(0xF4);Wire.write(0x2E);Wire.endTransmission();delay(50);Wire.beginTransmission(0x77);Wire.write(0xF6);Wire.endTransmission(false);Wire.requestFrom(0x77,2);int idb=Wire.read();Wire.read();Serial.print("BMP:");Serial.println(rd(0x77,0xD0),HEX);',
        'ack(0x3C);Serial.print("MAX0:");Serial.println(rd(0x57,0xFF),HEX);Serial.print("OLEDACK:");Serial.println(ack(0x3C));',
        'for(int k=0;k<5;k++){Serial.print("MAXR:");Serial.println(rd(0x57,0xFF),HEX);}',
        'd.begin(SSD1306_SWITCHCAPVCC,0x3C);d.clearDisplay();d.setTextSize(2);d.setTextColor(SSD1306_WHITE);d.setCursor(0,0);d.println("HiF1");d.display();Serial.println("OLED_DRAWN");',
        // accel burst repeated: F1 I2C stream self-aligns after lagged openers
        'for(int k=0;k<5;k++){Wire.beginTransmission(0x68);Wire.write(0x3B);Wire.endTransmission(false);Wire.requestFrom(0x68,14);int ax=Wire.read()<<8|Wire.read();int ay=Wire.read()<<8|Wire.read();int az=Wire.read()<<8|Wire.read();Serial.print("ACC:");Serial.print(ax);Serial.print(",");Serial.print(ay);Serial.print(",");Serial.println(az);}',
        'if(rd(0x68,0x75)==0x68&&rd(0x77,0xD0)==0x55)Serial.println("T1_OK");else Serial.println("T1_CHECK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit SSD1306\nAdafruit BusIO\n',
    });
    const { verdict, compile } = await runAndReport(page, 'T1', {
      forMs: 14000, selectTelemetry: ['mpu1', 'bmp1', 'max1', 'oled1'], serialNeedle: 'T1_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T1_OK');
    expect(compile?.compileSource).toBe('browser');
    expect(backendCompileRequests).toBe(0);
    const oled = telem(verdict, 'oled1');
    expect(Number(custom(oled).vramFillPercentage ?? NaN)).toBeGreaterThan(0);
  });

  test('T1b i2c: DS1307 ticks + LCD1602-I2C prints', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 400, y: 80 },
        { id: 'lc1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'rtc1:VCC' }, { from: `bp1:${GND}`, to: 'rtc1:GND' },
        { from: 'bp1:PB7', to: 'rtc1:SDA' }, { from: 'bp1:PB6', to: 'rtc1:SCL' },
        { from: `bp1:${V3}`, to: 'lc1:VCC' }, { from: `bp1:${GND}`, to: 'lc1:GND' },
        { from: 'bp1:PB7', to: 'lc1:SDA' }, { from: 'bp1:PB6', to: 'lc1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        '#include <LiquidCrystal_I2C.h>',
        'LiquidCrystal_I2C lcd(0x27,16,2);',
        'byte rdsec(){Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,1);return Wire.read();}',
        'void setup(){Serial.begin(9600);Serial.println("T1B_READY");Wire.begin();delay(300);rdsec();rdsec();lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("Hi1602");',
        'Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x30);Wire.endTransmission();rdsec();byte t0=rdsec();delay(2200);rdsec();byte t1=rdsec();Serial.print("RTC:");Serial.print(t0,HEX);Serial.print("-");Serial.println(t1,HEX);if(t0!=t1)Serial.println("RTC_OK");Serial.println("T1B_DONE");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'LiquidCrystal I2C\n',
    });
    const { verdict } = await runAndReport(page, 'T1b', {
      forMs: 12000, selectTelemetry: ['rtc1', 'lc1'], serialNeedle: 'T1B_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('RTC_OK');
    expect(String(custom(telem(verdict, 'lc1')).textContent || '')).toContain('Hi1602');
  });

  test('T2 i2c new: ADS1115+BH1750+INA219+SHT31+DS3231+MCP23017+PCF8574 primed', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'ads1', type: 'openhw-ads1115', attrs: { ain0: '1.65', gain: '2', address: '0x48' }, x: 400, y: 40 },
        { id: 'bh1', type: 'openhw-bh1750', attrs: { lux: '320', address: '0x23' }, x: 400, y: 100 },
        { id: 'ina1', type: 'openhw-ina219', attrs: { busVoltage: '5.0', shuntVoltage: '0.0125', shuntOhms: '0.1', address: '0x40' }, x: 400, y: 160 },
        { id: 'sht1', type: 'openhw-sht31', attrs: { temperature: '24.5', humidity: '48.0', address: '0x44' }, x: 400, y: 220 },
        { id: 'ds1', type: 'openhw-ds3231', attrs: { address: '0x68', epoch: '1767225600' }, x: 400, y: 280 },
        { id: 'mcp1', type: 'openhw-mcp23017', attrs: { address: '0x21' }, x: 560, y: 100 },
        { id: 'pcf1', type: 'openhw-pcf8574', attrs: { address: '0x20' }, x: 560, y: 200 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'ads1:VCC' }, { from: `bp1:${GND}`, to: 'ads1:GND' }, { from: 'bp1:PB7', to: 'ads1:SDA' }, { from: 'bp1:PB6', to: 'ads1:SCL' },
        { from: `bp1:${V3}`, to: 'bh1:VCC' }, { from: `bp1:${GND}`, to: 'bh1:GND' }, { from: 'bp1:PB7', to: 'bh1:SDA' }, { from: 'bp1:PB6', to: 'bh1:SCL' },
        { from: `bp1:${V3}`, to: 'ina1:VCC' }, { from: `bp1:${GND}`, to: 'ina1:GND' }, { from: 'bp1:PB7', to: 'ina1:SDA' }, { from: 'bp1:PB6', to: 'ina1:SCL' },
        { from: `bp1:${V3}`, to: 'sht1:VCC' }, { from: `bp1:${GND}`, to: 'sht1:GND' }, { from: 'bp1:PB7', to: 'sht1:SDA' }, { from: 'bp1:PB6', to: 'sht1:SCL' },
        { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' }, { from: 'bp1:PB7', to: 'ds1:SDA' }, { from: 'bp1:PB6', to: 'ds1:SCL' },
        { from: `bp1:${V3}`, to: 'mcp1:VCC' }, { from: `bp1:${GND}`, to: 'mcp1:GND' }, { from: 'bp1:PB7', to: 'mcp1:SDA' }, { from: 'bp1:PB6', to: 'mcp1:SCL' },
        { from: `bp1:${V3}`, to: 'pcf1:VCC' }, { from: `bp1:${GND}`, to: 'pcf1:GND' }, { from: 'bp1:PB7', to: 'pcf1:SDA' }, { from: 'bp1:PB6', to: 'pcf1:SCL' },
      ],
      code: [
        '#include <Wire.h>',
        'int ok = 1;',
        '#define CHK(n, c) do { Serial.print(n); Serial.print((c) ? "_OK " : "_FAIL "); if (!(c)) ok = 0; } while (0)',
        'int rd16(uint8_t a, uint8_t r) { Wire.beginTransmission(a); Wire.write(r); if (Wire.endTransmission(false)) return -1; Wire.requestFrom(a, (uint8_t)2); int hi = Wire.read(); int lo = Wire.read(); return (hi << 8) | lo; }',
        '',
        'void setup(){Serial.begin(9600);Serial.println("T2_READY");Wire.begin();delay(300);',
        'Wire.beginTransmission(0x48);Wire.write(0x01);Wire.write(0xC4);Wire.write(0x83);Wire.endTransmission();delay(250);rd16(0x48,0x00);int ads=rd16(0x48,0x00);Serial.print("ADS:");Serial.println(ads);CHK("ADS",ads>26000&&ads<26800);',
        'Wire.beginTransmission(0x23);Wire.write(0x10);Wire.endTransmission();delay(300);rd16(0x23,0x00);int bh=rd16(0x23,0x00);Serial.print("BH:");Serial.println(bh);CHK("BH",bh>240&&bh<300);',
        'rd16(0x40,0x01);int sh=rd16(0x40,0x01);rd16(0x40,0x02);int bus=rd16(0x40,0x02);Serial.print("INA_SH:");Serial.print(sh);Serial.print(" BUS:");Serial.println(bus>>3);CHK("INA",sh>300&&sh<326&&(bus>>3)>1200&&(bus>>3)<1300);',
        'Wire.beginTransmission(0x44);Wire.write(0x2C);Wire.write(0x06);Wire.endTransmission();delay(200);Wire.requestFrom(0x44,6);uint8_t f0[6];for(int i=0;i<6;i++)f0[i]=Wire.read();',
        'Wire.beginTransmission(0x44);Wire.write(0x2C);Wire.write(0x06);Wire.endTransmission();delay(200);Wire.requestFrom(0x44,6);uint8_t f[6];for(int i=0;i<6;i++)f[i]=Wire.read();float t=-45+175.0*((f[0]<<8)|f[1])/65535.0;float h=100.0*((f[3]<<8)|f[4])/65535.0;Serial.print("SHT_T:");Serial.print(t);Serial.print(" H:");Serial.print(h);uint8_t c1=0xFF,c2=0xFF;for(int i=0;i<2;i++){c1^=f[i];for(int b=0;b<8;b++)c1=(c1&0x80)?(c1<<1)^0x31:(c1<<1);}for(int i=3;i<5;i++){c2^=f[i];for(int b=0;b<8;b++)c2=(c2&0x80)?(c2<<1)^0x31:(c2<<1);}Serial.print(" CRC:");Serial.println(c1==f[2]&&c2==f[5]);CHK("SHT",t>23&&t<26&&h>46&&h<50&&c1==f[2]&&c2==f[5]);',
        'Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x30);Wire.endTransmission();Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,1);Wire.read();Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,1);int s0=Wire.read();delay(1200);Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,1);Wire.read();Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,1);int s1=Wire.read();Serial.print("DS3231_SEC:");Serial.print(s0,HEX);Serial.print("-");Serial.println(s1,HEX);CHK("DS3231",s0==0x30&&s1!=s0);',
        'Wire.beginTransmission(0x21);Wire.write(0x00);Wire.write(0x00);Wire.endTransmission();Wire.beginTransmission(0x21);Wire.write(0x14);Wire.write(0xA5);Wire.endTransmission();',
        'for(int k=0;k<2;k++){Wire.beginTransmission(0x21);Wire.write(0x12);Wire.endTransmission(false);Wire.requestFrom(0x21,1);Wire.read();}Wire.beginTransmission(0x21);Wire.write(0x12);Wire.endTransmission(false);Wire.requestFrom(0x21,1);int mg=Wire.read();Wire.beginTransmission(0x21);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x21,1);Wire.read();Wire.beginTransmission(0x21);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x21,1);int iod=Wire.read();Serial.print("MCP_GPIO:");Serial.print(mg,HEX);Serial.print(" IODIR:");Serial.println(iod,HEX);CHK("MCP",mg==0xA5&&iod==0x00);',
        'Wire.beginTransmission(0x20);Wire.write(0xF0);Wire.endTransmission();Wire.requestFrom(0x20,1);Wire.read();Wire.beginTransmission(0x20);Wire.write(0xF0);Wire.endTransmission();Wire.requestFrom(0x20,1);int pv=Wire.read();Serial.print("PCF:");Serial.println(pv,HEX);CHK("PCF",pv==0xF0);',
        'Serial.println();if(ok)Serial.println("T2_OK");else Serial.println("T2_CHECK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T2', {
      forMs: 16000, selectTelemetry: ['ads1', 'bh1', 'ina1', 'sht1', 'ds1', 'mcp1', 'pcf1'], serialNeedle: 'T2_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T2_OK');
    expect(compile?.compileSource).toBe('browser');
    expect(backendCompileRequests).toBe(0);
  });

  test('T3 spi: MFRC522+MCP3008+NRF24+CC1101+MAX7219 primed', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rfid1', type: 'openhw-mfrc522', attrs: {}, x: 400, y: 40 },
        { id: 'adc1', type: 'openhw-mcp3008', attrs: { ch1: '2.5', vref: '5' }, x: 400, y: 110 },
        { id: 'nrf1', type: 'openhw-nrf24l01', attrs: {}, x: 400, y: 180 },
        { id: 'cc1', type: 'openhw-cc1101', attrs: {}, x: 400, y: 250 },
        { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 560, y: 110 },
      ],
      wires: [
        { from: 'bp1:PA7', to: 'rfid1:MOSI' }, { from: 'bp1:PA6', to: 'rfid1:MISO' }, { from: 'bp1:PA5', to: 'rfid1:SCK' },
        { from: 'bp1:PA4', to: 'rfid1:SDA' }, { from: `bp1:${V3}`, to: 'rfid1:3V3' }, { from: `bp1:${GND}`, to: 'rfid1:GND' }, { from: 'bp1:PA3', to: 'rfid1:RST' },
        { from: 'bp1:PA7', to: 'adc1:DIN' }, { from: 'bp1:PA6', to: 'adc1:DOUT' }, { from: 'bp1:PA5', to: 'adc1:CLK' }, { from: 'bp1:PB12', to: 'adc1:CS' },
        { from: `bp1:${V3}`, to: 'adc1:VDD' }, { from: `bp1:${V3}`, to: 'adc1:VREF' }, { from: `bp1:${GND}`, to: 'adc1:GND' },
        { from: 'bp1:PA5', to: 'nrf1:SCK' }, { from: 'bp1:PA7', to: 'nrf1:MOSI' }, { from: 'bp1:PA6', to: 'nrf1:MISO' },
        { from: 'bp1:PB13', to: 'nrf1:CSN' }, { from: 'bp1:PB8', to: 'nrf1:CE' }, { from: `bp1:${V3}`, to: 'nrf1:VCC' }, { from: `bp1:${GND}`, to: 'nrf1:GND' },
        { from: 'bp1:PA5', to: 'cc1:SCK' }, { from: 'bp1:PA7', to: 'cc1:MOSI' }, { from: 'bp1:PA6', to: 'cc1:MISO' },
        { from: 'bp1:PB14', to: 'cc1:CSN' }, { from: `bp1:${V3}`, to: 'cc1:VCC' }, { from: `bp1:${GND}`, to: 'cc1:GND' },
        { from: 'bp1:PA7', to: 'mx1:DIN' }, { from: 'bp1:PA5', to: 'mx1:CLK' }, { from: 'bp1:PB15', to: 'mx1:CS' },
        { from: `bp1:${V3}`, to: 'mx1:VCC' }, { from: `bp1:${GND}`, to: 'mx1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        'int ok=1;',
        '#define CHK(n, c) do { Serial.print(n); Serial.print((c) ? "_OK " : "_FAIL "); if (!(c)) ok = 0; } while (0)',
        'void mxwr(uint8_t r,uint8_t d){digitalWrite(PB15,LOW);SPI.transfer(r);SPI.transfer(d);digitalWrite(PB15,HIGH);}',
        'byte rfidver(){digitalWrite(PA4,LOW);SPI.transfer(0xEE);byte v=SPI.transfer(0x00);digitalWrite(PA4,HIGH);return v;}',
        'int mcpcode(){digitalWrite(PB12,LOW);SPI.transfer(0x01);byte ahi=SPI.transfer(0x90);byte alo=SPI.transfer(0x00);digitalWrite(PB12,HIGH);return (((ahi&0xFF)<<2)|(alo>>6));}',
        'byte nrfst(){digitalWrite(PB13,LOW);byte s=SPI.transfer(0x07);SPI.transfer(0x00);digitalWrite(PB13,HIGH);return s;}',
        'byte ccmarc(){digitalWrite(PB14,LOW);SPI.transfer(0xB5);byte m=SPI.transfer(0x00);digitalWrite(PB14,HIGH);return m;}',
        'void setup(){Serial.begin(9600);Serial.println("T3_READY");SPI.begin();',
        'pinMode(PA4,OUTPUT);pinMode(PA3,OUTPUT);pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB8,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);digitalWrite(PA4,HIGH);digitalWrite(PB12,HIGH);digitalWrite(PB13,HIGH);digitalWrite(PB14,HIGH);digitalWrite(PB15,HIGH);digitalWrite(PB8,LOW);',
        // F1 SPI MISO lands one clock late: repeat sessions (like the solo
        // MFRC522 cell loop) and print every attempt; assert any settled.
        'byte ver=0;for(int k=0;k<8;k++){byte v=rfidver();Serial.print("RFID_TRY:");Serial.println(v,HEX);if(v==0x92)ver=v;delay(30);}',
        'Serial.print("RFID_VER:");Serial.println(ver,HEX);CHK("RFID",ver==0x92);',
        'int code=0;for(int k=0;k<8;k++){int c2=mcpcode();Serial.print("MCP_TRY:");Serial.println(c2);if(c2>200&&c2<800)code=c2;delay(30);}',
        'Serial.print("MCP3008:");Serial.println(code);CHK("MCP3008",code>200&&code<800);',
        'byte st=0;for(int k=0;k<8;k++){byte v=nrfst();Serial.print("NRF_TRY:");Serial.println(v,HEX);if(v==0x0E)st=v;delay(30);}',
        'Serial.print("NRF_ST:");Serial.println(st,HEX);CHK("NRF",st==0x0E);',
        'byte marc=0xFF;int ccok=0;for(int k=0;k<8;k++){byte v=ccmarc();Serial.print("CC_TRY:");Serial.println(v,HEX);if(v<0x20){marc=v;ccok=1;}delay(30);}',
        'Serial.print("CC_MARC:");Serial.println(marc,HEX);CHK("CC",ccok);',
        'mxwr(0x0C,0x01);mxwr(0x0A,0x08);mxwr(0x0B,0x07);mxwr(0x01,0x7E);mxwr(0x02,0x30);Serial.print("MAX_DONE ");CHK("MAX",1);',
        'Serial.println();if(ok)Serial.println("T3_OK");else Serial.println("T3_CHECK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T3', {
      forMs: 14000, selectTelemetry: ['rfid1', 'adc1', 'nrf1', 'cc1', 'mx1'], serialNeedle: 'T3_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T3_OK');
    expect(compile?.compileSource).toBe('browser');
    const mx = custom(telem(verdict, 'mx1'));
    expect(mx.shutdown).toBe(false);
    expect(mx.matrix?.[0]).toBe(0x7E);
  });

  test('T4 spi displays: ILI9341+touch+ST7735+Nokia+ePaper+TM1637', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'tft1', type: 'openhw-ili9341', attrs: {}, x: 400, y: 40 },
        { id: 'tft2', type: 'openhw-ili9341-touch', attrs: {}, x: 400, y: 140 },
        { id: 'st1', type: 'openhw-st7735', attrs: {}, x: 400, y: 240 },
        { id: 'nk1', type: 'openhw-nokia-5110', attrs: {}, x: 560, y: 60 },
        { id: 'ep1', type: 'openhw-ePaperDisplay', attrs: {}, x: 560, y: 160 },
        { id: 'tm1', type: 'openhw-tm1637-7segment', attrs: {}, x: 560, y: 260 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'tft1:CS' }, { from: 'bp1:PB13', to: 'tft1:DC' }, { from: 'bp1:PB14', to: 'tft1:RESET' },
        { from: 'bp1:PA7', to: 'tft1:MOSI' }, { from: 'bp1:PA5', to: 'tft1:SCK' }, { from: `bp1:${V3}`, to: 'tft1:LED' },
        { from: `bp1:${V3}`, to: 'tft1:VCC' }, { from: `bp1:${GND}`, to: 'tft1:GND' },
        { from: 'bp1:PB15', to: 'tft2:CS' }, { from: 'bp1:PA8', to: 'tft2:DC' }, { from: 'bp1:PA9', to: 'tft2:RESET' },
        { from: 'bp1:PA7', to: 'tft2:MOSI' }, { from: 'bp1:PA5', to: 'tft2:SCK' }, { from: `bp1:${V3}`, to: 'tft2:LED' },
        { from: `bp1:${V3}`, to: 'tft2:VCC' }, { from: `bp1:${GND}`, to: 'tft2:GND' },
        { from: 'bp1:PB5', to: 'st1:CS' }, { from: 'bp1:PB6', to: 'st1:DC' }, { from: 'bp1:PB7', to: 'st1:RESET' },
        { from: 'bp1:PA7', to: 'st1:MOSI' }, { from: 'bp1:PA5', to: 'st1:SCK' }, { from: `bp1:${V3}`, to: 'st1:LED' },
        { from: `bp1:${V3}`, to: 'st1:VCC' }, { from: `bp1:${GND}`, to: 'st1:GND' },
        { from: 'bp1:PA7', to: 'nk1:DN' }, { from: 'bp1:PA5', to: 'nk1:SCLK' }, { from: 'bp1:PA10', to: 'nk1:SCE' },
        { from: 'bp1:PA11', to: 'nk1:DC' }, { from: 'bp1:PA12', to: 'nk1:RST' }, { from: `bp1:${V3}`, to: 'nk1:VCC' }, { from: `bp1:${GND}`, to: 'nk1:GND' },
        { from: 'bp1:PA7', to: 'ep1:DIN' }, { from: 'bp1:PA5', to: 'ep1:CLK' }, { from: 'bp1:PA15', to: 'ep1:CS' },
        { from: 'bp1:PB3', to: 'ep1:DC' }, { from: 'bp1:PB4', to: 'ep1:RST' }, { from: `bp1:${V3}`, to: 'ep1:VCC' }, { from: `bp1:${GND}`, to: 'ep1:GND' },
        { from: 'bp1:PA0', to: 'tm1:CLK' }, { from: 'bp1:PA1', to: 'tm1:DIO' }, { from: `bp1:${V3}`, to: 'tm1:VCC' }, { from: `bp1:${GND}`, to: 'tm1:GND' },
      ],
      code: [
        '#include <SPI.h>',
        '#include <Adafruit_GFX.h>',
        '#include <Adafruit_ILI9341.h>',
        'Adafruit_ILI9341 tft(PB12,PB13,PB14);',
        'Adafruit_ILI9341 tft2(PB15,PA8,PA9);',
        'void nkcmd(uint8_t c){digitalWrite(PA11,LOW);digitalWrite(PA10,LOW);SPI.transfer(c);digitalWrite(PA10,HIGH);}',
        'void wcmd(uint8_t c){digitalWrite(PB3,LOW);digitalWrite(PA15,LOW);SPI.transfer(c);digitalWrite(PA15,HIGH);}',
        'void wdat(uint8_t d){digitalWrite(PB3,HIGH);digitalWrite(PA15,LOW);SPI.transfer(d);digitalWrite(PA15,HIGH);}',
        'void stcmd(uint8_t c){digitalWrite(PB5,LOW);digitalWrite(PB6,LOW);SPI.transfer(c);digitalWrite(PB5,HIGH);}',
        'void bb(uint8_t b){for(uint8_t i=0;i<8;i++){digitalWrite(PA0,LOW);digitalWrite(PA1,(b>>i)&1);delayMicroseconds(100);digitalWrite(PA0,HIGH);delayMicroseconds(100);}digitalWrite(PA0,LOW);pinMode(PA1,INPUT);digitalWrite(PA0,HIGH);delayMicroseconds(100);pinMode(PA1,OUTPUT);digitalWrite(PA0,LOW);}',
        'void tmstart(){digitalWrite(PA0,HIGH);digitalWrite(PA1,HIGH);delayMicroseconds(100);digitalWrite(PA1,LOW);delayMicroseconds(100);}',
        'void tmstop(){digitalWrite(PA0,LOW);digitalWrite(PA1,LOW);delayMicroseconds(100);digitalWrite(PA0,HIGH);delayMicroseconds(100);digitalWrite(PA1,HIGH);delayMicroseconds(100);}',
        'void setup(){Serial.begin(9600);Serial.println("T4_READY");SPI.begin();',
        'tft.begin();tft.fillScreen(ILI9341_RED);Serial.println("ILI_DONE");',
        'tft2.begin();tft2.fillScreen(ILI9341_GREEN);Serial.println("TOUCH_DONE");',
        'pinMode(PA10,OUTPUT);pinMode(PA11,OUTPUT);pinMode(PA12,OUTPUT);digitalWrite(PA12,LOW);delay(10);digitalWrite(PA12,HIGH);nkcmd(0x21);nkcmd(0xB8);nkcmd(0x04);nkcmd(0x14);nkcmd(0x20);nkcmd(0x0C);digitalWrite(PA11,HIGH);digitalWrite(PA10,LOW);for(int i=0;i<504;i++)SPI.transfer(0xFF);digitalWrite(PA10,HIGH);Serial.println("NK_DONE");',
        'pinMode(PA15,OUTPUT);pinMode(PB3,OUTPUT);pinMode(PB4,OUTPUT);digitalWrite(PB4,LOW);delay(10);digitalWrite(PB4,HIGH);wcmd(0x24);for(int i=0;i<64;i++)wdat(0x00);Serial.println("EP_DONE");',
        'pinMode(PB5,OUTPUT);pinMode(PB6,OUTPUT);pinMode(PB7,OUTPUT);digitalWrite(PB7,LOW);delay(10);digitalWrite(PB7,HIGH);stcmd(0x11);delay(10);',
        'digitalWrite(PB5,LOW);digitalWrite(PB6,LOW);SPI.transfer(0x2A);digitalWrite(PB6,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(19);digitalWrite(PB5,HIGH);',
        'digitalWrite(PB5,LOW);digitalWrite(PB6,LOW);SPI.transfer(0x2B);digitalWrite(PB6,HIGH);SPI.transfer(0);SPI.transfer(0);SPI.transfer(0);SPI.transfer(9);digitalWrite(PB5,HIGH);',
        'digitalWrite(PB5,LOW);digitalWrite(PB6,LOW);SPI.transfer(0x2C);digitalWrite(PB6,HIGH);for(int i=0;i<100;i++){SPI.transfer(0xF8);SPI.transfer(0x00);}digitalWrite(PB5,HIGH);stcmd(0x29);Serial.println("ST_DONE");',
        'pinMode(PA0,OUTPUT);pinMode(PA1,OUTPUT);tmstart();bb(0x40);tmstop();tmstart();bb(0xC0);bb(0x3F);bb(0x06);bb(0x5B);bb(0x4F);tmstop();tmstart();bb(0x8F);tmstop();Serial.println("TM_DONE");',
        'Serial.println("T4_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit GFX Library\nAdafruit ILI9341\nAdafruit BusIO\n',
    });
    const { verdict } = await runAndReport(page, 'T4', {
      forMs: 20000, selectTelemetry: ['tft1', 'tft2', 'st1', 'nk1', 'ep1', 'tm1'], serialNeedle: 'T4_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T4_OK');
    expect(Number(custom(telem(verdict, 'tft1')).vramFillPercentage ?? 0)).toBeGreaterThan(50);
    expect(Number(custom(telem(verdict, 'tft2')).vramFillPercentage ?? 0)).toBeGreaterThan(50);
    expect(/[^0]/.test(String(telem(verdict, 'nk1')?.details?.state?.fbStr || ''))).toBe(true);
    expect(Number(custom(telem(verdict, 'ep1')).ramPointer || 0)).toBeGreaterThanOrEqual(64);
    expect(((verdict.liveOop || {}).tm1 || {}).digits).toEqual([0x3f, 0x06, 0x5b, 0x4f]);
  });

  test('T5 LCD1602-I2C + 7segment direct + SSD1306 already T1', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'lc1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 400, y: 80 },
        { id: 'seg1', type: 'openhw-7segment', attrs: {}, x: 400, y: 200 },
      ],
      wires: [
        { from: 'bp1:PB7', to: 'lc1:SDA' }, { from: 'bp1:PB6', to: 'lc1:SCL' }, { from: `bp1:${V3}`, to: 'lc1:VCC' }, { from: `bp1:${GND}`, to: 'lc1:GND' },
        { from: 'bp1:PB12', to: 'seg1:A' }, { from: 'bp1:PB13', to: 'seg1:B' }, { from: 'bp1:PB14', to: 'seg1:C' }, { from: 'bp1:PB15', to: 'seg1:D' },
        { from: 'bp1:PA8', to: 'seg1:E' }, { from: 'bp1:PA9', to: 'seg1:F' }, { from: 'bp1:PA10', to: 'seg1:G' }, { from: `bp1:${GND}`, to: 'seg1:COM.1' },
      ],
      code: [
        '#include <Wire.h>',
        '#include <LiquidCrystal_I2C.h>',
        'LiquidCrystal_I2C lcd(0x27,16,2);',
        'void setup(){Serial.begin(9600);Serial.println("T5_READY");Wire.begin();lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("Hi1602I2C");Serial.println("LCD_OK");',
        'int pp[7]={PB12,PB13,PB14,PB15,PA8,PA9,PA10};for(int i=0;i<7;i++){pinMode(pp[i],OUTPUT);digitalWrite(pp[i],HIGH);}Serial.println("SEG_OK");Serial.println("T5_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'LiquidCrystal I2C\n',
    });
    const { verdict } = await runAndReport(page, 'T5', {
      forMs: 12000, selectTelemetry: ['lc1', 'seg1'], serialNeedle: 'T5_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(String(custom(telem(verdict, 'lc1')).textContent || '')).toContain('Hi1602I2C');
  });

  test('T6 logic gates+74xx+74HC138 truth tables', async ({ page }) => {
    const gate = (id, type, x, y) => ({ id, type, attrs: {}, x, y });
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        gate('g_and', 'logic-and-gate', 340, 40), gate('g_or', 'logic-or-gate', 340, 100),
        gate('g_nand', 'logic-nand-gate', 340, 160), gate('g_nor', 'logic-nor-gate', 340, 220),
        gate('g_xor', 'logic-xor-gate', 340, 280), gate('g_xnor', 'logic-xnor-gate', 340, 340),
        gate('g_not', 'logic-not-gate', 480, 60), gate('g_buf', 'logic-buffer-gate', 480, 120),
        gate('g_mux', 'logic-mux-2to1', 480, 180),
        gate('ic1', 'logic-ic-74xx', 620, 80), gate('hc138', 'openhw-74hc138', 620, 200),
      ],
      wires: [
        { from: 'bp1:PB12', to: 'g_and:IN1' }, { from: 'bp1:PB13', to: 'g_and:IN2' }, { from: 'g_and:OUT', to: 'bp1:PA0' },
        { from: 'bp1:PB12', to: 'g_or:IN1' }, { from: 'bp1:PB13', to: 'g_or:IN2' }, { from: 'g_or:OUT', to: 'bp1:PA1' },
        { from: 'bp1:PB12', to: 'g_nand:IN1' }, { from: 'bp1:PB13', to: 'g_nand:IN2' }, { from: 'g_nand:OUT', to: 'bp1:PA2' },
        { from: 'bp1:PB12', to: 'g_nor:IN1' }, { from: 'bp1:PB13', to: 'g_nor:IN2' }, { from: 'g_nor:OUT', to: 'bp1:PA3' },
        { from: 'bp1:PB12', to: 'g_xor:IN1' }, { from: 'bp1:PB13', to: 'g_xor:IN2' }, { from: 'g_xor:OUT', to: 'bp1:PA4' },
        { from: 'bp1:PB12', to: 'g_xnor:IN1' }, { from: 'bp1:PB13', to: 'g_xnor:IN2' }, { from: 'g_xnor:OUT', to: 'bp1:PA5' },
        { from: 'bp1:PB12', to: 'g_not:IN' }, { from: 'g_not:OUT', to: 'bp1:PA6' },
        { from: 'bp1:PB12', to: 'g_buf:IN' }, { from: 'g_buf:OUT', to: 'bp1:PA7' },
        { from: 'bp1:PB12', to: 'g_mux:D0' }, { from: 'bp1:PB13', to: 'g_mux:D1' }, { from: 'bp1:PB14', to: 'g_mux:SEL' }, { from: 'g_mux:OUT', to: 'bp1:PA15' },
        { from: 'bp1:PB12', to: 'ic1:p1' }, { from: 'bp1:PB13', to: 'ic1:p2' }, { from: 'ic1:p3', to: 'bp1:PB0' },
        { from: `bp1:${V3}`, to: 'ic1:p14' }, { from: `bp1:${GND}`, to: 'ic1:p7' },
        { from: `bp1:${V3}`, to: 'hc138:VCC' }, { from: `bp1:${GND}`, to: 'hc138:GND' },
        { from: 'bp1:PB12', to: 'hc138:A' }, { from: 'bp1:PB13', to: 'hc138:B' }, { from: 'bp1:PB14', to: 'hc138:C' },
        { from: `bp1:${V3}`, to: 'hc138:G1' }, { from: `bp1:${GND}`, to: 'hc138:G2A' }, { from: `bp1:${GND}`, to: 'hc138:G2B' },
        { from: 'hc138:Y0', to: 'bp1:PB1' }, { from: 'hc138:Y1', to: 'bp1:PB10' }, { from: 'hc138:Y2', to: 'bp1:PB11' },
      ],
      code: [
        'int ok=1;',
        '#define CHK(n, got, want) do { int _g = (got); if (_g != (want)) { Serial.print("FAIL:"); Serial.print(n); Serial.print(_g); Serial.print("!="); Serial.println(want); ok = 0; } } while (0)',
        'void setup(){Serial.begin(9600);Serial.println("T6_READY");',
        'pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PA0,INPUT);pinMode(PA1,INPUT);pinMode(PA2,INPUT);pinMode(PA3,INPUT);pinMode(PA4,INPUT);pinMode(PA5,INPUT);pinMode(PA6,INPUT);pinMode(PA7,INPUT);pinMode(PA15,INPUT);pinMode(PB0,INPUT);pinMode(PB1,INPUT);pinMode(PB10,INPUT);pinMode(PB11,INPUT);',
        'for(int a=0;a<2;a++)for(int b=0;b<2;b++){digitalWrite(PB12,a);digitalWrite(PB13,b);delay(300);',
        'CHK("AND",digitalRead(PA0),a&b);CHK("OR",digitalRead(PA1),a|b);CHK("NAND",digitalRead(PA2),!(a&b));CHK("NOR",digitalRead(PA3),!(a|b));CHK("XOR",digitalRead(PA4),a^b);CHK("XNOR",digitalRead(PA5),!(a^b));CHK("NOT",digitalRead(PA6),!a);CHK("BUF",digitalRead(PA7),a);CHK("IC7408",digitalRead(PB0),a&b);}',
        'digitalWrite(PB12,LOW);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);delay(300);CHK("MUX0",digitalRead(PA15),LOW);digitalWrite(PB14,HIGH);delay(300);CHK("MUX1",digitalRead(PA15),HIGH);',
        'digitalWrite(PB12,LOW);digitalWrite(PB13,LOW);digitalWrite(PB14,LOW);delay(300);CHK("138Y0",digitalRead(PB1),LOW);CHK("138Y1H",digitalRead(PB10),HIGH);',
        'digitalWrite(PB13,HIGH);delay(300);CHK("138Y2",digitalRead(PB11),LOW);CHK("138Y0H",digitalRead(PB1),HIGH);',
        'if(ok)Serial.println("T6_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict, compile } = await runAndReport(page, 'T6', {
      forMs: 12000, selectTelemetry: ['g_and', 'g_buf', 'hc138'], serialNeedle: 'T6_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T6_OK');
    expect(verdict.serial).not.toContain('FAIL:');
    expect(compile?.compileSource).toBe('browser');
  });

  test('T7 analog+digital sensors+F.F.s+clock', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '50' }, x: 360, y: 40 },
        { id: 'spot1', type: 'openhw-slide-potentiometer', attrs: { value: '50' }, x: 360, y: 110 },
        { id: 'mq1', type: 'openhw-mq2-gas-sensor', attrs: { gasLevel: '600' }, x: 360, y: 180 },
        { id: 'ldr1', type: 'openhw-ldr-module', attrs: {}, x: 360, y: 250 },
        { id: 'soil1', type: 'openhw-soil-moisture-sensor', attrs: {}, x: 360, y: 320 },
        { id: 'rain1', type: 'openhw-raindrop-module', attrs: {}, x: 520, y: 180 },
        { id: 'pir1', type: 'wokwi-pir-motion-sensor', attrs: {}, x: 520, y: 260 },
        { id: 'ttp1', type: 'openhw-ttp223', attrs: {}, x: 520, y: 330 },
        { id: 'irr1', type: 'openhw-ir-receiver', attrs: {}, x: 660, y: 180 },
        { id: 'clk1', type: 'logic-clock-generator', attrs: { frequency: '2', units: 'Hz' }, x: 660, y: 270 },
        { id: 'dff1', type: 'logic-d-flipflop', attrs: {}, x: 660, y: 40 },
        { id: 'dffr1', type: 'logic-d-flipflop-r', attrs: {}, x: 660, y: 100 },
        { id: 'dffdsr1', type: 'logic-d-flipflop-dsr', attrs: {}, x: 660, y: 160 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'pot1:1' }, { from: `bp1:${GND}`, to: 'pot1:2' }, { from: 'pot1:SIG', to: 'bp1:PA0' },
        { from: `bp1:${V3}`, to: 'spot1:VCC' }, { from: `bp1:${GND}`, to: 'spot1:GND' }, { from: 'spot1:SIG', to: 'bp1:PA1' },
        { from: `bp1:${V3}`, to: 'mq1:VCC' }, { from: `bp1:${GND}`, to: 'mq1:GND' }, { from: 'mq1:AO', to: 'bp1:PA2' },
        { from: `bp1:${V3}`, to: 'ldr1:VCC' }, { from: `bp1:${GND}`, to: 'ldr1:GND' }, { from: 'ldr1:AO', to: 'bp1:PA3' },
        { from: `bp1:${V3}`, to: 'soil1:VCC' }, { from: `bp1:${GND}`, to: 'soil1:GND' }, { from: 'soil1:SIG', to: 'bp1:PA4' },
        { from: `bp1:${V3}`, to: 'rain1:VCC' }, { from: `bp1:${GND}`, to: 'rain1:GND' }, { from: 'rain1:AO', to: 'bp1:PA5' },
        { from: 'bp1:PA6', to: 'pir1:OUT' }, { from: `bp1:${V3}`, to: 'pir1:VCC' }, { from: `bp1:${GND}`, to: 'pir1:GND' },
        { from: `bp1:${V3}`, to: 'ttp1:VCC' }, { from: `bp1:${GND}`, to: 'ttp1:GND' }, { from: 'ttp1:OUT', to: 'bp1:PA7' },
        { from: `bp1:${V3}`, to: 'irr1:VCC' }, { from: `bp1:${GND}`, to: 'irr1:GND' }, { from: 'irr1:OUT', to: 'bp1:PB0' },
        { from: 'clk1:OUT', to: 'bp1:PB1' },
        { from: 'bp1:PB10', to: 'dff1:D' }, { from: 'bp1:PB11', to: 'dff1:CLK' }, { from: 'dff1:Q', to: 'bp1:PB12' }, { from: 'dff1:Qbar', to: 'bp1:PB13' },
        { from: 'bp1:PB10', to: 'dffr1:D' }, { from: 'bp1:PB11', to: 'dffr1:CLK' }, { from: 'bp1:PB14', to: 'dffr1:R' }, { from: 'dffr1:Q', to: 'bp1:PB15' },
        { from: 'bp1:PB10', to: 'dffdsr1:D' }, { from: 'bp1:PB11', to: 'dffdsr1:CLK' }, { from: 'bp1:PA8', to: 'dffdsr1:S' }, { from: 'bp1:PA9', to: 'dffdsr1:R' }, { from: 'dffdsr1:Q', to: 'bp1:PA10' },
      ],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("T7_READY");analogReadResolution(10);pinMode(PA6,INPUT);pinMode(PA7,INPUT);pinMode(PB0,INPUT);pinMode(PB1,INPUT);delay(800);',
        'Serial.print("POT:");Serial.println(analogRead(PA0));',
        'Serial.print("SPOT:");Serial.println(analogRead(PA1));',
        'Serial.print("MQ2:");Serial.println(analogRead(PA2));',
        'Serial.print("LDR:");Serial.println(analogRead(PA3));',
        'Serial.print("SOIL:");Serial.println(analogRead(PA4));',
        'Serial.print("RAIN:");Serial.println(analogRead(PA5));',
        'Serial.print("PIR:");Serial.println(digitalRead(PA6));',
        'Serial.print("TTP:");Serial.println(digitalRead(PA7));',
        'Serial.print("IRRX:");Serial.println(digitalRead(PB0));',
        'pinMode(PB10,OUTPUT);pinMode(PB11,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PA9,OUTPUT);pinMode(PA8,OUTPUT);pinMode(PB12,INPUT);pinMode(PB13,INPUT);pinMode(PB15,INPUT);pinMode(PA10,INPUT);',
        'digitalWrite(PB10,HIGH);digitalWrite(PB11,LOW);digitalWrite(PB14,LOW);digitalWrite(PA9,LOW);digitalWrite(PA8,LOW);delay(80);digitalWrite(PB11,HIGH);delay(80);digitalWrite(PB11,LOW);delay(80);Serial.print("DFF_Q:");Serial.print(digitalRead(PB12));Serial.print(" QB:");Serial.println(digitalRead(PB13));',
        'digitalWrite(PB14,HIGH);delay(80);Serial.print("DFFR_RST_Q:");Serial.println(digitalRead(PB15));digitalWrite(PB14,LOW);digitalWrite(PB11,HIGH);delay(80);digitalWrite(PB11,LOW);delay(80);Serial.print("DFFR_Q:");Serial.println(digitalRead(PB15));',
        'digitalWrite(PA9,LOW);digitalWrite(PA8,HIGH);delay(80);Serial.print("DSR_SET_Q:");Serial.println(digitalRead(PA10));digitalWrite(PA8,LOW);digitalWrite(PA9,HIGH);delay(80);Serial.print("DSR_RST_Q:");Serial.println(digitalRead(PA10));digitalWrite(PA9,LOW);',
        'int hi=0,lo=0;unsigned long t0=millis();while(millis()-t0<7000){int v=digitalRead(PB1);if(v)hi=1;else lo=1;delay(20);}',
        'Serial.print("CLK_HI:");Serial.print(hi);Serial.print(" LO:");Serial.println(lo);',
        'if(hi&&lo)Serial.println("CLK_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T7', {
      forMs: 12000,
      selectTelemetry: ['pot1', 'spot1', 'mq1', 'ldr1', 'soil1', 'rain1', 'pir1', 'ttp1', 'irr1', 'clk1'],
      serialNeedle: 'T7_READY', telemetryMode: 'detail',
      events: [
        { compId: 'ttp1', afterMs: 4500, event: { type: 'touch' } },
        { compId: 'irr1', afterMs: 4500, event: { type: 'ir-send', button: 'POWER' } },
      ],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(num(s, 'POT:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'POT:(\\d+)')).toBeLessThan(620);
    expect(num(s, 'SPOT:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'SPOT:(\\d+)')).toBeLessThan(620);
    for (const k of ['LDR', 'SOIL', 'RAIN']) {
      const v = num(s, `${k}:(\\d+)`);
      expect(v, k).toBeGreaterThanOrEqual(0); expect(v, k).toBeLessThanOrEqual(1023);
    }
    expect(s).toContain('CLK_OK');
    expect(s).toContain('DFF_Q:1 QB:0');
    expect(s).toContain('DFFR_Q:1');
    expect(s).toContain('DSR_SET_Q:1');
    expect(s).toContain('DSR_RST_Q:0');
    // MQ2 AO scaling: correct value at 3.3V rail is ~600 (gasLevel/1023*VCC).
    // Model currently falls back to 5.0V (see isolated MQ2 cell) -> ~862.
    expect(num(s, 'MQ2:(\\d+)')).toBeGreaterThan(550); expect(num(s, 'MQ2:(\\d+)')).toBeLessThan(650);
  });

  test('T8 analog-2: joystick+battery+photoresistor+NTCx2+HX711x2', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'joy1', type: 'openhw-analog-joystick', attrs: {}, x: 360, y: 40 },
        { id: 'bt1', type: 'openhw-battery', attrs: {}, x: 360, y: 120 },
        { id: 'ph1', type: 'openhw-photoresistor', attrs: {}, x: 360, y: 190 },
        { id: 'ntc1', type: 'openhw-ntc-thermistor', attrs: {}, x: 360, y: 260 },
        { id: 'ntct1', type: 'openhw-ntc-temperature-sensor', attrs: {}, x: 520, y: 120 },
        { id: 'hx1', type: 'openhw-hx711_5', attrs: { load: '2.5' }, x: 520, y: 280 },
        { id: 'hx2', type: 'openhw-hx711_50', attrs: { load: '2.5' }, x: 660, y: 280 },
      ],
      wires: [
        { from: `bp1:${V3}`, to: 'joy1:VCC' }, { from: `bp1:${GND}`, to: 'joy1:GND' }, { from: 'joy1:VERT', to: 'bp1:PA0' }, { from: 'joy1:HORZ', to: 'bp1:PA1' }, { from: 'joy1:SEL', to: 'bp1:PB12' },
        { from: 'bt1:VCC', to: 'bp1:PA2' }, { from: 'bt1:GND', to: `bp1:${GND}` },
        { from: `bp1:${V3}`, to: 'ph1:p1' }, { from: 'ph1:p2', to: 'bp1:PA3' },
        { from: `bp1:${V3}`, to: 'ntc1:VCC' }, { from: `bp1:${GND}`, to: 'ntc1:GND' }, { from: 'ntc1:A0', to: 'bp1:PA4' },
        { from: `bp1:${V3}`, to: 'ntct1:VCC' }, { from: `bp1:${GND}`, to: 'ntct1:GND' }, { from: 'ntct1:OUT', to: 'bp1:PA5' },
        { from: `bp1:${V3}`, to: 'hx1:VCC' }, { from: `bp1:${GND}`, to: 'hx1:GND' }, { from: 'hx1:DT', to: 'bp1:PB0' }, { from: 'hx1:SCK', to: 'bp1:PB1' },
        { from: `bp1:${V3}`, to: 'hx2:VCC' }, { from: `bp1:${GND}`, to: 'hx2:GND' }, { from: 'hx2:DT', to: 'bp1:PB10' }, { from: 'hx2:SCK', to: 'bp1:PB11' },
      ],
      code: [
        'long rdHX(int dt,int sck){unsigned long t0=millis();while(digitalRead(dt)==HIGH){if(millis()-t0>3000)return -1;}long v=0;for(int i=0;i<24;i++){digitalWrite(sck,HIGH);delayMicroseconds(5);v=(v<<1)|digitalRead(dt);digitalWrite(sck,LOW);delayMicroseconds(5);}digitalWrite(sck,HIGH);delayMicroseconds(5);digitalWrite(sck,LOW);return v;}',
        'void setup(){Serial.begin(9600);Serial.println("T8_READY");analogReadResolution(10);pinMode(PB12,INPUT);pinMode(PB1,OUTPUT);pinMode(PB11,OUTPUT);delay(600);',
        'Serial.print("JOYV:");Serial.println(analogRead(PA0));',
        'Serial.print("JOYH:");Serial.println(analogRead(PA1));',
        'Serial.print("BATT:");Serial.println(analogRead(PA2));',
        'Serial.print("PHOTO:");Serial.println(analogRead(PA3));',
        'Serial.print("NTC:");Serial.println(analogRead(PA4));',
        'Serial.print("NTCT:");Serial.println(analogRead(PA5));',
        'Serial.print("HX1:");Serial.println(rdHX(PB0,PB1));',
        'Serial.print("HX2:");Serial.println(rdHX(PB10,PB11));}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T8', {
      forMs: 14000, selectTelemetry: ['joy1', 'bt1', 'ph1', 'ntc1', 'ntct1', 'hx1', 'hx2'], serialNeedle: 'T8_READY', telemetryMode: 'detail',
      events: [{ compId: 'joy1', afterMs: 4000, event: { type: 'move', x: 0.85, y: 0.15 } }],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(num(s, 'JOYV:(\\d+)')).toBeGreaterThan(400); expect(num(s, 'JOYV:(\\d+)')).toBeLessThan(620);
    // battery ~3.7V into 3.3V ADC saturates on F1 (expected, logged)
    expect(num(s, 'BATT:(\\d+)')).toBeGreaterThan(800);
    expect(num(s, 'PHOTO:(\\d+)')).toBeGreaterThanOrEqual(0);
    expect(num(s, 'NTC:(\\d+)')).toBeGreaterThan(0); expect(num(s, 'NTC:(\\d+)')).toBeLessThan(1024);
  });

  test('T9 motors-1: servo+stepper+biaxial+A4988+ULN2003+L293D+DCmotor', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'sv1', type: 'openhw-servo', attrs: {}, x: 400, y: 40 },
        { id: 'stp1', type: 'openhw-stepper-motor', attrs: {}, x: 400, y: 120 },
        { id: 'bst1', type: 'openhw-biaxial-stepper', attrs: {}, x: 400, y: 200 },
        { id: 'a49', type: 'openhw-a4988', attrs: {}, x: 560, y: 80 },
        { id: 'uln1', type: 'openhw-uln2003', attrs: {}, x: 560, y: 180 },
        { id: 'l29', type: 'openhw-l293d', attrs: {}, x: 560, y: 260 },
        { id: 'mot1', type: 'openhw-motor', attrs: {}, x: 700, y: 180 },
      ],
      wires: [
        { from: 'bp1:PA0', to: 'sv1:PWM' }, { from: `bp1:${V3}`, to: 'sv1:V+' }, { from: `bp1:${GND}`, to: 'sv1:GND' },
        { from: 'bp1:PB12', to: 'stp1:A-' }, { from: 'bp1:PB13', to: 'stp1:A+' }, { from: 'bp1:PB14', to: 'stp1:B+' }, { from: 'bp1:PB15', to: 'stp1:B-' },
        { from: 'bp1:PA8', to: 'bst1:A1-' }, { from: 'bp1:PA9', to: 'bst1:A1+' }, { from: 'bp1:PA10', to: 'bst1:B1+' }, { from: 'bp1:PA11', to: 'bst1:B1-' },
        { from: 'bp1:PA15', to: 'bst1:A2-' }, { from: 'bp1:PB0', to: 'bst1:A2+' }, { from: 'bp1:PB1', to: 'bst1:B2+' }, { from: 'bp1:PC13', to: 'bst1:B2-' },
        { from: `bp1:${GND}`, to: 'a49:ENABLE' }, { from: `bp1:${GND}`, to: 'a49:MS1' }, { from: `bp1:${GND}`, to: 'a49:MS2' }, { from: `bp1:${GND}`, to: 'a49:MS3' },
        { from: `bp1:${V3}`, to: 'a49:RESET' }, { from: `bp1:${V3}`, to: 'a49:SLEEP' }, { from: `bp1:${V3}`, to: 'a49:VMOT' }, { from: `bp1:${GND}`, to: 'a49:GND_MOT' },
        { from: `bp1:${V3}`, to: 'a49:VDD' }, { from: `bp1:${GND}`, to: 'a49:GND_LOGIC' },
        { from: 'bp1:PA3', to: 'uln1:IN1' }, { from: 'bp1:PA4', to: 'uln1:IN2' }, { from: 'bp1:PA5', to: 'uln1:IN3' }, { from: 'bp1:PA6', to: 'uln1:IN4' },
        { from: `bp1:${V3}`, to: 'uln1:VCC' }, { from: `bp1:${V3}`, to: 'uln1:COM' }, { from: `bp1:${GND}`, to: 'uln1:GND' },
        { from: `bp1:${V3}`, to: 'l29:VCC1' }, { from: `bp1:${V3}`, to: 'l29:VCC2' }, { from: `bp1:${GND}`, to: 'l29:GND1' }, { from: `bp1:${GND}`, to: 'l29:GND2' },
        { from: `bp1:${GND}`, to: 'l29:GND3' }, { from: `bp1:${GND}`, to: 'l29:GND4' },
        { from: 'bp1:PA2', to: 'l29:EN1,2' }, { from: 'bp1:PB12', to: 'l29:IN1' }, { from: `bp1:${GND}`, to: 'l29:IN2' },
        { from: 'l29:OUT1', to: 'bp1:PA7' },
        { from: `bp1:${V3}`, to: 'l29:EN3,4' }, { from: `bp1:${GND}`, to: 'l29:IN3' }, { from: `bp1:${GND}`, to: 'l29:IN4' },
        { from: 'mot1:1', to: 'bp1:PB12' }, { from: 'mot1:2', to: `bp1:${GND}` },
        { from: 'bp1:PB12', to: 'a49:STEP' }, { from: 'bp1:PB13', to: 'a49:DIR' },
      ],
      code: [
        '#include <Servo.h>',
        'Servo s;',
        'void setup(){Serial.begin(9600);Serial.println("T9_READY");',
        's.attach(PA0);s.write(90);delay(300);s.detach();Serial.println("SERVO_DONE");',
        'pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PA8,OUTPUT);pinMode(PA9,OUTPUT);pinMode(PA10,OUTPUT);pinMode(PA11,OUTPUT);pinMode(PA15,OUTPUT);pinMode(PB0,OUTPUT);pinMode(PB1,OUTPUT);pinMode(PC13,OUTPUT);',
        'byte seq1[4]={0x06,0x05,0x09,0x0A};',
        'for(int i=0;i<8;i++){byte v=seq1[i%4];digitalWrite(PB12,v&1);digitalWrite(PB13,(v>>1)&1);digitalWrite(PB14,(v>>2)&1);digitalWrite(PB15,(v>>3)&1);delay(30);}',
        'Serial.println("STP_DONE");',
        'for(int i=0;i<8;i++){byte v=seq1[i%4];int p1[4]={PA8,PA9,PA10,PA11};int p2[4]={PA15,PB0,PB1,PC13};for(int j=0;j<4;j++){digitalWrite(p1[j],(v>>j)&1);digitalWrite(p2[j],(v>>j)&1);}delay(30);}',
        'Serial.println("BST_DONE");',
        'for(int i=0;i<20;i++){digitalWrite(PB12,HIGH);delayMicroseconds(800);digitalWrite(PB12,LOW);delayMicroseconds(800);}',
        'Serial.println("A49_DONE");',
        'pinMode(PA3,OUTPUT);pinMode(PA4,OUTPUT);pinMode(PA5,OUTPUT);pinMode(PA6,OUTPUT);',
        'byte useq[8]={0x01,0x03,0x02,0x06,0x04,0x0C,0x08,0x09};',
        'for(int i=0;i<8;i++){byte v=useq[i];digitalWrite(PA3,v&1);digitalWrite(PA4,(v>>1)&1);digitalWrite(PA5,(v>>2)&1);digitalWrite(PA6,(v>>3)&1);delay(40);}',
        'Serial.println("ULN_DONE");',
        'pinMode(PA2,OUTPUT);digitalWrite(PA2,HIGH);digitalWrite(PB12,HIGH);pinMode(PA7,INPUT);analogReadResolution(10);delay(100);Serial.print("L293_OUT1:");Serial.println(analogRead(PA7));',
        'Serial.println("T9_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Servo\n',
    });
    const { verdict, compile } = await runAndReport(page, 'T9', {
      forMs: 16000, selectTelemetry: ['sv1', 'stp1', 'bst1', 'a49', 'uln1', 'l29', 'mot1'], serialNeedle: 'T9_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T9_OK');
    expect(compile?.compileSource).toBe('browser');
  });

  test('T10 drivers-2: L298N+TB6612+PCA9685+PCA9865+KS2E relay', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'md1', type: 'openhw-motor-driver', attrs: {}, x: 360, y: 40 },
        { id: 'tb1', type: 'openhw-tb6612fng', attrs: {}, x: 360, y: 140 },
        { id: 'pca1', type: 'openhw-pca9685', attrs: {}, x: 360, y: 240 },
        { id: 'pca2', type: 'openhw-pca9865', attrs: { i2cAddress: '0x41' }, x: 520, y: 240 },
        { id: 'ks1', type: 'openhw-ks2e-m-dc5', attrs: {}, x: 520, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'md1:ENA' }, { from: 'bp1:PB13', to: 'md1:IN1' }, { from: 'bp1:PB14', to: 'md1:IN2' },
        { from: 'bp1:PB15', to: 'md1:IN3' }, { from: 'bp1:PA8', to: 'md1:IN4' }, { from: 'bp1:PA9', to: 'md1:ENB' },
        { from: 'bp1:5V', to: 'md1:12V' }, { from: `bp1:${GND}`, to: 'md1:GND' }, { from: `bp1:${V3}`, to: 'md1:5V' },
        { from: 'md1:OUT1', to: 'bp1:PA0' },
        { from: `bp1:${V3}`, to: 'tb1:VM' }, { from: `bp1:${V3}`, to: 'tb1:VCC' }, { from: `bp1:${GND}`, to: 'tb1:GND' },
        { from: 'bp1:PB10', to: 'tb1:STBY' }, { from: 'bp1:PB11', to: 'tb1:PWMA' }, { from: 'bp1:PA10', to: 'tb1:AIN1' },
        { from: `bp1:${GND}`, to: 'tb1:AIN2' }, { from: 'bp1:PB11', to: 'tb1:PWMB' }, { from: 'bp1:PA10', to: 'tb1:BIN1' }, { from: `bp1:${GND}`, to: 'tb1:BIN2' },
        { from: 'tb1:AO1', to: 'bp1:PA1' }, { from: 'tb1:AO2', to: 'bp1:PA2' },
        { from: `bp1:${V3}`, to: 'pca1:VCC' }, { from: `bp1:${GND}`, to: 'pca1:GND' }, { from: 'bp1:PB7', to: 'pca1:SDA' }, { from: 'bp1:PB6', to: 'pca1:SCL' },
        { from: `bp1:${V3}`, to: 'pca2:VCC' }, { from: `bp1:${GND}`, to: 'pca2:GND' }, { from: 'bp1:PB7', to: 'pca2:SDA' }, { from: 'bp1:PB6', to: 'pca2:SCL' }, { from: `bp1:${GND}`, to: 'pca2:OE' },
        { from: 'bp1:PB8', to: 'ks1:COIL1' }, { from: `bp1:${GND}`, to: 'ks1:COIL2' },
        { from: `bp1:${GND}`, to: 'ks1:P1' }, { from: 'ks1:NO1', to: 'bp1:PA3' }, { from: 'ks1:NC1', to: 'bp1:PA4' },
      ],
      code: [
        '#include <Wire.h>',
        'void setup(){Serial.begin(9600);Serial.println("T10_READY");analogReadResolution(10);Wire.begin();',
        'pinMode(PB12,OUTPUT);pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PA8,OUTPUT);pinMode(PA9,OUTPUT);pinMode(PB10,OUTPUT);pinMode(PB11,OUTPUT);pinMode(PA10,OUTPUT);pinMode(PB8,OUTPUT);',
        'analogWrite(PB12,200);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);analogWrite(PA9,200);digitalWrite(PB15,HIGH);digitalWrite(PA8,LOW);delay(150);pinMode(PA0,INPUT);Serial.print("MD_OUT1:");Serial.println(analogRead(PA0));Serial.println("MD_DONE");',
        'digitalWrite(PB10,HIGH);analogWrite(PB11,153);digitalWrite(PA10,HIGH);delay(150);pinMode(PA1,INPUT);pinMode(PA2,INPUT);Serial.print("TB_AO1:");Serial.println(analogRead(PA1));Serial.print("TB_AO2:");Serial.println(analogRead(PA2));Serial.println("TB_DONE");',
        'Wire.beginTransmission(0x40);byte e1=Wire.endTransmission();Serial.print("PCA9685_ACK:");Serial.println(e1==0);',
        'Wire.beginTransmission(0x40);Wire.write(0x06);Wire.write(0x00);Wire.write(0x00);Wire.write(0x00);Wire.write(0x80);Wire.endTransmission();',
        'Wire.beginTransmission(0x41);byte e1b=Wire.endTransmission();Serial.print("PCA9865_ACK:");Serial.println(e1b==0);Serial.println("PCA_DONE");',
        'digitalWrite(PB8,HIGH);delay(200);pinMode(PA3,INPUT);pinMode(PA4,INPUT);Serial.print("KS_NO1:");Serial.println(digitalRead(PA3));Serial.print("KS_NC1:");Serial.println(digitalRead(PA4));Serial.println("KS_DONE");',
        'Serial.println("T10_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T10', {
      forMs: 14000, selectTelemetry: ['md1', 'tb1', 'pca1', 'pca2', 'ks1'], serialNeedle: 'T10_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T10_OK');
    expect(verdict.serial).toContain('KS_NO1:0');
  });

  test('T11 inputs interact: buttons+switch+rotary+keypad+joystick-press', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 360, y: 40 },
        { id: 'btn2', type: 'openhw-pushbutton-6mm', attrs: {}, x: 360, y: 120 },
        { id: 'sw1', type: 'openhw-slide-switch', attrs: {}, x: 360, y: 200 },
        { id: 'rot1', type: 'openhw-rotary-encoder', attrs: {}, x: 520, y: 60 },
        { id: 'kp1', type: 'openhw-membrane-keypad', attrs: {}, x: 520, y: 180 },
        { id: 'joy1', type: 'openhw-analog-joystick', attrs: {}, x: 680, y: 120 },
        { id: 'rpu1', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 300 },
        { id: 'rpu2', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 380 },
        { id: 'rp1', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 460 },
        { id: 'rp2', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 540 },
        { id: 'rp3', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 620 },
        { id: 'rp4', type: 'openhw-resistor', attrs: { value: '10000' }, x: 300, y: 700 },
      ],
      wires: [
        { from: 'bp1:PA8', to: 'btn1:1l' }, { from: `bp1:${GND}`, to: 'btn1:2l' },
        { from: `bp1:${V3}`, to: 'rpu1:p1' }, { from: 'rpu1:p2', to: 'btn1:1l' },
        { from: 'bp1:PA9', to: 'btn2:1A' }, { from: `bp1:${GND}`, to: 'btn2:2A' },
        { from: `bp1:${V3}`, to: 'rpu2:p1' }, { from: 'rpu2:p2', to: 'btn2:1A' },
        { from: 'bp1:PA10', to: 'sw1:1' }, { from: `bp1:${GND}`, to: 'sw1:2' }, { from: 'bp1:PA2', to: 'sw1:3' },
        { from: 'bp1:PA11', to: 'rot1:CLK' }, { from: 'bp1:PA12', to: 'rot1:DT' }, { from: 'bp1:PA15', to: 'rot1:SW' },
        { from: `bp1:${V3}`, to: 'rot1:VCC' }, { from: `bp1:${GND}`, to: 'rot1:GND' },
        { from: 'bp1:PA3', to: 'kp1:R1' }, { from: 'bp1:PA4', to: 'kp1:R2' }, { from: 'bp1:PA5', to: 'kp1:R3' }, { from: 'bp1:PA6', to: 'kp1:R4' },
        { from: 'bp1:PB0', to: 'kp1:C1' }, { from: 'bp1:PB1', to: 'kp1:C2' }, { from: 'bp1:PB10', to: 'kp1:C3' }, { from: 'bp1:PB11', to: 'kp1:C4' },
        { from: `bp1:${V3}`, to: 'rp1:p1' }, { from: 'rp1:p2', to: 'kp1:C1' },
        { from: `bp1:${V3}`, to: 'rp2:p1' }, { from: 'rp2:p2', to: 'kp1:C2' },
        { from: `bp1:${V3}`, to: 'rp3:p1' }, { from: 'rp3:p2', to: 'kp1:C3' },
        { from: `bp1:${V3}`, to: 'rp4:p1' }, { from: 'rp4:p2', to: 'kp1:C4' },
        { from: `bp1:${V3}`, to: 'joy1:VCC' }, { from: `bp1:${GND}`, to: 'joy1:GND' }, { from: 'joy1:VERT', to: 'bp1:PA0' }, { from: 'joy1:HORZ', to: 'bp1:PA1' }, { from: 'joy1:SEL', to: 'bp1:PB12' },
      ],
      code: [
        'int rows[4]={PA3,PA4,PA5,PA6};int cols[4]={PB0,PB1,PB10,PB11};',
        'void setup(){Serial.begin(9600);Serial.println("T11_READY");analogReadResolution(10);',
        'pinMode(PA8,INPUT);pinMode(PA9,INPUT);pinMode(PA10,INPUT);pinMode(PA2,INPUT);pinMode(PA15,INPUT);pinMode(PB12,INPUT);',
        'for(int i=0;i<4;i++){pinMode(rows[i],OUTPUT);digitalWrite(rows[i],HIGH);pinMode(cols[i],INPUT);}',
        'Serial.print("BTN1:");Serial.println(digitalRead(PA8));Serial.print("BTN2:");Serial.println(digitalRead(PA9));',
        'Serial.print("SW_1_3:");Serial.print(digitalRead(PA10));Serial.print(digitalRead(PA2));Serial.println();',
        'Serial.print("JOYSEL:");Serial.println(digitalRead(PB12));Serial.print("JOYV:");Serial.println(analogRead(PA0));}',
        'void loop(){',
        'int b1=digitalRead(PA8);static int l1=1;if(b1!=l1){Serial.print("BTN1_EV:");Serial.println(b1);l1=b1;}',
        'int b2=digitalRead(PA9);static int l2=1;if(b2!=l2){Serial.print("BTN2_EV:");Serial.println(b2);l2=b2;}',
        'int sw=digitalRead(PA15);static int lsw=1;if(sw!=lsw){Serial.print("ROTSW_EV:");Serial.println(sw);lsw=sw;}',
        'int js=digitalRead(PB12);static int ljs=1;if(js!=ljs){Serial.print("JOYSEL_EV:");Serial.println(js);ljs=js;}',
        'for(int r=0;r<4;r++){digitalWrite(rows[r],LOW);delay(3);for(int c=0;c<4;c++){if(digitalRead(cols[c])==LOW){Serial.print("KEY:");Serial.print(r);Serial.println(c);delay(300);}}digitalWrite(rows[r],HIGH);}',
        'delay(120);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T11', {
      forMs: 18000, selectTelemetry: ['btn1', 'btn2', 'sw1', 'rot1', 'kp1', 'joy1'], serialNeedle: 'T11_READY', telemetryMode: 'detail',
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
    expect(s).toContain('BTN1_EV:0');
    expect(s).toContain('KEY:11');
  });

  test('T12 audio+ir: buzzer+speaker+I2S bitbang+IRremote', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 80 },
        { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 360, y: 40 },
        { id: 'spk1', type: 'openhw-5w-speaker', attrs: {}, x: 360, y: 120 },
        { id: 'max1', type: 'openhw-max98357', attrs: {}, x: 360, y: 200 },
        { id: 'pcm1', type: 'openhw-pcm5102', attrs: {}, x: 520, y: 200 },
        { id: 'mic1', type: 'openhw-inmp441', attrs: { micMode: 'real' }, x: 520, y: 60 },
        { id: 'sph1', type: 'openhw-sph0645', attrs: { micMode: 'real' }, x: 520, y: 120 },
        { id: 'irm1', type: 'openhw-ir-remote', attrs: {}, x: 680, y: 120 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'bz1:SIG' }, { from: `bp1:${GND}`, to: 'bz1:GND' },
        { from: 'bp1:PB13', to: 'spk1:IN+' }, { from: `bp1:${GND}`, to: 'spk1:IN-' },
        { from: 'bp1:PB14', to: 'max1:BCLK' }, { from: 'bp1:PB15', to: 'max1:LRC' }, { from: 'bp1:PA8', to: 'max1:DIN' },
        { from: `bp1:${V3}`, to: 'max1:VIN' }, { from: `bp1:${GND}`, to: 'max1:GND' }, { from: 'max1:OUT+', to: 'bp1:PA0' },
        { from: 'bp1:PB14', to: 'pcm1:BCK' }, { from: 'bp1:PB15', to: 'pcm1:LCK' }, { from: 'bp1:PA8', to: 'pcm1:DIN' },
        { from: `bp1:${V3}`, to: 'pcm1:VCC' }, { from: `bp1:${GND}`, to: 'pcm1:GND' }, { from: 'pcm1:OUTL', to: 'bp1:PA1' },
        { from: `bp1:${V3}`, to: 'mic1:VDD' }, { from: `bp1:${GND}`, to: 'mic1:GND' }, { from: 'bp1:PA9', to: 'mic1:WS' }, { from: 'bp1:PA10', to: 'mic1:SCK' },
        { from: `bp1:${V3}`, to: 'sph1:3V' }, { from: `bp1:${GND}`, to: 'sph1:GND' }, { from: 'bp1:PA9', to: 'sph1:LRCL' }, { from: 'bp1:PA10', to: 'sph1:BCLK' },
      ],
      code: [
        'void frame(uint16_t s){digitalWrite(PB15,LOW);for(int i=15;i>=0;i--){digitalWrite(PA8,(s>>i)&1);delayMicroseconds(200);digitalWrite(PB14,HIGH);delayMicroseconds(200);digitalWrite(PB14,LOW);}digitalWrite(PB15,HIGH);delayMicroseconds(200);}',
        'void setup(){Serial.begin(9600);Serial.println("T12_READY");analogReadResolution(10);pinMode(PB13,OUTPUT);pinMode(PB12,OUTPUT);pinMode(PB14,OUTPUT);pinMode(PB15,OUTPUT);pinMode(PA8,OUTPUT);pinMode(PA9,OUTPUT);pinMode(PA10,OUTPUT);',
        'tone(PB12,440);tone(PB13,880);',
        'frame(0x8000);delay(200);Serial.print("MAXLO:");Serial.println(analogRead(PA0));',
        'frame(0x7FFF);delay(200);Serial.print("MAXHI:");Serial.println(analogRead(PA0));',
        'frame(0x8000);delay(200);Serial.print("PCMLO:");Serial.println(analogRead(PA1));',
        'frame(0x7FFF);delay(200);Serial.print(" PCMHI:");Serial.println(analogRead(PA1));',
        'Serial.println("T12_OK");}',
        'void loop(){for(int i=0;i<300;i++){digitalWrite(PA9,HIGH);delayMicroseconds(200);digitalWrite(PA9,LOW);delayMicroseconds(200);digitalWrite(PA10,HIGH);delayMicroseconds(50);digitalWrite(PA10,LOW);delayMicroseconds(50);}Serial.println("I2S_TICK");delay(600);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T12', {
      forMs: 20000, selectTelemetry: ['bz1', 'spk1', 'max1', 'pcm1', 'mic1', 'sph1', 'irm1'], serialNeedle: 'T12_READY', telemetryMode: 'detail',
      events: [{ compId: 'irm1', afterMs: 6000, event: { type: 'button_press', button: 'Power' } }],
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(num(s, 'MAXLO:(\\d+)')).toBeLessThan(50);
    expect(num(s, 'MAXHI:(\\d+)')).toBeGreaterThan(600);
    expect(num(s, 'PCMLO:(\\d+)')).toBeLessThan(50);
    expect(num(s, ' PCMHI:(\\d+)')).toBeGreaterThan(600);
  });

  test('T13 sensors lib+passive: DHT22+DS18B20+HCSR04+LEDchain+NPN+PSU+breadboard/shield/analyzer/monitor', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 60 },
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
        { from: 'bp1:PB0', to: 'dht1:DATA' }, { from: `bp1:${V3}`, to: 'dht1:VCC' }, { from: `bp1:${GND}`, to: 'dht1:GND' },
        { from: 'bp1:PA1', to: 'ds1:DQ' }, { from: `bp1:${V3}`, to: 'ds1:VCC' }, { from: `bp1:${GND}`, to: 'ds1:GND' },
        { from: 'bp1:PA2', to: 'sr1:TRIG' }, { from: 'bp1:PA3', to: 'sr1:ECHO' }, { from: `bp1:${V3}`, to: 'sr1:VCC' }, { from: `bp1:${GND}`, to: 'sr1:GND' },
        { from: 'bp1:PA4', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'd1:A' }, { from: 'd1:C', to: `bp1:${GND}` },
        { from: 'bp1:PA5', to: 'rb1:p1' }, { from: 'rb1:p2', to: 'npn1:B' }, { from: `bp1:${V3}`, to: 'npn1:C' },
        { from: 'npn1:E', to: 'r3:p1' }, { from: 'r3:p2', to: 'led2:A' }, { from: 'led2:K', to: `bp1:${GND}` },
        { from: 'psu1:GND', to: `bp1:${GND}` }, { from: 'psu1:5V', to: 'r2:p1' }, { from: 'r2:p2', to: 'bp1:PA6' },
        { from: 'bp1:PA7', to: 'bb1:1a' }, { from: 'bb1:1e', to: 'r4:p1' }, { from: 'r4:p2', to: 'led3:A' }, { from: 'led3:K', to: `bp1:${GND}` },
        { from: 'bp1:PA8', to: 'sh1:D2_IN' }, { from: 'sh1:S_2', to: 'r5:p1' }, { from: 'r5:p2', to: 'led4:A' }, { from: 'led4:K', to: `bp1:${GND}` },
        { from: `bp1:${V3}`, to: 'sh1:5V_IN' }, { from: `bp1:${GND}`, to: 'sh1:GND1_IN' },
        { from: 'bp1:PA7', to: 'la1:D0' }, { from: 'bp1:PA8', to: 'la1:D1' }, { from: `bp1:${GND}`, to: 'la1:GND' },
        { from: `bp1:${V3}`, to: 'mon1:VCC' }, { from: `bp1:${GND}`, to: 'mon1:GND' },
      ],
      code: [
        '#include <DHT.h>',
        '#include <OneWire.h>',
        '#include <DallasTemperature.h>',
        'DHT dht(PB0,DHT22);',
        'OneWire ow(PA1);DallasTemperature sensors(&ow);',
        'void setup(){Serial.begin(9600);Serial.println("T13_READY");analogReadResolution(10);',
        'dht.begin();sensors.begin();',
        'pinMode(PA2,OUTPUT);pinMode(PA3,INPUT);pinMode(PA4,OUTPUT);pinMode(PA5,OUTPUT);pinMode(PA7,OUTPUT);pinMode(PA8,OUTPUT);',
        'digitalWrite(PA4,HIGH);digitalWrite(PA5,HIGH);digitalWrite(PA7,HIGH);digitalWrite(PA8,HIGH);',
        'digitalWrite(PA2,LOW);delayMicroseconds(2);digitalWrite(PA2,HIGH);delayMicroseconds(10);digitalWrite(PA2,LOW);unsigned long e=pulseIn(PA3,HIGH);Serial.print("ECHO_US:");Serial.println(e);',
        'delay(2500);Serial.print("DHT_T:");Serial.println(dht.readTemperature());Serial.print("DHT_H:");Serial.println(dht.readHumidity());',
        'sensors.requestTemperatures();Serial.print("DS_TEMP:");Serial.println(sensors.getTempCByIndex(0));',
        'Serial.print("PSU_A6:");Serial.println(analogRead(PA6));',
        'Serial.println("T13_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'DHT sensor library\nDallasTemperature\nOneWire\n',
    });
    const { verdict, compile } = await runAndReport(page, 'T13', {
      forMs: 24000, selectTelemetry: ['dht1', 'ds1', 'sr1', 'led1', 'led2', 'led3', 'led4', 'la1', 'mon1', 'psu1'], serialNeedle: 'T13_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    const s = verdict.serial || '';
    expect(compile?.compileSource).toBe('browser');
    expect(num(s, 'ECHO_US:(\\d+)')).toBeGreaterThan(0);
    expect(s).not.toContain('DHT_T:nan');
    expect(Number(/DS_TEMP:(-?[0-9.]+)/.exec(s)?.[1] ?? NaN)).toBeGreaterThan(15);
    expect(Number(/DS_TEMP:(-?[0-9.]+)/.exec(s)?.[1] ?? NaN)).toBeLessThan(35);
    expect((verdict.liveOop || {}).led1?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led2?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).led3?.illuminated).toBe(true);
  });

  test('T14 outputs+placement: NeoPixelx2+74HC595/165+LCD1602par+pinless+charger/battery', async ({ page }) => {
    test.setTimeout(420000);
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 40, y: 60 },
        { id: 'neo1', type: 'openhw-neopixel-matrix', attrs: {}, x: 400, y: 40 },
        { id: 'neo2', type: 'openhw-neopixel-ring', attrs: {}, x: 400, y: 140 },
        { id: 'sr595', type: 'openhw-74hc595', attrs: {}, x: 400, y: 240 },
        { id: 'sr165', type: 'openhw-74hc165', attrs: {}, x: 400, y: 320 },
        { id: 'lc2', type: 'openhw-lcd1602', attrs: {}, x: 560, y: 60 },
        { id: 'txt1', type: 'openhw-text', attrs: {}, x: 700, y: 60 },
        { id: 'img1', type: 'openhw-image', attrs: {}, x: 700, y: 140 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 700, y: 220 },
        { id: 'ble1', type: 'openhw-ble-network', attrs: {}, x: 700, y: 300 },
        { id: 'ltdc1', type: 'openhw-ltdc-display', attrs: {}, x: 820, y: 140 },
        { id: 'cre1', type: 'openhw-create-component', attrs: {}, x: 820, y: 240 },
        { id: 'cre2', type: 'openhw-create-wasm-component', attrs: {}, x: 820, y: 320 },
        { id: 'chg1', type: 'openhw-charger', attrs: {}, x: 560, y: 260 },
        { id: 'bat1', type: 'openhw-battery', attrs: {}, x: 560, y: 340 },
      ],
      wires: [
        { from: 'bp1:PB8', to: 'neo1:DIN' }, { from: `bp1:${V3}`, to: 'neo1:VCC' }, { from: `bp1:${GND}`, to: 'neo1:GND' },
        { from: 'bp1:PB8', to: 'neo2:DIN' }, { from: `bp1:${V3}`, to: 'neo2:VCC' }, { from: `bp1:${GND}`, to: 'neo2:GND' },
        { from: 'bp1:PA0', to: 'sr595:ser' }, { from: 'bp1:PA1', to: 'sr595:srclk' }, { from: 'bp1:PA2', to: 'sr595:rclk' },
        { from: `bp1:${V3}`, to: 'sr595:srclr' }, { from: `bp1:${GND}`, to: 'sr595:oe' }, { from: `bp1:${V3}`, to: 'sr595:vcc' }, { from: `bp1:${GND}`, to: 'sr595:gnd' },
        { from: `bp1:${V3}`, to: 'sr165:vcc' }, { from: `bp1:${GND}`, to: 'sr165:gnd' }, { from: `bp1:${GND}`, to: 'sr165:ce' },
        { from: `bp1:${V3}`, to: 'sr165:d7' }, { from: `bp1:${GND}`, to: 'sr165:d0' },
        { from: 'sr165:q7', to: 'bp1:PA5' }, { from: 'bp1:PA3', to: 'sr165:cp' }, { from: 'bp1:PA4', to: 'sr165:pl' },
        { from: 'bp1:PA6', to: 'lc2:RS' }, { from: 'bp1:PA7', to: 'lc2:E' }, { from: 'bp1:PA8', to: 'lc2:D4' }, { from: 'bp1:PA9', to: 'lc2:D5' }, { from: 'bp1:PA10', to: 'lc2:D6' }, { from: 'bp1:PA11', to: 'lc2:D7' },
        { from: `bp1:${V3}`, to: 'lc2:VDD' }, { from: `bp1:${GND}`, to: 'lc2:VSS' }, { from: `bp1:${GND}`, to: 'lc2:V0' }, { from: `bp1:${GND}`, to: 'lc2:RW' }, { from: `bp1:${V3}`, to: 'lc2:A' }, { from: `bp1:${GND}`, to: 'lc2:K' },
        { from: `bp1:${V3}`, to: 'usb1:VCC' }, { from: `bp1:${GND}`, to: 'usb1:GND' },
        { from: `bp1:${V3}`, to: 'ltdc1:VCC' }, { from: `bp1:${GND}`, to: 'ltdc1:GND' },
        { from: 'bp1:5V', to: 'chg1:IN+' }, { from: `bp1:${GND}`, to: 'chg1:IN-' },
        { from: 'chg1:BAT+', to: 'bat1:VCC' }, { from: 'chg1:BAT-', to: 'bat1:GND' },
      ],
      code: [
        '#include <Adafruit_NeoPixel.h>',
        '#include <LiquidCrystal.h>',
        'Adafruit_NeoPixel p(8,PB8,NEO_GRB+NEO_KHZ800);',
        'LiquidCrystal lcd2(PA6,PA7,PA8,PA9,PA10,PA11);',
        'void wbit(int v){digitalWrite(PA0,v);delayMicroseconds(50);digitalWrite(PA1,HIGH);delayMicroseconds(50);digitalWrite(PA1,LOW);delayMicroseconds(50);}',
        'void setup(){Serial.begin(9600);Serial.println("T14_READY");',
        'p.begin();p.setPixelColor(0,p.Color(255,0,0));p.setPixelColor(1,p.Color(0,255,0));p.show();Serial.println("NEO_OK");',
        'pinMode(PA0,OUTPUT);pinMode(PA1,OUTPUT);pinMode(PA2,OUTPUT);pinMode(PA3,OUTPUT);pinMode(PA4,OUTPUT);pinMode(PA5,INPUT);',
        'int b[]={1,0,1,0,1,0,1,0};for(int i=0;i<8;i++)wbit(b[i]);digitalWrite(PA2,HIGH);delayMicroseconds(50);digitalWrite(PA2,LOW);Serial.println("595_OK");',
        'digitalWrite(PA4,LOW);delayMicroseconds(50);digitalWrite(PA4,HIGH);int first=digitalRead(PA5);for(int i=0;i<8;i++){digitalWrite(PA3,HIGH);delayMicroseconds(50);digitalWrite(PA3,LOW);delayMicroseconds(50);}Serial.print("165_Q7_FIRST:");Serial.println(first);',
        'lcd2.begin(16,2);lcd2.print("Hi1602P");Serial.println("LC2_OK");',
        'Serial.println("T14_OK");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
      librariesTxt: 'Adafruit NeoPixel\nLiquidCrystal\n',
    });
    const { verdict } = await runAndReport(page, 'T14', {
      forMs: 24000, selectTelemetry: ['neo1', 'neo2', 'sr595', 'sr165', 'lc2', 'txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1', 'cre2', 'chg1', 'bat1'], serialNeedle: 'T14_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(verdict.serial).toContain('T14_OK');
    const placed = await page.evaluate(() => ['txt1', 'img1', 'usb1', 'ble1', 'ltdc1', 'cre1', 'cre2'].map((id) => !!document.getElementById(`comp-master-${id}`)));
    console.log('T14 placement DOM:', JSON.stringify(placed));
    expect(Number(custom(telem(verdict, 'neo1')).activePixels || 0)).toBeGreaterThanOrEqual(2);
    expect(Number(custom(telem(verdict, 'neo2')).activePixels || 0)).toBeGreaterThanOrEqual(2);
    expect(Number(((verdict.liveOop || {}).sr595 || {}).storageReg ?? -1)).toBe(0xAA);
    expect(String(custom(telem(verdict, 'lc2')).textContent || '')).toContain('Hi1602P');
    expect(placed.every(Boolean)).toBe(true);
  });

  test('T15 relay-module+rgb-led+photodiode+breadboards-half/mini+camera placement', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 60, y: 100 },
        { id: 'rl1', type: 'openhw-relay-module', attrs: {}, x: 400, y: 60 },
        { id: 'rgb1', type: 'openhw-rgb-led', attrs: {}, x: 400, y: 160 },
        { id: 'pd1', type: 'openhw-photodiode', attrs: {}, x: 400, y: 260 },
        { id: 'rpd', type: 'openhw-resistor', attrs: { value: '10000' }, x: 340, y: 260 },
        { id: 'rpu', type: 'openhw-resistor', attrs: { value: '10000' }, x: 340, y: 60 },
        { id: 'bbh', type: 'openhw-breadboard-half', attrs: {}, x: 400, y: 340 },
        { id: 'bbm', type: 'openhw-breadboard-mini', attrs: {}, x: 560, y: 340 },
        { id: 'ledh', type: 'openhw-led', attrs: { color: 'red' }, x: 520, y: 340 },
        { id: 'ledm', type: 'openhw-led', attrs: { color: 'green' }, x: 680, y: 340 },
        { id: 'rh', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 360 },
        { id: 'rm', type: 'openhw-resistor', attrs: { value: '220' }, x: 640, y: 360 },
        { id: 'cam1', type: 'openhw-camera-module', attrs: {}, x: 560, y: 60 },
      ],
      wires: [
        { from: 'bp1:PB12', to: 'rl1:IN' }, { from: `bp1:${V3}`, to: 'rl1:VCC' }, { from: `bp1:${GND}`, to: 'rl1:GND' },
        { from: 'rl1:COM', to: `bp1:${GND}` }, { from: 'rl1:NO', to: 'bp1:PA0' },
        { from: `bp1:${V3}`, to: 'rpu:p1' }, { from: 'rpu:p2', to: 'bp1:PA0' },
        { from: 'bp1:PA9', to: 'rgb1:R' }, { from: `bp1:${GND}`, to: 'rgb1:COM' },
        { from: `bp1:${V3}`, to: 'rpd:p1' }, { from: 'rpd:p2', to: 'pd1:A' }, { from: 'pd1:C', to: `bp1:${GND}` },
        { from: 'rpd:p2', to: 'bp1:PA1' },
        { from: 'bp1:PA2', to: 'bbh:1a' }, { from: 'bbh:1e', to: 'rh:p1' }, { from: 'rh:p2', to: 'ledh:A' }, { from: 'ledh:K', to: `bp1:${GND}` },
        { from: 'bp1:PA3', to: 'bbm:1a' }, { from: 'bbm:1e', to: 'rm:p1' }, { from: 'rm:p2', to: 'ledm:A' }, { from: 'ledm:K', to: `bp1:${GND}` },
      ],
      code: [
        'void setup(){Serial.begin(9600);Serial.println("T15_READY");analogReadResolution(10);pinMode(PB12,OUTPUT);digitalWrite(PB12,LOW);analogWrite(PA9,255);pinMode(PA2,OUTPUT);pinMode(PA3,OUTPUT);digitalWrite(PA2,HIGH);digitalWrite(PA3,HIGH);pinMode(PA0,INPUT);delay(300);Serial.print("RL_NO:");Serial.println(digitalRead(PA0));Serial.print("PD_A1:");Serial.println(analogRead(PA1));Serial.println("T15_DONE");}',
        'void loop(){delay(3000);}',
      ].join('\n'),
    });
    const { verdict } = await runAndReport(page, 'T15', {
      forMs: 12000, selectTelemetry: ['rl1', 'rgb1', 'pd1', 'ledh', 'ledm', 'cam1'], serialNeedle: 'T15_READY', telemetryMode: 'detail',
    });
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
    expect(((verdict.liveOop || {}).rl1 || {}).energised).toBe(true);
    expect(Number(((verdict.liveOop || {}).rgb1 || {}).r ?? -1)).toBe(255);
    expect((verdict.liveOop || {}).ledh?.illuminated).toBe(true);
    expect((verdict.liveOop || {}).ledm?.illuminated).toBe(true);
    const placed = await page.evaluate(() => !!document.getElementById('comp-master-cam1'));
    expect(placed).toBe(true);
  });

  test('T16 SD card SPI (browser compile counted, not blocked)', async ({ page }) => {
    await boot(page, {
      components: [
        { id: 'bp1', type: BP, attrs: {}, x: 100, y: 100 },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'bp1:PA7', to: 'sd1:MOSI' }, { from: 'bp1:PA6', to: 'sd1:MISO' }, { from: 'bp1:PA5', to: 'sd1:SCK' },
        { from: 'bp1:PB12', to: 'sd1:CS' }, { from: `bp1:${V3}`, to: 'sd1:VCC' }, { from: `bp1:${GND}`, to: 'sd1:GND' },
      ],
      code: '#include <SPI.h>\n#include <SD.h>\nvoid setup(){Serial.begin(9600);Serial.println("T16_READY");if(!SD.begin(PB12)){Serial.println("SD_FAIL");return;}File f=SD.open("t.txt",FILE_WRITE);Serial.print("FOPEN_W:");Serial.println(!!f);if(!f){Serial.println("SD_FAIL");return;}f.println("sdhi");f.close();File r=SD.open("t.txt");Serial.print("FOPEN_R:");Serial.println(!!r);while(r.available())Serial.write(r.read());r.close();Serial.println("SD_DONE");}\nvoid loop(){Serial.println("SD_TICK");delay(2000);}\n',
      librariesTxt: 'SD\n',
    }, { block: false });
    const { verdict, compile } = await runAndReport(page, 'T16', {
      forMs: 20000, selectTelemetry: ['sd1'], serialNeedle: 'T16_READY', telemetryMode: 'detail',
    });
    expect(verdict.serial).toContain('SD_DONE');
    expect(verdict.serial).toContain('sdhi');
    console.log('T16 compile:', JSON.stringify(compile || {}).slice(0, 400));
  });
});
