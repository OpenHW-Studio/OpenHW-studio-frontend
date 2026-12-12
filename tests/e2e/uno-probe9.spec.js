import { test, expect } from '@playwright/test';

test('probe J10 shield trace', async ({ page }) => {
  test.setTimeout(240000);
  const logs = [];
  page.on('console', (m) => { const t = m.text(); if (t.includes('SHDBG') || t.includes('ATT9')) logs.push(t.slice(0, 250)); });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(3500);
  const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [
      { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
      { id: 'sh1', type: 'openhw-arduino-sensor-shield', attrs: {}, x: 400, y: 80 },
      { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 80 },
      { id: 'led1', type: 'openhw-led', attrs: { color: 'yellow' }, x: 560, y: 80 },
    ],
    wires: [
      { from: 'uno1:9', to: 'sh1:D2_IN' }, { from: 'sh1:S_2', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'uno1:gnd_1' },
      { from: 'uno1:5V', to: 'sh1:5V_IN' }, { from: 'uno1:gnd_1', to: 'sh1:GND1_IN' },
    ],
    code: 'void setup(){Serial.begin(9600);Serial.println("J10_READY");pinMode(9,OUTPUT);digitalWrite(9,HIGH);}\nvoid loop(){delay(3000);}\n',
  }));
  console.log('PROBE9_SETUP:', JSON.stringify(setup));
  let verdict;
  try {
    verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 9000, selectTelemetry: ['led1', 'sh1'], serialNeedle: 'J10_READY', telemetryMode: 'detail' }));
  } catch (e) {
    console.log('PROBE9_HMR_RETRY:', String(e?.message || e).slice(0, 120));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 60, y: 100 },
        { id: 'sh1', type: 'openhw-arduino-sensor-shield', attrs: {}, x: 400, y: 80 },
        { id: 'r1', type: 'openhw-resistor', attrs: { value: '220' }, x: 480, y: 80 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'yellow' }, x: 560, y: 80 },
      ],
      wires: [
        { from: 'uno1:9', to: 'sh1:D2_IN' }, { from: 'sh1:S_2', to: 'r1:p1' }, { from: 'r1:p2', to: 'led1:A' }, { from: 'led1:K', to: 'uno1:gnd_1' },
        { from: 'uno1:5V', to: 'sh1:5V_IN' }, { from: 'uno1:gnd_1', to: 'sh1:GND1_IN' },
      ],
      code: 'void setup(){Serial.begin(9600);Serial.println("J10_READY");pinMode(9,OUTPUT);digitalWrite(9,HIGH);}\nvoid loop(){delay(3000);}\n',
    }));
    verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 9000, selectTelemetry: ['led1', 'sh1'], serialNeedle: 'J10_READY', telemetryMode: 'detail' }));
  }
  console.log('PROBE9_LEDLIVE:', JSON.stringify((verdict.liveOop || {}).led1));
  console.log('PROBE9_LOG_COUNT:', logs.length);
  console.log('PROBE9_LOGS:', JSON.stringify(logs.slice(0, 30), null, 1).slice(0, 5000));
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  expect(setup.ok).toBe(true);
});
