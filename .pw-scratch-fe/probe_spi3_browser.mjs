// Custom spi3-readback browser probe (item-8 diagnosis): same circuit/sketch
// as tests/e2e/stm32f4-components.spec.js batch 'spi3-readback', but captures
// ALL page+worker console (the spec filters) and prints verdict telemetry.
import { chromium } from '@playwright/test';

const BASE = process.env.PW_BASE_URL || 'http://localhost:5219';
const C = (id, type) => ({ id, type, attrs: {}, x: 100, y: 100 });
const W = (a, b) => ({ from: `f41:${a}`, to: b });
const V3 = '3V3', G1 = 'GND';

const comps = [
  { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 60, y: 100 },
  C('mf', 'openhw-mfrc522'), C('nrf', 'openhw-nrf24l01'), C('cc', 'openhw-cc1101'), C('sd', 'openhw-sd-card'), C('m3k', 'openhw-mcp3008'),
];
const wires = [
  W('PA6', 'mf:MISO'), W('PA7', 'mf:MOSI'), W('PA5', 'mf:SCK'), W('PA4', 'mf:SDA'), W('PB12', 'mf:RST'), W(V3, 'mf:3V3'), W(G1, 'mf:GND'),
  W('PA6', 'nrf:MISO'), W('PA7', 'nrf:MOSI'), W('PA5', 'nrf:SCK'), W('PB13', 'nrf:CSN'), W('PB14', 'nrf:CE'), W(V3, 'nrf:VCC'), W(G1, 'nrf:GND'),
  W('PA6', 'cc:MISO'), W('PA7', 'cc:MOSI'), W('PA5', 'cc:SCK'), W('PB15', 'cc:CSN'), W(V3, 'cc:VCC'), W(G1, 'cc:GND'),
  W('PA6', 'sd:MISO'), W('PA7', 'sd:MOSI'), W('PA5', 'sd:SCK'), W('PC6', 'sd:CS'), W(V3, 'sd:VCC'), W(G1, 'sd:GND'), W(G1, 'sd:CD'),
  W('PA5', 'm3k:CLK'), W('PA7', 'm3k:DIN'), W('PA6', 'm3k:DOUT'), W('PC7', 'm3k:CS'), W(V3, 'm3k:VDD'), W(V3, 'm3k:VREF'), W(G1, 'm3k:GND'),
];
const code = `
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
`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/api/compile**', (route) => route.abort());
const page = await context.newPage();
const dbg = [];
const onMsg = (src) => (m) => { const t = m.text(); if (t.includes('NRFDBG')) dbg.push(`[${src}] ${t}`); };
page.on('console', onMsg('page'));
page.on('worker', (w) => w.on('console', onMsg('worker')));
page.on('pageerror', (e) => console.log('[pageerror]', String(e.message).slice(0, 300)));
await page.addInitScript(() => {
  window.localStorage.setItem('openhw-tour-completed', 'true');
  window.localStorage.setItem('openhw.compiler.mode', 'browser');
});
await page.goto(BASE + '/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
await page.waitForTimeout(10000);
const attempt = async () => {
  const s = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), { components: comps, wires, code, librariesTxt: '' });
  console.log('[setup]', JSON.stringify(s).slice(0, 300));
  return page.evaluate((a) => window.OpenHWE2E.run(a), {
    forMs: 120000, serialNeedle: 'SPI3_DONE', selectTelemetry: ['mf', 'nrf', 'cc', 'sd', 'm3k'], telemetryMode: 'detail', events: [],
  });
};
let verdict;
try {
  verdict = await attempt();
} catch (err) {
  console.log('[recover]', String(err.message).slice(0, 150));
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(8000);
  verdict = await attempt();
}
console.log('[verdict.pass]', verdict.pass, 'reasons=', JSON.stringify(verdict.reasons || []).slice(0, 300));
console.log('[serial]', JSON.stringify(String(verdict.serial || '').slice(0, 600)));
console.log('[telemetry nrf]', JSON.stringify(((verdict.telemetry || []).find((t) => t.id === 'nrf') || {})));
console.log('[telemetry mf]', JSON.stringify(((verdict.telemetry || []).find((t) => t.id === 'mf') || {})).slice(0, 400));
for (const l of dbg) console.log(l);
await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
await browser.close();
console.log('[done]', dbg.length ? 'DBG_LINES_ABOVE' : 'NO_DBG_LINES');
