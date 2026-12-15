import { test, expect } from '@playwright/test';

// C residual: in-app constrained-heap verification. Boot F429 (largest
// engine footprint) with the variant TEMPLATE sketch (compile-cache hit),
// run a 120 s session, and sample heap every 10 s: main-thread
// performance.memory, worker performance.memory (when the Worker object
// exposes evaluate), and CDP Performance.getMetrics JSHeapUsedSize.
// Budgets (frontend): <=512 MB per heap, <=2 GB total process notion —
// here asserted per-heap (main/worker/CDP renderer heap each < 512 MB)
// with the growth curve logged for the idle-delta comparison
// (engine-side prior profiling: idle delta ~= +38 MB, no leak).
const TEMPLATE_CODE = `
void setup(){Serial.begin(9600);Serial.println("VT_RDY");analogReadResolution(12);
pinMode(PA1,OUTPUT);digitalWrite(PA1,HIGH);pinMode(PB0,INPUT);analogWrite(PA6,128);}
void loop(){
  if (Serial.available()) { int c = Serial.read(); Serial.print("ECHO:"); Serial.println((char)c); }
  Serial.print("LB:"); Serial.println(digitalRead(PB0));
  Serial.print("ADC:"); Serial.println(analogRead(PA0));
  delay(400);
}
`;

test.describe('STM32F4 in-app heap growth (F429 long session)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
  });

  test('F429 heap stays within budgets over 120s session', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'f429', type: 'openhw-stm32f429', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), TEMPLATE_CODE);
    expect(setup.ok).toBe(true);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const sampleMain = () => page.evaluate(() => {
      const m = performance.memory || {};
      return { used: m.usedJSHeapSize || 0, total: m.totalJSHeapSize || 0, limit: m.jsHeapSizeLimit || 0 };
    }).catch(() => null);
    const sampleWorker = async () => {
      try {
        const ws = page.workers();
        for (const w of ws) {
          try {
            const r = await w.evaluate(() => {
              const m = performance.memory || {};
              return { url: location.href, used: m.usedJSHeapSize || 0, total: m.totalJSHeapSize || 0, limit: m.jsHeapSizeLimit || 0 };
            });
            if (r && r.used) return r;
          } catch { /* worker without evaluate/memory */ }
        }
      } catch { /* no worker evaluate */ }
      return null;
    };
    const sampleCdp = async () => {
      try {
        const r = await cdp.send('Performance.getMetrics');
        const g = (n) => { const m = (r.metrics || []).find((x) => x.name === n); return m ? m.value : 0; };
        return { heap: g('JSHeapUsedSize'), ts: g('Timestamp') };
      } catch { return null; }
    };
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'VT_RDY', telemetryMode: 'detail',
    }));
    const curves = [];
    const t0 = Date.now();
    for (let i = 0; i <= 12; i++) {
      const [main, worker, cdpM] = await Promise.all([sampleMain(), sampleWorker(), sampleCdp()]);
      const row = { t: Math.round((Date.now() - t0) / 1000), mainUsed: main?.used || 0, workerUsed: worker?.used || 0, cdpHeap: cdpM?.heap || 0 };
      curves.push(row);
      console.log(`HEAP t=${row.t}s mainMB=${(row.mainUsed / 1048576).toFixed(1)} workerMB=${(row.workerUsed / 1048576).toFixed(1)} cdpMB=${(row.cdpHeap / 1048576).toFixed(1)}`);
      if (i < 12) await page.waitForTimeout(10000);
    }
    const verdict = await runP;
    console.log('HEAP verdict pass=', verdict.pass, 'lines=', verdict.serialLines);
    const maxMain = Math.max(...curves.map((c) => c.mainUsed));
    const maxWorker = Math.max(...curves.map((c) => c.workerUsed));
    const maxCdp = Math.max(...curves.map((c) => c.cdpHeap));
    const firstMain = curves[0].mainUsed;
    const lastMain = curves[curves.length - 1].mainUsed;
    console.log(`HEAPSUMMARY maxMainMB=${(maxMain / 1048576).toFixed(1)} maxWorkerMB=${(maxWorker / 1048576).toFixed(1)} maxCdpMB=${(maxCdp / 1048576).toFixed(1)} mainDeltaMB=${((lastMain - firstMain) / 1048576).toFixed(1)}`);
    expect(verdict.pass).toBe(true);
    expect(maxMain).toBeLessThan(512 * 1048576);
    expect(maxWorker).toBeLessThan(512 * 1048576);
    expect(maxCdp).toBeLessThan(512 * 1048576);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
