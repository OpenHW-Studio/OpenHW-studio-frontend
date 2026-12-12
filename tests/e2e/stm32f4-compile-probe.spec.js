import { test, expect } from '@playwright/test';

async function cell(page, context, name, code, librariesTxt) {
  let backend = 0;
  const browserMode = String(process.env.F4_COMPILE || 'browser') !== 'backend';
  if (browserMode) await context.route('**/api/compile**', (r) => { backend += 1; return r.abort(); });
  page.on('console', (m) => { const t = m.text(); if (/error|throw|fail|SIM|Worker/i.test(t)) console.log(`PROBE ${name} CON[${m.type()}]: ${t.slice(0, 400)}`); });
  page.on('pageerror', (e) => console.log(`PROBE ${name} PAGEERR: ${String(e.stack || e.message).slice(0, 400)}`));
  page.on('requestfailed', (r) => console.log(`PROBE ${name} REQFAIL: ${r.url().slice(0, 200)} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) console.log(`PROBE ${name} RESP${r.status()}: ${r.url().slice(0, 200)}`); });
  page.on('worker', (w) => w.on('console', (m) => { try { console.log(`PROBE ${name} WCON[${m.type()}]: ${m.text().slice(0, 400)}`); } catch {} }));
  await page.addInitScript((bm) => { window.localStorage.setItem('openhw-tour-completed', 'true'); if (bm) window.localStorage.setItem('openhw.compiler.mode', 'browser'); }, browserMode);
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(8000);
  const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
    components: [{ id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 100, y: 100 }],
    wires: [], code, librariesTxt: librariesTxt || '',
  });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 25000, serialNeedle: 'PROBE_OK', telemetryMode: 'detail' }));
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  console.log(`PROBE ${name} pass=${verdict.pass} compile=${compile?.compileSource} err=${compile?.errorCode} browserErr=${JSON.stringify(compile?.browserError)?.slice(0, 400)} fallback=${compile?.compilerFallback?.code} backendReqs=${backend} serial=${JSON.stringify(String(verdict.serial || '').slice(0, 200))}`);
  const payload = await page.evaluate(() => window.__openhwLastCompilePayload || null).catch(() => null);
  console.log(`PROBE ${name} payload=${JSON.stringify(payload)?.slice(0, 1200)}`);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

test.describe('F4 compile probe', () => {
  test.setTimeout(300000);
  test('plain', async ({ page, context }) => cell(page, context, 'plain',
    'void setup(){Serial.begin(9600);Serial.println("PROBE_OK");}\nvoid loop(){delay(500);}\n', ''));
  test('servo', async ({ page, context }) => cell(page, context, 'servo',
    '#include <Servo.h>\nServo s;\nvoid setup(){Serial.begin(9600);s.attach(PB14);s.write(90);Serial.println("PROBE_OK");}\nvoid loop(){delay(500);}\n', 'Servo\n'));
  test('tone', async ({ page, context }) => cell(page, context, 'tone',
    'void setup(){Serial.begin(9600);tone(PB13,2000);analogWrite(PB12,64);Serial.println("PROBE_OK");}\nvoid loop(){delay(500);}\n', ''));
});
