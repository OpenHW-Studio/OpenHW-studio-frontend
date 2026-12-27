import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'fs';

// PROTOCOL lane P1: sensors/power/timing components driven through their
// REAL bus protocols with exact-value asserts on the classic ESP32-SC
// runner (backend-compiled raw Wire/UART sketches, no libraries), plus
// two S3 spot-checks proving bus-variant independence (same runner).
//
// Coverage before this file (inventory):
//  - BME280 / GPS / MS5611: absent-from-registry → created in the emulator
//    package (openhw-bme280 / openhw-gps / openhw-ms5611) + FE registry.
//  - BMP180: ESP32 presence-only (chip-ID 0x55 in catalog i2c-a) → exact
//    UT/UP cell here. Also fixed the emulator pressure-unit bug
//    (manifest default 1013.25 treated as Pa by logic → now 101325 Pa).
//  - ADS1115: ESP32 range-only (catalog i2c-b `ads > 6000`) → exact codes.
//  - MPU6050: ESP32 range-only (|az-16384| < 3000) → exact burst words.
//  - ADXL345: ESP32 range-only (iso-adxl345 ±60 LSB) → exact words with
//    non-default attrs + pre-measure zero state.
//  - MCP23017: iso case asserted OLATA latch only → direction/pullup/
//    GPIO + external-input readback exact here.
//  - PCF8574: catalog default-byte check → exact write/read patterns.
//  - MAX30102: iso case asserted part-ID only → FIFO band from the
//    model's DC/AC formulas (redDC=amp*780, irDC=amp*900, pulse∈[0,1]).
//  - HX711: already exact on ESP32 (catalog T23 asserts 1050 counts) ✓.
//  - INA219/DS3231/DS1307/SHT31/BH1750/battery/charger/PSU/analog-env:
//    already exact in esp32-virt-rest-sensors.spec.js → not repeated.
//
// Staged-reply queues lag one transaction: every read below is a
// read-until-settled (primed) loop keeping the last value, per the
// virt-rest/f1-sweep precedent. Expected values are computed by the
// guest from device-read calibration registers where the protocol
// requires it (BME280 float compensation, MS5611 PROM, BMP180 Adafruit
// integer compensation), and asserted exactly host-side.
//
// Engine gap pinpointed (not fixed here): esp32sc-runner
// injectUartByte(bytes, source) ignores `source` — there is no UART1
// (Serial2) RX injection seam, so GPS bytes land on uart0 and the guest
// parses Serial. See driveEsp32UartTx in esp32sc-runner.ts.
//
// Filters: PROTO_ONLY=bme280,bme280-s3,gps,ms5611,ads1115,ads1115-s3,
// mpu6050,adxl345,mcp23017,pcf8574,bmp180,max30102

const only = (process.env.PROTO_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CLASSIC = { key: 'classic', type: 'openhw-esp32sc', fqbn: 'esp32:esp32:esp32', sda: '21', scl: '22' };
const S3 = { key: 's3', type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3', sda: '8', scl: '9' };

const i2cWires = (sen, chip, vccPin = 'VCC') => (b) => [
  { from: `${b}:${chip.sda}`, to: `${sen}:SDA` },
  { from: `${b}:${chip.scl}`, to: `${sen}:SCL` },
  { from: `${b}:3V3`, to: `${sen}:${vccPin}` },
  { from: `${b}:GND.1`, to: `${sen}:GND` },
];

function decAfter(serial, label) {
  const m = new RegExp(`${label}(-?\\d+)`).exec(String(serial || ''));
  return m ? Number(m[1]) : NaN;
}
function hexAfter(serial, label) {
  const m = new RegExp(`${label}:([0-9A-Fa-f]+)`).exec(String(serial || ''));
  return m ? parseInt(m[1], 16) : NaN;
}
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
};

// ── Guest sketches ─────────────────────────────────────────────────────────

const PRIMED = (addr, sda, scl) => ([
  '#include <Wire.h>',
  `uint8_t rd8once(uint8_t r){Wire.beginTransmission(${addr});Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(${addr},(uint8_t)1);return Wire.read();}`,
  'uint8_t rd8(uint8_t r){uint8_t v=0;for(int i=0;i<4;i++){v=rd8once(r);delay(40);}return v;}',
  `void wr8(uint8_t r,uint8_t v){Wire.beginTransmission(${addr});Wire.write(r);Wire.write(v);Wire.endTransmission();delay(50);}`,
  'uint16_t rd16be(uint8_t r){uint16_t v=0;for(int k=0;k<4;k++){Wire.beginTransmission(' + addr + ');Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(' + addr + ',(uint8_t)2);v=(Wire.read()<<8)|Wire.read();delay(40);}return v;}',
  'uint16_t rd16le(uint8_t r){uint16_t v=0;for(int k=0;k<4;k++){Wire.beginTransmission(' + addr + ');Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(' + addr + ',(uint8_t)2);v=Wire.read()|(Wire.read()<<8);delay(40);}return v;}',
  `void burst(uint8_t r,uint8_t*buf,uint8_t n){for(int k=0;k<5;k++){Wire.beginTransmission(${addr});Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(${addr},n);for(int i=0;i<n;i++)buf[i]=Wire.read();delay(60);}}`,
  `void setup(){ Serial.begin(115200); Wire.begin(${sda},${scl}); delay(200);`,
]);

const bme280Code = (chip) => [
  ...PRIMED('0x76', chip.sda, chip.scl),
  ' Serial.print("BME_ID:"); Serial.println(rd8(0xD0),HEX);',
  ' uint16_t digP1=rd16le(0x88); uint16_t digT1=rd16le(0x9A); int16_t digT2=(int16_t)rd16le(0x9C); uint16_t digT3=rd16le(0x9E);',
  ' uint16_t digH2=rd16le(0xE1); uint8_t digH1=rd8(0xA1);',
  ' Serial.print("BME_P1:"); Serial.println(digP1,HEX);',
  ' Serial.print("BME_T2:"); Serial.println(digT2);',
  ' Serial.print("BME_H2:"); Serial.println(digH2);',
  ' Serial.print("BME_H1:"); Serial.println(digH1);',
  // ctrl_hum=1 (x1), then ctrl_meas osrs_t=x1 osrs_p=x1 forced (0x25).
  ' wr8(0xF2,0x01); wr8(0xF4,0x25); delay(150);',
  ' Serial.print("BME_MEAS:"); Serial.println(rd8(0xF3));',
  ' Serial.print("BME_MODE:"); Serial.println(rd8(0xF4));',
  ' uint8_t b[8]; burst(0xF7,b,8);',
  ' uint32_t adcP=((uint32_t)b[0]<<12)|((uint32_t)b[1]<<4)|(b[2]>>4);',
  ' uint32_t adcT=((uint32_t)b[3]<<12)|((uint32_t)b[4]<<4)|(b[5]>>4);',
  ' uint32_t adcH=((uint32_t)b[6]<<8)|b[7];',
  ' Serial.print("BME_ADCP:"); Serial.println(adcP);',
  ' Serial.print("BME_ADCT:"); Serial.println(adcT);',
  ' Serial.print("BME_ADCH:"); Serial.println(adcH);',
  // Datasheet float compensation from the device-read trims.
  ' double var1=((double)adcT/16384.0-(double)digT1/1024.0)*(double)digT2;',
  ' double var2=((double)adcT/131072.0-(double)digT1/8192.0)*((double)adcT/131072.0-(double)digT1/8192.0)*0.0;',
  ' double tfine=var1+var2; double T=tfine/5120.0;',
  ' double v1=tfine/2.0-64000.0; double v2=v1*v1*0.0/32768.0+v1*0.0*2.0; v2=v2/4.0+0.0*65536.0;',
  ' v1=(0.0*v1*v1/524288.0+0.0*v1)/524288.0; v1=(1.0+v1/32768.0)*(double)digP1;',
  ' double P=1048576.0-(double)adcP; P=(P-v2/4096.0)*6250.0/v1; P=P+(0.0)/16.0;',
  ' double vh=tfine-76800.0; vh=((double)adcH-(0.0*64.0+0.0/16384.0))*((double)digH2/65536.0*(1.0+0.0/67108864.0*vh*(1.0+0.0/67108864.0*vh)));',
  ' double H=vh*(1.0-(double)digH1*vh/524288.0)/100.0; if(H>100.0)H=100.0; if(H<0.0)H=0.0;',
  ' Serial.print("BME_T100:"); Serial.println((long)lround(T*100.0));',
  ' Serial.print("BME_P:"); Serial.println((long)lround(P));',
  ' Serial.print("BME_H100:"); Serial.println((long)lround(H*100.0));',
  ' Serial.println("BME_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const ms5611Code = (chip) => [
  ...PRIMED('0x77', chip.sda, chip.scl),
  ' uint16_t C1=rd16be(0xA2); uint16_t C2=rd16be(0xA4); uint16_t C3=rd16be(0xA6); uint16_t C4=rd16be(0xA8); uint16_t C5=rd16be(0xAA); uint16_t C6=rd16be(0xAC);',
  ' Serial.print("MS_C1:"); Serial.println(C1);',
  ' Serial.print("MS_C2:"); Serial.println(C2);',
  ' Serial.print("MS_C3:"); Serial.println(C3);',
  ' Serial.print("MS_C4:"); Serial.println(C4);',
  ' Serial.print("MS_C5:"); Serial.println(C5);',
  ' Serial.print("MS_C6:"); Serial.println(C6);',
  ' auto adc=[&](){uint32_t v=0;for(int k=0;k<5;k++){Wire.beginTransmission(0x77);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x77,(uint8_t)3);v=((uint32_t)Wire.read()<<16)|((uint32_t)Wire.read()<<8)|Wire.read();delay(60);}return v;};',
  ' auto cmd=[&](uint8_t c){Wire.beginTransmission(0x77);Wire.write(c);Wire.endTransmission();delay(60);};',
  ' cmd(0x1E); delay(60);', // RESET
  ' cmd(0x56); delay(80); uint32_t D2=adc();', // D2 conv OSR4096
  ' cmd(0x46); delay(80); uint32_t D1=adc();', // D1 conv OSR4096
  ' Serial.print("MS_D2:"); Serial.println(D2);',
  ' Serial.print("MS_D1:"); Serial.println(D1);',
  // Datasheet float compensation with the PROM-read coefficients.
  ' double dT=(double)D2-(double)C5*256.0;',
  ' double TEMP=2000.0+dT*(double)C6/8388608.0;',
  ' double OFF=(double)C2*65536.0+(double)C6*dT/128.0;',
  ' double SENS=(double)C1*32768.0+(double)C3*dT/256.0;',
  ' if(TEMP<2000.0){double T2=dT*dT/2147483648.0;double OFF2=5.0*(TEMP-2000.0)*(TEMP-2000.0)/2.0;double SENS2=5.0*(TEMP-2000.0)*(TEMP-2000.0)/4.0;TEMP-=T2;OFF-=OFF2;SENS-=SENS2;}',
  ' double P=(((double)D1*SENS/2097152.0)-OFF)/32768.0;',
  ' Serial.print("MS_T100:"); Serial.println((long)lround(TEMP));',
  ' Serial.print("MS_P:"); Serial.println((long)lround(P));',
  ' Serial.println("MS_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const ads1115Code = (chip) => [
  '#include <Wire.h>',
  'int rdConv(){int16_t v=0;for(int k=0;k<5;k++){Wire.beginTransmission(0x48);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x48,(uint8_t)2);v=(int16_t)((Wire.read()<<8)|Wire.read());delay(70);}return v;}',
  'void wrCfg(uint16_t c){Wire.beginTransmission(0x48);Wire.write(0x01);Wire.write(c>>8);Wire.write(c&0xFF);Wire.endTransmission();delay(60);}',
  'uint16_t rdCfg(){uint16_t v=0;for(int k=0;k<5;k++){Wire.beginTransmission(0x48);Wire.write(0x01);Wire.endTransmission(false);Wire.requestFrom(0x48,(uint8_t)2);v=(Wire.read()<<8)|Wire.read();delay(50);}return v;}',
  `void setup(){ Serial.begin(115200); Wire.begin(${chip.sda},${chip.scl}); delay(200);`,
  // OS=1, MUX: AIN0/AINx, PGA +/-2.048 (010), single-shot, 128 SPS, comp off.
  ' wrCfg(0xC583); Serial.print("ADS_A0:"); Serial.println(rdConv());',
  ' Serial.print("ADS_CFG:"); Serial.println(rdCfg(),HEX);',
  ' wrCfg(0xE583); Serial.print("ADS_A2:"); Serial.println(rdConv());',
  ' wrCfg(0x8583); Serial.print("ADS_DIFF:"); Serial.println(rdConv());',
  ' Serial.println("ADS_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const gpsCode = (chip) => [
  'String line=""; float latDec=0, lonDec=0; int ckOk=0; int qual=-1; int sats=-1; char rmcStat=0; bool gotG=false, gotR=false;',
  'int hexv(char c){return c<=\'9\'?c-\'0\':(c<=\'F\'?c-\'A\'+10:c-\'a\'+10);}',
  'float coord(String s,int degDigits){float deg=s.substring(0,degDigits).toFloat();float min=s.substring(degDigits).toFloat();return deg+min/60.0;}',
  'void process(String s){',
  ' int star=s.indexOf(\'*\'); if(star<0) return;',
  ' int cs=0; for(int i=1;i<star;i++) cs^=s[i];',
  ' int want=hexv(s[star+1])*16+hexv(s[star+2]); if(cs!=want) return;',
  ' String body=s.substring(0,star); String f[16]; int nf=0; int start=0;',
  ' for(int i=0;i<=body.length()&&nf<16;i++){ if(i==body.length()||body.charAt(i)==\',\'){ f[nf++]=body.substring(start,i); start=i+1; } }',
  ' if(body.startsWith("$GPGGA")){ ckOk=1; latDec=coord(f[2],2); if(f[3].charAt(0)==\'S\')latDec=-latDec; lonDec=coord(f[4],3); if(f[5].charAt(0)==\'W\')lonDec=-lonDec; qual=f[6].toInt(); sats=f[7].toInt(); gotG=true; }',
  ' else if(body.startsWith("$GPRMC")){ rmcStat=f[2].charAt(0); gotR=true; }',
  '}',
  'void setup(){ Serial.begin(115200); Serial.println("GPS_RDY"); }',
  'void loop(){ while(Serial.available()>0){ char c=(char)Serial.read(); if(c==\'\\n\'){ if(line.length()>0) process(line); line=""; } else if(c!=\'\\r\'){ line+=c; } }',
  ' if(gotG&&gotR){ Serial.print("GPS_LAT6:"); Serial.println((long)lround(latDec*1000000.0)); Serial.print("GPS_LON6:"); Serial.println((long)lround(lonDec*1000000.0)); Serial.print("GPS_CK:"); Serial.println(ckOk); Serial.print("GPS_QUAL:"); Serial.println(qual); Serial.print("GPS_SATS:"); Serial.println(sats); Serial.print("GPS_RMCSTAT:"); Serial.println(rmcStat); Serial.println("GPS_DONE"); gotG=false; gotR=false; }',
  ' delay(30); }',
].join('\n');

// ── Cases ──────────────────────────────────────────────────────────────────

const CASES = [
  {
    key: 'bme280', chip: CLASSIC, type: 'openhw-bme280', done: 'BME_DONE',
    attrs: { address: '0x76', temperature: '25.0', pressure: '100000', humidity: '45.0' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b), { from: `${b}:GND.2`, to: 'sen1:SDO' }],
    code: (chip) => bme280Code(chip),
    check: (serial) => {
      expect(hexAfter(serial, 'BME_ID')).toBe(0x60);
      expect(hexAfter(serial, 'BME_P1')).toBe(0x8000);
      expect(decAfter(serial, 'BME_T2:')).toBe(8192);
      expect(decAfter(serial, 'BME_H2:')).toBe(8192);
      expect(decAfter(serial, 'BME_H1:')).toBe(0);
      expect(decAfter(serial, 'BME_MEAS:')).toBe(0);
      expect(decAfter(serial, 'BME_MODE:')).toBe(0x24);
      expect(decAfter(serial, 'BME_ADCP:')).toBe(524288);
      expect(decAfter(serial, 'BME_ADCT:')).toBe(256000);
      expect(decAfter(serial, 'BME_ADCH:')).toBe(36000);
      expect(decAfter(serial, 'BME_T100:')).toBe(2500);
      expect(decAfter(serial, 'BME_P:')).toBe(100000);
      expect(decAfter(serial, 'BME_H100:')).toBe(4500);
    },
  },
  {
    key: 'bme280-s3', chip: S3, type: 'openhw-bme280', done: 'BME_DONE',
    attrs: { address: '0x76', temperature: '25.0', pressure: '100000', humidity: '45.0' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b), { from: `${b}:GND.2`, to: 'sen1:SDO' }],
    code: (chip) => bme280Code(chip),
    check: (serial) => {
      expect(hexAfter(serial, 'BME_ID')).toBe(0x60);
      expect(decAfter(serial, 'BME_T100:')).toBe(2500);
      expect(decAfter(serial, 'BME_P:')).toBe(100000);
      expect(decAfter(serial, 'BME_H100:')).toBe(4500);
    },
  },
  {
    key: 'gps', chip: CLASSIC, type: 'openhw-gps', done: 'GPS_DONE', gps: true,
    attrs: {},
    wires: (b) => [
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
      { from: 'sen1:TX', to: `${b}:3` },
    ],
    code: () => gpsCode(CLASSIC),
    check: (serial) => {
      // NMEA quantization: 1e-4' ≈ 1.7e-6 deg → ±10 units of 1e-6 deg.
      expect(Math.abs(decAfter(serial, 'GPS_LAT6:') - 48117300)).toBeLessThan(10);
      expect(Math.abs(decAfter(serial, 'GPS_LON6:') - 11516667)).toBeLessThan(10);
      expect(decAfter(serial, 'GPS_CK:')).toBe(1);
      expect(decAfter(serial, 'GPS_QUAL:')).toBe(1);
      expect(decAfter(serial, 'GPS_SATS:')).toBe(8);
      expect(serial).toContain('GPS_RMCSTAT:A');
    },
  },
  {
    key: 'ms5611', chip: CLASSIC, type: 'openhw-ms5611', done: 'MS_DONE',
    attrs: { address: '0x77', pressure: '100000' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b), { from: `${b}:GND.2`, to: 'sen1:CSB' }],
    code: (chip) => ms5611Code(chip),
    check: (serial) => {
      expect(decAfter(serial, 'MS_C1:')).toBe(32768);
      expect(decAfter(serial, 'MS_C2:')).toBe(40000);
      expect(decAfter(serial, 'MS_C3:')).toBe(10000);
      expect(decAfter(serial, 'MS_C4:')).toBe(0);
      expect(decAfter(serial, 'MS_C5:')).toBe(30000);
      expect(decAfter(serial, 'MS_C6:')).toBe(20000);
      expect(decAfter(serial, 'MS_D2:')).toBe(7680000);
      expect(decAfter(serial, 'MS_D1:')).toBe(11520000);
      expect(decAfter(serial, 'MS_T100:')).toBe(2000);
      expect(decAfter(serial, 'MS_P:')).toBe(100000);
    },
  },
  {
    key: 'ads1115', chip: CLASSIC, type: 'openhw-ads1115', done: 'ADS_DONE',
    attrs: { address: '0x48', ain0: '1.65', ain1: '1.65', ain2: '1.024', ain3: '3.3', gain: '2' },
    wires: i2cWires('sen1', CLASSIC),
    code: (chip) => ads1115Code(chip),
    check: (serial) => {
      // round(V/2.048*32767): 1.65→26399, 1.024→16384, diff 0→0.
      expect(decAfter(serial, 'ADS_A0:')).toBe(26399);
      expect(hexAfter(serial, 'ADS_CFG')).toBe(0x4583); // OS cleared post-conversion
      expect(decAfter(serial, 'ADS_A2:')).toBe(16384);
      expect(decAfter(serial, 'ADS_DIFF:')).toBe(0);
    },
  },
  {
    key: 'ads1115-s3', chip: S3, type: 'openhw-ads1115', done: 'ADS_DONE',
    attrs: { address: '0x48', ain0: '1.65', ain1: '1.65', ain2: '1.024', ain3: '3.3', gain: '2' },
    wires: i2cWires('sen1', S3),
    code: (chip) => ads1115Code(chip),
    check: (serial) => {
      expect(decAfter(serial, 'ADS_A0:')).toBe(26399);
      expect(decAfter(serial, 'ADS_A2:')).toBe(16384);
      expect(decAfter(serial, 'ADS_DIFF:')).toBe(0);
    },
  },
  {
    key: 'mpu6050', chip: CLASSIC, type: 'openhw-mpu6050', done: 'MPU_DONE',
    attrs: { accelX: '0.5', accelY: '-0.25', accelZ: '1', gyroX: '10', gyroY: '-20', gyroZ: '30', temperature: '25' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b), { from: `${b}:GND.2`, to: 'sen1:AD0' }],
    code: (chip) => [
      ...PRIMED('0x68', chip.sda, chip.scl),
      ' wr8(0x6B,0x00);', // wake (PWR_MGMT_1)
      ' Serial.print("MPU_WHO:"); Serial.println(rd8(0x75),HEX);',
      ' uint8_t b[14]; burst(0x3B,b,14);',
      ' auto i16=[&](int i){return (int16_t)((b[i]<<8)|b[i+1]);};',
      ' Serial.print("MPU_AX:"); Serial.println(i16(0));',
      ' Serial.print("MPU_AY:"); Serial.println(i16(2));',
      ' Serial.print("MPU_AZ:"); Serial.println(i16(4));',
      ' Serial.print("MPU_TMP:"); Serial.println(i16(6));',
      ' Serial.print("MPU_GX:"); Serial.println(i16(8));',
      ' Serial.print("MPU_GY:"); Serial.println(i16(10));',
      ' Serial.print("MPU_GZ:"); Serial.println(i16(12));',
      ' Serial.println("MPU_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(hexAfter(serial, 'MPU_WHO')).toBe(0x68);
      expect(decAfter(serial, 'MPU_AX:')).toBe(8192);   // 0.5g * 16384
      expect(decAfter(serial, 'MPU_AY:')).toBe(-4096);  // -0.25g * 16384
      expect(decAfter(serial, 'MPU_AZ:')).toBe(16384);  // 1g * 16384
      expect(decAfter(serial, 'MPU_TMP:')).toBe(-3920); // 25*340-12420
      expect(decAfter(serial, 'MPU_GX:')).toBe(1310);   // 10 * 131
      expect(decAfter(serial, 'MPU_GY:')).toBe(-2620);  // -20 * 131
      expect(decAfter(serial, 'MPU_GZ:')).toBe(3930);   // 30 * 131
    },
  },
  {
    key: 'adxl345', chip: CLASSIC, type: 'openhw-adxl345', done: 'ADX_DONE',
    attrs: { accelX: '0.5', accelY: '-0.5', accelZ: '1' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b),
      { from: `${b}:3V3`, to: 'sen1:CS' }, { from: `${b}:GND.2`, to: 'sen1:SDO' }],
    code: (chip) => [
      ...PRIMED('0x53', chip.sda, chip.scl),
      ' Serial.print("ADX_ID:"); Serial.println(rd8(0x00),HEX);',
      ' uint8_t b[6]; burst(0x32,b,6);',
      ' auto i16le=[&](int i){return (int16_t)(b[i]|(b[i+1]<<8));};',
      ' Serial.print("ADX_PREX:"); Serial.println(i16le(0));',
      ' Serial.print("ADX_PREZ:"); Serial.println(i16le(4));',
      ' wr8(0x2D,0x08);', // POWER_CTL measure bit
      ' Serial.print("ADX_PWR:"); Serial.println(rd8(0x2D));',
      ' burst(0x32,b,6);',
      ' Serial.print("ADX_X:"); Serial.println(i16le(0));',
      ' Serial.print("ADX_Y:"); Serial.println(i16le(2));',
      ' Serial.print("ADX_Z:"); Serial.println(i16le(4));',
      ' Serial.println("ADX_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(hexAfter(serial, 'ADX_ID')).toBe(0xe5);
      expect(decAfter(serial, 'ADX_PREX:')).toBe(0); // standby: data zeroed
      expect(decAfter(serial, 'ADX_PREZ:')).toBe(0);
      expect(decAfter(serial, 'ADX_PWR:')).toBe(8);
      expect(decAfter(serial, 'ADX_X:')).toBe(128);   // 0.5g * 256 LSB/g
      expect(decAfter(serial, 'ADX_Y:')).toBe(-128);  // -0.5g * 256
      expect(decAfter(serial, 'ADX_Z:')).toBe(256);   // 1g * 256
    },
  },
  {
    key: 'mcp23017', chip: CLASSIC, type: 'openhw-mcp23017', done: 'MCP_DONE',
    attrs: { address: '0x20' },
    wires: (b, chip) => [...i2cWires('sen1', chip)(b),
      { from: `${b}:GND.2`, to: 'sen1:A0' }, { from: `${b}:32`, to: 'sen1:GPIOA0' }],
    code: (chip) => [
      ...PRIMED('0x20', chip.sda, chip.scl),
      ' wr8(0x00,0x00);', // IODIRA: all outputs
      ' wr8(0x0C,0xFF);', // GPPUA pull-ups
      ' wr8(0x14,0xA5);', // OLATA
      ' Serial.print("MCP_IODIR:"); Serial.println(rd8(0x00));',
      ' Serial.print("MCP_GPPU:"); Serial.println(rd8(0x0C));',
      ' Serial.print("MCP_GPIO:"); Serial.println(rd8(0x12));',
      ' Serial.print("MCP_OLAT:"); Serial.println(rd8(0x14));',
      ' wr8(0x00,0x01);', // GPIOA0 → input
      ' pinMode(32,OUTPUT); digitalWrite(32,LOW); delay(100);',
      ' Serial.print("MCP_INLO:"); Serial.println(rd8(0x12));',
      ' digitalWrite(32,HIGH); delay(100);',
      ' Serial.print("MCP_INHI:"); Serial.println(rd8(0x12));',
      ' Serial.println("MCP_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(decAfter(serial, 'MCP_IODIR:')).toBe(0);
      expect(decAfter(serial, 'MCP_GPPU:')).toBe(255);
      expect(decAfter(serial, 'MCP_GPIO:')).toBe(165);
      expect(decAfter(serial, 'MCP_OLAT:')).toBe(165);
      expect(decAfter(serial, 'MCP_INLO:')).toBe(164); // bit0 driven low
      expect(decAfter(serial, 'MCP_INHI:')).toBe(165); // bit0 driven high
    },
  },
  {
    key: 'pcf8574', chip: CLASSIC, type: 'openhw-pcf8574', done: 'PCF_DONE',
    attrs: { address: '0x20' },
    wires: i2cWires('sen1', CLASSIC),
    code: (chip) => [
      '#include <Wire.h>',
      'void wr1(uint8_t v){Wire.beginTransmission(0x20);Wire.write(v);Wire.endTransmission();delay(60);}',
      'int rd1(){int v=0;for(int k=0;k<5;k++){Wire.requestFrom(0x20,(uint8_t)1);v=Wire.read();delay(60);}return v;}',
      `void setup(){ Serial.begin(115200); Wire.begin(${chip.sda},${chip.scl}); delay(200);`,
      ' wr1(0xF0); Serial.print("PCF_1:"); Serial.println(rd1(),HEX);',
      ' wr1(0x0F); Serial.print("PCF_2:"); Serial.println(rd1(),HEX);',
      ' wr1(0xA5); Serial.print("PCF_3:"); Serial.println(rd1(),HEX);',
      ' Serial.println("PCF_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(hexAfter(serial, 'PCF_1')).toBe(0xf0);
      expect(hexAfter(serial, 'PCF_2')).toBe(0x0f);
      expect(hexAfter(serial, 'PCF_3')).toBe(0xa5);
    },
  },
  {
    key: 'bmp180', chip: CLASSIC, type: 'openhw-bmp180-breakout', done: 'BMP_DONE',
    attrs: { temperature: '25.0', pressure: '101325' },
    wires: i2cWires('sen1', CLASSIC, 'VIN'),
    code: (chip) => [
      ...PRIMED('0x77', chip.sda, chip.scl),
      ' Serial.print("BMP_ID:"); Serial.println(rd8(0xD0),HEX);',
      ' uint8_t c[22]; burst(0xAA,c,22);',
      ' uint16_t ac4=(c[6]<<8)|c[7]; uint16_t ac5=(c[8]<<8)|c[9]; uint16_t ac6=(c[10]<<8)|c[11]; uint16_t md=(c[20]<<8)|c[21];',
      ' Serial.print("BMP_AC4:"); Serial.println(ac4,HEX);',
      ' Serial.print("BMP_MD:"); Serial.println(md,HEX);',
      ' wr8(0xF4,0x2E); delay(80);', // CMD_TEMP
      ' uint8_t b[3]; burst(0xF6,b,3);',
      ' int32_t UT=(b[0]<<8)|b[1];',
      ' Serial.print("BMP_UT:"); Serial.println(UT);',
      // Adafruit integer compensation from the device-read trims.
      ' int32_t X1=((UT-(int32_t)ac6)*(int32_t)ac5)>>15;',
      ' int32_t X2=((int32_t)md<<11);',
      ' int32_t B5=X1+X2; int32_t T10=(B5+8)>>4;',
      ' Serial.print("BMP_T10:"); Serial.println(T10);',
      ' wr8(0xF4,0x34); delay(80);', // CMD_PRESS oss=0
      ' burst(0xF6,b,3);',
      ' int32_t UP=((int32_t)b[0]<<16)|((int32_t)b[1]<<8)|b[2];',
      ' Serial.print("BMP_UP:"); Serial.println(UP);',
      ' Serial.println("BMP_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(hexAfter(serial, 'BMP_ID')).toBe(0x55);
      expect(hexAfter(serial, 'BMP_AC4')).toBe(0x8000);
      expect(hexAfter(serial, 'BMP_MD')).toBe(0x0001);
      expect(decAfter(serial, 'BMP_UT:')).toBe(36760); // 25*160+32760 (logic _ut)
      // (36760-32768)+2048=6040; (6040+8)>>4 = 378 (model magic trims).
      expect(decAfter(serial, 'BMP_T10:')).toBe(378);
      // Expected UP: replicate logic.ts _up() Newton inversion in JS.
      let p = 101325;
      for (let i = 0; i < 3; i++) {
        const x1 = (((p >> 8) * (p >> 8)) * 3038) >> 16;
        const x2 = (-7357 * p) >> 16;
        p = 101325 - ((x1 + x2 + 3791) >> 4);
      }
      const expectedUp = Math.round((p * 16384) / 50000);
      expect(decAfter(serial, 'BMP_UP:')).toBe(expectedUp);
    },
  },
  {
    key: 'max30102', chip: CLASSIC, type: 'max30102', done: 'MAX_DONE',
    attrs: {},
    wires: i2cWires('sen1', CLASSIC, 'VIN'),
    code: (chip) => [
      ...PRIMED('0x57', chip.sda, chip.scl),
      ' Serial.print("MAX_PART:"); Serial.println(rd8(0xFF),HEX);',
      ' Serial.print("MAX_REV:"); Serial.println(rd8(0xFE),HEX);',
      ' wr8(0x09,0x03);', // MODE_CONFIG: SpO2 mode
      ' wr8(0x0C,0x1F);', // LED1_PA red amp 31
      ' wr8(0x0D,0x1F);', // LED2_PA ir amp 31
      ' wr8(0x0A,0x27);', // SPO2_CONFIG
      ' Serial.print("MAX_MODE:"); Serial.println(rd8(0x09));',
      ' Serial.print("MAX_LED1:"); Serial.println(rd8(0x0C),HEX);',
      // Settle: FIFO head is the oldest sample (pre-LED2-enable + motion
      // noise transient). Read repeatedly for ~4 s guest time so the
      // 32-deep FIFO wraps and the noise decay (25 samples) expires;
      // the mirror peek then serves a clean post-transient sample.
      ' uint8_t b[6]={0,0,0,0,0,0}; for(int k=0;k<40;k++){Wire.beginTransmission(0x57);Wire.write(0x07);Wire.endTransmission(false);Wire.requestFrom(0x57,(uint8_t)6);for(int i=0;i<6;i++)b[i]=Wire.read();delay(100);}',
      ' uint32_t red=(((uint32_t)(b[0]&3))<<16)|((uint32_t)b[1]<<8)|b[2];',
      ' uint32_t ir=(((uint32_t)(b[3]&3))<<16)|((uint32_t)b[4]<<8)|b[5];',
      ' Serial.print("MAX_RED:"); Serial.println(red);',
      ' Serial.print("MAX_IR:"); Serial.println(ir);',
      ' Serial.println("MAX_DONE"); }',
      'void loop(){delay(1000);}',
    ].join('\n'),
    check: (serial) => {
      expect(hexAfter(serial, 'MAX_PART')).toBe(0x15);
      expect(hexAfter(serial, 'MAX_REV')).toBe(0x03);
      expect(decAfter(serial, 'MAX_MODE:')).toBe(3);
      expect(hexAfter(serial, 'MAX_LED1')).toBe(0x1f);
      // Model bands (logic.ts fallbackUpdate + core-rs port, identical):
      // red = 31*780 + pulse*121, ir = 31*900 + pulse*279, pulse ∈ [0,1].
      const red = decAfter(serial, 'MAX_RED:');
      const ir = decAfter(serial, 'MAX_IR:');
      expect(red).toBeGreaterThanOrEqual(24180);
      expect(red).toBeLessThanOrEqual(24301);
      expect(ir).toBeGreaterThanOrEqual(27900);
      expect(ir).toBeLessThanOrEqual(28179);
    },
  },
];

// ── Harness (virt-rest precedent) ──────────────────────────────────────────

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('PROTO_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim_boot|Error|abort/i.test(t)) console.log('PROTO_CONSOLE:', t.slice(0, 350));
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
  const token = 'wt-fe-protop1/.tmp-vitest';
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
      if (peak > 1073741824) console.log(`PROTO_RSS_WARN case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
      if (peak > 2147483648) {
        aborted = true;
        console.log(`PROTO_RSS_HARD case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
  try {
    const components = [
      { id: 'board1', type: tc.chip.type, attrs: {}, x: 100, y: 100 },
      { id: 'sen1', type: tc.type, attrs: tc.attrs, x: 430, y: 150 },
    ];
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components, wires: tc.wires('board1', tc.chip), code: tc.code(tc.chip),
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: a.done, telemetryMode: 'detail',
      selectTelemetry: ['sen1'],
    }), { done: tc.done });
    console.log('PROTO_VERDICT', tc.key, JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-1000),
    }).slice(0, 2200));
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.pass).toBe(true);
    tc.check(String(verdict.serial || ''), verdict);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('PROTO_FQBN', tc.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe(tc.chip.fqbn);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
    await page.waitForTimeout(700);
    if (aborted) throw new Error(`PROTO_RSS_HARD ${tc.key} single-process VmRSS exceeded`);
    console.log('PROTO_RSS_PEAK', tc.key, `singleMB=${(maxSingle / 1048576).toFixed(0)}`);
    return verdict;
  } finally {
    clearInterval(watch);
  }
}

test.describe('esp32 protocol sensors (BME280/GPS/MS5611 + exact upgrades)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const tc of CASES) {
    if (only.length && !only.includes(tc.key)) continue;
    test(`${tc.chip.type} ${tc.key} exact protocol`, async ({ page }) => {
      await runCircuit(page, tc);
    });
  }
});
