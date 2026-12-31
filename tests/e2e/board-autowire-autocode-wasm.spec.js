import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reusable, parameterized Playwright E2E spec:
 *   AutoWire -> AutoCode -> Browser WASM Compile -> Runtime & Speed -> Component Response
 *
 * Environment variables:
 *   BOARD    (default: openhw-arduino-uno)
 *   THROTTLE (default: 2)
 *   LIMIT    (optional integer cap for quick smoke runs; default runs ALL discovered)
 *   FILTER   (optional substring filter on component type)
 *
 * Scorecards written to:
 *   <repo>/.tmp-vitest/autowire-sweep-<BOARD>.json
 *   <repo>/.tmp-vitest/autowire-sweep-<BOARD>.md
 */

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const WORKSPACE_ROOT = path.resolve(REPO_ROOT, '..');
const REGISTRY_PATH = path.join(REPO_ROOT, 'src/worker/registries/component-registry.ts');
const OUT_DIR = path.join(WORKSPACE_ROOT, '.tmp-vitest');

const BOARD = process.env.BOARD || 'openhw-arduino-uno';
const THROTTLE = Math.max(1, Number(process.env.THROTTLE || 2));
const LIMIT = process.env.LIMIT ? Number(process.env.LIMIT) : null;
const FILTER = (process.env.FILTER || '').trim().toLowerCase();

const BOARD_TYPE_RE = /^openhw-(?:arduino-|esp32|stm32|pico|rp2040|rp2350|rpi|pi\d|rp4|microbit|teensy|attiny|nrf|gd32|ch32|uno-r4|bluepill|blackpill|mega|nano|leonardo|pro-mini|due|zero)/i;

function discoverComponents() {
  const src = fs.readFileSync(REGISTRY_PATH, 'utf8');
  const set = new Set();
  for (const m of src.matchAll(/'(openhw-[a-z0-9-]+)'/g)) {
    const id = m[1];
    if (id === BOARD) continue;
    if (BOARD_TYPE_RE.test(id)) continue;
    if (FILTER && !id.toLowerCase().includes(FILTER)) continue;
    set.add(id);
  }
  const all = Array.from(set).sort();
  return LIMIT && Number.isFinite(LIMIT) && LIMIT > 0 ? all.slice(0, LIMIT) : all;
}

const COMPONENTS = discoverComponents();

const rows = [];

function writeScorecards() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const jsonPath = path.join(OUT_DIR, `autowire-sweep-${BOARD}.json`);
  const mdPath = path.join(OUT_DIR, `autowire-sweep-${BOARD}.md`);

  const summary = {
    board: BOARD,
    throttle: THROTTLE,
    total: rows.length,
    passed: rows.filter((r) => r.pass).length,
    failed: rows.filter((r) => !r.pass).length,
    stageFailures: rows.reduce((acc, r) => {
      if (!r.pass && r.failStage) acc[r.failStage] = (acc[r.failStage] || 0) + 1;
      return acc;
    }, {}),
    speedPctSamples: rows.map((r) => r.speedPct).filter((v) => Number.isFinite(v)),
    rows,
  };
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));

  const lines = [
    `# AutoWire + AutoCode + WASM Sweep — \`${BOARD}\` (${THROTTLE}x CPU throttle)`,
    '',
    `- Total: **${summary.total}** | Passed: **${summary.passed}** | Failed: **${summary.failed}**`,
    `- Failure stages: \`${JSON.stringify(summary.stageFailures)}\``,
    '',
    '| Component | AutoWire | AutoCode | Compile | Runtime | Response | Speed% (Min/Avg/P95) | Heap MB | ConsoleErr | Fail Stage |',
    '|---|:-:|:-:|:-:|:-:|:-:|---:|---:|---:|---|',
  ];
  for (const r of rows) {
    const p = r.telemetry?.perf || {};
    const m = r.telemetry?.memory || {};
    const speedCell = p.speedPctAvg != null ? `${p.speedPctMin}/${p.speedPctAvg}/${p.speedPctP95}` : `${r.speedPct ?? '—'}`;
    lines.push(
      `| \`${r.type}\` | ${r.stages.autowire ? '✅' : '❌'} | ${r.stages.autocode ? '✅' : '❌'} | ${r.stages.compile ? '✅' : '❌'} | ${r.stages.runtime ? '✅' : '❌'} | ${r.stages.response ? '✅' : '❌'} | ${speedCell} | ${m.jsHeapMb ?? '—'} | ${m.consoleErrors ?? 0} | ${r.failStage || ''} |`
    );
  }
  fs.writeFileSync(mdPath, lines.join('\n') + '\n');
  console.log(`SCORECARD_WRITTEN json=${jsonPath} md=${mdPath}`);
}

async function clickContextMenuItem(page, compId, re) {
  const el = page.locator(`#comp-master-${compId}`);
  const visible = await el.isVisible({ timeout: 4000 }).catch(() => false);
  if (!visible) return false;
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const box = await el.boundingBox().catch(() => null);
  if (!box) return false;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.waitForTimeout(300);
  const item = page.getByText(re).first();
  if (await item.isVisible({ timeout: 1500 }).catch(() => false)) {
    await item.click().catch(() => {});
    await page.waitForTimeout(500);
    return true;
  }
  await page.keyboard.press('Escape').catch(() => {});
  return false;
}

test.describe(`board-autowire-autocode-wasm (${BOARD}, ${THROTTLE}x)`, () => {
  test.setTimeout(180000);

  test.afterAll(() => {
    writeScorecards();
  });

  for (const compType of COMPONENTS) {
    test(`${BOARD} + ${compType}`, async ({ page }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });

      const pageErrors = [];
      const consoleErrors = [];
      let backendReq = 0;
      page.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
      });
      await page.route('**/api/compile**', (route) => {
        backendReq += 1;
        return route.abort();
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

      const stages = { autowire: false, autocode: false, compile: false, runtime: false, response: false };
      let speedPct = null;
      let failStage = '';
      let note = '';

      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      await page.waitForTimeout(1500);

      const setup = await page.evaluate(({ board, type }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type: board, attrs: {}, x: 80, y: 100 },
          { id: 'comp1', type, attrs: {}, x: 420, y: 120 },
        ],
        wires: [],
        code: '',
      }), { board: BOARD, type: compType });
      expect(setup?.ok).toBe(true);

      // Stage 1: AutoWire
      const awClicked = await clickContextMenuItem(page, 'comp1', /auto\s*wire/i);
      const snapAfterAw = await page.evaluate(() => window.OpenHWE2E.snapshot?.() || {});
      stages.autowire = awClicked && Number(snapAfterAw.wires || 0) > 0;

      // Stage 2: AutoCode
      const acClicked = await clickContextMenuItem(page, 'comp1', /auto\s*code/i);
      stages.autocode = acClicked;

      // Stage 3: Compile (browser WASM only) — run with fallback minimal sketch if autocode left editor empty
      const runStartWall = Date.now();
      const runVerdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 8000,
        telemetryMode: 'detail',
        keepRunning: true,
      })).catch((err) => ({ pass: false, error: String(err?.message || err) }));

      // Sample speedPct multiple times while sim runs for perf telemetry.
      const paceSamples = [];
      let stallCount = 0;
      for (let s = 0; s < 3; s += 1) {
        await page.waitForTimeout(450);
        const sample = await page.evaluate(() => {
          const byBoard = window.__simPaceByBoard || {};
          const entry = byBoard.board1 || Object.values(byBoard)[0] || null;
          const ema = Number(entry?.ema);
          return {
            pct: Number.isFinite(ema) && ema > 0 ? Math.round(ema * 100) : null,
            simMs: Number(entry?.simMs ?? entry?.guestMs ?? null),
            wallMs: Number(entry?.wallMs ?? null),
          };
        });
        if (sample.pct !== null) paceSamples.push(sample.pct);
        else stallCount += 1;
      }
      const wallMs = Date.now() - runStartWall;

      const compile = await page.evaluate(() => window.__openhwLastCompileResult || null);
      const extraTelemetry = await page.evaluate(() => {
        const entry = window.__simPaceByBoard?.board1 || {};
        const diag = window.__openhwBusDiag || window.__simDiag?.board1 || {};
        const mem = performance.memory?.usedJSHeapSize
          ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10
          : null;
        return {
          simMs: Number.isFinite(Number(entry.simMs ?? entry.guestMs)) ? Number(entry.simMs ?? entry.guestMs) : null,
          diag,
          jsHeapMb: mem,
        };
      });
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});

      const sortedPace = [...paceSamples].sort((a, b) => a - b);
      const speedPctMin = sortedPace.length ? sortedPace[0] : null;
      const speedPctAvg = sortedPace.length ? Math.round(sortedPace.reduce((a, b) => a + b, 0) / sortedPace.length) : null;
      const speedPctP95 = sortedPace.length ? sortedPace[Math.min(sortedPace.length - 1, Math.floor(sortedPace.length * 0.95))] : null;
      speedPct = speedPctAvg;

      const telemetry = {
        bus: {
          i2cTxns: extraTelemetry.diag?.i2cTxns ?? null,
          i2cReadBytes: extraTelemetry.diag?.i2cReadBytes ?? null,
          i2cNacks: extraTelemetry.diag?.i2cNacks ?? null,
          spiTxns: extraTelemetry.diag?.spiTxns ?? null,
          spiBytes: extraTelemetry.diag?.spiBytes ?? null,
          uartTxBytes: extraTelemetry.diag?.uartTxBytes ?? null,
          uartRxBytes: extraTelemetry.diag?.uartRxBytes ?? null,
        },
        pins: {
          gpioEdges: extraTelemetry.diag?.gpioEdges ?? null,
          adcReads: extraTelemetry.diag?.adcReads ?? null,
          pwmFreqHz: extraTelemetry.diag?.pwmFreqHz ?? null,
          pwmDutyPct: extraTelemetry.diag?.pwmDutyPct ?? null,
          extiHits: extraTelemetry.diag?.extiHits ?? null,
        },
        perf: {
          speedPctMin,
          speedPctAvg,
          speedPctP95,
          stallCount,
          simMs: extraTelemetry.simMs,
          wallMs,
        },
        memory: {
          jsHeapMb: extraTelemetry.jsHeapMb,
          consoleErrors: consoleErrors.length,
          pageErrors: pageErrors.length,
        },
      };

      stages.compile = compile?.compileSource === 'browser' && backendReq === 0;
      stages.runtime = pageErrors.length === 0 && !runVerdict?.error;
      const serial = String(runVerdict?.serial || '');
      const hasTelemetryState = Array.isArray(runVerdict?.telemetry)
        && runVerdict.telemetry.some((t) => t.id === 'comp1' && t.details?.state && Object.keys(t.details.state).length > 0);
      stages.response = serial.trim().length > 0 || hasTelemetryState;

      if (!stages.autowire) failStage = 'autowire';
      else if (!stages.autocode) failStage = 'autocode';
      else if (!stages.compile) failStage = 'compile';
      else if (!stages.runtime) failStage = 'runtime';
      else if (!stages.response) failStage = 'no-response';

      const pass = !failStage;
      rows.push({ type: compType, pass, failStage, stages, speedPct, backendReq, compileSource: compile?.compileSource || null, note, telemetry });
      console.log(`AW_SWEEP ${BOARD} ${compType} pass=${pass} fail=${failStage || 'none'} stages=${JSON.stringify(stages)} speedPct=${speedPct} heapMb=${telemetry.memory.jsHeapMb} backendReq=${backendReq}`);
    });
  }
});
