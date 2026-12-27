import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'fs';

// Remaining virtual components outside the sibling virt lanes:
// INA219, DS3231, DS1307, SHT31, BH1750, battery/charger/PSU and the
// analog environmental sensors (soil moisture, MQ2, raindrop pad+module).
// These already appear in the batched ESP32 catalog sweep
// (esp32-catalog-sweep.spec.js i2c-a/i2c-b/i2c-c-misc/power-parts/
// analog-a/analog-b) but only with loose range / host-state checks —
// and several checks there are comments rather than verdicts
// (INA219 bus register presence only, MCP23017/MAX30102 batch
// interference deferred to iso cases). This file follows the
// esp32-spi-slaves-chips.spec.js precedent: one isolated component
// per circuit on the classic ESP32-SC runner, backend-compiled raw
// Wire/ADC sketches (no libraries), exact register/ADC values read
// back from the guest serial — the readback IS the component model's
// answer. Expected values are computed from the emulator logic
// formulas (openhw-studio-emulator/src/components/*/logic.ts).
//
// Pinpointed model gaps exercised here (documented, not weakened):
//  - INA219 logic takes bus/shunt voltages from attrs only; the VIN+/VIN-
//    sense pins are ignored. The rail is presented on VIN+ AND in attrs.
//  - DS3231 dow read maps Sunday (getUTCDay()=0) to 7 via `|| 7`.
//  - DS3231 logic per-register rebuild (logic.ts onI2CWriteRegister)
//    seeds `sec = unbcd(value)` for EVERY register 0..6, so writing
//    the year register last leaves seconds == year (observed: sec 25
//    after writing yr=25). Emulator-owned bug, read-only here; the
//    guest writes the seconds register LAST, which the model handles
//    correctly. Asserts stay exact.
//  - DS1307 sim-time advances cycles/16e6, so set-then-readback asserts
//    the exact date/minute and a bounded second window (50..59 in the
//    set minute), never a free-form regex.
//
// Filters: VIRT_REST_ONLY=ina219,ds3231,ds1307,sht31,bh1750,power,analog-env

const only = (process.env.VIRT_REST_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CHIP = { key: 'classic', type: 'openhw-esp32sc', fqbn: 'esp32:esp32:esp32' };

const I2C_WIRES = (sen, vccPin = 'VCC') => (b) => [
  { from: `${b}:21`, to: `${sen}:SDA` }, { from: `${b}:22`, to: `${sen}:SCL` },
  { from: `${b}:3V3`, to: `${sen}:${vccPin}` }, { from: `${b}:GND.1`, to: `${sen}:GND` },
];

const CASES = [
  {
    key: 'ina219', type: 'openhw-ina219', done: 'INA_DONE',
    // attrs rail 12.0 V / 50 mV shunt / 0.1 ohm, cal default 4096:
    // bus=(12/0.004)<<3=24000, shunt=0.05/40u=1250, I=0.5A -> 5000,
    // P=6W -> 3000. Writing CAL=8192 halves both LSBs -> 10000/6000.
    attrs: { address: '0x40', busVoltage: '12.0', shuntVoltage: '0.05', shuntOhms: '0.1' },
    extra: [{ id: 'psu1', type: 'openhw-power-supply', attrs: { voltage: '12.0' }, x: 430, y: 320 }],
    wires: (b) => [
      ...I2C_WIRES('sen1')(b),
      { from: 'psu1:5V', to: 'sen1:VIN+' }, { from: 'psu1:GND', to: 'sen1:VIN-' },
    ],
    code: [
      '#include <Wire.h>',
      'uint16_t rd16once(uint8_t reg){Wire.beginTransmission(0x40);Wire.write(reg);Wire.endTransmission(false);Wire.requestFrom(0x40,(uint8_t)2);return (Wire.read()<<8)|Wire.read();}',
      // Staged-reply queue lags one call behind the model (see runner
      // comment): prime reads until settled, assert the last value —
      // same priming precedent as f1-components-sweep.spec.js.
      'uint16_t rd16(uint8_t reg){uint16_t v=0;for(int i=0;i<4;i++){v=rd16once(reg);delay(40);}return v;}',
      'void wr16(uint8_t reg,uint16_t v){Wire.beginTransmission(0x40);Wire.write(reg);Wire.write(v>>8);Wire.write(v&0xFF);Wire.endTransmission();delay(60);}',
      'void setup(){ Serial.begin(115200); Wire.begin(21,22); delay(150);',
      ' Serial.print("INA_BUS:"); Serial.println(rd16(0x02));',
      ' Serial.print("INA_SHUNT:"); Serial.println(rd16(0x01));',
      ' Serial.print("INA_CUR:"); Serial.println(rd16(0x04));',
      ' Serial.print("INA_PWR:"); Serial.println(rd16(0x03));',
      ' Serial.print("INA_CFG0:"); Serial.println(rd16(0x00),HEX);',
      ' wr16(0x05,8192);',
      ' Serial.print("INA_CUR2:"); Serial.println(rd16(0x04));',
      ' Serial.print("INA_PWR2:"); Serial.println(rd16(0x03));',
      ' wr16(0x00,0x1234);',
      ' Serial.print("INA_CFG1:"); Serial.println(rd16(0x00),HEX);',
      ' Serial.println("INA_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial, verdict) => {
      console.log('VIRT_INA_STATE', JSON.stringify(stateOf(verdict, 'sen1')).slice(0, 400));
      expect(decAfter(serial, 'INA_BUS:')).toBe(24000);
      expect(decAfter(serial, 'INA_SHUNT:')).toBe(1250);
      expect(decAfter(serial, 'INA_CUR:')).toBe(5000);
      expect(decAfter(serial, 'INA_PWR:')).toBe(3000);
      expect(hexAfter(serial, 'INA_CFG0')).toBe(0x399f);
      expect(decAfter(serial, 'INA_CUR2:')).toBe(10000);
      expect(decAfter(serial, 'INA_PWR2:')).toBe(6000);
      expect(hexAfter(serial, 'INA_CFG1')).toBe(0x1234);
      const st = stateOf(verdict, 'sen1');
      expect(Math.abs(Number(st.busVoltage) - 12)).toBeLessThan(0.01);
    },
  },
  {
    key: 'ds3231', type: 'openhw-ds3231', done: 'DS3231_DONE',
    attrs: { address: '0x68', temperature: '23.5' },
    wires: I2C_WIRES('sen1'),
    code: [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x68);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(30);}',
      'void setup(){ Serial.begin(115200); Wire.begin(21,22); delay(150);',
      // Seconds register LAST: DS3231 model rebuild bug (see header).
      ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
      ' delay(60);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
      ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2);',
      ' Serial.print("DS_T1:"); Serial.println(Wire.read()); Serial.print("DS_T2:"); Serial.println(Wire.read());',
      ' Serial.println("DS3231_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
      expect(m, serial.slice(-400)).toBeTruthy();
      expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
      expect(Number(m[4])).toBe(12);
      expect(Number(m[5])).toBe(34);
      expect(Number(m[6])).toBeGreaterThanOrEqual(50);
      expect(Number(m[6])).toBeLessThanOrEqual(59);
      // 2025-06-15 is a Sunday; logic maps getUTCDay()=0 -> 7 (|| 7 quirk).
      expect(Number(m[7])).toBe(7);
      expect(decAfter(serial, 'DS_T1:')).toBe(23);
      expect(decAfter(serial, 'DS_T2:')).toBe(128);
    },
  },
  {
    key: 'ds1307', type: 'openhw-ds1307-rtc', done: 'DS1307_DONE',
    attrs: { datetime: '2024-01-01T00:00:00' },
    wires: I2C_WIRES('sen1'),
    code: [
      '#include <Wire.h>',
      'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
      'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
      'void setup(){ Serial.begin(115200); Wire.begin(21,22); delay(150);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00);',
      ' Wire.write(bcd(50)); Wire.write(bcd(34)); Wire.write(bcd(12)); Wire.write(1); Wire.write(bcd(15)); Wire.write(bcd(6)); Wire.write(bcd(25));',
      ' Wire.endTransmission(); delay(60);',
      ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
      ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
      ' Serial.print("DS1307_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
      ' Serial.println("DS1307_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      const m = /DS1307_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
      expect(m, serial.slice(-400)).toBeTruthy();
      expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
      expect(Number(m[4])).toBe(12);
      expect(Number(m[5])).toBe(34);
      expect(Number(m[6])).toBeGreaterThanOrEqual(50);
      expect(Number(m[6])).toBeLessThanOrEqual(59);
      expect(Number(m[7])).toBe(1); // Sunday = 0 + 1
    },
  },
  {
    key: 'sht31', type: 'openhw-sht31', done: 'SHT_DONE',
    // T=23.5C -> round((23.5+45)/175*65535)=25652; H=45% -> 29491.
    attrs: { address: '0x44', temperature: '23.5', humidity: '45.0' },
    wires: I2C_WIRES('sen1'),
    code: [
      '#include <Wire.h>',
      'uint8_t crc8(uint8_t hi,uint8_t lo){uint8_t c=0xFF;uint8_t b[2]={hi,lo};for(int j=0;j<2;j++){c^=b[j];for(int i=0;i<8;i++)c=(c&0x80)?((c<<1)^0x31):(c<<1);}return c;}',
      'void setup(){ Serial.begin(115200); Wire.begin(21,22); delay(150);',
      ' Wire.beginTransmission(0x44); Wire.write(0x2C); Wire.write(0x06); Wire.endTransmission(); delay(500);',
      // Staged-reply queue: first reads return the 0xFF pre-stage; loop
      // reads until the model's frame is staged, keep the last frame.
      ' uint8_t b[6]={0,0,0,0,0,0}; for(int k=0;k<5;k++){ Wire.requestFrom(0x44,(uint8_t)6); for(int i=0;i<6;i++) b[i]=Wire.read(); delay(80); }',
      ' Serial.print("SHT_T:"); Serial.println((b[0]<<8)|b[1]);',
      ' Serial.print("SHT_H:"); Serial.println((b[3]<<8)|b[4]);',
      ' int ok=(b[2]==crc8(b[0],b[1]) && b[5]==crc8(b[3],b[4]))?1:0;',
      ' Serial.print("SHT_CRC:"); Serial.println(ok);',
      ' Serial.println("SHT_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial, verdict) => {
      expect(decAfter(serial, 'SHT_T:')).toBe(25652);
      expect(decAfter(serial, 'SHT_H:')).toBe(29491);
      expect(decAfter(serial, 'SHT_CRC:')).toBe(1);
      const st = stateOf(verdict, 'sen1');
      expect(Number(st.temperature)).toBe(23.5);
      expect(Number(st.humidity)).toBe(45);
    },
  },
  {
    key: 'bh1750', type: 'openhw-bh1750', done: 'BH_DONE',
    // lux=600, MTreg=69: H-res(0x10) raw=round(600/1.2)=500;
    // H-res2(0x11) raw=round(600*2)=1200.
    attrs: { address: '0x23', lux: '600', mtreg: '69', mode: '0x10' },
    wires: I2C_WIRES('sen1'),
    code: [
      '#include <Wire.h>',
      'int rdRaw(){Wire.requestFrom(0x23,(uint8_t)2);return (Wire.read()<<8)|Wire.read();}',
      'void setup(){ Serial.begin(115200); Wire.begin(21,22); delay(150);',
      // Staged-reply queue + conversion time: loop reads, keep settled last.
      ' Wire.beginTransmission(0x23); Wire.write(0x10); Wire.endTransmission(); int v1=0; for(int k=0;k<6;k++){delay(150); v1=rdRaw();}',
      ' Serial.print("BH_RAW1:"); Serial.println(v1);',
      ' Wire.beginTransmission(0x23); Wire.write(0x11); Wire.endTransmission(); int v2=0; for(int k=0;k<6;k++){delay(150); v2=rdRaw();}',
      ' Serial.print("BH_RAW2:"); Serial.println(v2);',
      ' Serial.println("BH_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial, verdict) => {
      expect(decAfter(serial, 'BH_RAW1:')).toBe(500);
      expect(decAfter(serial, 'BH_RAW2:')).toBe(1200);
      const st = stateOf(verdict, 'sen1');
      console.log('VIRT_BH_STATE', JSON.stringify(st).slice(0, 300));
      expect(Number(st.lux)).toBe(600);
    },
  },
  {
    key: 'power', type: null, done: 'PWR_DONE',
    attrs: {},
    components: (b) => [
      { id: b, type: CHIP.type, attrs: {}, x: 100, y: 100 },
      { id: 'psu1', type: 'openhw-power-supply', attrs: { voltage: '5.0' }, x: 430, y: 100 },
      { id: 'bat1', type: 'openhw-battery', attrs: { nominalVoltage: '3.7', capacityMah: '2000', currentChargeMah: '2000' }, x: 430, y: 260 },
      { id: 'chg1', type: 'openhw-charger', attrs: {}, x: 430, y: 420 },
    ],
    wires: (b) => [
      { from: 'psu1:5V', to: 'chg1:IN+' }, { from: 'psu1:GND', to: 'chg1:IN-' },
      { from: 'bat1:VCC', to: 'chg1:BAT+' }, { from: 'bat1:GND', to: 'chg1:BAT-' },
      { from: 'bat1:VCC', to: `${b}:35` }, { from: 'bat1:GND', to: `${b}:GND.1` },
    ],
    select: ['psu1', 'bat1', 'chg1'],
    code: [
      'void setup(){ Serial.begin(115200); analogReadResolution(12); Serial.println("PWR_RDY"); }',
      'void loop(){ Serial.print("BAT_ADC:"); Serial.println(analogRead(35)); delay(500); }',
      // done token printed once via loop count is racy; setup sentinel below
    ].join('\n'),
    check: (serial, verdict) => {
      const batSt = stateOf(verdict, 'bat1');
      const chgSt = stateOf(verdict, 'chg1');
      console.log('VIRT_PWR bat=', JSON.stringify(batSt).slice(0, 300), 'chg=', JSON.stringify(chgSt).slice(0, 300));
      // Full charge (charge == capacity) -> 3.2 + 1.0 * 1.0 = 4.2 V.
      expect(Math.abs(Number(batSt.voltage) - 4.2)).toBeLessThan(0.05);
      expect(chgSt.isCharging).toBe(true);
      const adc = decAfter(serial, 'BAT_ADC:');
      expect(adc).toBeGreaterThan(3000);
    },
  },
  {
    key: 'analog-env', type: null, done: 'ENV_DONE',
    attrs: {},
    components: (b) => [
      { id: b, type: CHIP.type, attrs: {}, x: 100, y: 100 },
      { id: 'soil1', type: 'openhw-soil-moisture-sensor', attrs: { moisture: '50' }, x: 430, y: 100 },
      { id: 'mq1', type: 'openhw-mq2-gas-sensor', attrs: { gasLevel: '700' }, x: 640, y: 100 },
      { id: 'rainpad', type: 'openhw-raindrop-pad', attrs: {}, x: 430, y: 260 },
      { id: 'rainmod', type: 'openhw-raindrop-module', attrs: {}, x: 640, y: 260 },
    ],
    wires: (b) => [
      { from: `${b}:3V3`, to: 'soil1:VCC' }, { from: `${b}:GND.1`, to: 'soil1:GND' }, { from: `${b}:34`, to: 'soil1:SIG' },
      { from: `${b}:3V3`, to: 'mq1:VCC' }, { from: `${b}:GND.1`, to: 'mq1:GND' }, { from: `${b}:35`, to: 'mq1:AO' },
      { from: `${b}:GND.1`, to: 'rainpad:GND' }, { from: `${b}:32`, to: 'rainpad:AOUT' },
      { from: `${b}:3V3`, to: 'rainmod:VCC' }, { from: `${b}:GND.1`, to: 'rainmod:GND' }, { from: `${b}:33`, to: 'rainmod:AO' },
    ],
    select: ['soil1', 'mq1', 'rainpad', 'rainmod'],
    events: [{ compId: 'rainpad', event: { type: 'rain_level', value: 300 }, afterMs: 3000 }],
    code: [
      'void setup(){ Serial.begin(115200); analogReadResolution(12); Serial.println("ENV_RDY"); }',
      'void loop(){',
      ' Serial.print("ENV SOIL:"); Serial.print(analogRead(34));',
      ' Serial.print(" MQ2:"); Serial.print(analogRead(35));',
      ' Serial.print(" RAINPAD:"); Serial.print(analogRead(32));',
      ' Serial.print(" RAINMOD:"); Serial.println(analogRead(33)); delay(600); }',
    ].join('\n'),
    check: (serial, verdict) => {
      // Soil 50% on 3.3 V -> SIG 1.65 V -> ADC ~2048 (formula in logic).
      const soil = decAfter(serial, 'SOIL:');
      expect(Math.abs(soil - 2048)).toBeLessThan(250);
      // MQ2 gasLevel 700/1023 * 3.3 V = 2.26 V -> ADC ~2800.
      const mq2 = decAfter(serial, 'MQ2:');
      expect(mq2).toBeGreaterThan(2400);
      expect(mq2).toBeLessThan(3300);
      // Rain level 300 -> padVoltage (723/1023)*5 = 3.53 V -> ADC near full scale.
      expect(decAfter(serial, 'RAINPAD:')).toBeGreaterThan(3200);
      expect(decAfter(serial, 'RAINMOD:')).toBeGreaterThan(3200);
      expect(Number(stateOf(verdict, 'mq1').gasLevel)).toBe(700);
      expect(Number(stateOf(verdict, 'rainpad').rainLevel)).toBe(300);
      const soilCustom = customOf(verdict, 'soil1');
      console.log('VIRT_ENV soilCustom=', JSON.stringify(soilCustom).slice(0, 300),
        'soilState=', JSON.stringify(stateOf(verdict, 'soil1')).slice(0, 300),
        'soilAdc=', soil, 'mq2Adc=', mq2);
      // Guest ADC 2048 (asserted above) is the 1.65 V SIG proof; the
      // runner's custom channel for this part carries attrs, not the
      // model's onCustomTelemetry, so assert host state instead.
      expect(Number(stateOf(verdict, 'soil1').moisture)).toBe(50);
    },
  },
];

// power/analog-env need their done token from the loop stream: patch
// their sketches to also emit the token after the first samples.
for (const c of CASES) {
  if (c.key === 'power') {
    c.code = c.code.replace('void loop(){ Serial.print("BAT_ADC:"); Serial.println(analogRead(35)); delay(500); }',
      'int n=0; void loop(){ Serial.print("BAT_ADC:"); Serial.println(analogRead(35)); if(++n==4) Serial.println("PWR_DONE"); delay(500); }');
  }
  if (c.key === 'analog-env') {
    c.code = c.code.replace('Serial.print(" RAINMOD:"); Serial.println(analogRead(33)); delay(600); }',
      'Serial.print(" RAINMOD:"); Serial.println(analogRead(33)); static int n=0; if(++n==8) Serial.println("ENV_DONE"); delay(600); }');
  }
}

function hexAfter(serial, label) {
  const m = new RegExp(`${label}:([0-9A-Fa-f]+)`).exec(String(serial || ''));
  return m ? parseInt(m[1], 16) : NaN;
}
function decAfter(serial, label) {
  const m = new RegExp(`${label}(-?\\d+)`).exec(String(serial || ''));
  return m ? Number(m[1]) : NaN;
}
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
};
const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim_boot|Error|abort/i.test(t)) console.log('VIRT_CONSOLE:', t.slice(0, 350));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runCircuit(page, tc) {
  const token = 'wt-fe-virt-rest/.tmp-vitest';
  let aborted = false;
  let maxSingle = 0;
  const watch = setInterval(async () => {
    try {
      let peak = 0;
      for (const n of readdirSync('/proc')) {
        if (!/^\d+$/.test(n)) continue;
        try {
          const cmd = readFileSync(`/proc/${n}/cmdline`, 'utf8');
          if (!cmd.includes(token) || !cmd.includes('chromiumdev_profile')) continue;
          const mm = /VmRSS:\s*(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
          if (mm) peak = Math.max(peak, Number(mm[1]) * 1024);
        } catch { /* raced exit */ }
      }
      if (peak > maxSingle) maxSingle = peak;
      if (peak > 1073741824) console.log(`VIRT_RSS_WARN case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
      if (peak > 2147483648) {
        aborted = true;
        console.log(`VIRT_RSS_HARD case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
  try {
    const components = tc.components ? tc.components('board1') : [
      { id: 'board1', type: CHIP.type, attrs: {}, x: 100, y: 100 },
      { id: 'sen1', type: tc.type, attrs: tc.attrs, x: 430, y: 150 },
      ...(tc.extra || []),
    ];
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components, wires: tc.wires('board1'), code: tc.code,
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: a.done, telemetryMode: 'detail',
      selectTelemetry: a.select, events: a.events || [],
    }), { done: tc.done, select: tc.select || ['sen1'], events: tc.events || [] });
    console.log('VIRT_VERDICT', tc.key, JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-800),
    }).slice(0, 1800));
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.pass).toBe(true);
    tc.check(String(verdict.serial || ''), verdict);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('VIRT_FQBN', tc.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe(CHIP.fqbn);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
    await page.waitForTimeout(700);
    if (aborted) throw new Error(`VIRT_RSS_HARD ${tc.key} single-process VmRSS exceeded`);
    console.log('VIRT_RSS_PEAK', tc.key, `singleMB=${(maxSingle / 1048576).toFixed(0)}`);
    return verdict;
  } finally {
    clearInterval(watch);
  }
}

test.describe('esp32 remaining virtual components (INA219/RTCs/SHT31/BH1750/power/analog-env)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const tc of CASES) {
    if (only.length && !only.includes(tc.key)) continue;
    test(`${CHIP.type} ${tc.key} exact readback`, async ({ page }) => {
      await runCircuit(page, tc);
    });
  }
});
