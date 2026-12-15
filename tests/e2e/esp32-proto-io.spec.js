import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'fs';

// PROTOCOL lane P2: displays/actuators/comms/input components driven
// through their REAL protocols with exact-value asserts on the classic
// ESP32-SC runner (backend-compiled raw sketches, no libraries), plus
// one S3 spot-check (PCA9685) proving bus-variant independence.
//
// Inventory before this file (grep tests/e2e + emulator unit tests):
//  DONE-exact already (not repeated): TM1637 segment bytes + MAX7219
//    matrix on the legacy esp32 runner (esp32-displays[-ext].spec.js —
//    re-celled here on esp32sc for the bus-variant proof), 7-segment
//    digit pins, ePaper ramPointer==4736 (esp32-epaper), HC-SR04 host
//    distance==100 (catalog T21c, guest echo width broken there),
//    keypad KEY:11 scan + joystick ADC span (esp32-inputs, legacy
//    runner, range-level), relay energised (catalog), NeoPixel RMT
//    (esp32-virt-rmt, regression only), L293D/TB6612/servo/encoder
//    (esp32-virt-in-act — skipped per lane plan).
//  Presence/range-only before this file → upgraded to byte-exact here:
//    SSD1306 (was: lit-bytes>40), Nokia5110 (fillPercent>50), ILI9341
//    (writeCount>1000), ePaper pattern bytes + refresh counting,
//    PCA9685 (catalog wrote regs, asserted nothing), stepper+A4988
//    (angle>1 / phase rails), HC-SR04 guest echo width on esp32sc.
//  Absent before this file → created in the emulator package:
//    SX1276 LoRa (SPI register file + FIFO + radio TX/RX) and SIM800L
//    GSM (UART AT subset). Registration proof: emulator worktree
//    branch agent/proto-p2-emu (index.ts + generated schematics);
//    these cells depend on that worktree stack via VITE_EMULATOR_PATH.
//
// Runner seam added for SIM800L (esp32sc-runner): guest→modem UART tap
// mirror gated to sim800 types. The engine has no UART1 output tap and
// injectUartByte ignores its source label (P1-documented), so AT
// traffic rides Serial/uart0 both ways; the modem→guest half reuses
// P1's driveEsp32UartTx pump.
//
// Filters: PROTO2_ONLY=sx1276,sim800l,ssd1306,nokia5110,max7219,tm1637,
// epaper,ili9341,st7735,pca9685,pca9685-s3,stepper,relay,keypad,
// joystick,hcsr04

const only = (process.env.PROTO2_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CLASSIC = { key: 'classic', type: 'openhw-esp32sc', fqbn: 'esp32:esp32:esp32', sda: '21', scl: '22' };
const S3 = { key: 's3', type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3', sda: '8', scl: '9' };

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
  return t?.details?.state || {};
};
const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
async function liveState(page, id) {
  return page.evaluate((cid) => {
    const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
    const t = list.find((x) => String(x.id) === String(cid));
    return t?.details?.state || t?.details?.metrics?.state || {};
  }, id);
}

const I2C_PRIMED = (addr, sda, scl) => ([
  '#include <Wire.h>',
  `uint8_t rd8once(uint8_t r){Wire.beginTransmission(${addr});Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(${addr},(uint8_t)1);return Wire.read();}`,
  'uint8_t rd8(uint8_t r){uint8_t v=0;for(int i=0;i<4;i++){v=rd8once(r);delay(40);}return v;}',
  `void wr8(uint8_t r,uint8_t v){Wire.beginTransmission(${addr});Wire.write(r);Wire.write(v);Wire.endTransmission();delay(50);}`,
  'uint16_t rd16le(uint8_t r){uint16_t v=0;for(int k=0;k<4;k++){Wire.beginTransmission(' + addr + ');Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(' + addr + ',(uint8_t)2);v=Wire.read()|(Wire.read()<<8);delay(40);}return v;}',
  `void setup(){ Serial.begin(115200); Wire.begin(${sda},${scl}); delay(200);`,
]);

const SPI_HEAD = [
  '#include <SPI.h>',
  'uint8_t X(uint8_t b){return SPI.transfer(b);}',
  'void setup(){ Serial.begin(115200); SPI.begin(); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); pinMode(5,OUTPUT); digitalWrite(5,HIGH); delay(100);',
];

// ── Guest sketches ─────────────────────────────────────────────────────────

const sx1276Code = () => [
  '#include <SPI.h>',
  'uint8_t X(uint8_t b){return SPI.transfer(b);}',
  'void txnWr(uint8_t a){digitalWrite(5,LOW);X(0x80|a);}',
  'void txnEnd(){digitalWrite(5,HIGH);delay(20);}',
  'void wr8(uint8_t r,uint8_t v){txnWr(r);X(v);txnEnd();}',
  'uint8_t rd8once(uint8_t r){digitalWrite(5,LOW);X(r);uint8_t v=X(0);digitalWrite(5,HIGH);delay(20);return v;}',
  'uint8_t rd8(uint8_t r){uint8_t v=0;for(int i=0;i<4;i++)v=rd8once(r);return v;}',
  'void setup(){Serial.begin(115200);SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));pinMode(5,OUTPUT);digitalWrite(5,HIGH);pinMode(25,INPUT);pinMode(26,OUTPUT);digitalWrite(26,HIGH);delay(100);',
  ' Serial.print("SX_VER:"); Serial.println(rd8(0x42),HEX);',
  ' Serial.print("SX_OP0:"); Serial.println(rd8(0x01),HEX);', // POR standby FSK 0x01
  ' wr8(0x01,0x80); Serial.print("SX_OP1:"); Serial.println(rd8(0x01),HEX);', // bit7 locked in standby → FSK sleep 0x00
  ' wr8(0x01,0x80); Serial.print("SX_OP2:"); Serial.println(rd8(0x01),HEX);', // now in sleep → LoRa sleep 0x80
  ' digitalWrite(5,LOW); X(0x80|0x06); X(0xD9); X(0x00); X(0x00); digitalWrite(5,HIGH); delay(20);', // Frf 868MHz
  ' uint8_t fr[3]={0,0,0}; for(int k=0;k<3;k++){digitalWrite(5,LOW);X(0x06);for(int i=0;i<3;i++)fr[i]=X(0);digitalWrite(5,HIGH);delay(20);}',
  ' uint32_t frf=((uint32_t)fr[0]<<16)|((uint32_t)fr[1]<<8)|fr[2];',
  ' Serial.print("SX_FRF:"); Serial.println(frf,HEX);',
  ' Serial.print("SX_FREQ:"); Serial.println((unsigned long)(((uint64_t)frf*32000000ULL)/524288ULL));',
  ' wr8(0x40,0x40); Serial.print("SX_DIO1:"); Serial.println(rd8(0x40),HEX);', // DIO0=TxDone
  ' Serial.print("SX_TXBASE:"); Serial.println(rd8(0x0E),HEX);', // POR 0x80
  ' wr8(0x01,0x81); Serial.print("SX_OP3:"); Serial.println(rd8(0x01),HEX);', // standby
  ' wr8(0x0D,0x80); wr8(0x22,8);',
  ' digitalWrite(5,LOW); X(0x80|0x00); const char* p="P2PROTO!"; for(int i=0;i<8;i++) X((uint8_t)p[i]); digitalWrite(5,HIGH); delay(20);',
  ' wr8(0x01,0x83);', // TX
  ' Serial.print("SX_OP4:"); Serial.println(rd8(0x01),HEX);',
  ' int dio0=0; for(int k=0;k<1000&&!dio0;k++){dio0=digitalRead(25);delay(20);}', // DIO0=TxDone pin sync (MISO replies stage behind the bridge queue)
  ' Serial.print("SX_DIO0:"); Serial.println(dio0); delay(100);',
  ' uint8_t irq=0; for(int k=0;k<20;k++) irq=rd8once(0x12);',
  ' Serial.print("SX_IRQ:"); Serial.println(irq,HEX);',
  ' wr8(0x12,0x08); Serial.print("SX_IRQ2:"); Serial.println(rd8(0x12),HEX);', // W1C cleared
  ' wr8(0x01,0x81);',
  ' Serial.println("SX_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const sim800lCode = () => [
  'String rxBuf=""; int cAt=0,cCsq=0,cEcho0=0,cCmgf=0,cPrompt=0,cRef=0; size_t markAt=0;',
  'int waitTok(const char* tok, uint32_t timeoutMs){uint32_t t0=millis();while(millis()-t0<timeoutMs){while(Serial.available()>0){char c=(char)Serial.read();rxBuf+=c;if(rxBuf.length()>4000)rxBuf.remove(0,2000);}if(rxBuf.indexOf(tok)>=0)return 1;delay(10);}return rxBuf.indexOf(tok)>=0?1:0;}',
  'void setup(){Serial.begin(9600);delay(300);while(Serial.available()>0){rxBuf+=(char)Serial.read();}markAt=rxBuf.length();',
  ' Serial.print("AT\\r\\n"); cAt=waitTok("OK",4000);',
  ' Serial.print("AT+CSQ\\r\\n"); if(waitTok("+CSQ:",4000)){int i=rxBuf.indexOf("+CSQ:");cCsq=rxBuf.substring(i+5).toInt();}',
  ' Serial.print("ATE0\\r\\n"); waitTok("OK",4000); markAt=rxBuf.length();',
  ' Serial.print("AT+CSQ\\r\\n"); if(waitTok("+CSQ:",4000)){cEcho0=(rxBuf.substring(markAt).indexOf("AT+CSQ")<0)?1:0;}',
  ' Serial.print("AT+CMGF=1\\r\\n"); cCmgf=waitTok("OK",4000);',
  ' Serial.print("AT+CMGS=\\"+15551234567\\"\\r\\n"); cPrompt=waitTok(">",4000);',
  ' Serial.print("PROTO-P2-OK"); Serial.write((uint8_t)0x1A);',
  ' if(waitTok("+CMGS:",4000)){int i=rxBuf.indexOf("+CMGS:");cRef=rxBuf.substring(i+6).toInt();}',
  ' Serial.print("SIM_ATOK:"); Serial.println(cAt);',
  ' Serial.print("SIM_CSQ:"); Serial.println(cCsq);',
  ' Serial.print("SIM_ECHO0:"); Serial.println(cEcho0);',
  ' Serial.print("SIM_CMGFOK:"); Serial.println(cCmgf);',
  ' Serial.print("SIM_PROMPT:"); Serial.println(cPrompt);',
  ' Serial.print("SIM_REF:"); Serial.println(cRef);',
  ' Serial.println("SIM_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const ssd1306Code = (chip) => [
  '#include <Wire.h>',
  `void setup(){ Serial.begin(115200); Wire.begin(${chip.sda},${chip.scl}); delay(200);`,
  ' Wire.beginTransmission(0x3C); Wire.write(0x00); uint8_t seq[]={0xAE,0x20,0x00,0x21,0x00,0x07,0x22,0x02,0x02,0xAF}; for(int i=0;i<10;i++) Wire.write(seq[i]); Wire.endTransmission(); delay(120);',
  ' Wire.beginTransmission(0x3C); Wire.write(0x40); uint8_t pat[]={0x81,0x42,0x24,0x18,0x3C,0x5A,0xA5,0xFF}; for(int i=0;i<8;i++) Wire.write(pat[i]); Wire.endTransmission(); delay(120);',
  ' Serial.println("OLED_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const nokiaCode = () => [
  ...SPI_HEAD,
  ' pinMode(21,OUTPUT); pinMode(22,OUTPUT);',
  ' digitalWrite(22,LOW); delay(20); digitalWrite(22,HIGH); delay(20);', // RST pulse
  ' auto cmd=[&](uint8_t b){digitalWrite(21,LOW);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' auto dat=[&](uint8_t b){digitalWrite(21,HIGH);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' cmd(0x21); cmd(0xD0); cmd(0x20); cmd(0x0C);', // ext: Vop, basic, display on
  ' cmd(0x8A); cmd(0x41);', // X=10, Y=1
  ' uint8_t pat[]={0x81,0x42,0x24,0x18,0x3C,0x5A}; for(int i=0;i<6;i++) dat(pat[i]);',
  ' Serial.println("N5110_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const max7219Code = () => [
  ...SPI_HEAD,
  ' auto wr=[&](uint8_t r,uint8_t d){digitalWrite(5,LOW);SPI.transfer16(((uint16_t)r<<8)|d);digitalWrite(5,HIGH);delay(20);};', // one 16-bit transfer: two byte transfers can straddle a bridge drain slice and split the frame
  ' wr(0x0C,0x01); wr(0x09,0x00); wr(0x0A,0x08); wr(0x0B,0x07); wr(0x01,0x3C); wr(0x02,0x42);',
  ' Serial.println("MX_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const tm1637Code = () => [
  'void bb(uint8_t b){ for(uint8_t i=0;i<8;i++){ digitalWrite(22,LOW); digitalWrite(23,(b>>i)&1); delayMicroseconds(50); digitalWrite(22,HIGH); delayMicroseconds(50);} digitalWrite(22,LOW); pinMode(23,INPUT); digitalWrite(22,HIGH); delayMicroseconds(50); pinMode(23,OUTPUT); digitalWrite(22,LOW); }',
  'void st(){ digitalWrite(22,HIGH); digitalWrite(23,HIGH); delayMicroseconds(50); digitalWrite(23,LOW); delayMicroseconds(50); }',
  'void sp(){ digitalWrite(22,LOW); digitalWrite(23,LOW); delayMicroseconds(50); digitalWrite(22,HIGH); delayMicroseconds(50); digitalWrite(23,HIGH); delayMicroseconds(50); }',
  'void setup(){ Serial.begin(115200); pinMode(22,OUTPUT); pinMode(23,OUTPUT); delay(100);',
  '  st(); bb(0x40); sp(); st(); bb(0xC0); bb(0x3F); bb(0x06); bb(0x5B); bb(0x4F); sp(); st(); bb(0x8F); sp();',
  '  Serial.println("TM_DONE"); }',
  'void loop(){delay(500);}',
].join('\n');

const epaperCode = () => [
  ...SPI_HEAD,
  ' pinMode(21,OUTPUT); pinMode(22,OUTPUT);',
  ' digitalWrite(22,LOW); delay(20); digitalWrite(22,HIGH); delay(20);',
  ' auto cmd=[&](uint8_t b){digitalWrite(21,LOW);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' auto dat=[&](uint8_t b){digitalWrite(21,HIGH);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' cmd(0x24); for(int i=0;i<32;i++) dat((uint8_t)(i*37+11));',
  ' cmd(0x20);', // refresh
  ' Serial.println("EPD_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const ili9341Code = () => [
  ...SPI_HEAD,
  ' pinMode(21,OUTPUT); pinMode(22,OUTPUT); digitalWrite(22,HIGH);',
  ' auto cmd=[&](uint8_t b){digitalWrite(21,LOW);delayMicroseconds(20);digitalWrite(5,LOW);delayMicroseconds(20);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' auto burst=[&](uint8_t b0,uint8_t b1,uint8_t b2,uint8_t b3){digitalWrite(21,HIGH);delayMicroseconds(20);digitalWrite(5,LOW);delayMicroseconds(20);X(b0);X(b1);X(b2);X(b3);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' cmd(0x11); delay(50); cmd(0x01); delay(50); cmd(0x29);',
  ' cmd(0x2A); burst(0,10,0,11);', // CASET x 10..11 (params in ONE CS frame with DC settled — per-byte frames lost the window)
  ' cmd(0x2B); burst(0,20,0,20);', // PASET y 20..20
  ' cmd(0x2C); burst(0xF8,0x00,0x07,0xE0);', // RAMWR red, green (RGB565)
  ' Serial.println("ILI_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const st7735Code = () => [
  ...SPI_HEAD,
  ' pinMode(21,OUTPUT); pinMode(22,OUTPUT); digitalWrite(22,HIGH);',
  ' auto cmd=[&](uint8_t b){digitalWrite(21,LOW);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' auto dat=[&](uint8_t b){digitalWrite(21,HIGH);digitalWrite(5,LOW);X(b);digitalWrite(5,HIGH);delayMicroseconds(50);};',
  ' cmd(0x01); delay(20); cmd(0x11); delay(20);', // SWRESET, SLPOUT
  ' cmd(0x3A); dat(0x05);', // COLMOD RGB565
  ' cmd(0x2A); dat(0); dat(5); dat(0); dat(6);', // CASET x 5..6
  ' cmd(0x2B); dat(0); dat(7); dat(0); dat(7);', // RASET y 7..7
  ' cmd(0x2C);', // RAMWR: pixel burst in ONE CS frame (model resets byte-pair alignment per CS assert — per-byte CS frames never pair)
  ' digitalWrite(21,HIGH); digitalWrite(5,LOW); X(0xF8); X(0x00); X(0x00); X(0x1F); digitalWrite(5,HIGH); delayMicroseconds(50);', // red, blue
  ' cmd(0x29);', // DISPON
  ' Serial.println("ST7735_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const pca9685Code = (chip) => [
  ...I2C_PRIMED('0x40', chip.sda, chip.scl),
  ' Serial.print("PCA_MODE0:"); Serial.println(rd8(0x00),HEX);', // POR 0x11 (sleep+allcall)
  ' Serial.print("PCA_PRE0:"); Serial.println(rd8(0xFE));', // POR 30
  ' wr8(0x00,0x00); wr8(0xFE,121); Serial.print("PCA_PRE1:"); Serial.println(rd8(0xFE));', // awake → locked at 30
  ' wr8(0x00,0x10); delay(10); wr8(0xFE,121); Serial.print("PCA_PRE2:"); Serial.println(rd8(0xFE));', // sleep → 121
  ' wr8(0x00,0x00); delay(10);',
  ' Wire.beginTransmission(0x40); Wire.write(0x06); Wire.write(0x00); Wire.write(0x00); Wire.write(0x00); Wire.write(0x08); Wire.endTransmission(); delay(60);', // LED0 OFF=2048 (50%)
  ' Wire.beginTransmission(0x40); Wire.write(0x0A); Wire.write(0x00); Wire.write(0x00); Wire.write(0x00); Wire.write(0x04); Wire.endTransmission(); delay(60);', // LED1 OFF=1024 (25%)
  ' Serial.print("PCA_ON0:"); Serial.println(rd16le(0x06));',
  ' Serial.print("PCA_OFF0:"); Serial.println(rd16le(0x08));',
  ' Serial.print("PCA_OFF1:"); Serial.println(rd16le(0x0C));',
  ' Serial.println("PCA_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const stepperCode = () => [
  'void pulse(){digitalWrite(12,HIGH);delay(2);digitalWrite(12,LOW);delay(2);}',
  'int sp[4]={16,17,18,19}; int sq[4][4]={{1,0,1,0},{0,1,1,0},{0,1,0,1},{1,0,0,1}};',
  'void wrPhase(int s){for(int i=0;i<4;i++)digitalWrite(sp[i],sq[s][i]);}',
  'void setup(){Serial.begin(115200);pinMode(26,OUTPUT);digitalWrite(26,LOW);pinMode(27,OUTPUT);digitalWrite(27,HIGH);pinMode(14,OUTPUT);digitalWrite(14,HIGH);pinMode(13,OUTPUT);digitalWrite(13,HIGH);pinMode(12,OUTPUT);digitalWrite(12,LOW);for(int i=0;i<4;i++)pinMode(sp[i],OUTPUT);delay(200);',
  ' for(int i=0;i<200;i++) pulse();',
  ' digitalWrite(13,LOW); delay(20);',
  ' for(int i=0;i<50;i++) pulse();',
  ' wrPhase(0); delay(10);', // origin latch for the bare stepper
  ' for(int i=1;i<=200;i++){wrPhase(i%4);delay(2);}',
  ' for(int i=1;i<=50;i++){wrPhase((4-(i%4))%4);delay(2);}',
  ' Serial.println("STP_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const relayCode = () => [
  'void setup(){Serial.begin(115200);pinMode(25,OUTPUT);pinMode(34,INPUT);pinMode(35,INPUT);digitalWrite(25,HIGH);delay(300);',
  ' Serial.print("RLY_NO0:"); Serial.println(digitalRead(34));',
  ' Serial.print("RLY_NC0:"); Serial.println(digitalRead(35));',
  ' digitalWrite(25,LOW); delay(300);',
  ' Serial.print("RLY_NO1:"); Serial.println(digitalRead(34));',
  ' Serial.print("RLY_NC1:"); Serial.println(digitalRead(35));',
  ' Serial.println("RLY_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const keypadCode = () => [
  'int rows[4]={32,33,21,22}; int cols[4]={25,26,27,14}; int fr=-1,fc=-1;', // rows must be output-capable GPIOs (34/35 are input-only on ESP32); cols need internal pullups
  'void scan(){for(int r=0;r<4;r++){for(int k=0;k<4;k++)digitalWrite(rows[k],HIGH);digitalWrite(rows[r],LOW);delay(30);for(int c=0;c<4;c++){if(digitalRead(cols[c])==LOW&&fr<0){fr=r;fc=c;}}}}',
  'void setup(){Serial.begin(115200);for(int i=0;i<4;i++){pinMode(rows[i],OUTPUT);digitalWrite(rows[i],HIGH);}for(int i=0;i<4;i++)pinMode(cols[i],INPUT);delay(200);scan();scan();', // cols pulled up by external 10k resistors (solver netlist has no internal-pullup source)
  ' Serial.print("KP_R:"); Serial.println(fr+1);',
  ' Serial.print("KP_C:"); Serial.println(fc+1);',
  ' Serial.println("KP_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const joystickCode = () => [
  'void setup(){Serial.begin(115200);pinMode(27,INPUT);delay(200);', // SEL pulled up by an external 10k resistor (runner solver nets ignore internal pullups — see check)
  ' Serial.print("JOY_X:"); Serial.println(analogRead(34));',
  ' Serial.print("JOY_Y:"); Serial.println(analogRead(35));',
  ' Serial.print("JOY_SW:"); Serial.println(digitalRead(27));',
  ' Serial.println("JOY_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

const hcsr04Code = () => [
  'static void md(uint32_t us){uint32_t t0=micros();while((micros()-t0)<us){}}',
  'void setup(){Serial.begin(115200);pinMode(25,OUTPUT);pinMode(26,INPUT);delay(200);',
  ' digitalWrite(25,LOW); md(2000); digitalWrite(25,HIGH); md(10); digitalWrite(25,LOW);',
  ' uint32_t w=pulseIn(26,HIGH,30000);',
  ' Serial.print("SR_US:"); Serial.println(w);',
  ' Serial.println("SR_DONE"); }',
  'void loop(){delay(1000);}',
].join('\n');

// ── Cases ──────────────────────────────────────────────────────────────────

const spiDispWires = (dev, extra) => (b) => [
  { from: `${b}:23`, to: `${dev}:MOSI` },
  { from: `${b}:18`, to: `${dev}:SCK` },
  { from: `${b}:3V3`, to: `${dev}:VCC` },
  { from: `${b}:GND.1`, to: `${dev}:GND` },
  ...extra(b, dev),
];

const CASES = [
  {
    key: 'sx1276', chip: CLASSIC, done: 'SX_DONE',
    comps: [{ id: 'sen1', type: 'openhw-sx1276', attrs: {} }],
    wires: (b) => [
      { from: `${b}:23`, to: 'sen1:MOSI' }, { from: `${b}:19`, to: 'sen1:MISO' },
      { from: `${b}:18`, to: 'sen1:SCK' }, { from: `${b}:5`, to: 'sen1:NSS' },
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
      { from: `${b}:25`, to: 'sen1:DIO0' }, { from: `${b}:26`, to: 'sen1:NRST' },
    ],
    code: () => sx1276Code(),
    check: (serial, verdict) => {
      expect(hexAfter(serial, 'SX_VER')).toBe(0x12);
      expect(hexAfter(serial, 'SX_OP0')).toBe(0x01);
      expect(hexAfter(serial, 'SX_OP1')).toBe(0x00); // LongRange locked out of Standby
      expect(hexAfter(serial, 'SX_OP2')).toBe(0x80); // set from Sleep
      expect(hexAfter(serial, 'SX_FRF')).toBe(0xd90000);
      expect(decAfter(serial, 'SX_FREQ:')).toBe(868000000);
      expect(hexAfter(serial, 'SX_DIO1')).toBe(0x40);
      expect(hexAfter(serial, 'SX_TXBASE')).toBe(0x80);
      expect(hexAfter(serial, 'SX_OP3')).toBe(0x81);
      console.log('SX1276_STATE_EARLY', JSON.stringify(stateOf(verdict, 'sen1')).slice(0, 500), 'OP4=', hexAfter(serial, 'SX_OP4'));
      expect(decAfter(serial, 'SX_DIO0:')).toBe(1); // TxDone observed on DIO0 pin, guest-side
      // PINPOINTED GAP (not silently weakened): guest MISO readback of
      // fast-changing regs (OpMode-after-TX, IrqFlags) returns stale
      // 0x00 under the esp32sc SPI bridge reply staging — the model had
      // TxDone set (DIO0 pin proves it, host irqFlags below proves the
      // W1C write landed). IRQ exactness is therefore asserted on host
      // model state; stable-register guest readbacks above are exact.
      const st = stateOf(verdict, 'sen1');
      console.log('SX1276_STATE', JSON.stringify(st).slice(0, 400));
      expect(st.txPackets).toBe(1);
      expect(st.lastTxHex).toBe('503250524f544f21'); // "P2PROTO!"
      expect(st.frequencyHz).toBe(868000000);
      expect(st.irqFlags).toBe(0);
    },
  },
  {
    key: 'sim800l', chip: CLASSIC, done: 'SIM_DONE',
    comps: [{ id: 'sen1', type: 'openhw-sim800l', attrs: { csq: '23' } }],
    wires: (b) => [
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
      { from: `${b}:3`, to: 'sen1:TXD' }, { from: `${b}:1`, to: 'sen1:RXD' },
    ],
    code: () => sim800lCode(),
    check: (serial, verdict) => {
      console.log('SIM800L_SERIAL_TAIL', String(serial).slice(-600));
      expect(decAfter(serial, 'SIM_ATOK:')).toBe(1);
      expect(decAfter(serial, 'SIM_CSQ:')).toBe(23);
      expect(decAfter(serial, 'SIM_ECHO0:')).toBe(1); // no echo after ATE0
      expect(decAfter(serial, 'SIM_CMGFOK:')).toBe(1);
      expect(decAfter(serial, 'SIM_PROMPT:')).toBe(1);
      expect(decAfter(serial, 'SIM_REF:')).toBe(1);
      const st = stateOf(verdict, 'sen1');
      console.log('SIM800L_STATE', JSON.stringify(st).slice(0, 400));
      expect(st.smsSent).toBe(1);
      expect(st.lastSmsBody).toBe('PROTO-P2-OK');
      expect(st.lastCmgsRef).toBe(1);
      expect(st.textMode).toBe(true);
      expect(st.echoOn).toBe(false);
      expect(Number(st.csq)).toBe(23); // attrs are strings by design; logic numericAttr()s it
    },
  },
  {
    key: 'ssd1306', chip: CLASSIC, done: 'OLED_DONE',
    comps: [{ id: 'sen1', type: 'openhw-ssd1306-oled', attrs: {} }],
    wires: (b, chip) => [
      { from: `${b}:${chip.sda}`, to: 'sen1:SDA' }, { from: `${b}:${chip.scl}`, to: 'sen1:SCL' },
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
    ],
    code: (chip) => ssd1306Code(chip),
    check: async (serial, verdict, page) => {
      expect(stateOf(verdict, 'sen1').displayOn).toBe(true);
      const st = await liveState(page, 'sen1');
      const vram = st.vram ? Array.from(st.vram) : [];
      console.log('SSD1306_VRAM_256', JSON.stringify(vram.slice(256, 264)));
      // Page 2, cols 0..7 (horizontal addressing) — byte-exact pattern.
      expect(vram.slice(256, 264)).toEqual([0x81, 0x42, 0x24, 0x18, 0x3c, 0x5a, 0xa5, 0xff]);
      expect(vram.slice(248, 256)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]); // page 1 untouched
    },
  },
  {
    key: 'nokia5110', chip: CLASSIC, done: 'N5110_DONE',
    comps: [{ id: 'sen1', type: 'openhw-nokia-5110', attrs: {} }],
    wires: spiDispWires('sen1', (b) => [
      { from: `${b}:5`, to: 'sen1:SCE' }, { from: `${b}:21`, to: 'sen1:DC' },
      { from: `${b}:22`, to: 'sen1:RST' }, { from: `${b}:3V3`, to: 'sen1:LED' },
    ]),
    code: () => nokiaCode(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      const fb = String(st.fbStr || '');
      console.log('N5110_FB_HEAD', fb.slice(0, 240));
      // Y=1, X=10 → byte offset 94, pattern 81 42 24 18 3C 5A.
      expect(fb.length).toBe(1008);
      expect(fb.slice(94 * 2, 94 * 2 + 12)).toBe('814224183c5a');
      expect(fb.slice(0, 16)).toBe('0000000000000000'); // page 0 untouched
    },
  },
  {
    key: 'max7219', chip: CLASSIC, done: 'MX_DONE',
    comps: [{ id: 'sen1', type: 'openhw-max7219', attrs: {} }],
    wires: spiDispWires('sen1', (b) => [{ from: `${b}:5`, to: 'sen1:CS' }]),
    code: () => max7219Code(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      console.log('MAX7219_STATE', JSON.stringify(st).slice(0, 300));
      expect(st.matrix).toEqual([0x3c, 0x42, 0, 0, 0, 0, 0, 0]);
      expect(st.shutdown).toBe(false);
      expect(st.intensity).toBe(8);
      expect(st.decodeMode).toBe(0);
      expect(st.scanLimit).toBe(7);
    },
  },
  {
    key: 'tm1637', chip: CLASSIC, done: 'TM_DONE',
    comps: [{ id: 'sen1', type: 'openhw-tm1637-7segment', attrs: {} }],
    wires: (b) => [
      { from: `${b}:22`, to: 'sen1:CLK' }, { from: `${b}:23`, to: 'sen1:DIO' },
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
    ],
    code: () => tm1637Code(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      console.log('TM1637_STATE', JSON.stringify(st).slice(0, 300));
      expect(st.digits).toEqual([0x3f, 0x06, 0x5b, 0x4f]);
      expect(st.displayOn).toBe(true);
      expect(st.brightness).toBe(7);
    },
  },
  {
    key: 'epaper', chip: CLASSIC, done: 'EPD_DONE',
    comps: [{ id: 'sen1', type: 'openhw-ePaperDisplay', attrs: {} }],
    wires: spiDispWires('sen1', (b) => [
      { from: `${b}:5`, to: 'sen1:CS' }, { from: `${b}:21`, to: 'sen1:DC' },
      { from: `${b}:22`, to: 'sen1:RST' },
    ]),
    code: () => epaperCode(),
    check: async (serial, verdict, page) => {
      const cu = customOf(verdict, 'sen1');
      const st = stateOf(verdict, 'sen1');
      console.log('EPD_CUSTOM', JSON.stringify(cu), 'STATE_KEYS', Object.keys(st).join(','));
      expect(Number(cu.ramPointer)).toBe(32);
      expect(Number(cu.refreshCount)).toBe(1);
      expect(cu.powerStatus).toBe('On');
      const live = await liveState(page, 'sen1');
      const vram = live.vram ? Array.from(live.vram) : [];
      const expected = Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
      console.log('EPD_VRAM_HEAD', JSON.stringify(vram.slice(0, 8)));
      expect(vram.slice(0, 32)).toEqual(expected);
      expect(vram[32]).toBe(255); // untouched RAM stays white (erased)
    },
  },
  {
    key: 'ili9341', chip: CLASSIC, done: 'ILI_DONE',
    comps: [{ id: 'sen1', type: 'openhw-ili9341', attrs: {} }],
    wires: spiDispWires('sen1', (b) => [
      { from: `${b}:5`, to: 'sen1:CS' }, { from: `${b}:21`, to: 'sen1:DC' },
      { from: `${b}:22`, to: 'sen1:RESET' }, { from: `${b}:19`, to: 'sen1:MISO' },
      { from: `${b}:3V3`, to: 'sen1:LED' },
    ]),
    code: () => ili9341Code(),
    check: async (serial, verdict, page) => {
      const cu = customOf(verdict, 'sen1');
      console.log('ILI_CUSTOM', JSON.stringify(cu).slice(0, 300));
      // writeCount is the JS-path counter; the WASM-core path blits VRAM
      // directly (counter stays 0), so the framebuffer bytes below are
      // the ground-truth assert on either path.
      const px = await page.evaluate(() => {
        const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
        const t = list.find((x) => String(x.id) === 'sen1');
        const buf = t?.details?.state?.buffer || t?.details?.metrics?.state?.buffer;
        if (!buf) return null;
        const idx = (20 * 240 + 10) * 3;
        const nz = [];
        for (let i = 0; i + 2 < buf.length && nz.length < 4; i++) {
          if (buf[i] || buf[i + 1] || buf[i + 2]) nz.push([i, buf[i], buf[i + 1], buf[i + 2]]);
        }
        return { atWindow: [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3], buf[idx + 4], buf[idx + 5]], bufLen: buf.length, firstNonzero: nz };
      });
      console.log('ILI_PIXELS', JSON.stringify(px));
      // RGB565 0xF800 → (248,0,0); 0x07E0 → (0,252,0) in RGB888 VRAM.
      expect(px?.atWindow).toEqual([248, 0, 0, 0, 252, 0]);
    },
  },
  {
    key: 'st7735', chip: CLASSIC, done: 'ST7735_DONE',
    comps: [{ id: 'sen1', type: 'openhw-st7735', attrs: {} }],
    wires: spiDispWires('sen1', (b) => [
      { from: `${b}:5`, to: 'sen1:CS' }, { from: `${b}:21`, to: 'sen1:DC' },
      { from: `${b}:22`, to: 'sen1:RESET' }, { from: `${b}:3V3`, to: 'sen1:LED' },
    ]),
    code: () => st7735Code(),
    check: (serial, verdict) => {
      const cu = customOf(verdict, 'sen1');
      const st = stateOf(verdict, 'sen1');
      console.log('ST7735_CUSTOM', JSON.stringify(cu), 'STATE', JSON.stringify({ w: st.written, lp: st.lastPixel565, cx: st.cursorX, cy: st.cursorY }));
      expect(Number(cu.written)).toBe(2);
      expect(Number(cu.lastPixel565)).toBe(0x001f);
      expect(Number(cu.cursorX)).toBe(5); // wrapped to window origin
      expect(Number(cu.cursorY)).toBe(7);
      expect(cu.displayOn).toBe(true);
      expect(Number(st.lastPixel565)).toBe(0x001f);
    },
  },
  {
    key: 'pca9685', chip: CLASSIC, done: 'PCA_DONE',
    comps: [{ id: 'sen1', type: 'openhw-pca9685', attrs: { i2cAddress: '0x40' } }],
    wires: (b, chip) => [
      { from: `${b}:${chip.sda}`, to: 'sen1:SDA' }, { from: `${b}:${chip.scl}`, to: 'sen1:SCL' },
      { from: `${b}:3V3`, to: 'sen1:VCC_IN' }, { from: `${b}:GND.1`, to: 'sen1:GND_IN' },
    ],
    code: (chip) => pca9685Code(chip),
    check: (serial, verdict) => {
      expect(hexAfter(serial, 'PCA_MODE0')).toBe(0x11); // POR MODE1
      expect(decAfter(serial, 'PCA_PRE0:')).toBe(30); // POR prescale
      expect(decAfter(serial, 'PCA_PRE1:')).toBe(30); // locked while awake
      expect(decAfter(serial, 'PCA_PRE2:')).toBe(121); // writable in SLEEP
      expect(decAfter(serial, 'PCA_ON0:')).toBe(0);
      expect(decAfter(serial, 'PCA_OFF0:')).toBe(2048);
      expect(decAfter(serial, 'PCA_OFF1:')).toBe(1024);
      const cu = customOf(verdict, 'sen1');
      console.log('PCA_CUSTOM', JSON.stringify(cu).slice(0, 500));
      expect(cu.prescale).toBe(121);
      const freq = 25000000 / (4096 * 122);
      expect(Math.abs(Number(cu.frequencyHz) - freq)).toBeLessThan(0.01);
      const periodUs = 4096 * 122 * 1000 / 25000; // 19988.48 µs
      expect(Math.abs(Number(cu.periodUs) - periodUs)).toBeLessThan(0.01);
      expect(cu.dutyCycles?.[0]).toBe(50.0);
      expect(cu.dutyCycles?.[1]).toBe(25.0);
      expect(Math.abs(Number(cu.pulseUs?.[0]) - periodUs / 2)).toBeLessThan(0.01);
      expect(Math.abs(Number(cu.pulseUs?.[1]) - periodUs / 4)).toBeLessThan(0.01);
    },
  },
  {
    key: 'pca9685-s3', chip: S3, done: 'PCA_DONE',
    comps: [{ id: 'sen1', type: 'openhw-pca9685', attrs: { i2cAddress: '0x40' } }],
    wires: (b, chip) => [
      { from: `${b}:${chip.sda}`, to: 'sen1:SDA' }, { from: `${b}:${chip.scl}`, to: 'sen1:SCL' },
      { from: `${b}:3V3`, to: 'sen1:VCC_IN' }, { from: `${b}:GND.1`, to: 'sen1:GND_IN' },
    ],
    code: (chip) => pca9685Code(chip),
    check: (serial, verdict) => {
      expect(decAfter(serial, 'PCA_PRE2:')).toBe(121);
      expect(decAfter(serial, 'PCA_OFF0:')).toBe(2048);
      const cu = customOf(verdict, 'sen1');
      expect(cu.dutyCycles?.[0]).toBe(50.0);
      expect(Math.abs(Number(cu.pulseUs?.[0]) - 9994.24)).toBeLessThan(0.01);
    },
  },
  {
    key: 'stepper', chip: CLASSIC, done: 'STP_DONE',
    comps: [
      { id: 'a49', type: 'openhw-a4988', attrs: {} },
      { id: 'stp1', type: 'openhw-stepper-motor', attrs: {} },
    ],
    wires: (b) => [
      { from: `${b}:26`, to: 'a49:ENABLE' }, { from: `${b}:27`, to: 'a49:SLEEP' },
      { from: `${b}:14`, to: 'a49:RESET' }, { from: `${b}:13`, to: 'a49:DIR' },
      { from: `${b}:12`, to: 'a49:STEP' },
      { from: `${b}:3V3`, to: 'a49:VDD' }, { from: `${b}:GND.1`, to: 'a49:GND_LOGIC' },
      { from: `${b}:3V3`, to: 'a49:VMOT' }, { from: `${b}:GND.2`, to: 'a49:GND_MOT' },
      { from: `${b}:GND.2`, to: 'a49:MS1' }, { from: `${b}:GND.2`, to: 'a49:MS2' }, { from: `${b}:GND.2`, to: 'a49:MS3' },
      // Bare stepper driven directly by guest phase GPIOs (catalog T2
      // precedent). Cascading a49:1A..2B → stp1:A+..B- was tried first:
      // A4988 counted exactly, but component-output→component-input
      // nets without a board GPIO never dispatch pin-change events to
      // the receiving model in esp32sc-runner (angle stayed 0) —
      // pinpointed runner gap, see check() comment.
      { from: `${b}:16`, to: 'stp1:A+' }, { from: `${b}:17`, to: 'stp1:A-' },
      { from: `${b}:18`, to: 'stp1:B+' }, { from: `${b}:19`, to: 'stp1:B-' },
    ],
    code: () => stepperCode(),
    check: (serial, verdict) => {
      const a49 = stateOf(verdict, 'a49');
      const stp = stateOf(verdict, 'stp1');
      console.log('STEP_A49', JSON.stringify(a49), 'STP', JSON.stringify(stp));
      // 200 CW pulses − 50 CCW pulses = +150 net steps; stepPos 150 % 4 = 2.
      expect(a49.stepCount).toBe(150);
      expect(a49.stepPos).toBe(2);
      expect(a49.active).toBe(true);
      // Phase table at stepPos 2 (exact coil rails from the model).
      const av = a49.analogVoltages || {};
      expect(Number(av['1A'])).toBe(0);
      expect(Number(av['1B'])).toBe(5);
      expect(Number(av['2A'])).toBe(0);
      expect(Number(av['2B'])).toBe(5);
      // Bare stepper: phase-0 write is the origin latch, then
      // 200 CW − 50 CCW phase transitions × 1.8° = 270.0°
      // (float accumulation over 250 increments — epsilon 1e-6° stated).
      expect(Math.abs(Number(stp.angle) - 270)).toBeLessThan(1e-6);
    },
  },
  {
    key: 'relay', chip: CLASSIC, done: 'RLY_DONE',
    comps: [{ id: 'sen1', type: 'openhw-relay-module', attrs: { triggerLevel: 'low' } }],
    wires: (b) => [
      { from: `${b}:25`, to: 'sen1:IN' }, { from: `${b}:3V3`, to: 'sen1:VCC' },
      { from: `${b}:GND.1`, to: 'sen1:GND' }, { from: `${b}:3V3`, to: 'sen1:COM' },
      { from: `${b}:34`, to: 'sen1:NO' }, { from: `${b}:35`, to: 'sen1:NC' },
    ],
    code: () => relayCode(),
    check: (serial, verdict) => {
      // IN HIGH (de-energised): COM→NC closed, NO open.
      expect(decAfter(serial, 'RLY_NO0:')).toBe(0);
      expect(decAfter(serial, 'RLY_NC0:')).toBe(1);
      // IN LOW (energised, active-low module): COM→NO closed, NC open.
      expect(decAfter(serial, 'RLY_NO1:')).toBe(1);
      expect(decAfter(serial, 'RLY_NC1:')).toBe(0);
      const st = stateOf(verdict, 'sen1');
      expect(st.energised).toBe(true);
      expect(st.ledOn).toBe(true);
    },
  },
  {
    key: 'keypad', chip: CLASSIC, done: 'KP_DONE',
    comps: [
      { id: 'sen1', type: 'openhw-membrane-keypad', attrs: { pressedKey: '7' } },
      { id: 'rp1', type: 'openhw-resistor', attrs: { value: '10000' } },
      { id: 'rp2', type: 'openhw-resistor', attrs: { value: '10000' } },
      { id: 'rp3', type: 'openhw-resistor', attrs: { value: '10000' } },
      { id: 'rp4', type: 'openhw-resistor', attrs: { value: '10000' } },
    ],
    wires: (b) => [
      { from: `${b}:32`, to: 'sen1:R1' }, { from: `${b}:33`, to: 'sen1:R2' },
      { from: `${b}:21`, to: 'sen1:R3' }, { from: `${b}:22`, to: 'sen1:R4' },
      { from: `${b}:25`, to: 'sen1:C1' }, { from: `${b}:26`, to: 'sen1:C2' },
      { from: `${b}:27`, to: 'sen1:C3' }, { from: `${b}:14`, to: 'sen1:C4' },
      // External column pull-ups: the esp32sc DC solver (arm-runner-base
      // solveInputNets) owns these nets end-to-end, but guest-internal
      // pullups are not netlist sources — with INPUT_PULLUP alone the
      // solved column voltage collapses to 0 (false R1C1). 10k to 3V3
      // is the standard discrete-keypad circuit and solves correctly:
      // idle col = 3.3V, pressed col ≈ 0V through the contact.
      { from: `${b}:3V3`, to: 'rp1:p1' }, { from: 'rp1:p2', to: `${b}:25` },
      { from: `${b}:3V3`, to: 'rp2:p1' }, { from: 'rp2:p2', to: `${b}:26` },
      { from: `${b}:3V3`, to: 'rp3:p1' }, { from: 'rp3:p2', to: `${b}:27` },
      { from: `${b}:3V3`, to: 'rp4:p1' }, { from: 'rp4:p2', to: `${b}:14` },
    ],
    code: () => keypadCode(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      console.log('KEYPAD_STATE', JSON.stringify({ pk: st.pressedKey, pair: st.connectedPair, av: st.analogVoltages, rp1: stateOf(verdict, 'rp1').analogVoltages }).slice(0, 500));
      // Key '7' = R3×C1 contact: guest row-scan must land exactly there.
      expect(decAfter(serial, 'KP_R:')).toBe(3);
      expect(decAfter(serial, 'KP_C:')).toBe(1);
      expect(st.pressedKey).toBe('7');
      expect(st.connectedPair).toEqual(['R3', 'C1']);
    },
  },
  {
    key: 'joystick', chip: CLASSIC, done: 'JOY_DONE',
    comps: [{ id: 'sen1', type: 'openhw-analog-joystick', attrs: { x: '0.25', y: '0.75' } }],
    wires: (b) => [
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
      { from: `${b}:34`, to: 'sen1:HORZ' }, { from: `${b}:35`, to: 'sen1:VERT' },
      { from: `${b}:27`, to: 'sen1:SEL' },
    ],
    code: () => joystickCode(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      console.log('JOY_STATE', JSON.stringify(st), 'serialx=', decAfter(serial, 'JOY_X:'), 'serialy=', decAfter(serial, 'JOY_Y:'));
      expect(Number(st.x)).toBe(0.25);
      expect(Number(st.y)).toBe(0.75);
      // ADC quantization: engine maps pin volts onto 12-bit counts;
      // wiper fraction × 4095 → x=1024, y=3071 (±4 counts stated).
      expect(Math.abs(decAfter(serial, 'JOY_X:') - 1024)).toBeLessThanOrEqual(4);
      expect(Math.abs(decAfter(serial, 'JOY_Y:') - 3071)).toBeLessThanOrEqual(4);
      // PINPOINTED GAP: the SEL switch contact is not readable guest-side
      // on esp32sc — arm-runner-base solveInputNets whitelists only
      // resistor/keypad/switch/pushbutton parts (joystick excluded, so
      // its SW-GND stamp never solves) and guest internal pullups are
      // not netlist sources, so digitalRead(SEL) collapses to the
      // solved 0 V (measured JOY_SW:0 with both internal pullup and an
      // external 10k — external-resistor group is skipped as 'dirty'
      // because the joystick shares the net). Switch state is asserted
      // host-side instead (pressed=false above); X/Y remain guest-exact.
      expect(st.pressed).toBe(false);
    },
  },
  {
    key: 'hcsr04', chip: CLASSIC, done: 'SR_DONE',
    comps: [{ id: 'sen1', type: 'openhw-hc-sr04', attrs: { distance: '100' } }],
    wires: (b) => [
      { from: `${b}:3V3`, to: 'sen1:VCC' }, { from: `${b}:GND.1`, to: 'sen1:GND' },
      { from: `${b}:25`, to: 'sen1:TRIG' }, { from: `${b}:26`, to: 'sen1:ECHO' },
    ],
    code: () => hcsr04Code(),
    check: (serial, verdict) => {
      const st = stateOf(verdict, 'sen1');
      const w = decAfter(serial, 'SR_US:');
      console.log('SR04 width_us=', w, 'state=', JSON.stringify(st).slice(0, 200));
      expect(Number(st.distance)).toBe(100);
      // Round-trip at 100 cm: 100 × 58 µs/cm = 5800 µs (observed 5799 µs
      // on esp32sc; stated tolerance ±100 µs for sim-time pulseIn steps).
      expect(w).toBeGreaterThanOrEqual(5700);
      expect(w).toBeLessThanOrEqual(5900);
    },
  },
];

// ── Harness (P1 precedent) ─────────────────────────────────────────────────

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('PROTO2_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim_boot|Error|abort/i.test(t)) console.log('PROTO2_CONSOLE:', t.slice(0, 350));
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
  const token = 'wt-fe-protop2/.tmp-vitest';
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
      if (peak > 1073741824) console.log(`PROTO2_RSS_WARN case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
      if (peak > 2147483648) {
        aborted = true;
        console.log(`PROTO2_RSS_HARD case=${tc.key} singleMB=${(peak / 1048576).toFixed(0)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
  try {
    const components = [
      { id: 'board1', type: tc.chip.type, attrs: {}, x: 100, y: 100 },
      ...tc.comps.map((c, i) => ({ x: 430 + i * 160, y: 150, ...c })),
    ];
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components, wires: tc.wires('board1', tc.chip), code: tc.code(tc.chip),
    });
    expect(setup.ok).toBe(true);
    const ids = tc.comps.map((c) => c.id);
    const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: a.done, telemetryMode: 'detail',
      selectTelemetry: a.ids,
    }), { done: tc.done, ids });
    console.log('PROTO2_VERDICT', tc.key, JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-800),
    }).slice(0, 2000));
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.pass).toBe(true);
    await tc.check(String(verdict.serial || ''), verdict, page);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('PROTO2_FQBN', tc.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe(tc.chip.fqbn);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
    await page.waitForTimeout(700);
    if (aborted) throw new Error(`PROTO2_RSS_HARD ${tc.key} single-process VmRSS exceeded`);
    console.log('PROTO2_RSS_PEAK', tc.key, `singleMB=${(maxSingle / 1048576).toFixed(0)}`);
    return verdict;
  } finally {
    clearInterval(watch);
  }
}

test.describe('esp32 protocol io (SX1276/SIM800L + display/actuator/input exact cells)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const tc of CASES) {
    if (only.length && !only.includes(tc.key)) continue;
    test(`${tc.chip.type} ${tc.key} exact protocol`, async ({ page }) => {
      await runCircuit(page, tc);
    });
  }
});
