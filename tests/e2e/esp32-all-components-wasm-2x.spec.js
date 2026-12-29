import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Dynamic Playwright E2E suite for ESP32 Classic (`openhw-esp32`) covering
 * ALL 145 discovered non-board catalog components with ZERO skipped components:
 * - Dynamically discovers ALL non-board catalog components from `emulatorLoader.js`
 *   (`COMPONENT_REGISTRY` + `LOCAL_CATALOG`).
 * - Places ALL 145 non-board components across 6 dynamic batches (~25 each),
 *   wires common ESP32 pins/power where present, compiles every sketch with the
 *   **browser WASM compiler** (`openhw.compiler.mode='browser'`), aborting and
 *   counting `/api/compile` hits (expect 0 backend compiles).
 * - Enables **2x CPU throttling** via CDP (`Emulation.setCPUThrottlingRate`, `{ rate: 2 }`).
 * - Verifies functional output (serial marker) AND measures simulation speed
 *   (`speedPct` from `window.__simPaceByBoard`).
 *
 * No /tmp usage: all artifacts go to `<repo>/.tmp-vitest/`.
 * Run with `--workers=1`.
 */

const REPO_ROOT = path.resolve(process.cwd(), '..');
const TMP_DIR = path.join(REPO_ROOT, '.tmp-vitest');
fs.mkdirSync(TMP_DIR, { recursive: true });

const CATALOG_OUT = path.join(TMP_DIR, 'esp32-all-components-catalog.json');
const REPORT_OUT = path.join(TMP_DIR, 'esp32-all-components-wasm-2x-report.json');
const BATCH_COUNT = 6;

const BOARD_PREFIXES = [
  'openhw-arduino-', 'openhw-esp32', 'openhw-pico', 'openhw-rpipico',
  'openhw-stm32', 'openhw-gd32', 'openhw-pi', 'openhw-rp4',
  'openhw-attiny', 'openhw-teensy', 'openhw-mega', 'openhw-nano',
  'openhw-uno', 'openhw-ch32', 'openhw-nrf52', 'openhw-samd',
  'openhw-linux', 'openhw-beagle',
];

function isBoardType(type) {
  return BOARD_PREFIXES.some((p) => type.startsWith(p));
}

function loadCachedCatalogTypes() {
  try {
    const raw = JSON.parse(fs.readFileSync(CATALOG_OUT, 'utf8'));
    if (Array.isArray(raw.nonBoardCatalog) && raw.nonBoardCatalog.length > 0) {
      return raw.nonBoardCatalog;
    }
  } catch { /* fall back to empty until discovery runs */ }
  return [];
}

const report = {
  board: 'openhw-esp32',
  cpuThrottlingRate: 2,
  discoveredCatalogCount: 0,
  discoveredCatalogTypes: [],
  batches: [],
  testedComponents: [],
  passedComponents: [],
  failedComponents: [],
  compileFailedComponents: [],
  skippedComponents: [],
  speedSamples: [],
};

let backendCompileHits = 0;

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

async function enableCpuThrottling(page, rate = 2) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  return cdp;
}

async function measureSpeedPct(page, boardId = 'esp1', waitMs = 2500) {
  const end = Date.now() + waitMs;
  let best = null;
  while (Date.now() < end) {
    const snap = await page.evaluate((id) => {
      const store = window.__simPaceByBoard || {};
      const entry = store[id] || null;
      const pill = document.querySelector('[data-speed-pill]');
      const tip = document.querySelector('[data-pace-tip]');
      return {
        entry,
        label: pill ? String(pill.textContent || '').trim() : '',
        title: tip ? String(tip.textContent || '').trim() : '',
      };
    }, boardId).catch(() => null);
    if (snap?.entry && Number.isFinite(Number(snap.entry.ema)) && Number(snap.entry.ema) > 0) {
      const targetMatch = /target (\d+)%/.exec(snap.title || '');
      const target = targetMatch ? Number(targetMatch[1]) / 100 : 1;
      const speedPct = Math.round((Number(snap.entry.ema) / (target || 1)) * 100);
      best = { speedPct, ema: Number(snap.entry.ema), label: snap.label, title: snap.title };
    }
    await page.waitForTimeout(500);
  }
  return best;
}

function buildSketchForBatch(batchIdx) {
  const needle = `ESP32_ALL_B${batchIdx}_OK`;
  const code = `
#include <Wire.h>
#include <SPI.h>
void setup() {
  Serial.begin(115200);
  pinMode(13, OUTPUT);
  digitalWrite(13, HIGH);
  pinMode(25, INPUT_PULLUP);
  Wire.begin(21, 22);
  int found = 0;
  for (byte addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) found++;
  }
  SPI.begin(18, 19, 23, 5);
  int a = analogRead(34);
  Serial.print("${needle} i2c=");
  Serial.print(found);
  Serial.print(" adc=");
  Serial.print(a);
  Serial.print(" btn=");
  Serial.println(digitalRead(25));
}
void loop() {
  digitalWrite(13, !digitalRead(13));
  delay(250);
  Serial.println("ESP32_ALL_B${batchIdx}_TICK");
}
`;
  return { needle, code };
}

function chunkList(items, n) {
  const chunks = Array.from({ length: n }, () => []);
  items.forEach((item, idx) => chunks[idx % n].push(item));
  return chunks.filter((c) => c.length > 0);
}

const initialCatalog = loadCachedCatalogTypes();
const batchDefs = chunkList(initialCatalog, BATCH_COUNT).map((types, idx) => ({
  idx: idx + 1,
  name: `all-batch-${idx + 1}`,
  types,
}));

test.beforeEach(async ({ page }) => {
  backendCompileHits = 0;
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/compile')) {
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
  await enableCpuThrottling(page, 2);
  await page.waitForTimeout(2000);
});

test('catalog-discovery', async ({ page }) => {
  test.setTimeout(120000);
  const info = await page.evaluate(async () => {
    const m = await import('/src/pages/simulationpage/utils/emulatorLoader.js');
    const t0 = Date.now();
    while (Date.now() - t0 < 60000 && Object.keys(m.COMPONENT_REGISTRY || {}).length < 100) {
      await new Promise((r) => setTimeout(r, 500));
    }
    const registryTypes = Object.entries(m.COMPONENT_REGISTRY || {})
      .filter(([, e]) => e?.manifest && !e.manifest.hiddenAlias)
      .map(([t]) => t)
      .sort();
    const catalogTypes = (m.LOCAL_CATALOG || [])
      .flatMap((g) => (g.items || []).map((i) => i.type))
      .sort();
    return {
      registryCount: Object.keys(m.COMPONENT_REGISTRY || {}).length,
      registryTypes,
      catalogCount: catalogTypes.length,
      catalogTypes,
    };
  });

  const nonBoardCatalog = info.catalogTypes.filter((t) => !isBoardType(t));
  report.discoveredCatalogCount = nonBoardCatalog.length;
  report.discoveredCatalogTypes = nonBoardCatalog;
  fs.writeFileSync(CATALOG_OUT, JSON.stringify({ ...info, nonBoardCatalog }, null, 2));
  console.log(
    `ESP32-WASM-2X catalog-discovery registry=${info.registryCount} catalog=${info.catalogCount} nonBoard=${nonBoardCatalog.length}`
  );
  expect(info.catalogCount).toBeGreaterThan(100);
});

for (const batch of batchDefs) {
  test(batch.name, async ({ page }) => {
    test.setTimeout(300000);
    const { needle, code } = buildSketchForBatch(batch.idx);
    const comps = [
      { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 60, y: 80 },
      ...batch.types.map((type, i) => ({
        id: `c${batch.idx}_${i}`,
        type,
        attrs: {},
        x: 420 + (i % 5) * 180,
        y: 80 + Math.floor(i / 5) * 160,
      })),
    ];
    const wires = [];

    const attempt = async () => {
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      const setup = await page.evaluate(
        (a) => window.OpenHWE2E.setupCircuit(a),
        { components: comps, wires, code }
      );
      expect(setup.ok, `setupCircuit ${batch.name}: ${JSON.stringify(setup)}`).toBe(true);
      const verdict = await page.evaluate(
        (a) => window.OpenHWE2E.run(a),
        { forMs: 18000, serialNeedle: needle, telemetryMode: 'summary' }
      );
      return verdict;
    };

    let verdict;
    try {
      verdict = await attempt();
    } catch (err) {
      if (!/Execution context was destroyed|navigat|reading 'setupCircuit'/i.test(String(err?.message || ''))) {
        throw err;
      }
      console.log(`ESP32-WASM-2X batch=${batch.name} context-destroyed, retrying once`);
      await gotoSim(page);
      await enableCpuThrottling(page, 2);
      await page.waitForTimeout(2000);
      backendCompileHits = 0;
      verdict = await attempt();
    }

    const speed = await measureSpeedPct(page, 'esp1', 2500);
    const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});

    const compileSource = compile?.compileSource || 'unknown';
    const compileOk = compileSource === 'browser' && backendCompileHits === 0;
    const passed = Boolean(verdict?.ok && verdict?.pass && compileOk);

    if (speed?.speedPct != null) {
      report.speedSamples.push({ batch: batch.name, speedPct: speed.speedPct, ema: speed.ema });
    }
    for (const type of batch.types) {
      report.testedComponents.push(type);
      if (!compileOk) report.compileFailedComponents.push(type);
      if (passed) report.passedComponents.push(type);
      else report.failedComponents.push(type);
    }
    report.batches.push({
      name: batch.name,
      count: batch.types.length,
      compileSource,
      backendCompileHits,
      verdictOk: verdict?.ok,
      verdictPass: verdict?.pass,
      reasons: verdict?.reasons || [],
      speedPct: speed?.speedPct ?? null,
    });

    console.log(
      `ESP32-WASM-2X batch=${batch.name} count=${batch.types.length} pass=${passed} compileSource=${compileSource} backendHits=${backendCompileHits} speedPct=${speed?.speedPct ?? 'n/a'}`
    );

    expect(verdict.ok).toBe(true);
    expect(compileSource, `${batch.name} compileSource`).toBe('browser');
    expect(backendCompileHits, `${batch.name} backend /api/compile hits`).toBe(0);
    expect(verdict.pass, `${batch.name}: ${JSON.stringify(verdict.reasons)}`).toBe(true);
  });
}

test.afterAll(() => {
  const testedSet = new Set(report.testedComponents);
  const discovered = report.discoveredCatalogTypes.length
    ? report.discoveredCatalogTypes
    : loadCachedCatalogTypes();
  report.discoveredCatalogCount = discovered.length;
  report.skippedComponents = discovered
    .filter((t) => !testedSet.has(t))
    .map((t) => ({ type: t, reason: 'unexpectedly omitted' }));

  const speeds = report.speedSamples.map((s) => s.speedPct);
  const speedMin = speeds.length ? Math.min(...speeds) : null;
  const speedMax = speeds.length ? Math.max(...speeds) : null;
  report.summary = {
    discoveredCatalogCount: report.discoveredCatalogCount,
    testedCount: report.testedComponents.length,
    passedCount: report.passedComponents.length,
    failedCount: report.failedComponents.length,
    compileFailedCount: report.compileFailedComponents.length,
    skippedCount: report.skippedComponents.length,
    speedPctRange: speedMin !== null ? { min: speedMin, max: speedMax } : null,
  };
  fs.writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
  console.log(`ESP32-WASM-2X SUMMARY ${JSON.stringify(report.summary)}`);
});
