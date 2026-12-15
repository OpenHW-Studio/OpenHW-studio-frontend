import { test, expect } from '@playwright/test';

// F429 default-Wire bus seating: DISCO_F429ZI variant routes Arduino Wire
// to PA8(SCL)/PC9(SDA) = I2C3 (no Wire.setSDA/SCL calls in this sketch).
// The runner seats tap specs + regfiles on I2C1 AND its chip-default bus
// (I2C3 on stm32f429), so a default-Wire sketch must reach the DS1307 on
// I2C3 exactly like the explicit-PB6/PB7 variant-spec bus sketch reaches
// it on I2C1. Guards the B-lane seating fix (SPI5/I2C3 on DISCO_F429ZI).
test.describe('STM32F429 default Wire (I2C3) DS1307', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
  });

  test('default Wire pins PA8/PC9 reach RTC on I2C3', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(8000);
    const code = [
      '#include <Wire.h>',
      'uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}',
      'void setup(){Serial.begin(9600);Serial.println("I3_RDY");',
      'Wire.begin();',
      'Wire.beginTransmission(0x68);Wire.write(0x00);Wire.write(0x56);Wire.write(0x34);Wire.write(0x12);Wire.write(0x01);Wire.write(0x01);Wire.write(0x01);Wire.write(0x24);Wire.endTransmission();delay(60);',
      'Wire.beginTransmission(0x68);Wire.write(0x00);Wire.endTransmission(false);Wire.requestFrom(0x68,(uint8_t)7);',
      'int s=bcd(Wire.read()),m=bcd(Wire.read()),h=bcd(Wire.read());Wire.read();',
      'int d=bcd(Wire.read()),mo=bcd(Wire.read()),y=bcd(Wire.read());',
      'Serial.print("RTC:");Serial.print(h);Serial.print(":");Serial.print(m);Serial.print(":");Serial.print(s);Serial.print(" D");Serial.print(d);Serial.print("/");Serial.print(mo);Serial.print("/20");Serial.println(y);',
      'Serial.println("I3_DONE");}',
      'void loop(){Serial.println("I3_TICK");delay(1000);}',
    ].join('\n');
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f429', type: 'openhw-stm32f429', attrs: {}, x: 100, y: 100 },
        { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'f429:PC9', to: 'rtc1:SDA' },
        { from: 'f429:PA8', to: 'rtc1:SCL' },
        { from: 'f429:3V3', to: 'rtc1:VCC' },
        { from: 'f429:GND.1', to: 'rtc1:GND' },
      ],
      code: c,
    }), code);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: 'I3_DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('I2C3 reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('I2C3 serial:', JSON.stringify((verdict.serial || '').slice(0, 300)));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toMatch(/RTC:12:34:56 D1\/1\/2024/);
    expect(verdict.serial || '').toContain('I3_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
