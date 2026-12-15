import { test, expect } from '@playwright/test';

// F401/F411 bus-sketch death bisect: variant bus cells produced ZERO serial
// (guest dies before the first print in setup, after Serial.begin+println).
// Stage markers identify whether Wire globals, SPI globals, or Wire.begin
// is the faulting step on Blackpill F401/F411 engine chips.
async function cell(page, name, code, comps, wires) {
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
  const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), { components: comps, wires, code });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 45000, serialNeedle: 'STAGE_DONE', telemetryMode: 'detail' }));
  console.log(`BISECT ${name} pass=${verdict.pass} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 300))}`);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

const B411 = { id: 'f411', type: 'openhw-stm32f411', attrs: {}, x: 100, y: 100 };

test.describe('F411 bus bisect', () => {
  test.setTimeout(300000);
  test('wire-only stages', async ({ page }) => cell(page, 'wire',
    `#include <Wire.h>
void setup(){Serial.begin(9600);Serial.println("S0");Wire.setSDA(PB7);Serial.println("S1");Wire.setSCL(PB6);Serial.println("S2");Wire.begin();Serial.println("S3");Wire.beginTransmission(0x68);Wire.write(0x00);int e=Wire.endTransmission();Serial.print("S4_E:");Serial.println(e);Serial.println("STAGE_DONE");}
void loop(){delay(1000);}
`, [B411], []));
  test('sd-only stages', async ({ page }) => cell(page, 'sd',
    `#include <SPI.h>
void setup(){Serial.begin(9600);Serial.println("S0");SPI.begin();Serial.println("S1");pinMode(PC_6,OUTPUT);digitalWrite(PC_6,HIGH);for(int i=0;i<10;i++)SPI.transfer(0xFF);Serial.println("S2");Serial.println("STAGE_DONE");}
void loop(){delay(1000);}
`, [B411, { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 300 }],
    [{ from: 'f411:PA7', to: 'sd1:MOSI' }, { from: 'f411:PA6', to: 'sd1:MISO' }, { from: 'f411:PA5', to: 'sd1:SCK' }, { from: 'f411:PC6', to: 'sd1:CS' }, { from: 'f411:3V3', to: 'sd1:VCC' }, { from: 'f411:GND.1', to: 'sd1:GND' }, { from: 'f411:GND.2', to: 'sd1:CD' }]));
  test('spi-only stages', async ({ page }) => cell(page, 'spi',
    `#include <SPI.h>
void setup(){Serial.begin(9600);Serial.println("S0");SPI.begin();Serial.println("S1");SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));Serial.println("S2");pinMode(PA4,OUTPUT);digitalWrite(PA4,LOW);SPI.transfer(0x0C);SPI.transfer(0x01);digitalWrite(PA4,HIGH);Serial.println("S3");Serial.println("STAGE_DONE");}
void loop(){delay(1000);}
`, [B411, { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 450, y: 120 }],
    [{ from: 'f411:PA7', to: 'mx1:DIN' }, { from: 'f411:PA5', to: 'mx1:CLK' }, { from: 'f411:PA4', to: 'mx1:CS' }, { from: 'f411:3V3', to: 'mx1:VCC' }, { from: 'f411:GND.1', to: 'mx1:GND' }]));
});
