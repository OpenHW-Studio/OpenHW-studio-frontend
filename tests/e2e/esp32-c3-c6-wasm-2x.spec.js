import { test, expect } from '@playwright/test';

/**
 * Fast browser-WASM + 2x CDP CPU-throttled smoke E2E for:
 *   - ESP32-C3 (`openhw-esp32c3`)
 *   - ESP32-C6 (`openhw-esp32c6`)
 * Verifies compileSource === 'browser', backendHits === 0, serial output,
 * and measures real speedPct under Emulation.setCPUThrottlingRate: 2.
 */

const BOARDS = [
  { id: 'c3_1', type: 'openhw-esp32c3', needle: 'ESP32C3_WASM_OK', pin: 8 },
  { id: 'c6_1', type: 'openhw-esp32c6', needle: 'ESP32C6_WASM_OK', pin: 8 },
];

async function gotoSim(page) {
  for (let i = 0; i < 2; i++) {
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      break;
    } catch (err) {
      if (i === 1 || !/interrupted by another navigation|Execution context/i.test(String(err?.message || ''))) {
        throw err;
      }
      await page.waitForTimeout(1500);
    }
  }
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
}

async function measureSpeedPct(page, boardId, waitMs = 2500) {
  const end = Date.now() + waitMs;
  let best = null;
  while (Date.now() < end) {
    const snap = await page.evaluate((id) => {
      const store = window.__simPaceByBoard || {};
      const entry = store[id] || null;
      const tip = document.querySelector('[data-pace-tip]');
      return {
        entry,
        title: tip ? String(tip.textContent || '').trim() : '',
      };
    }, boardId).catch(() => null);
    if (snap?.entry && Number.isFinite(Number(snap.entry.ema)) && Number(snap.entry.ema) > 0) {
      const targetMatch = /target (\d+)%/.exec(snap.title || '');
      const target = targetMatch ? Number(targetMatch[1]) / 100 : 1;
      const speedPct = Math.round((Number(snap.entry.ema) / (target || 1)) * 100);
      best = { speedPct, ema: Number(snap.entry.ema) };
    }
    await page.waitForTimeout(500);
  }
  return best;
}

for (const board of BOARDS) {
  test(`${board.type}: browser WASM 2x smoke`, async ({ page }) => {
    test.setTimeout(240000);
    let backendCompileHits = 0;

    await page.route('**/api/**', async (route) => {
      if (route.request().url().includes('/api/compile')) {
        backendCompileHits += 1;
        return route.abort();
      }
      return route.continue();
    });
    await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
      const server = ws.connectToServer();
      server.onMessage((msg) => {
        if (/"type":"(update|full-reload)"/.test(String(msg))) return;
        ws.send(msg);
      });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });

    await gotoSim(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });
    await page.waitForTimeout(2000);

    const code = `
void setup() {
  Serial.begin(115200);
  delay(200);
  pinMode(${board.pin}, OUTPUT);
  digitalWrite(${board.pin}, HIGH);
  Serial.println("${board.needle}");
}
void loop() {
  digitalWrite(${board.pin}, !digitalRead(${board.pin}));
  delay(300);
  Serial.println("${board.needle}_TICK");
}
`;
    const setup = await page.evaluate(
      (a) => window.OpenHWE2E.setupCircuit(a),
      {
        components: [
          { id: board.id, type: board.type, attrs: {}, x: 60, y: 80 },
          { id: 'led1', type: 'openhw-led', attrs: {}, x: 420, y: 120 },
        ],
        wires: [],
        code,
      }
    );
    expect(setup.ok, `setupCircuit ${board.type}: ${JSON.stringify(setup)}`).toBe(true);

    const verdict = await page.evaluate(
      (a) => window.OpenHWE2E.run(a),
      { forMs: 20000, serialNeedle: board.needle, telemetryMode: 'summary' }
    );
    const speed = await measureSpeedPct(page, board.id, 2500);
    const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});

    const compileSource = compile?.compileSource || 'unknown';
    console.log(
      `ESP32-C3C6 ${board.type} pass=${Boolean(verdict?.pass)} compileSource=${compileSource} backendHits=${backendCompileHits} speedPct=${speed?.speedPct ?? 'n/a'} reasons=${JSON.stringify(verdict?.reasons || [])}`
    );

    expect(verdict.ok).toBe(true);
    expect(compileSource, `${board.type} compileSource`).toBe('browser');
    expect(backendCompileHits, `${board.type} backend /api/compile hits`).toBe(0);
    expect(verdict.pass, `${board.type}: ${JSON.stringify(verdict.reasons)}`).toBe(true);
  });
}
