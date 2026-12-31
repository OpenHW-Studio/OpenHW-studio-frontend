import { test, expect } from '@playwright/test';

// virt-audio lane, input + actuator half: dedicated browser cells for
// components that previously only appeared inside bundled catalog-sweep
// batches (esp32-catalog-sweep T2/T3/T7, where one failure masks the
// others): rotary encoder (event-driven quadrature, exact rotation
// count), slide switch (exact wiper level), L293D (exact OUT rails),
// TB6612FNG (exact forward 50% speed). Host-model state + guest serial
// are both required, mirroring esp32-actuators/esp32-inputs patterns.
async function setupPage(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(3000);
}

/** Poll one component's live model state N times, 1 s apart (esp32-actuators pattern). */
const sampleLive = (page, id, keys, n, startDelayMs = 12000) => page.evaluate(async ({ id, keys, n, startDelayMs }) => {
  await new Promise((r) => setTimeout(r, startDelayMs));
  const out = [];
  for (let i = 0; i < n; i++) {
    const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
    const t = list.find((x) => x.id === id);
    const st = t?.details?.state || {};
    const cu = t?.details?.custom || {};
    const rec = {};
    for (const k of keys) rec[k] = st[k] !== undefined ? st[k] : cu[k];
    out.push(rec);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
}, { id, keys, n, startDelayMs });

const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => x.id === id);
  return { ...(t?.details?.state || {}), ...((v.liveOop || {})[id] || {}) };
};
const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => x.id === id);
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};

test.describe('ESP32 virt input/actuator (encoder, slide-switch, L293D, TB6612)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('rotary encoder: 4 CW events -> exact rotation count + guest edges', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'enc1', type: 'openhw-rotary-encoder', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:13', to: 'enc1:CLK' },
        { from: 'esp1:14', to: 'enc1:DT' },
        { from: 'esp1:3V3', to: 'enc1:VCC' },
        { from: 'esp1:GND', to: 'enc1:GND' },
      ],
      code: [
        'int last=-1; int edges=0;',
        'void setup(){ Serial.begin(115200); Serial.println("ENC_RDY"); pinMode(13,INPUT); pinMode(14,INPUT); }',
        'void loop(){ int s=(digitalRead(13)<<1)|digitalRead(14);',
        ' if(last>=0 && s!=last) edges++; last=s;',
        ' Serial.print("ENC:"); Serial.print(s); Serial.print(" E:"); Serial.println(edges); delay(30); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 40000, selectTelemetry: ['enc1'], serialNeedle: 'ENC_RDY', telemetryMode: 'detail',
      events: [
        { compId: 'enc1', event: 'rotate-cw', afterMs: 3500 },
        { compId: 'enc1', event: 'rotate-cw', afterMs: 4000 },
        { compId: 'enc1', event: 'rotate-cw', afterMs: 4500 },
        { compId: 'enc1', event: 'rotate-cw', afterMs: 5000 },
      ],
    }));
    const serial = String(verdict.serial || '');
    console.log('VAIA ENC serial tail:', JSON.stringify(serial.slice(-300)));
    console.log('VAIA ENC custom:', JSON.stringify(customOf(verdict, 'enc1')), 'state:', JSON.stringify(stateOf(verdict, 'enc1')).slice(0, 300));
    expect(verdict.ok).toBe(true);
    const edges = [...serial.matchAll(/ E:(\d+)/g)].map((m) => +m[1]);
    console.log('VAIA ENC guest edges:', JSON.stringify(edges.slice(0, 20)), 'last=', edges.at(-1));
    expect(edges.length).toBeGreaterThan(2);
    expect(edges.at(-1)).toBeGreaterThanOrEqual(3);
    // Model contract (logic.ts): each rotate-cw event increments
    // rotationCount exactly once and advances one quadrature step.
    expect(Number(customOf(verdict, 'enc1').totalRotations)).toBe(4);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test('slide switch value=1 ties wiper to GND (exact LOW)', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'sw1', type: 'openhw-slide-switch', attrs: { value: '1' }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:3V3', to: 'sw1:1' },
        { from: 'esp1:GND', to: 'sw1:3' },
        { from: 'esp1:12', to: 'sw1:2' },
      ],
      code: [
        'void setup(){ Serial.begin(115200); Serial.println("SSW_RDY"); pinMode(12,INPUT); }',
        'void loop(){ Serial.print("SSW:"); Serial.println(digitalRead(12)); delay(400); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, selectTelemetry: ['sw1'], serialNeedle: 'SSW_RDY', telemetryMode: 'detail',
    }));
    const serial = String(verdict.serial || '');
    console.log('VAIA SSW serial:', JSON.stringify(serial.slice(0, 300)));
    console.log('VAIA SSW state:', JSON.stringify(stateOf(verdict, 'sw1')).slice(0, 300));
    expect(verdict.ok).toBe(true);
    expect(String(stateOf(verdict, 'sw1').value)).toBe('1');
    const vals = [...serial.matchAll(/SSW:(\d)/g)].map((m) => +m[1]);
    console.log('VAIA SSW vals:', JSON.stringify(vals.slice(0, 12)));
    expect(vals.length).toBeGreaterThan(2);
    expect(vals.every((v) => v === 0)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test('L293D IN1=H IN2=L EN=H drives OUT1 rail high, OUT2 low', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'l29', type: 'openhw-l293d', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:33', to: 'l29:IN1' },
        { from: 'esp1:15', to: 'l29:IN2' },
        { from: 'esp1:2', to: 'l29:EN1,2' },
        { from: 'esp1:3V3', to: 'l29:VCC1' },
        { from: 'esp1:VIN', to: 'l29:VCC2' },
        { from: 'esp1:GND', to: 'l29:GND1' },
        { from: 'esp1:GND', to: 'l29:GND2' },
      ],
      code: [
        'void setup(){ Serial.begin(115200); pinMode(33,OUTPUT); pinMode(15,OUTPUT); pinMode(2,OUTPUT);',
        ' digitalWrite(33,HIGH); digitalWrite(15,LOW); digitalWrite(2,HIGH); Serial.println("L29_RDY"); }',
        'void loop(){ Serial.println("L29_TICK"); delay(700); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, selectTelemetry: ['l29'], serialNeedle: 'L29_RDY', telemetryMode: 'detail',
    }));
    const rows = await sampleLive(page, 'l29', ['analogVoltages'], 12);
    const verdict = await runP;
    console.log('VAIA L29 verdict:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons }));
    console.log('VAIA L29 live av:', JSON.stringify(rows.map((r) => r.analogVoltages)));
    expect(verdict.ok).toBe(true);
    const good = rows.filter((r) => {
      const av = r.analogVoltages || {};
      return Number(av.OUT1) > 2.5 && Number(av.OUT2) < 0.5;
    });
    expect(good.length).toBeGreaterThan(2);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test('TB6612FNG STBY=H AIN1=H AIN2=L PWMA=50% -> forward speedA 0.5', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'tb1', type: 'openhw-tb6612fng', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:VIN', to: 'tb1:VM' },
        { from: 'esp1:3V3', to: 'tb1:VCC' },
        { from: 'esp1:GND', to: 'tb1:GND' },
        { from: 'esp1:26', to: 'tb1:STBY' },
        { from: 'esp1:21', to: 'tb1:PWMA' },
        { from: 'esp1:22', to: 'tb1:AIN1' },
        { from: 'esp1:23', to: 'tb1:AIN2' },
      ],
      code: [
        'void setup(){ Serial.begin(115200); pinMode(26,OUTPUT); pinMode(22,OUTPUT); pinMode(23,OUTPUT);',
        ' digitalWrite(26,HIGH); digitalWrite(22,HIGH); digitalWrite(23,LOW);',
        ' ledcAttach(21,1000,10); ledcWrite(21,512); Serial.println("TB_RDY"); }',
        'void loop(){ ledcWrite(21,512); delay(300); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, selectTelemetry: ['tb1'], serialNeedle: 'TB_RDY', telemetryMode: 'detail',
    }));
    const rows = await sampleLive(page, 'tb1', ['dirA', 'speedA'], 14);
    const verdict = await runP;
    console.log('VAIA TB rows:', JSON.stringify(rows));
    expect(verdict.ok).toBe(true);
    const fwd = rows.filter((r) => r.dirA === 'forward');
    console.log('VAIA TB fwd speeds:', JSON.stringify(fwd.map((r) => r.speedA)));
    expect(fwd.length).toBeGreaterThan(2);
    expect(fwd.every((r) => Math.abs(Number(r.speedA) - 0.5) < 0.05)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
