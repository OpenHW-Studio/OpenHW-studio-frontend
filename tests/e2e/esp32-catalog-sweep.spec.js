import { test, expect } from '@playwright/test';
import * as fs from 'fs';

// ESP32-classic (openhw-esp32, esp32sim engine) catalog sweep.
// Every non-board catalog component is exercised in batched circuits
// (shared compile+run per batch, distinct pins per component, one sketch
// driving all of them) with host-model state as the verdict — never the
// guest's self-report alone. Browser-compile mode is asserted per test:
// localStorage openhw.compiler.mode='browser', /api/compile blocked+counted
// (expect compileSource='browser', 0 backend hits; library cases may fall
// back — logged, verdict still requires serial+model proof).
// Filter: ESP32_SWEEP_ONLY=gpio-out-a,spi-a,...
//
// Expected failures (documented ESP32 engine/runner blockers, kept as
// evidence rather than skipped — see the sweep report):
//   onewire-dht (DS18B20 reads 0x00, DHT22 RMT RX timeout),
//   ir-receiver (NEC edges not replayed to guest), hc-sr04 (echo width
//   unmeasurable, SR:1), i2s-audio (I2S TX tap sees no frames from either
//   driver API), iso-st7735 (DC attribution),
//   lib-wifi-scan
//   (needs unified gateway :5030),
//   neopixel-rmt (RMT TX one-symbol limit). (epaper-tm1637 + iso-ili9341
//   + lib-ble removed from this list 2026-12-16: LIVE PASS — see below.)
//
// Browser LIVE PASS (2026-12-16, pin 1b9ae4e5 repin-25, FEATURES.md
// limitations #3/#4/#5/#7/#8, ESP32_SWEEP_ONLY=spi-c|sd-spi|sd-cap
// serially on vite dev :5197 no-HMR, compileSource=browser
// backendCompile=0 each): spi-c serial MFRC_VER1:92 / MFRC_VER:92 /
// NRF_STATUS:E CFG:8 / NRF_CFG2:8 / CC_MARC1:1 / CC_MARC:1 / SPIC_DONE;
// sd-spi serial R0:1 R8:1 R41:0 R58:0 R24:0 DR:5 R17:0 TOK:FE SD_BAD:0
// SD_DONE; sd-cap serial DR:5 SD_BAD:0 SDCAP_OK SDCAP_DONE (wild-sector
// CMD24 0xFFFFFFFF rejected, host alive, normal sector 1 round-trip).
//
// Browser LIVE PASS (2026-12-16, FE md 45d055ee + agent/libble-zip-ctor,
// Limitation #17 CLOSED, ESP32_SWEEP_ONLY=lib-ble on vite dev :5182 no-HMR
// strictPort, compileSource=browser backendCompile=0, lib-zip via vite
// proxy 200 verified): serial BLE_START / BLE_ADV_OK:1 / BLE_DONE;
// [Esp32ScRunner] BLE virtual {"rc":0,"bytes":10214124,"via":"firmwareElf",
// "logs":[]}; packs ["esp32:esp32:esp32","SPI","Wire","x32-sysroot",
// "classic-overlay","esp32-ledc-overlay"] (BLE pack EXCLUDED — zip path
// genuinely exercised). Root cause: zip12.o (BLEDevice.cpp.o, sha256
// 23cff5ec…, byte-identical pre/post) always contained
// _ZL19_setBleLibraryInUsev + .init_array, but the ld.bfd retry script
// (core IDF sections.ld) KEEPs only .ctors — the plain-.init_array SORT
// patch no-opped there, so --gc-sections collected the ctor (elf
// 10,213,692 B panic PC 0x400dc899 pre-fix → 10,214,124 B post-fix).
// Fix: withInitArrayKeep() in full-worker.js at both link sites.

const ONLY = String(process.env.ESP32_SWEEP_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
let stats = { compile: 0 };

const stOf = (ctx, id) => {
  const v = ctx.verdict || {};
  const fromLive = (v.liveOop || {})[id] || {};
  const tel = (v.telemetry || []).find((t) => t.id === id);
  const fromTel = tel?.details?.state || tel?.details?.metrics?.state || {};
  return { ...fromTel, ...fromLive };
};
const customOf = (ctx, id) => {
  const tel = (ctx.verdict?.telemetry || []).find((t) => t.id === id);
  return tel?.details?.custom || tel?.details?.metrics?.custom || {};
};
function anyState(ctx, id, pred) {
  if (pred(stOf(ctx, id), customOf(ctx, id))) return true;
  for (const s of ctx.samples || []) {
    const rec = (s || {})[id];
    if (rec && pred(rec.state || {}, rec.custom || {})) return true;
  }
  return false;
}
const serialNums = (serial, re) => [...String(serial || '').matchAll(re)].map((m) => Number(m[1]));

async function gotoSim(page) {
  for (let i = 0; i < 2; i++) {
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      break;
    } catch (err) {
      if (i === 1 || !/interrupted by another navigation|Execution context/i.test(String(err?.message || ''))) throw err;
      await page.waitForTimeout(1500);
    }
  }
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
}

function sampleLive(page, ids, durMs) {
  return page.evaluate(async ({ ids, durMs }) => {
    const t0 = Date.now();
    const out = [];
    const slim = (o) => {
      const r = {};
      for (const [k, v] of Object.entries(o || {})) {
        if (v === null || ['number', 'string', 'boolean'].includes(typeof v)) r[k] = v;
        else if (Array.isArray(v) && v.length <= 24 && v.every((x) => ['number', 'string', 'boolean', 'null'].includes(typeof x) || x === null)) r[k] = v;
      }
      return r;
    };
    while (Date.now() - t0 < durMs) {
      try {
        const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
        const rec = {};
        for (const id of ids) {
          const t = list.find((x) => x.id === id);
          if (t) rec[id] = { state: slim(t.details?.state || {}), custom: slim(t.details?.custom || t.details?.metrics?.custom || {}) };
        }
        if (Object.keys(rec).length) out.push(rec);
      } catch { /* keep polling */ }
      await new Promise((r) => setTimeout(r, 1200));
    }
    return out;
  }, { ids, durMs }).catch(() => []);
}

async function runCase(page, spec) {
  const ids = spec.comps.map((c) => c.id);
  const comps = [
    { id: 'esp1', type: 'openhw-esp32', attrs: spec.boardAttrs || {}, x: 60, y: 80 },
    ...spec.comps.map((c, i) => ({
      id: c.id, type: c.type, attrs: c.attrs || {},
      x: 420 + (i % 3) * 220, y: 80 + Math.floor(i / 3) * 200,
    })),
  ];
  const attempt = async () => {
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: comps, wires: spec.wires, code: spec.code, librariesTxt: spec.librariesTxt || null,
    });
    expect(setup.ok, `setupCircuit ${spec.name}: ${JSON.stringify(setup)}`).toBe(true);
    const samplerP = spec.sample ? sampleLive(page, ids, (spec.forMs || 20000) + 150000) : null;
    const verdict = await page.evaluate((a) => window.OpenHWE2E.run(a), {
      forMs: spec.forMs || 20000, serialNeedle: spec.needle, telemetryMode: 'detail',
      selectTelemetry: ids, events: spec.events || [],
    });
    return { verdict, samplerP };
  };
  // Mid-cell RSS watchdog (2026-12-12 crash-loop): post-cell sampling was
  // too late — renderers ballooned to 1.9GB mid-cell. Poll JS heap every
  // 2s during the run; on breach, log the curve and close the page (the
  // in-flight evaluate rejects; rssAborted suppresses the retry below).
  let rssAborted = false;
  let proc0 = 0, max1 = 0;
  const rssCurve = [];
  // v2: poll CDP ProcessMemory too — v1 (JS heap only) missed balloons
  // because the growth pool is WASM linear memory / process RSS, not V8 heap.
  const rssCdp = await page.context().newCDPSession(page).catch(() => null);
  if (rssCdp) await rssCdp.send('Performance.enable').catch(() => {});
  const rssWatch = setInterval(async () => {
    try {
      let heap = 0, proc = 0;
      if (rssCdp) {
        const m = await rssCdp.send('Performance.getMetrics').catch(() => null);
        for (const e of m?.metrics || []) {
          if (e.name === 'JSHeapUsedSize') heap = e.value;
          else if (e.name === 'ProcessMemory') proc = e.value * 1024;
        }
      }
      if (!heap) heap = await page.evaluate(() => (window.performance?.memory ? window.performance.memory.usedJSHeapSize : 0)).catch(() => 0);
      // /proc VmRSS: tree sum + largest single renderer (CDP underreports).
      try {
        let sum = 0; max1 = 0;
        for (const n of fs.readdirSync('/proc')) {
          if (!/^\d+$/.test(n)) continue;
          try {
            if (!fs.readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
            const mm = /VmRSS:\s*(\d+) kB/.exec(fs.readFileSync(`/proc/${n}/status`, 'utf8'));
            if (mm) { const kb = Number(mm[1]) * 1024; sum += kb; if (kb > max1) max1 = kb; }
          } catch { /* raced exit */ }
        }
        if (sum > proc) proc = sum;
      } catch { /* /proc unavailable */ }
      if (heap || proc) rssCurve.push([Date.now(), heap, proc]);
      if (!proc0 && proc) proc0 = proc;
      if (heap > 1_000_000_000 || max1 > 1_000_000_000 || proc > 1_600_000_000 || (proc0 && proc - proc0 > 900_000_000)) {
        rssAborted = true;
        console.log(`RSS-WATCHDOG ${spec.name} heap=${heap} proc=${proc} curve=${JSON.stringify(rssCurve)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
  let verdict, samplerP;
  try {
    ({ verdict, samplerP } = await attempt());
  } catch (err) {
    clearInterval(rssWatch);
    if (rssAborted) throw new Error(`RSS-GUARD ${spec.name}: mid-cell heap >1000MB aborted (see RSS-WATCHDOG curve)`);
    // A dev-server full reload (HMR / dep re-opt via the shared node_modules
    // symlink) can destroy the evaluate context mid-run; recover once by
    // waiting for the remounted hook and replaying the cell (same recovery
    // as compile-browser.spec.js runCircuit).
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    console.log(`SWEEP ${spec.name} context-destroyed, retrying once`);
    await gotoSim(page);
    await page.waitForTimeout(3000);
    stats.compile = 0;
    ({ verdict, samplerP } = await attempt());
  }
  // An HMR reload during compile/boot can also strand a run with zero
  // serial and no evaluate error (worker died mid-boot). Retry once.
  if (!rssAborted && !String(verdict.serial || '').trim()) {
    console.log(`SWEEP ${spec.name} empty serial, retrying once`);
    await gotoSim(page);
    await page.waitForTimeout(3000);
    stats.compile = 0;
    ({ verdict, samplerP } = await attempt());
  }
  clearInterval(rssWatch);
  if (rssAborted) throw new Error(`RSS-GUARD ${spec.name}: mid-cell heap >1000MB aborted (see RSS-WATCHDOG curve)`);
  const rssPeak = rssCurve.reduce((m, c) => Math.max(m, c[1] || 0, c[2] || 0), 0);
  if (rssPeak > 500_000_000) console.log(`RSS-WATCH ${spec.name} peakMB=${(rssPeak / 1048576).toFixed(0)}`);
  // RSS guard (2026-12-12 watchdog): a renderer ballooned past 1.9GB during
  // a long cell and OOM-pressured the host. Abort loudly instead of letting
  // the next cell inherit the growth; the per-test page close then frees it.
  try {
    const heap = await page.evaluate(() => (window.performance?.memory ? window.performance.memory.usedJSHeapSize : 0)).catch(() => 0);
    if (heap > 1_000_000_000) throw new Error(`RSS-GUARD ${spec.name}: JS heap ${(heap / 1048576).toFixed(0)}MB > 1000MB — aborting cell to protect host`);
  } catch (e) {
    if (/RSS-GUARD/.test(String(e?.message || ''))) throw e;
  }
  let samples = [];
  if (samplerP) samples = await Promise.race([samplerP, new Promise((r) => setTimeout(() => r([]), 3000))]);
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  const ctx = { verdict, samples, serial: String(verdict.serial || ''), compile, backendCompile: stats.compile };
  console.log(`SWEEP ${spec.name} pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])} compileSource=${compile?.compileSource} fallback=${JSON.stringify(compile?.compilerFallback || null)} backendCompile=${stats.compile} samples=${samples.length}`);
  if (compile?.compileSource !== 'browser' || spec.name === 'lib-ble') {
    console.log(`SWEEP ${spec.name} compileDetail=${JSON.stringify(compile).slice(0, 900)}`);
    const lines = (page.__sweepConsole || []).filter((l) => /\[Compile\]|clang|E_BROWSER|in-browser|library-zip|Esp32ScRunner|BLE ELF|\[emu\] ble/i.test(l) && !/key prop/i.test(l));
    for (const l of lines.slice(-8)) console.log(`SWEEP ${spec.name} console: ${l.slice(0, 500)}`);
  }
  console.log(`SWEEP ${spec.name} serial=${JSON.stringify(ctx.serial.slice(0, 900))}`);
  if (spec.name === 'lib-ble') {
    // Pre-expect host truth (check() runs after verdict.pass expect): the
    // runner publishes ble:{enabled,elfRc,...} on board state.
    const bleStates = [];
    for (const t of ctx.verdict?.telemetry || []) {
      const b = t?.details?.state?.ble || t?.details?.metrics?.state?.ble || t?.details?.custom?.ble;
      if (b) bleStates.push({ id: t.id, ble: b });
    }
    console.log('SWEEP lib-ble bleStatePre=', JSON.stringify(bleStates.slice(-3)).slice(0, 900));
  }
  for (const id of ids) {
    console.log(`SWEEP ${spec.name} state[${id}]=${JSON.stringify(stOf(ctx, id)).slice(0, 320)} custom=${JSON.stringify(customOf(ctx, id)).slice(0, 320)}`);
  }
  expect(verdict.ok).toBe(true);
  if (!spec.librariesTxt) {
    expect(compile?.compileSource, `${spec.name} compileSource`).toBe('browser');
    expect(stats.compile, `${spec.name} backend /api/compile hits`).toBe(0);
  }
  expect(verdict.pass, `${spec.name}: ${JSON.stringify(verdict.reasons)} serial=${ctx.serial.slice(0, 300)}`).toBe(true);
  if (spec.check) spec.check(ctx);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1200);
  return ctx;
}

function define(name, spec, timeoutMs = 300000) {
  test(name, async ({ page }) => {
    if (ONLY.length && !ONLY.includes(name)) { test.skip(true, 'ESP32_SWEEP_ONLY filter'); return; }
    test.setTimeout(timeoutMs);
    await runCase(page, { name, ...spec });
  });
}

test.beforeEach(async ({ page }, testInfo) => {
  if (ONLY.length && !ONLY.includes(testInfo.title)) { test.skip(true, 'ESP32_SWEEP_ONLY filter'); return; }
  stats = { compile: 0 };
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/compile')) { stats.compile += 1; return route.abort(); }
    return route.continue();
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  page.on('pageerror', (e) => console.log('SWEEP PAGEERROR:', String(e).slice(0, 240)));
  const consoleLines = [];
  page.on('console', (m) => { consoleLines.push(`[${m.type()}] ${m.text()}`); if (consoleLines.length > 400) consoleLines.shift(); });
  page.__sweepConsole = consoleLines;
  await gotoSim(page);
  await page.waitForTimeout(3000);
});

// ── T0: catalog registration probe (no compile) ──────────────────────────
test('catalog-registration', async ({ page }) => {
  if (ONLY.length && !ONLY.includes('catalog-registration')) { test.skip(true, 'filter'); return; }
  test.setTimeout(180000);
  const info = await page.evaluate(async () => {
    const m = await import('/src/pages/simulationpage/utils/emulatorLoader.js');
    const t0 = Date.now();
    while (Date.now() - t0 < 60000 && Object.keys(m.COMPONENT_REGISTRY).length < 100) {
      await new Promise((r) => setTimeout(r, 500));
    }
    const registryTypes = Object.entries(m.COMPONENT_REGISTRY)
      .filter(([, e]) => e?.manifest && !e.manifest.hiddenAlias)
      .map(([t]) => t).sort();
    const catalogTypes = (m.LOCAL_CATALOG || []).flatMap((g) => (g.items || []).map((i) => i.type)).sort();
    const pinCounts = {};
    for (const t of registryTypes) pinCounts[t] = (m.COMPONENT_REGISTRY[t]?.manifest?.pins || []).length;
    return { registryCount: Object.keys(m.COMPONENT_REGISTRY).length, registryTypes, catalogTypes, catalogCount: catalogTypes.length, pinCounts };
  });
  fs.writeFileSync('/tmp/opencode/esp32-registry.json', JSON.stringify(info, null, 1));
  console.log(`SWEEP catalog-registration registry=${info.registryCount} visible=${info.registryTypes.length} catalog=${info.catalogCount}`);
  console.log(`SWEEP catalog types=${JSON.stringify(info.catalogTypes)}`);
  expect(info.registryTypes.length).toBeGreaterThan(140);
  expect(info.catalogCount).toBeGreaterThan(140);
  expect(new Set(info.catalogTypes).size).toBe(info.catalogCount);
});

// ── T1: GPIO outputs A ───────────────────────────────────────────────────
define('gpio-out-a', {
  forMs: 25000, needle: 'T1_RDY', sample: true,
  comps: [
    { id: 'led1', type: 'openhw-led' },
    { id: 'rgb1', type: 'openhw-rgb-led' },
    { id: 'rly1', type: 'openhw-relay-module' },
    { id: 'mot1', type: 'openhw-motor' },
    { id: 'bz1', type: 'openhw-buzzer' },
    { id: 'spk1', type: 'openhw-5w-speaker' },
    { id: 'srv1', type: 'openhw-servo' },
    { id: 'seg1', type: 'openhw-7segment' },
  ],
  wires: [
    { from: 'esp1:13', to: 'led1:A' }, { from: 'esp1:GND', to: 'led1:K' },
    { from: 'esp1:16', to: 'rgb1:R' }, { from: 'esp1:17', to: 'rgb1:G' }, { from: 'esp1:18', to: 'rgb1:B' }, { from: 'esp1:GND', to: 'rgb1:COM' },
    { from: 'esp1:3V3', to: 'rly1:VCC' }, { from: 'esp1:GND', to: 'rly1:GND' }, { from: 'esp1:19', to: 'rly1:IN' },
    { from: 'esp1:21', to: 'mot1:1' }, { from: 'esp1:GND', to: 'mot1:2' },
    { from: 'esp1:22', to: 'bz1:SIG' }, { from: 'esp1:GND', to: 'bz1:GND' },
    { from: 'esp1:23', to: 'spk1:IN+' }, { from: 'esp1:GND', to: 'spk1:IN-' },
    { from: 'esp1:5V', to: 'srv1:V+' }, { from: 'esp1:GND', to: 'srv1:GND' }, { from: 'esp1:25', to: 'srv1:PWM' },
    { from: 'esp1:GND', to: 'seg1:COM.1' }, { from: 'esp1:GND', to: 'seg1:COM.2' },
    { from: 'esp1:26', to: 'seg1:A' }, { from: 'esp1:27', to: 'seg1:B' }, { from: 'esp1:32', to: 'seg1:C' },
    { from: 'esp1:33', to: 'seg1:D' }, { from: 'esp1:5', to: 'seg1:E' }, { from: 'esp1:4', to: 'seg1:F' }, { from: 'esp1:15', to: 'seg1:G' },
  ],
  code: [
    'void setup(){ Serial.begin(115200);',
    ' pinMode(13,OUTPUT); digitalWrite(13,HIGH);',
    ' pinMode(16,OUTPUT); pinMode(17,OUTPUT); pinMode(18,OUTPUT); digitalWrite(16,HIGH); digitalWrite(17,HIGH); digitalWrite(18,HIGH);',
    ' pinMode(19,OUTPUT); digitalWrite(19,LOW);',
    ' pinMode(21,OUTPUT); digitalWrite(21,HIGH);',
    ' int bz[]{26,27,32,33,5,4,15}; for(int i=0;i<7;i++){pinMode(bz[i],OUTPUT);digitalWrite(bz[i],HIGH);}',
    ' ledcAttach(22,1000,10); ledcWrite(22,512);',
    ' ledcAttach(23,2000,10); ledcWrite(23,512);',
    ' ledcAttach(25,50,16); ledcWrite(25,4915);',
    ' Serial.println("T1_RDY"); }',
    'void loop(){ Serial.println("T1_TICK"); delay(700); }',
  ].join('\n'),
  check: (ctx) => {
    expect(anyState(ctx, 'led1', (s) => s.illuminated === true || Number(s.brightness) > 100 || Number(s.analogVoltages?.A) > 2.5), 'led lit').toBe(true);
    expect(anyState(ctx, 'rgb1', (s) => Number(s.r || 0) + Number(s.g || 0) + Number(s.b || 0) > 0), 'rgb lit').toBe(true);
    expect(anyState(ctx, 'rly1', (s) => s.energised === true), 'relay energised (IN LOW, active-low)').toBe(true);
    expect(anyState(ctx, 'mot1', (s) => Number(s.speed || 0) > 0.2), 'motor speed').toBe(true);
    expect(anyState(ctx, 'bz1', (s) => s.isBuzzing === true && Math.abs(Number(s.frequency) - 1000) < 100), 'buzzer 1kHz').toBe(true);
    expect(anyState(ctx, 'spk1', (s, c) => String(c.isPlaying) === 'Yes' || Math.abs(Number(s.frequency) - 2000) < 100), 'speaker 2kHz').toBe(true);
    expect(anyState(ctx, 'srv1', (s) => Math.abs(Number(s.pwmPulseUs) - 1500) < 60 && Math.abs(Number(s.angle) - 92.7) < 12), 'servo 1500us angle').toBe(true);
    expect(anyState(ctx, 'seg1', (s) => { const d = (s.digitSegments || [])[0] || {}; return d.B === true && d.C === true; }), '7seg B+C').toBe(true);
  },
});

// ── T2: GPIO outputs B (stepper/a4988/drivers/npn) ───────────────────────
define('gpio-out-b', {
  forMs: 25000, needle: 'T2_RDY',
  comps: [
    { id: 'stp1', type: 'openhw-stepper-motor' },
    { id: 'a49', type: 'openhw-a4988' },
    { id: 'drv1', type: 'openhw-motor-driver' },
    { id: 'l29', type: 'openhw-l293d' },
    { id: 'npn1', type: 'openhw-npn-transistor' },
  ],
  wires: [
    { from: 'esp1:16', to: 'stp1:A+' }, { from: 'esp1:17', to: 'stp1:A-' }, { from: 'esp1:18', to: 'stp1:B+' }, { from: 'esp1:19', to: 'stp1:B-' },
    { from: 'esp1:21', to: 'a49:STEP' }, { from: 'esp1:22', to: 'a49:DIR' }, { from: 'esp1:4', to: 'a49:SLEEP' }, { from: 'esp1:5', to: 'a49:RESET' },
    { from: 'esp1:GND', to: 'a49:ENABLE' }, { from: 'esp1:3V3', to: 'a49:VDD' }, { from: 'esp1:VIN', to: 'a49:VMOT' }, { from: 'esp1:GND', to: 'a49:GND_LOGIC' }, { from: 'esp1:GND', to: 'a49:GND_MOT' },
    { from: 'esp1:26', to: 'drv1:ENA' }, { from: 'esp1:27', to: 'drv1:IN1' }, { from: 'esp1:32', to: 'drv1:IN2' }, { from: 'esp1:GND', to: 'drv1:GND' }, { from: 'esp1:VIN', to: 'drv1:12V' },
    { from: 'esp1:33', to: 'l29:IN1' }, { from: 'esp1:15', to: 'l29:IN2' }, { from: 'esp1:2', to: 'l29:EN1,2' },
    { from: 'esp1:3V3', to: 'l29:VCC1' }, { from: 'esp1:VIN', to: 'l29:VCC2' }, { from: 'esp1:GND', to: 'l29:GND1' }, { from: 'esp1:GND', to: 'l29:GND2' },
    { from: 'esp1:25', to: 'npn1:B' }, { from: 'esp1:34', to: 'npn1:C' }, { from: 'esp1:GND', to: 'npn1:E' },
  ],
  code: [
    'int sp[4]={16,17,18,19}; int sq[4][4]={{1,0,1,0},{0,1,1,0},{0,1,0,1},{1,0,0,1}};',
    'void setup(){ Serial.begin(115200);',
    ' for(int i=0;i<4;i++) pinMode(sp[i],OUTPUT);',
    ' pinMode(21,OUTPUT); pinMode(22,OUTPUT); pinMode(4,OUTPUT); pinMode(5,OUTPUT);',
    ' digitalWrite(22,HIGH); digitalWrite(4,HIGH); digitalWrite(5,HIGH); digitalWrite(21,LOW);',
    ' pinMode(26,OUTPUT); pinMode(27,OUTPUT); pinMode(32,OUTPUT); digitalWrite(26,HIGH); digitalWrite(27,HIGH); digitalWrite(32,LOW);',
    ' pinMode(33,OUTPUT); pinMode(15,OUTPUT); pinMode(2,OUTPUT); digitalWrite(33,HIGH); digitalWrite(15,LOW); digitalWrite(2,HIGH);',
    ' pinMode(25,OUTPUT); pinMode(34,INPUT);',
    ' delay(150); for(int i=0;i<3;i++){ digitalWrite(21,HIGH); delay(80); digitalWrite(21,LOW); delay(80); }',
    ' Serial.println("T2_RDY"); }',
    'void loop(){ for(int s=0;s<4;s++){ for(int i=0;i<4;i++) digitalWrite(sp[i],sq[s][i]); delay(25); }',
    ' digitalWrite(25,HIGH); delay(250); Serial.print("NPN:"); Serial.println(digitalRead(34));',
    ' digitalWrite(25,LOW); delay(250); Serial.print("NPN:"); Serial.println(digitalRead(34)); Serial.println("T2_CYCLE"); }',
  ].join('\n'),
  check: (ctx) => {
    expect(Math.abs(Number(stOf(ctx, 'stp1').angle || 0)), 'stepper angle').toBeGreaterThan(1);
    const av = stOf(ctx, 'a49').analogVoltages || {};
    console.log('SWEEP gpio-out-b a4988 av=', JSON.stringify(av));
    expect(Number(av['1A']) > 2.5 && Number(av['1B']) < 0.5 && Number(av['2A']) < 0.5 && Number(av['2B']) > 2.5, 'a4988 phases').toBe(true);
    expect(stOf(ctx, 'a49').active).toBe(true);
    const dv = stOf(ctx, 'drv1').analogVoltages || {};
    expect(Number(dv.OUT1) > 2.5 && Number(dv.OUT2) < 0.5 && stOf(ctx, 'drv1').active === true, 'motor-driver OUT1/OUT2').toBe(true);
    const lv = stOf(ctx, 'l29').analogVoltages || {};
    expect(Number(lv.OUT1) > 2.5 && Number(lv.OUT2) < 0.5, 'l293d OUT1/OUT2').toBe(true);
    const vals = serialNums(ctx.serial, /NPN:(\d)/g);
    expect(vals).toContain(1); expect(vals).toContain(0);
  },
});

// ── T3: GPIO outputs C (biaxial/tb6612/uln2003) ──────────────────────────
define('gpio-out-c', {
  forMs: 25000, needle: 'T3_RDY', sample: true,
  comps: [
    { id: 'biax', type: 'openhw-biaxial-stepper' },
    { id: 'tb1', type: 'openhw-tb6612fng' },
    { id: 'uln1', type: 'openhw-uln2003' },
  ],
  wires: [
    { from: 'esp1:16', to: 'biax:A1+' }, { from: 'esp1:17', to: 'biax:A1-' }, { from: 'esp1:18', to: 'biax:B1+' }, { from: 'esp1:19', to: 'biax:B1-' },
    { from: 'esp1:VIN', to: 'tb1:VM' }, { from: 'esp1:3V3', to: 'tb1:VCC' }, { from: 'esp1:GND', to: 'tb1:GND' },
    { from: 'esp1:26', to: 'tb1:STBY' }, { from: 'esp1:21', to: 'tb1:PWMA' }, { from: 'esp1:22', to: 'tb1:AIN1' }, { from: 'esp1:23', to: 'tb1:AIN2' },
    { from: 'esp1:3V3', to: 'uln1:VCC' }, { from: 'esp1:GND', to: 'uln1:GND' }, { from: 'esp1:VIN', to: 'uln1:COM' },
    { from: 'esp1:4', to: 'uln1:IN1' }, { from: 'esp1:5', to: 'uln1:IN2' }, { from: 'esp1:12', to: 'uln1:IN3' }, { from: 'esp1:13', to: 'uln1:IN4' },
  ],
  code: [
    'int sp[4]={16,17,18,19}; int sq[4][4]={{1,0,1,0},{0,1,1,0},{0,1,0,1},{1,0,0,1}};',
    'int hs[8]={1,3,2,6,4,12,8,9}; int up[4]={4,5,12,13};',
    'void setup(){ Serial.begin(115200);',
    ' for(int i=0;i<4;i++) pinMode(sp[i],OUTPUT);',
    ' pinMode(26,OUTPUT); pinMode(22,OUTPUT); pinMode(23,OUTPUT); digitalWrite(26,HIGH); digitalWrite(22,HIGH); digitalWrite(23,LOW);',
    ' ledcAttach(21,1000,10); ledcWrite(21,512);',
    ' for(int i=0;i<4;i++) pinMode(up[i],OUTPUT);',
    ' Serial.println("T3_RDY"); }',
    'void loop(){ for(int s=0;s<4;s++){ for(int i=0;i<4;i++) digitalWrite(sp[i],sq[s][i]); delay(25); }',
    ' for(int k=0;k<8;k++){ for(int i=0;i<4;i++) digitalWrite(up[i],(hs[k]>>i)&1); delay(60); } Serial.println("T3_CYCLE"); }',
  ].join('\n'),
  check: (ctx) => {
    expect(Math.abs(Number(stOf(ctx, 'biax').outerAngle || 0)), 'biaxial outerAngle').toBeGreaterThan(0.5);
    expect(Number(stOf(ctx, 'biax').innerAngle || 0)).toBe(0);
    expect(anyState(ctx, 'tb1', (s, c) => String(s.dirA || c.dirA) === 'forward' && Math.abs(Number(s.speedA ?? c.speedA) - 0.5) < 0.15), 'tb6612 forward 50%').toBe(true);
    expect(Number(stOf(ctx, 'uln1').steps || 0), 'uln2003 steps').toBeGreaterThan(0);
    expect(Number(stOf(ctx, 'uln1').angle || 0)).toBeGreaterThan(0);
  },
});

// ── T3b: KS2E bare relay (documented 5V-rail blocker candidate) ─────────
define('ks2e-relay', {
  forMs: 18000, needle: 'KS_RDY',
  comps: [{ id: 'ks1', type: 'openhw-ks2e-m-dc5' }],
  wires: [
    { from: 'esp1:VIN', to: 'ks1:COIL1' },
    { from: 'esp1:16', to: 'ks1:COIL2' },
  ],
  code: 'void setup(){Serial.begin(115200);pinMode(16,OUTPUT);digitalWrite(16,LOW);Serial.println("KS_RDY");}\nvoid loop(){Serial.println("KS_TICK");delay(700);}',
  check: (ctx) => {
    expect(stOf(ctx, 'ks1').energised).toBe(true);
    expect(Number(stOf(ctx, 'ks1').analogVoltages?.COIL1 || 0)).toBeGreaterThan(2.5);
  },
});

// ── T4: logic gates A (AND/NAND/OR/NOR truth tables) ────────────────────
const gateTest = (name, gates) => define(name, {
  forMs: 20000, needle: 'LG_RDY',
  comps: gates.map((g) => ({ id: g.id, type: g.type })),
  wires: gates.flatMap((g) => [
    { from: `esp1:${g.a}`, to: `${g.id}:IN1` },
    { from: `esp1:${g.b}`, to: `${g.id}:IN2` },
    { from: `${g.id}:OUT`, to: `esp1:${g.o}` },
  ]),
  code: [
    'int ok=1;',
    'void chk(const char*n,int got,int want){Serial.print(n);Serial.print("=");Serial.print(got);Serial.print("/");Serial.print(want);Serial.print(" ");if(got!=want){ok=0;}}',
    'void setup(){ Serial.begin(115200); Serial.println("LG_RDY");',
    ...gates.flatMap((g) => [
      ` pinMode(${g.a},OUTPUT); pinMode(${g.b},OUTPUT); pinMode(${g.o},INPUT);`,
    ]),
    '}',
    'void loop(){',
    ...gates.flatMap((g) => [
      ` digitalWrite(${g.a},LOW); digitalWrite(${g.b},LOW); delay(60); chk(" ${g.tag}00",digitalRead(${g.o}),${g.fn('0', '0')});`,
      ` digitalWrite(${g.b},HIGH); delay(60); chk(" ${g.tag}01",digitalRead(${g.o}),${g.fn('0', '1')});`,
      ` digitalWrite(${g.a},HIGH); delay(60); chk(" ${g.tag}11",digitalRead(${g.o}),${g.fn('1', '1')});`,
      ` digitalWrite(${g.b},LOW); delay(60); chk(" ${g.tag}10",digitalRead(${g.o}),${g.fn('1', '0')});`,
    ]),
    ' Serial.println(ok?"LG_ALL_PASS":"LG_SOME_FAIL"); delay(1500); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('LG_ALL_PASS');
    expect(ctx.serial).not.toContain('LG_SOME_FAIL');
    for (const g of gates) expect(ctx.serial, `${g.tag} samples`).toContain(` ${g.tag}11=`);
  },
});
gateTest('logic-gates-a', [
  { id: 'gand', type: 'logic-and-gate', a: 2, b: 4, o: 5, tag: 'AND', fn: (a, b) => `(${a}&${b})` },
  { id: 'gnand', type: 'logic-nand-gate', a: 12, b: 13, o: 14, tag: 'NAND', fn: (a, b) => `(${a}&${b})^1` },
  { id: 'gor', type: 'logic-or-gate', a: 15, b: 16, o: 17, tag: 'OR', fn: (a, b) => `(${a}|${b})` },
  { id: 'gnor', type: 'logic-nor-gate', a: 18, b: 19, o: 21, tag: 'NOR', fn: (a, b) => `(${a}|${b})^1` },
]);

// ── T5: logic gates B (XOR/XNOR/NOT/BUFFER/MUX/clock/74xx) ───────────────
define('logic-gates-b', {
  forMs: 25000, needle: 'LG2_RDY',
  comps: [
    { id: 'gxor', type: 'logic-xor-gate' },
    { id: 'gxn', type: 'logic-xnor-gate' },
    { id: 'gnot', type: 'logic-not-gate' },
    { id: 'gbuf', type: 'logic-buffer-gate' },
    { id: 'gmux', type: 'logic-mux-2to1' },
    { id: 'gclk', type: 'logic-clock-generator', attrs: { frequency: '200', units: 'ms' } },
    { id: 'gic', type: 'logic-ic-74xx', attrs: { icType: '7408' } },
  ],
  wires: [
    { from: 'esp1:2', to: 'gxor:IN1' }, { from: 'esp1:4', to: 'gxor:IN2' }, { from: 'gxor:OUT', to: 'esp1:5' },
    { from: 'esp1:12', to: 'gxn:IN1' }, { from: 'esp1:13', to: 'gxn:IN2' }, { from: 'gxn:OUT', to: 'esp1:14' },
    { from: 'esp1:15', to: 'gnot:IN' }, { from: 'gnot:OUT', to: 'esp1:16' },
    { from: 'esp1:17', to: 'gbuf:IN' }, { from: 'gbuf:OUT', to: 'esp1:18' },
    { from: 'esp1:19', to: 'gmux:D0' }, { from: 'esp1:21', to: 'gmux:D1' }, { from: 'esp1:22', to: 'gmux:SEL' }, { from: 'gmux:OUT', to: 'esp1:23' },
    { from: 'gclk:OUT', to: 'esp1:25' },
    { from: 'esp1:26', to: 'gic:p1' }, { from: 'esp1:27', to: 'gic:p2' }, { from: 'gic:p3', to: 'esp1:32' },
    { from: 'esp1:3V3', to: 'gic:p14' }, { from: 'esp1:GND', to: 'gic:p7' },
  ],
  code: [
    'int ok=1;',
    'void chk(const char*n,int got,int want){Serial.print(n);Serial.print("=");Serial.print(got);Serial.print("/");Serial.print(want);Serial.print(" ");if(got!=want){ok=0;}}',
    'void setup(){ Serial.begin(115200); Serial.println("LG2_RDY");',
    ' int outs[]={2,4,12,13,15,17,19,21,22,26,27}; for(int i=0;i<11;i++) pinMode(outs[i],OUTPUT);',
    ' int ins[]={5,14,16,18,23,25,32}; for(int i=0;i<7;i++) pinMode(ins[i],INPUT);',
    ' digitalWrite(19,LOW); digitalWrite(21,HIGH); }',
    'void loop(){',
    ' digitalWrite(2,LOW); digitalWrite(4,LOW); delay(60); chk("X00",digitalRead(5),0);',
    ' digitalWrite(4,HIGH); delay(60); chk("XI1",digitalRead(5),1);',
    ' digitalWrite(2,HIGH); delay(60); chk("XI2",digitalRead(5),0);',
    ' digitalWrite(4,LOW); delay(60); chk("X10",digitalRead(5),1);',
    ' digitalWrite(12,LOW); digitalWrite(13,LOW); delay(60); chk("XN00",digitalRead(14),1);',
    ' digitalWrite(13,HIGH); delay(60); chk("XN01",digitalRead(14),0);',
    ' digitalWrite(15,LOW); delay(60); chk("NT0",digitalRead(16),1);',
    ' digitalWrite(15,HIGH); delay(60); chk("NT1",digitalRead(16),0);',
    ' digitalWrite(17,HIGH); delay(60); chk("BF1",digitalRead(18),1);',
    ' digitalWrite(17,LOW); delay(60); chk("BF0",digitalRead(18),0);',
    ' digitalWrite(22,LOW); delay(60); chk("MX0",digitalRead(23),0);',
    ' digitalWrite(22,HIGH); delay(60); chk("MX1",digitalRead(23),1);',
    ' digitalWrite(26,HIGH); digitalWrite(27,HIGH); delay(60); chk("IC11",digitalRead(32),1);',
    ' digitalWrite(27,LOW); delay(60); chk("IC10",digitalRead(32),0);',
    ' Serial.print("CLK:"); Serial.println(digitalRead(25));',
    ' Serial.println(ok?"LG2_ALL_PASS":"LG2_SOME_FAIL"); delay(800); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('LG2_ALL_PASS');
    const clk = [...ctx.serial.matchAll(/CLK:(\d)/g)].map((m) => m[1]);
    expect(clk.length).toBeGreaterThan(5);
    console.log('SWEEP logic-gates-b clock levels seen:', [...new Set(clk)].join(','));
  },
});

// ── T6: sequential logic + 74HC138 ───────────────────────────────────────
define('logic-seq', {
  forMs: 20000, needle: 'LS_RDY',
  comps: [
    { id: 'dff', type: 'logic-d-flipflop' },
    { id: 'dffr', type: 'logic-d-flipflop-r' },
    { id: 'dffdsr', type: 'logic-d-flipflop-dsr' },
    { id: 'hc138', type: 'openhw-74hc138' },
  ],
  wires: [
    { from: 'esp1:4', to: 'dff:D' }, { from: 'esp1:5', to: 'dff:CLK' }, { from: 'dff:Q', to: 'esp1:12' },
    { from: 'esp1:13', to: 'dffr:D' }, { from: 'esp1:14', to: 'dffr:CLK' }, { from: 'esp1:15', to: 'dffr:R' }, { from: 'dffr:Q', to: 'esp1:16' },
    { from: 'esp1:17', to: 'dffdsr:D' }, { from: 'esp1:18', to: 'dffdsr:CLK' }, { from: 'esp1:19', to: 'dffdsr:S' }, { from: 'esp1:21', to: 'dffdsr:R' }, { from: 'dffdsr:Q', to: 'esp1:22' },
    { from: 'esp1:3V3', to: 'hc138:VCC' }, { from: 'esp1:GND', to: 'hc138:GND' },
    { from: 'esp1:23', to: 'hc138:A' }, { from: 'esp1:25', to: 'hc138:B' }, { from: 'esp1:26', to: 'hc138:C' },
    { from: 'esp1:3V3', to: 'hc138:G1' }, { from: 'esp1:GND', to: 'hc138:G2A' }, { from: 'esp1:GND', to: 'hc138:G2B' },
    { from: 'hc138:Y5', to: 'esp1:27' }, { from: 'hc138:Y0', to: 'esp1:32' },
  ],
  code: [
    'void pulse(int clk){ digitalWrite(clk,HIGH); delay(80); digitalWrite(clk,LOW); delay(80); }',
    'void setup(){ Serial.begin(115200); Serial.println("LS_RDY");',
    ' int o[]={4,5,13,14,15,17,18,19,21,23,25,26}; for(int i=0;i<12;i++) pinMode(o[i],OUTPUT);',
    ' int in[]={12,16,22,27,32}; for(int i=0;i<5;i++) pinMode(in[i],INPUT); }',
    'void loop(){',
    ' digitalWrite(4,HIGH); pulse(5); Serial.print("DFF1:"); Serial.println(digitalRead(12));',
    ' digitalWrite(4,LOW); pulse(5); Serial.print("DFF0:"); Serial.println(digitalRead(12));',
    ' digitalWrite(13,HIGH); pulse(14); Serial.print("DR1:"); Serial.println(digitalRead(16));',
    ' digitalWrite(15,HIGH); delay(120); Serial.print("DRR:"); Serial.println(digitalRead(16)); digitalWrite(15,LOW);',
    ' digitalWrite(17,LOW); digitalWrite(19,HIGH); delay(120); Serial.print("DS_S:"); Serial.println(digitalRead(22)); digitalWrite(19,LOW);',
    ' digitalWrite(21,HIGH); delay(120); Serial.print("DS_R:"); Serial.println(digitalRead(22)); digitalWrite(21,LOW);',
    ' digitalWrite(23,HIGH); digitalWrite(25,LOW); digitalWrite(26,HIGH); delay(120);',
    ' Serial.print("H138Y5:"); Serial.print(digitalRead(27)); Serial.print(" Y0:"); Serial.println(digitalRead(32));',
    ' delay(1200); }',
  ].join('\n'),
  check: (ctx) => {
    const s = ctx.serial;
    expect(s).toContain('DFF1:1'); expect(s).toContain('DFF0:0');
    expect(s).toContain('DR1:1'); expect(s).toContain('DRR:0');
    expect(s).toContain('DS_S:1'); expect(s).toContain('DS_R:0');
    expect(s).toContain('H138Y5:0'); expect(s).toContain('Y0:1');
  },
});

// ── T7: digital inputs (buttons/switch/encoder/keypad/ttp223/pir/ir-remote)
// ESP32 engine ignores internal pull-ups (esp32-inputs.spec note), so
// buttons get external 10k pull-ups to 3V3 like that spec.
define('digital-inputs', {
  forMs: 30000, needle: 'DI_RDY',
  comps: [
    { id: 'btn1', type: 'openhw-pushbutton', attrs: { pressed: true } },
    { id: 'r1', type: 'openhw-resistor', attrs: { value: '10000' } },
    { id: 'b6', type: 'openhw-pushbutton-6mm', attrs: { pressed: true } },
    { id: 'r2', type: 'openhw-resistor', attrs: { value: '10000' } },
    { id: 'sw1', type: 'openhw-slide-switch', attrs: { value: '1' } },
    { id: 'enc1', type: 'openhw-rotary-encoder' },
    { id: 'kp1', type: 'openhw-membrane-keypad', attrs: { pressedKey: '5', connectedPair: ['R2', 'C1'] } },
    { id: 'ttp1', type: 'openhw-ttp223' },
    { id: 'pir1', type: 'wokwi-pir-motion-sensor', attrs: { motion: true } },
    { id: 'irm1', type: 'openhw-ir-remote' },
  ],
  wires: [
    { from: 'esp1:4', to: 'btn1:1l' }, { from: 'esp1:GND', to: 'btn1:2l' },
    { from: 'esp1:3V3', to: 'r1:p1' }, { from: 'r1:p2', to: 'btn1:1l' },
    { from: 'esp1:5', to: 'b6:1A' }, { from: 'esp1:GND', to: 'b6:2A' },
    { from: 'esp1:3V3', to: 'r2:p1' }, { from: 'r2:p2', to: 'b6:1A' },
    { from: 'esp1:3V3', to: 'sw1:1' }, { from: 'esp1:GND', to: 'sw1:3' }, { from: 'esp1:12', to: 'sw1:2' },
    { from: 'esp1:13', to: 'enc1:CLK' }, { from: 'esp1:14', to: 'enc1:DT' }, { from: 'esp1:3V3', to: 'enc1:VCC' }, { from: 'esp1:GND', to: 'enc1:GND' },
    { from: 'esp1:15', to: 'kp1:R1' }, { from: 'esp1:16', to: 'kp1:R2' }, { from: 'esp1:17', to: 'kp1:R3' }, { from: 'esp1:18', to: 'kp1:R4' },
    { from: 'esp1:19', to: 'kp1:C1' }, { from: 'esp1:21', to: 'kp1:C2' }, { from: 'esp1:22', to: 'kp1:C3' }, { from: 'esp1:23', to: 'kp1:C4' },
    { from: 'esp1:3V3', to: 'ttp1:VCC' }, { from: 'esp1:GND', to: 'ttp1:GND' }, { from: 'esp1:25', to: 'ttp1:OUT' },
    { from: 'esp1:3V3', to: 'pir1:VCC' }, { from: 'esp1:GND', to: 'pir1:GND' }, { from: 'esp1:26', to: 'pir1:OUT' },
  ],
  events: [
    { compId: 'enc1', event: 'rotate-cw', afterMs: 4000 },
    { compId: 'enc1', event: 'rotate-cw', afterMs: 4500 },
    { compId: 'enc1', event: 'rotate-cw', afterMs: 5000 },
    { compId: 'enc1', event: 'rotate-cw', afterMs: 5500 },
    { compId: 'ttp1', event: { type: 'touch' }, afterMs: 3500 },
    { compId: 'irm1', event: { type: 'button_press', button: 'Power' }, afterMs: 4000 },
  ],
  code: [
    'int rows[4]={15,16,17,18}; int cols[4]={19,21,22,23}; int encLast=-1; int encEdges=0;',
    'void setup(){ Serial.begin(115200); Serial.println("DI_RDY");',
    ' pinMode(4,INPUT); pinMode(5,INPUT); pinMode(12,INPUT); pinMode(25,INPUT); pinMode(26,INPUT);',
    ' pinMode(13,INPUT); pinMode(14,INPUT);',
    ' for(int i=0;i<4;i++){ pinMode(rows[i],OUTPUT); digitalWrite(rows[i],LOW); pinMode(cols[i],INPUT); } }',
    'void loop(){',
    ' Serial.print("BTN:"); Serial.print(digitalRead(4)); Serial.print(" B6:"); Serial.print(digitalRead(5));',
    ' Serial.print(" SSW:"); Serial.print(digitalRead(12)); Serial.print(" TTP:"); Serial.print(digitalRead(25));',
    ' Serial.print(" PIR:"); Serial.println(digitalRead(26));',
    ' int s=(digitalRead(13)<<1)|digitalRead(14); if(encLast>=0 && s!=encLast) encEdges++; encLast=s;',
    ' Serial.print("ENC:"); Serial.print(s); Serial.print(" E:"); Serial.println(encEdges);',
    ' for(int r=0;r<4;r++){ digitalWrite(rows[r],HIGH); delay(50);',
    '  for(int c=0;c<4;c++){ if(digitalRead(cols[c])){ Serial.print("KP:"); Serial.print(r); Serial.println(c); } }',
    '  digitalWrite(rows[r],LOW); delay(50); }',
    ' delay(300); }',
  ].join('\n'),
  check: (ctx) => {
    const s = ctx.serial;
    const grab = (re) => [...s.matchAll(re)].map((m) => Number(m[1]));
    expect(grab(/BTN:(\d)/g).slice(-3).every((v) => v === 0), 'pushbutton pressed pulls LOW').toBe(true);
    expect(grab(/B6:(\d)/g).slice(-3).every((v) => v === 0), '6mm pressed pulls LOW').toBe(true);
    expect(grab(/SSW:(\d)/g).slice(-3).every((v) => v === 0), 'slide-switch wiper to GND').toBe(true);
    expect(grab(/TTP:(\d)/g)).toContain(1);
    expect(stOf(ctx, 'ttp1').output).toBe(true);
    expect(grab(/PIR:(\d)/g).slice(-3).every((v) => v === 1), 'PIR motion HIGH').toBe(true);
    expect(grab(/ E:(\d+)/g).at(-1)).toBeGreaterThanOrEqual(3);
    expect(s).toContain('KP:10');
    expect(String(stOf(ctx, 'irm1').lastCommand)).toBe('Power');
    expect(Number(customOf(ctx, 'enc1').totalRotations || 0)).toBeGreaterThanOrEqual(4);
  },
});

// ── T8: analog inputs A ──────────────────────────────────────────────────
define('analog-a', {
  forMs: 20000, needle: 'ANA_RDY',
  comps: [
    { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 50 } },
    { id: 'spot1', type: 'openhw-slide-potentiometer', attrs: { value: 25 } },
    { id: 'joy1', type: 'openhw-analog-joystick', attrs: { x: 0.25, y: 0.75 } },
    { id: 'phr1', type: 'openhw-photoresistor', attrs: { lux: 500 } },
    { id: 'ldr1', type: 'openhw-ldr-module', attrs: { light: 100 } },
    { id: 'soil1', type: 'openhw-soil-moisture-sensor', attrs: { moisture: 50 } },
  ],
  wires: [
    { from: 'esp1:34', to: 'pot1:SIG' }, { from: 'esp1:3V3', to: 'pot1:1' }, { from: 'esp1:GND', to: 'pot1:2' },
    { from: 'esp1:35', to: 'spot1:SIG' }, { from: 'esp1:3V3', to: 'spot1:VCC' }, { from: 'esp1:GND', to: 'spot1:GND' },
    { from: 'esp1:32', to: 'joy1:HORZ' }, { from: 'esp1:33', to: 'joy1:VERT' }, { from: 'esp1:3V3', to: 'joy1:VCC' }, { from: 'esp1:GND', to: 'joy1:GND' },
    { from: 'esp1:25', to: 'soil1:SIG' }, { from: 'esp1:3V3', to: 'soil1:VCC' }, { from: 'esp1:GND', to: 'soil1:GND' },
    { from: 'esp1:26', to: 'ldr1:AO' }, { from: 'esp1:3V3', to: 'ldr1:VCC' }, { from: 'esp1:GND', to: 'ldr1:GND' },
    { from: 'esp1:13', to: 'phr1:p2' }, { from: 'esp1:GND', to: 'phr1:p1' },
  ],
  code: [
    'void setup(){ Serial.begin(115200); analogReadResolution(12); Serial.println("ANA_RDY"); }',
    'void loop(){',
    ' Serial.print("POT:"); Serial.print(analogRead(34));',
    ' Serial.print(" SPOT:"); Serial.print(analogRead(35));',
    ' Serial.print(" JOY:"); Serial.print(analogRead(32)); Serial.print(","); Serial.print(analogRead(33));',
    ' Serial.print(" SOIL:"); Serial.print(analogRead(25));',
    ' Serial.print(" LDR:"); Serial.print(analogRead(26));',
    ' Serial.print(" PHR:"); Serial.println(analogRead(13)); delay(500); }',
  ].join('\n'),
  check: (ctx) => {
    const last = (re) => serialNums(ctx.serial, re).at(-1);
    const near = (v, mid, tol) => Math.abs(v - mid) < tol;
    expect(Math.abs(last(/POT:(\d+) SPOT:/g) - 2048)).toBeLessThan(600);
    expect(Math.abs(last(/SPOT:(\d+)/g) - 1024)).toBeLessThan(400);
    const joy = [...ctx.serial.matchAll(/JOY:(\d+),(\d+)/g)].at(-1);
    expect(joy).toBeTruthy();
    expect(Math.abs(Number(joy[1]) - 1024)).toBeLessThan(500);
    expect(Math.abs(Number(joy[2]) - 3071)).toBeLessThan(600);
    expect(Math.abs(last(/SOIL:(\d+)/g) - 2048)).toBeLessThan(600);
    expect(last(/LDR:(\d+)/g)).toBeGreaterThan(150);
    expect(last(/PHR:(\d+)/g)).toBeGreaterThan(1500);
  },
});

// ── T9: analog inputs B (gas/rain/ntc/photodiode/diode) ─────────────────
define('analog-b', {
  forMs: 20000, needle: 'ANB_RDY',
  comps: [
    { id: 'mq1', type: 'openhw-mq2-gas-sensor', attrs: { gasLevel: 700 } },
    { id: 'rainpad', type: 'openhw-raindrop-pad' },
    { id: 'rainmod', type: 'openhw-raindrop-module' },
    { id: 'ntct1', type: 'openhw-ntc-temperature-sensor', attrs: { temperature: 25 } },
    { id: 'ntc1', type: 'openhw-ntc-thermistor', attrs: { temperature: 25 } },
    { id: 'pd1', type: 'openhw-photodiode', attrs: { light: 50 } },
    { id: 'dio1', type: 'openhw-diode' },
  ],
  wires: [
    { from: 'esp1:34', to: 'mq1:AO' }, { from: 'esp1:3V3', to: 'mq1:VCC' }, { from: 'esp1:GND', to: 'mq1:GND' },
    { from: 'esp1:35', to: 'rainpad:AOUT' }, { from: 'esp1:GND', to: 'rainpad:GND' },
    { from: 'esp1:32', to: 'rainmod:AO' }, { from: 'esp1:3V3', to: 'rainmod:VCC' }, { from: 'esp1:GND', to: 'rainmod:GND' },
    { from: 'esp1:33', to: 'ntct1:OUT' }, { from: 'esp1:3V3', to: 'ntct1:VCC' }, { from: 'esp1:GND', to: 'ntct1:GND' },
    { from: 'esp1:25', to: 'ntc1:A0' }, { from: 'esp1:3V3', to: 'ntc1:VCC' }, { from: 'esp1:GND', to: 'ntc1:GND' },
    { from: 'esp1:26', to: 'pd1:A' }, { from: 'esp1:16', to: 'pd1:C' },
    { from: 'esp1:17', to: 'dio1:A' }, { from: 'esp1:27', to: 'dio1:C' },
  ],
  events: [{ compId: 'rainpad', event: { type: 'rain_level', value: 300 }, afterMs: 3000 }],
  code: [
    'void setup(){ Serial.begin(115200); analogReadResolution(12); Serial.println("ANB_RDY");',
    ' pinMode(16,OUTPUT); digitalWrite(16,HIGH); pinMode(17,OUTPUT); }',
    'void loop(){',
    ' digitalWrite(17,LOW); delay(120); int off=analogRead(27);',
    ' digitalWrite(17,HIGH); delay(120); int on=analogRead(27);',
    ' Serial.print("MQ2:"); Serial.print(analogRead(34));',
    ' Serial.print(" RAINPAD:"); Serial.print(analogRead(35));',
    ' Serial.print(" RAINMOD:"); Serial.print(analogRead(32));',
    ' Serial.print(" NTCT:"); Serial.print(analogRead(33));',
    ' Serial.print(" NTC:"); Serial.print(analogRead(25));',
    ' Serial.print(" PD:"); Serial.print(analogRead(26));',
    ' Serial.print(" DIO_OFF:"); Serial.print(off); Serial.print(" DIO_ON:"); Serial.println(on); delay(400); }',
  ].join('\n'),
  check: (ctx) => {
    const last = (re) => serialNums(ctx.serial, re).at(-1);
    expect(last(/MQ2:(\d+)/g)).toBeGreaterThan(800);
    expect(last(/RAINPAD:(\d+)/g)).toBeGreaterThan(150);
    expect(last(/RAINMOD:(\d+)/g)).toBeGreaterThan(100);
    expect(last(/NTCT:(\d+)/g)).toBeGreaterThan(1200);
    expect(last(/NTC:(\d+)/g)).toBeGreaterThan(1200);
    expect(last(/PD:(\d+)/g)).toBeGreaterThan(800);
    expect(last(/DIO_ON:(\d+)/g)).toBeGreaterThan(2000);
    expect(Number(stOf(ctx, 'mq1').gasLevel)).toBe(700);
  },
});

// ── T10: power parts (battery/power-supply/charger/resistor divider) ────
define('power-parts', {
  forMs: 20000, needle: 'PWR_RDY',
  comps: [
    { id: 'psu1', type: 'openhw-power-supply', attrs: { voltage: '5.0' } },
    { id: 'bat1', type: 'openhw-battery' },
    { id: 'chg1', type: 'openhw-charger' },
    { id: 'rdiv1', type: 'openhw-resistor', attrs: { value: '10000' } },
    { id: 'rdiv2', type: 'openhw-resistor', attrs: { value: '10000' } },
  ],
  wires: [
    { from: 'psu1:5V', to: 'esp1:34' },
    { from: 'psu1:GND', to: 'esp1:GND' },
    { from: 'bat1:VCC', to: 'esp1:35' }, { from: 'bat1:GND', to: 'esp1:GND' },
    { from: 'psu1:5V', to: 'chg1:IN+' }, { from: 'psu1:GND', to: 'chg1:IN-' },
    { from: 'bat1:VCC', to: 'chg1:BAT+' }, { from: 'bat1:GND', to: 'chg1:BAT-' },
    { from: 'esp1:25', to: 'rdiv1:p1' }, { from: 'rdiv1:p2', to: 'rdiv2:p1' },
    { from: 'rdiv2:p1', to: 'esp1:26' }, { from: 'rdiv2:p2', to: 'esp1:GND' },
  ],
  code: [
    'void setup(){ Serial.begin(115200); analogReadResolution(12); pinMode(25,OUTPUT); digitalWrite(25,HIGH); Serial.println("PWR_RDY"); }',
    'void loop(){ Serial.print("PSU:"); Serial.print(analogRead(34)); Serial.print(" BAT:"); Serial.print(analogRead(35)); Serial.print(" DIV:"); Serial.println(analogRead(26)); delay(500); }',
  ].join('\n'),
  check: (ctx) => {
    const last = (re) => serialNums(ctx.serial, re).at(-1);
    expect(last(/PSU:(\d+)/g)).toBeGreaterThan(2000);
    expect(last(/BAT:(\d+)/g)).toBeGreaterThan(2000);
    expect(last(/DIV:(\d+)/g)).toBeGreaterThan(800); expect(last(/DIV:(\d+)/g)).toBeLessThan(3200);
    console.log('SWEEP power-parts charger state=', JSON.stringify(stOf(ctx, 'chg1')), 'battery=', JSON.stringify(stOf(ctx, 'bat1')).slice(0, 200));
  },
});

// ── T11: breadboards conduct (row a-e to LED) ────────────────────────────
define('breadboards', {
  forMs: 18000, needle: 'BB_RDY',
  comps: [
    { id: 'bb1', type: 'openhw-breadboard' },
    { id: 'bb2', type: 'openhw-breadboard-half' },
    { id: 'bb3', type: 'openhw-breadboard-mini' },
    { id: 'ledbb', type: 'openhw-led' },
    { id: 'ledhalf', type: 'openhw-led' },
    { id: 'ledmini', type: 'openhw-led' },
  ],
  wires: [
    { from: 'esp1:4', to: 'bb1:5a' }, { from: 'bb1:5e', to: 'ledbb:A' }, { from: 'esp1:GND', to: 'ledbb:K' },
    { from: 'esp1:5', to: 'bb2:5a' }, { from: 'bb2:5e', to: 'ledhalf:A' }, { from: 'esp1:GND', to: 'ledhalf:K' },
    { from: 'esp1:12', to: 'bb3:5a' }, { from: 'bb3:5e', to: 'ledmini:A' }, { from: 'esp1:GND', to: 'ledmini:K' },
  ],
  code: 'void setup(){Serial.begin(115200);pinMode(4,OUTPUT);pinMode(5,OUTPUT);pinMode(12,OUTPUT);digitalWrite(4,HIGH);digitalWrite(5,HIGH);digitalWrite(12,HIGH);Serial.println("BB_RDY");}\nvoid loop(){Serial.println("BB_TICK");delay(700);}',
  check: (ctx) => {
    for (const id of ['ledbb', 'ledhalf', 'ledmini']) {
      const s = stOf(ctx, id);
      expect(s.illuminated === true || Number(s.brightness) > 100 || Number(s.analogVoltages?.A) > 2.5, `${id} lit through breadboard`).toBe(true);
    }
  },
});

// ── T12: I2C batch A ─────────────────────────────────────────────────────
define('i2c-a', {
  forMs: 40000, needle: 'I2CA_RDY', librariesTxt: 'LiquidCrystal I2C\n',
  comps: [
    { id: 'mpu1', type: 'openhw-mpu6050' },
    { id: 'adx1', type: 'openhw-adxl345' },
    { id: 'bmp1', type: 'openhw-bmp180-breakout' },
    { id: 'oled1', type: 'openhw-ssd1306-oled' },
    { id: 'pca1', type: 'openhw-pca9685', attrs: { i2cAddress: '0x40' } },
    { id: 'lcd1', type: 'openhw-lcd1602-i2c' },
    { id: 'tch1', type: 'openhw-ili9341-touch' },
  ],
  wires: [
    { from: 'esp1:21', to: 'mpu1:SDA' }, { from: 'esp1:22', to: 'mpu1:SCL' }, { from: 'esp1:3V3', to: 'mpu1:VCC' }, { from: 'esp1:GND', to: 'mpu1:GND' },
    { from: 'esp1:21', to: 'adx1:SDA' }, { from: 'esp1:22', to: 'adx1:SCL' }, { from: 'esp1:3V3', to: 'adx1:VCC' }, { from: 'esp1:3V3', to: 'adx1:CS' }, { from: 'esp1:GND', to: 'adx1:SDO' }, { from: 'esp1:GND', to: 'adx1:GND' },
    { from: 'esp1:21', to: 'bmp1:SDA' }, { from: 'esp1:22', to: 'bmp1:SCL' }, { from: 'esp1:3V3', to: 'bmp1:VIN' }, { from: 'esp1:GND', to: 'bmp1:GND' },
    { from: 'esp1:21', to: 'oled1:SDA' }, { from: 'esp1:22', to: 'oled1:SCL' }, { from: 'esp1:3V3', to: 'oled1:VCC' }, { from: 'esp1:GND', to: 'oled1:GND' },
    { from: 'esp1:21', to: 'pca1:SDA' }, { from: 'esp1:22', to: 'pca1:SCL' }, { from: 'esp1:3V3', to: 'pca1:VCC_IN' }, { from: 'esp1:GND', to: 'pca1:GND_IN' },
    { from: 'esp1:21', to: 'lcd1:SDA' }, { from: 'esp1:22', to: 'lcd1:SCL' }, { from: 'esp1:3V3', to: 'lcd1:VCC' }, { from: 'esp1:GND', to: 'lcd1:GND' },
    { from: 'esp1:21', to: 'tch1:SDA' }, { from: 'esp1:22', to: 'tch1:SCL' }, { from: 'esp1:3V3', to: 'tch1:VCC' }, { from: 'esp1:GND', to: 'tch1:GND' },
  ],
  code: [
    '#include <Wire.h>',
    '#include <LiquidCrystal_I2C.h>',
    'LiquidCrystal_I2C lcd(0x27,16,2);',
    'void wr(uint8_t a,uint8_t r,uint8_t v){Wire.beginTransmission(a);Wire.write(r);Wire.write(v);Wire.endTransmission();}',
    'int rd(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(a,(uint8_t)1);return Wire.read();}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial.println("I2CA_RDY");',
    ' wr(0x68,0x6B,0); wr(0x53,0x2D,0x08); delay(150);',
    ' lcd.init(); lcd.backlight(); lcd.setCursor(0,0); lcd.print("OpenHW"); lcd.setCursor(0,1); lcd.print("ESP32"); delay(150);',
    ' Wire.beginTransmission(0x3C); Wire.write(0x00); uint8_t initSeq[]={0xAE,0xD5,0x80,0xA8,0x3F,0xD3,0x00,0x40,0x8D,0x14,0x20,0x00,0xA1,0xC8,0xDA,0x12,0x81,0xCF,0xD9,0xF1,0xDB,0x40,0xA4,0xA6,0xAF}; for(int i=0;i<25;i++) Wire.write(initSeq[i]); Wire.endTransmission(); delay(120);',
    ' Wire.beginTransmission(0x3C); Wire.write(0x40); for(int i=0;i<128;i++) Wire.write(0x5A); Wire.endTransmission(); delay(120);',
    ' wr(0x40,0x00,0x00); wr(0x40,0xFE,121);',
    ' Wire.beginTransmission(0x40); Wire.write(0x06); Wire.write(0x00); Wire.write(0x00); Wire.write(0x00); Wire.write(0x08); Wire.endTransmission();',
    ' Wire.beginTransmission(0x40); Wire.write(0x0A); Wire.write(0x00); Wire.write(0x00); Wire.write(0xFF); Wire.write(0x0F); Wire.endTransmission();',
    ' Serial.println("I2CA_SET"); }',
    'void loop(){',
    ' Wire.beginTransmission(0x68); Wire.write(0x3B); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)6);',
    ' int ax=Wire.read()<<8|Wire.read(); int ay=Wire.read()<<8|Wire.read(); int az=Wire.read()<<8|Wire.read();',
    ' Serial.print("MPU:"); Serial.print(ax); Serial.print(","); Serial.print(ay); Serial.print(","); Serial.println(az);',
    ' Serial.print("ADX_ID:"); Serial.println(rd(0x53,0x00),HEX);',
    ' Wire.beginTransmission(0x53); Wire.write(0x32); Wire.endTransmission(false); Wire.requestFrom(0x53,(uint8_t)6);',
    ' int x=Wire.read()|(Wire.read()<<8); int y=Wire.read()|(Wire.read()<<8); int z=Wire.read()|(Wire.read()<<8);',
    ' Serial.print("ADX:"); Serial.print(x); Serial.print(","); Serial.print(y); Serial.print(","); Serial.println(z);',
    ' Serial.print("BMP_ID:"); Serial.println(rd(0x77,0xD0),HEX);',
    ' Serial.print("TS_ID:"); Serial.println(rd(0x38,0xA8),HEX);',
    ' delay(600); }',
  ].join('\n'),
  check: (ctx) => {
    const s = ctx.serial;
    const mpu = [...s.matchAll(/MPU:(-?\d+),(-?\d+),(-?\d+)/g)].at(-1);
    expect(mpu).toBeTruthy();
    expect(Math.abs(Number(mpu[3]) - 16384)).toBeLessThan(3000);
    expect(s).toContain('ADX_ID:E5');
    const adx = [...s.matchAll(/ADX:(-?\d+),(-?\d+),(-?\d+)/g)].at(-1);
    expect(adx).toBeTruthy();
    expect(Math.abs(Number(adx[3]) - 256)).toBeLessThan(120);
    expect(s).toContain('BMP_ID:55');
    expect(s).toContain('TS_ID:11');
    const oledState = stOf(ctx, 'oled1');
    const vram = oledState.vram || {};
    const nz = Array.isArray(vram) ? vram.filter((b) => b).length : Object.values(vram).filter((b) => b).length;
    console.log('SWEEP i2c-a oled nz=', nz, 'updateCount=', oledState.updateCount, 'i2cRx=', oledState.i2cRxBytes);
    expect(nz > 0 || Number(oledState.updateCount || 0) > 0).toBe(true);
    const duty = customOf(ctx, 'pca1').dutyCycles || {};
    expect(Number(duty['0'] ?? duty[0] ?? NaN)).toBeGreaterThan(5);
    const lines = (stOf(ctx, 'lcd1').lines || []).join(' ');
    expect(lines).toContain('OpenHW');
  },
});

// ── T13: I2C batch B ─────────────────────────────────────────────────────
define('i2c-b', {
  forMs: 40000, needle: 'I2CB_RDY', librariesTxt: 'LiquidCrystal I2C\n',
  comps: [
    { id: 'rtc1', type: 'openhw-ds1307-rtc', attrs: { datetime: '2024-01-01T12:34:56' } },
    { id: 'pca2', type: 'openhw-pca9865', attrs: { i2cAddress: '0x41' } },
    { id: 'ina1', type: 'openhw-ina219' },
    { id: 'lcd2', type: 'openhw-lcd2004-i2c' },
    { id: 'ads1', type: 'openhw-ads1115', attrs: { address: '0x48', ain0: '1.65', ain1: '1.65', ain2: '2.5', ain3: '3.3' } },
    { id: 'bh1', type: 'openhw-bh1750', attrs: { address: '0x23' } },
    { id: 'sht1', type: 'openhw-sht31', attrs: { address: '0x44' } },
    { id: 'pcf1', type: 'openhw-pcf8574' },
    { id: 'mcp1', type: 'openhw-mcp23017' },
    { id: 'max1', type: 'max30102' },
  ],
  wires: [
    { from: 'esp1:21', to: 'rtc1:SDA' }, { from: 'esp1:22', to: 'rtc1:SCL' }, { from: 'esp1:3V3', to: 'rtc1:VCC' }, { from: 'esp1:GND', to: 'rtc1:GND' },
    { from: 'esp1:21', to: 'pca2:SDA' }, { from: 'esp1:22', to: 'pca2:SCL' }, { from: 'esp1:3V3', to: 'pca2:VCC' }, { from: 'esp1:GND', to: 'pca2:GND' },
    { from: 'esp1:21', to: 'ina1:SDA' }, { from: 'esp1:22', to: 'ina1:SCL' }, { from: 'esp1:3V3', to: 'ina1:VCC' }, { from: 'esp1:GND', to: 'ina1:GND' },
    { from: 'esp1:21', to: 'lcd2:SDA' }, { from: 'esp1:22', to: 'lcd2:SCL' }, { from: 'esp1:3V3', to: 'lcd2:VCC' }, { from: 'esp1:GND', to: 'lcd2:GND' },
    { from: 'esp1:21', to: 'ads1:SDA' }, { from: 'esp1:22', to: 'ads1:SCL' }, { from: 'esp1:3V3', to: 'ads1:VCC' }, { from: 'esp1:GND', to: 'ads1:GND' },
    { from: 'esp1:21', to: 'bh1:SDA' }, { from: 'esp1:22', to: 'bh1:SCL' }, { from: 'esp1:3V3', to: 'bh1:VCC' }, { from: 'esp1:GND', to: 'bh1:GND' },
    { from: 'esp1:21', to: 'sht1:SDA' }, { from: 'esp1:22', to: 'sht1:SCL' }, { from: 'esp1:3V3', to: 'sht1:VCC' }, { from: 'esp1:GND', to: 'sht1:GND' },
    { from: 'esp1:21', to: 'pcf1:SDA' }, { from: 'esp1:22', to: 'pcf1:SCL' }, { from: 'esp1:3V3', to: 'pcf1:VCC' }, { from: 'esp1:GND', to: 'pcf1:GND' }, { from: 'esp1:25', to: 'pcf1:P0' },
    { from: 'esp1:21', to: 'mcp1:SDA' }, { from: 'esp1:22', to: 'mcp1:SCL' }, { from: 'esp1:3V3', to: 'mcp1:VCC' }, { from: 'esp1:GND', to: 'mcp1:GND' },
    { from: 'esp1:3V3', to: 'mcp1:A0' }, { from: 'esp1:GND', to: 'mcp1:A1' }, { from: 'esp1:GND', to: 'mcp1:A2' },
    { from: 'esp1:21', to: 'max1:SDA' }, { from: 'esp1:22', to: 'max1:SCL' }, { from: 'esp1:3V3', to: 'max1:VIN' }, { from: 'esp1:GND', to: 'max1:GND' },
  ],
  code: [
    '#include <Wire.h>',
    '#include <LiquidCrystal_I2C.h>',
    'LiquidCrystal_I2C lcd(0x27,20,4);',
    'void wr(uint8_t a,uint8_t r,uint8_t v){Wire.beginTransmission(a);Wire.write(r);Wire.write(v);Wire.endTransmission();}',
    'int rd1(uint8_t a,uint8_t r){Wire.beginTransmission(a);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(a,(uint8_t)1);return Wire.read();}',
    'uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial.println("I2CB_RDY");',
    ' lcd.init(); lcd.backlight(); lcd.setCursor(0,0); lcd.print("OpenHW"); lcd.setCursor(0,1); lcd.print("ESP32"); delay(150);',
    ' wr(0x41,0x00,0x00); wr(0x41,0xFE,121);',
    ' Wire.beginTransmission(0x41); Wire.write(0x06); Wire.write(0x00); Wire.write(0x00); Wire.write(0x00); Wire.write(0x08); Wire.endTransmission();',
    ' wr(0x21,0x00,0x00); wr(0x21,0x12,0xA5); delay(80); pinMode(25,OUTPUT); digitalWrite(25,HIGH);',
    ' Wire.beginTransmission(0x20); Wire.write(0xFF); Wire.endTransmission(); delay(80);',
    ' Wire.beginTransmission(0x48); Wire.write(0x01); Wire.write(0xC1); Wire.write(0x83); Wire.endTransmission();',
    ' Wire.beginTransmission(0x44); Wire.write(0x2C); Wire.write(0x06); Wire.endTransmission();',
    ' Serial.println("I2CB_SET"); }',
    'void loop(){',
    ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
    ' int sec=bcd(Wire.read()); int min=bcd(Wire.read()); int hr=bcd(Wire.read()); Wire.read(); int day=bcd(Wire.read()); int mon=bcd(Wire.read()); int yr=bcd(Wire.read());',
    ' Serial.print("RTC:"); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" D"); Serial.print(day); Serial.print("/"); Serial.print(mon); Serial.print("/20"); Serial.println(yr);',
    ' Wire.beginTransmission(0x48); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x48,(uint8_t)2); int ads=Wire.read()<<8|Wire.read();',
    ' Serial.print("ADS:"); Serial.println(ads);',
    ' Wire.beginTransmission(0x23); Wire.write(0x10); Wire.endTransmission(); delay(200); Wire.requestFrom(0x23,(uint8_t)2); int bh=Wire.read()<<8|Wire.read();',
    ' Serial.print("BH:"); Serial.println(bh);',
    ' Wire.beginTransmission(0x44); Wire.requestFrom(0x44,(uint8_t)6); int traw=Wire.read()<<8|Wire.read(); Wire.read(); int hraw=Wire.read()<<8|Wire.read();',
    ' Serial.print("SHT_T:"); Serial.print(traw); Serial.print(" SHT_H:"); Serial.println(hraw);',
    ' int inaCfg=rd1(0x40,0x00); Serial.print("INA_CFG:"); Serial.println(inaCfg,HEX);',
    ' Wire.beginTransmission(0x40); Wire.write(0x02); Wire.endTransmission(false); Wire.requestFrom(0x40,(uint8_t)2); int inaBus=Wire.read()<<8|Wire.read();',
    ' Serial.print("INA_BUS:"); Serial.println(inaBus);',
    ' Wire.requestFrom(0x20,(uint8_t)1); int pcf=Wire.read(); Serial.print("PCF:"); Serial.println(pcf,HEX);',
    ' Serial.print("MCP_GPIO:"); Serial.println(rd1(0x21,0x12),HEX);',
    ' Serial.print("MCP_OLATA:"); Serial.println(rd1(0x21,0x14),HEX);',
    ' Serial.print("MAX_ID:"); Serial.println(rd1(0x57,0xFF),HEX);',
    ' delay(700); }',
  ].join('\n'),
  check: (ctx) => {
    const s = ctx.serial;
    const rtc = [...s.matchAll(/RTC:(\d+):(\d+):(\d+) D(\d+)\/(\d+)\/20(\d+)/g)].at(-1);
    expect(rtc).toBeTruthy();
    expect([Number(rtc[4]), Number(rtc[5]), Number(rtc[6])]).toEqual([1, 1, 24]);
    expect(Number(rtc[1]) === 12 || Number(rtc[1]) === 13).toBe(true);
    const ads = serialNums(s, /ADS:(-?\d+)/g).at(-1);
    console.log('SWEEP i2c-b ADS last=', ads);
    expect(ads).toBeGreaterThan(6000);
    expect(serialNums(s, /BH:(\d+)/g).at(-1)).toBeGreaterThan(100);
    const sht = [...s.matchAll(/SHT_T:(\d+) SHT_H:(\d+)/g)].at(-1);
    expect(sht).toBeTruthy();
    expect(Number(sht[1])).toBeGreaterThan(15000); expect(Number(sht[1])).toBeLessThan(45000);
    expect(s).toContain('INA_BUS:');
    expect(Number(stOf(ctx, 'ina1').busVoltage || stOf(ctx, 'ina1').busVoltageV || 0)).toBeGreaterThan(1);
    const lines = (stOf(ctx, 'lcd2').lines || []).join(' ');
    expect(lines).toContain('OpenHW');
    const duty = customOf(ctx, 'pca2').dutyCycles || {};
    expect(Number(duty['0'] ?? duty[0] ?? NaN)).toBeGreaterThan(5);
    expect(s).toContain('PCF:FF'); expect(Number(stOf(ctx, 'pcf1').latch)).toBe(255);
    expect(s).toContain('MCP_GPIO:'); // MCP23017 verdict: iso-mcp23017 (batch staging interference)
    // MAX30102 batch reads suffer staging interference; verdict in iso-max30102.
    expect(s).toContain('MAX_ID:');
  },
});

// ── T14: DS3231 + simulation-monitor + logic-analyzer ────────────────────
define('i2c-c-misc', {
  forMs: 25000, needle: 'I2CC_RDY', sample: true,
  comps: [
    { id: 'ds1', type: 'openhw-ds3231', attrs: { address: '0x68' } },
    { id: 'sim1', type: 'openhw-simulation-monitor' },
    { id: 'la1', type: 'openhw-logic-analyzer' },
  ],
  wires: [
    { from: 'esp1:21', to: 'ds1:SDA' }, { from: 'esp1:22', to: 'ds1:SCL' }, { from: 'esp1:3V3', to: 'ds1:VCC' }, { from: 'esp1:GND', to: 'ds1:GND' },
    { from: 'esp1:3V3', to: 'sim1:VCC' }, { from: 'esp1:GND', to: 'sim1:GND' }, { from: 'esp1:17', to: 'sim1:TX' }, { from: 'esp1:16', to: 'sim1:RX' },
    { from: 'esp1:GND', to: 'la1:GND' },
    { from: 'esp1:4', to: 'la1:D0' }, { from: 'esp1:5', to: 'la1:D1' }, { from: 'esp1:12', to: 'la1:D2' }, { from: 'esp1:13', to: 'la1:D3' },
    { from: 'esp1:14', to: 'la1:D4' }, { from: 'esp1:15', to: 'la1:D5' }, { from: 'esp1:18', to: 'la1:D6' }, { from: 'esp1:19', to: 'la1:D7' },
  ],
  code: [
    '#include <Wire.h>',
    'uint8_t bcd(uint8_t v){return (v>>4)*10+(v&0x0F);}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial2.begin(9600, SERIAL_8N1, 16, 17);',
    ' int la[]={4,5,12,13,14,15,18,19}; for(int i=0;i<8;i++) pinMode(la[i],OUTPUT);',
    ' Serial.println("I2CC_RDY"); }',
    'void loop(){',
    ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
    ' int sec=bcd(Wire.read()); int min=bcd(Wire.read()); int hr=bcd(Wire.read()); Wire.read(); int day=bcd(Wire.read()); int mon=bcd(Wire.read()); int yr=bcd(Wire.read());',
    ' Serial.print("DS3231:"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.println(sec);',
    ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2); int tmsb=Wire.read(); int tlsb=Wire.read();',
    ' Serial.print("DS3231_T:"); Serial.println(tmsb + (tlsb>>6)*0.25);',
    ' Serial2.println("SIMMON_PING");',
    ' for(int p=0;p<8;p++){ digitalWrite(4,(p&1)); digitalWrite(5,(p&2)); digitalWrite(12,(p&4)); digitalWrite(13,(p&8)); digitalWrite(14,(p&16)); digitalWrite(15,(p&32)); digitalWrite(18,(p&64)); digitalWrite(19,(p&128)); delay(120); }',
    ' delay(300); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toMatch(/DS3231:26\/1\/1 /);
    expect(ctx.serial).toMatch(/DS3231_T:2[0-9]/);
    const sim = stOf(ctx, 'sim1');
    console.log('SWEEP i2c-c-misc sim-monitor state=', JSON.stringify(sim).slice(0, 300));
    expect(Number(sim.simulationSpeed || 0) > 0 || Number(sim.workerCpuLoadPercentage || 0) > 0).toBe(true);
    expect(anyState(ctx, 'la1', (s) => s.active === true), 'logic-analyzer saw toggling').toBe(true);
  },
});

// ── T15: SPI batch A (write-only display/IO devices) ─────────────────────
define('spi-a', {
  forMs: 35000, needle: 'SPIA_RDY',
  comps: [
    { id: 'mx1', type: 'openhw-max7219' },
    { id: 's595', type: 'openhw-74hc595' },
    { id: 'nls1', type: 'openhw-nlsf595' },
    { id: 'ili1', type: 'openhw-ili9341' },
    { id: 'st1', type: 'openhw-st7735' },
  ],
  wires: [
    { from: 'esp1:23', to: 'mx1:DIN' }, { from: 'esp1:18', to: 'mx1:CLK' }, { from: 'esp1:5', to: 'mx1:CS' }, { from: 'esp1:3V3', to: 'mx1:VCC' }, { from: 'esp1:GND', to: 'mx1:GND' },
    { from: 'esp1:23', to: 's595:ser' }, { from: 'esp1:18', to: 's595:srclk' }, { from: 'esp1:17', to: 's595:rclk' }, { from: 'esp1:4', to: 's595:srclr' },
    { from: 'esp1:GND', to: 's595:oe' }, { from: 'esp1:3V3', to: 's595:vcc' }, { from: 'esp1:GND', to: 's595:gnd' },
    { from: 'esp1:23', to: 'nls1:MOSI' }, { from: 'esp1:18', to: 'nls1:SCK' }, { from: 'esp1:16', to: 'nls1:CS' }, { from: 'esp1:3V3', to: 'nls1:VCC' }, { from: 'esp1:GND', to: 'nls1:GND' },
    { from: 'esp1:23', to: 'ili1:MOSI' }, { from: 'esp1:18', to: 'ili1:SCK' }, { from: 'esp1:21', to: 'ili1:CS' }, { from: 'esp1:22', to: 'ili1:DC' }, { from: 'esp1:15', to: 'ili1:RESET' }, { from: 'esp1:3V3', to: 'ili1:VCC' }, { from: 'esp1:GND', to: 'ili1:GND' },
    { from: 'esp1:23', to: 'st1:MOSI' }, { from: 'esp1:18', to: 'st1:SCK' }, { from: 'esp1:25', to: 'st1:CS' }, { from: 'esp1:26', to: 'st1:DC' }, { from: 'esp1:27', to: 'st1:RESET' }, { from: 'esp1:3V3', to: 'st1:VCC' }, { from: 'esp1:GND', to: 'st1:GND' }, { from: 'esp1:3V3', to: 'st1:LED' },
  ],
  code: [
    '#include <SPI.h>',
    'void setup(){ Serial.begin(115200); Serial.println("SPIA_RDY");',
    ' pinMode(5,OUTPUT); pinMode(17,OUTPUT); pinMode(4,OUTPUT); pinMode(16,OUTPUT);',
    ' pinMode(21,OUTPUT); pinMode(22,OUTPUT); pinMode(15,OUTPUT); pinMode(25,OUTPUT); pinMode(26,OUTPUT); pinMode(27,OUTPUT);',
    ' digitalWrite(5,HIGH); digitalWrite(17,LOW); digitalWrite(4,HIGH); digitalWrite(16,HIGH); digitalWrite(21,HIGH); digitalWrite(25,HIGH);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0x0C); SPI.transfer(0x01); digitalWrite(5,HIGH); delay(80);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0x0A); SPI.transfer(0x08); digitalWrite(5,HIGH); delay(80);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0x0B); SPI.transfer(0x07); digitalWrite(5,HIGH); delay(80);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0x01); SPI.transfer(0x7E); digitalWrite(5,HIGH); delay(80);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0x02); SPI.transfer(0x30); digitalWrite(5,HIGH); delay(80);',
    ' SPI.transfer(0x81); delay(80); digitalWrite(17,HIGH); delay(80);',
    ' digitalWrite(16,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x04); digitalWrite(16,HIGH); delay(80);',
    ' digitalWrite(22,LOW); delay(80); digitalWrite(21,LOW); delay(60); SPI.transfer(0x2A); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(22,HIGH); delay(80); digitalWrite(21,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x0F); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(22,LOW); delay(80); digitalWrite(21,LOW); delay(60); SPI.transfer(0x2B); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(22,HIGH); delay(80); digitalWrite(21,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x0F); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(22,LOW); delay(80); digitalWrite(21,LOW); delay(60); SPI.transfer(0x2C); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(22,HIGH); delay(80); digitalWrite(21,LOW); for(int i=0;i<256;i++){ SPI.transfer(0xF8); SPI.transfer(0x00); } digitalWrite(21,HIGH); delay(120);',
    ' digitalWrite(26,LOW); delay(80); digitalWrite(25,LOW); delay(60); SPI.transfer(0x2A); digitalWrite(25,HIGH); delay(80);',
    ' digitalWrite(26,HIGH); delay(80); digitalWrite(25,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x0F); digitalWrite(25,HIGH); delay(80);',
    ' digitalWrite(26,LOW); delay(80); digitalWrite(25,LOW); delay(60); SPI.transfer(0x2B); digitalWrite(25,HIGH); delay(80);',
    ' digitalWrite(26,HIGH); delay(80); digitalWrite(25,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x0F); digitalWrite(25,HIGH); delay(80);',
    ' digitalWrite(26,LOW); delay(80); digitalWrite(25,LOW); delay(60); SPI.transfer(0x2C); digitalWrite(25,HIGH); delay(80);',
    ' digitalWrite(26,HIGH); delay(80); digitalWrite(25,LOW); for(int i=0;i<256;i++){ SPI.transfer(0x00); SPI.transfer(0xF8); } digitalWrite(25,HIGH); delay(120);',
    ' Serial.println("SPIA_DONE"); }',
    'void loop(){ Serial.println("SPIA_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    // Shared-bus CS/DC attribution on the poll-sampled ESP32 bridge is
    // timing-fragile in batch; per-device verdicts are the iso-* tests.
    const mx = customOf(ctx, 'mx1');
    console.log('SWEEP spi-a batch mx=', JSON.stringify(mx), 's595=', JSON.stringify(stOf(ctx, 's595')).slice(0, 160));
    expect(mx.shutdown === false || stOf(ctx, 'mx1').shutdown === false, 'max7219 running').toBe(true);
  },
});

// ── T16: SPI batch B (Nokia5110 + MCP3008 MISO read) ─────────────────────
define('spi-b', {
  forMs: 35000, needle: 'SPIB_RDY',
  comps: [
    { id: 'n5110', type: 'openhw-nokia-5110' },
    { id: 'mcp3', type: 'openhw-mcp3008' },
  ],
  wires: [
    { from: 'esp1:23', to: 'n5110:DN' }, { from: 'esp1:18', to: 'n5110:SCLK' }, { from: 'esp1:4', to: 'n5110:SCE' }, { from: 'esp1:16', to: 'n5110:DC' }, { from: 'esp1:17', to: 'n5110:RST' },
    { from: 'esp1:3V3', to: 'n5110:VCC' }, { from: 'esp1:3V3', to: 'n5110:LED' }, { from: 'esp1:GND', to: 'n5110:GND' },
    { from: 'esp1:23', to: 'mcp3:DIN' }, { from: 'esp1:18', to: 'mcp3:CLK' }, { from: 'esp1:19', to: 'mcp3:DOUT' }, { from: 'esp1:21', to: 'mcp3:CS' },
    { from: 'esp1:3V3', to: 'mcp3:VDD' }, { from: 'esp1:3V3', to: 'mcp3:VREF' }, { from: 'esp1:GND', to: 'mcp3:GND' }, { from: 'esp1:25', to: 'mcp3:CH2' },
  ],
  code: [
    '#include <SPI.h>',
    'void ncmd(uint8_t c){digitalWrite(16,LOW);delay(60);digitalWrite(4,LOW);delay(60); SPI.transfer(c);digitalWrite(4,HIGH);delay(60);}',
    'void setup(){ Serial.begin(115200); Serial.println("SPIB_RDY");',
    ' pinMode(4,OUTPUT); pinMode(16,OUTPUT); pinMode(17,OUTPUT); pinMode(21,OUTPUT);',
    ' digitalWrite(4,HIGH); digitalWrite(21,HIGH); digitalWrite(17,HIGH); delay(60); digitalWrite(17,LOW); delay(60); digitalWrite(17,HIGH); delay(60);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));',
    ' ncmd(0x21); ncmd(0xC0); ncmd(0x06); ncmd(0x13); ncmd(0x20); ncmd(0x0C);',
    ' digitalWrite(16,HIGH); delay(80); digitalWrite(4,LOW); for(int i=0;i<504;i++) SPI.transfer(0xFF); digitalWrite(4,HIGH); delay(80);',
    ' dacWrite(25,155); delay(80);',
    ' digitalWrite(21,LOW); delay(60); SPI.transfer(0x28); SPI.transfer(0xFF); SPI.transfer(0xFF); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(21,LOW); delay(60); uint8_t b1=SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); digitalWrite(21,HIGH);',
    ' Serial.print("MCP3008:"); Serial.print((b2<<2)|(b3>>6)); Serial.print(" raw="); Serial.print(b1); Serial.print(","); Serial.print(b2); Serial.print(","); Serial.println(b3);',
    ' Serial.println("SPIB_DONE"); }',
    'void loop(){ Serial.println("SPIB_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    const fill = Number(customOf(ctx, 'n5110').fillPercent ?? NaN);
    const fb = String(stOf(ctx, 'n5110').fbStr || '');
    console.log('SWEEP spi-b nokia fill=', fill, 'fbLen=', fb.length, 'mcp3008 state=', JSON.stringify(stOf(ctx, 'mcp3')));
    expect(Number.isFinite(fill) ? fill > 90 : fb.length === 1008).toBe(true);
    const code = serialNums(ctx.serial, /MCP3008:(\d+)/g).at(-1);
    expect(code).toBeGreaterThan(100);
    expect(code).toBeGreaterThan(400); expect(code).toBeLessThan(800);
  },
});

// ── T17: SPI batch C (RFID/radio MISO register reads) ────────────────────
define('spi-c', {
  forMs: 30000, needle: 'SPIC_RDY',
  comps: [
    { id: 'rf1', type: 'openhw-mfrc522' },
    { id: 'nrf1', type: 'openhw-nrf24l01' },
    { id: 'cc1', type: 'openhw-cc1101' },
  ],
  wires: [
    { from: 'esp1:23', to: 'rf1:MOSI' }, { from: 'esp1:18', to: 'rf1:SCK' }, { from: 'esp1:19', to: 'rf1:MISO' }, { from: 'esp1:5', to: 'rf1:SDA' }, { from: 'esp1:4', to: 'rf1:RST' }, { from: 'esp1:3V3', to: 'rf1:3V3' }, { from: 'esp1:GND', to: 'rf1:GND' },
    { from: 'esp1:23', to: 'nrf1:MOSI' }, { from: 'esp1:18', to: 'nrf1:SCK' }, { from: 'esp1:19', to: 'nrf1:MISO' }, { from: 'esp1:16', to: 'nrf1:CSN' }, { from: 'esp1:17', to: 'nrf1:CE' }, { from: 'esp1:3V3', to: 'nrf1:VCC' }, { from: 'esp1:GND', to: 'nrf1:GND' },
    { from: 'esp1:23', to: 'cc1:MOSI' }, { from: 'esp1:18', to: 'cc1:SCK' }, { from: 'esp1:19', to: 'cc1:MISO' }, { from: 'esp1:21', to: 'cc1:CSN' }, { from: 'esp1:3V3', to: 'cc1:VCC' }, { from: 'esp1:GND', to: 'cc1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'void setup(){ Serial.begin(115200); Serial.println("SPIC_RDY");',
    ' pinMode(5,OUTPUT); pinMode(16,OUTPUT); pinMode(21,OUTPUT); pinMode(4,OUTPUT); pinMode(17,OUTPUT);',
    ' digitalWrite(5,HIGH); digitalWrite(16,HIGH); digitalWrite(21,HIGH); digitalWrite(17,LOW);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0xEE); uint8_t ver=SPI.transfer(0xFF); digitalWrite(5,HIGH); delay(80);',
    ' Serial.print("MFRC_VER1:"); Serial.println(ver,HEX);',
    ' digitalWrite(5,LOW); delay(60); SPI.transfer(0xEE); ver=SPI.transfer(0xFF); digitalWrite(5,HIGH); delay(80);',
    ' Serial.print("MFRC_VER:"); Serial.println(ver,HEX);',
    ' digitalWrite(16,LOW); delay(60); uint8_t stt=SPI.transfer(0x00); uint8_t cfg=SPI.transfer(0xFF); digitalWrite(16,HIGH); delay(80);',
    ' Serial.print("NRF_STATUS:"); Serial.print(stt,HEX); Serial.print(" CFG:"); Serial.println(cfg,HEX);',
    ' digitalWrite(16,LOW); delay(60); SPI.transfer(0x00); cfg=SPI.transfer(0xFF); digitalWrite(16,HIGH); delay(80);',
    ' Serial.print("NRF_CFG2:"); Serial.println(cfg,HEX);',
    ' digitalWrite(21,LOW); delay(60); SPI.transfer(0x36); digitalWrite(21,HIGH); delay(80);',
    ' digitalWrite(21,LOW); delay(60); SPI.transfer(0xB5); uint8_t marc=SPI.transfer(0xFF); digitalWrite(21,HIGH); delay(80);',
    ' Serial.print("CC_MARC1:"); Serial.println(marc,HEX);',
    ' digitalWrite(21,LOW); delay(60); SPI.transfer(0xB5); marc=SPI.transfer(0xFF); digitalWrite(21,HIGH); delay(80);',
    ' Serial.print("CC_MARC:"); Serial.println(marc,HEX);',
    ' Serial.println("SPIC_DONE"); }',
    'void loop(){ Serial.println("SPIC_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP spi-c rf state=', JSON.stringify(stOf(ctx, 'rf1')).slice(0, 250), 'nrf=', JSON.stringify(stOf(ctx, 'nrf1')).slice(0, 250), 'cc=', JSON.stringify(stOf(ctx, 'cc1')).slice(0, 250));
    expect(ctx.serial).toContain('MFRC_VER:92');
    expect(ctx.serial).toContain('CFG:8');
    expect(ctx.serial).toContain('NRF_CFG2:8'); expect(ctx.serial).not.toContain('CC_MARC:FF');
  },
});

// ── T18: SD-SPI raw block write/readback (esp32-sdspi recipe) ────────────
define('sd-spi', {
  forMs: 60000, needle: 'SD_DONE',
  comps: [{ id: 'sd1', type: 'openhw-sd-card' }],
  wires: [
    { from: 'esp1:23', to: 'sd1:MOSI' }, { from: 'esp1:19', to: 'sd1:MISO' }, { from: 'esp1:18', to: 'sd1:SCK' },
    { from: 'esp1:5', to: 'sd1:CS' }, { from: 'esp1:3V3', to: 'sd1:VCC' }, { from: 'esp1:GND', to: 'sd1:GND' }, { from: 'esp1:GND', to: 'sd1:CD' },
  ],
  code: '#include <SPI.h>\nuint8_t X(uint8_t b){return SPI.transfer(b);}\nuint8_t cmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}\nvoid setup(){Serial.begin(115200);Serial.println("SD_READY");pinMode(5,OUTPUT);digitalWrite(5,HIGH);SPI.begin(18,19,23,5);SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));digitalWrite(5,HIGH);for(int i=0;i<10;i++)X(0xFF);digitalWrite(5,LOW);X(0xFF);delay(5);\nuint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=cmd(0,0,0x95);if(r==0xFF){digitalWrite(5,HIGH);X(0xFF);digitalWrite(5,LOW);X(0xFF);}}Serial.print("R0:");Serial.println(r,HEX);\nr=cmd(8,0x1AA,0x87);Serial.print("R8:");Serial.println(r,HEX);for(int i=0;i<4;i++){Serial.print(X(0xFF),HEX);Serial.print(" ");}Serial.println("");\nfor(int t=0;t<100;t++){cmd(55,0,0xFF);r=cmd(41,0x40000000,0xFF);if(r==0)break;}Serial.print("R41:");Serial.println(r,HEX);\nr=cmd(58,0,0xFF);Serial.print("R58:");Serial.println(r,HEX);for(int i=0;i<4;i++)X(0xFF);digitalWrite(5,HIGH);X(0xFF);Serial.println("SD_INIT");\ndigitalWrite(5,LOW);r=cmd(24,1,0xFF);Serial.print("R24:");Serial.println(r,HEX);X(0xFF);X(0xFE);for(int i=0;i<512;i++)X(i&0xFF);X(0xFF);X(0xFF);uint8_t dr=0xFF;for(int k=0;k<64&&dr==0xFF;k++)dr=X(0xFF);Serial.print("DR:");Serial.println(dr,HEX);while(X(0xFF)==0)X(0xFF);digitalWrite(5,HIGH);X(0xFF);Serial.println("SD_WROTE");\ndigitalWrite(5,LOW);r=cmd(17,1,0xFF);Serial.print("R17:");Serial.println(r,HEX);uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);Serial.print("TOK:");Serial.println(tok,HEX);int bad=0;if(tok==0xFE){for(int i=0;i<512;i++){uint8_t b=X(0xFF);if(b!=(i&0xFF))bad++;}X(0xFF);X(0xFF);}else bad=9999;digitalWrite(5,HIGH);X(0xFF);Serial.print("SD_BAD:");Serial.println(bad);Serial.println("SD_DONE");}\nvoid loop(){delay(1000);}\n',
  check: (ctx) => {
    expect(ctx.serial).toContain('SD_BAD:0');
  },
});

// Security regression: guest-controlled CMD24 sector 0xFFFFFFFF must not
// trap the host bridge (wrapping slice arithmetic) or wedge the slave;
// normal sector write/readback afterwards must still succeed.
define('sd-cap', {
  forMs: 60000, needle: 'SDCAP_DONE',
  comps: [{ id: 'sd1', type: 'openhw-sd-card' }],
  wires: [
    { from: 'esp1:23', to: 'sd1:MOSI' }, { from: 'esp1:19', to: 'sd1:MISO' }, { from: 'esp1:18', to: 'sd1:SCK' },
    { from: 'esp1:5', to: 'sd1:CS' }, { from: 'esp1:3V3', to: 'sd1:VCC' }, { from: 'esp1:GND', to: 'sd1:GND' }, { from: 'esp1:GND', to: 'sd1:CD' },
  ],
  code: '#include <SPI.h>\nuint8_t X(uint8_t b){return SPI.transfer(b);}\nuint8_t cmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}\nvoid setup(){Serial.begin(115200);Serial.println("SDCAP_RDY");pinMode(5,OUTPUT);SPI.begin(18,19,23,5);SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));digitalWrite(5,HIGH);for(int i=0;i<10;i++)X(0xFF);digitalWrite(5,LOW);X(0xFF);delay(5);\nuint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=cmd(0,0,0x95);if(r==0xFF){digitalWrite(5,HIGH);X(0xFF);digitalWrite(5,LOW);X(0xFF);}}\nfor(int t=0;t<100;t++){cmd(55,0,0xFF);r=cmd(41,0x40000000,0xFF);if(r==0)break;}\ndigitalWrite(5,HIGH);X(0xFF);\ndigitalWrite(5,LOW);r=cmd(24,0xFFFFFFFFu,0xFF);X(0xFF);X(0xFE);for(int i=0;i<512;i++)X(0xA5);X(0xFF);X(0xFF);uint8_t dr=0xFF;for(int k=0;k<64&&dr==0xFF;k++)dr=X(0xFF);Serial.print("DR:");Serial.println(dr,HEX);while(X(0xFF)==0)X(0xFF);digitalWrite(5,HIGH);X(0xFF);\ndigitalWrite(5,LOW);cmd(24,1,0xFF);X(0xFF);X(0xFE);for(int i=0;i<512;i++)X(i&0xFF);X(0xFF);X(0xFF);while(X(0xFF)==0xFF)X(0xFF);while(X(0xFF)==0)X(0xFF);digitalWrite(5,HIGH);X(0xFF);\ndigitalWrite(5,LOW);cmd(17,1,0xFF);uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);int bad=0;if(tok==0xFE){for(int i=0;i<512;i++){if(X(0xFF)!=(i&0xFF))bad++;}X(0xFF);X(0xFF);}else bad=9999;digitalWrite(5,HIGH);X(0xFF);\nSerial.print("SD_BAD:");Serial.println(bad);if(dr==5&&bad==0)Serial.println("SDCAP_OK");Serial.println("SDCAP_DONE");}\nvoid loop(){delay(1000);}\n',
  check: (ctx) => {
    expect(ctx.serial).toContain('SDCAP_OK');
    expect(ctx.serial).toContain('SD_BAD:0');
  },
});

// ── T19: parallel LCDs (one per test; shared pin bus) ────────────────────
// Manual HD44780 nibble bit-bang with long E pulses: the LiquidCrystal
// library's microsecond E pulses are invisible to the ESP32 runner's
// tick-polled GPIO tap (lines stayed blank), so drive the controller
// protocol directly with 120 ms E strobes the sampler cannot miss.
for (const [name, type] of [['lcd1602-parallel', 'openhw-lcd1602'], ['lcd2004-parallel', 'openhw-lcd2004']]) {
  define(name, {
    forMs: 35000, needle: 'LC4_SET',
    comps: [{ id: 'lcdp1', type }],
    wires: [
      { from: 'esp1:15', to: 'lcdp1:RS' }, { from: 'esp1:16', to: 'lcdp1:E' },
      { from: 'esp1:17', to: 'lcdp1:D4' }, { from: 'esp1:18', to: 'lcdp1:D5' }, { from: 'esp1:19', to: 'lcdp1:D6' }, { from: 'esp1:21', to: 'lcdp1:D7' },
      { from: 'esp1:3V3', to: 'lcdp1:VDD' }, { from: 'esp1:GND', to: 'lcdp1:VSS' }, { from: 'esp1:GND', to: 'lcdp1:V0' },
      { from: 'esp1:3V3', to: 'lcdp1:A' }, { from: 'esp1:GND', to: 'lcdp1:K' },
    ],
    code: [
      'void nib(uint8_t n){ digitalWrite(17,n&1); digitalWrite(18,(n>>1)&1); digitalWrite(19,(n>>2)&1); digitalWrite(21,(n>>3)&1); delay(60); digitalWrite(16,HIGH); delay(120); digitalWrite(16,LOW); delay(60); }',
      'void byte4(uint8_t v){ nib(v>>4); nib(v&15); }',
      'void cmd(uint8_t v){ digitalWrite(15,LOW); byte4(v); }',
      'void chr(char c){ digitalWrite(15,HIGH); byte4((uint8_t)c); }',
      'void printAt(uint8_t addr,const char*s){ cmd(0x80|addr); while(*s) chr(*s++); }',
      'void setup(){ Serial.begin(115200); Serial.println("LC4_RDY");',
      ' int ps[]={15,16,17,18,19,21}; for(int i=0;i<6;i++){ pinMode(ps[i],OUTPUT); digitalWrite(ps[i],LOW); }',
      ' delay(400); digitalWrite(15,LOW); nib(3); nib(3); nib(3); nib(2);',
      ' cmd(0x28); cmd(0x0C); cmd(0x01); delay(300); cmd(0x06);',
      ' printAt(0x00,"OpenHW"); printAt(0x40,"ESP32");',
      ' Serial.println("LC4_SET"); }',
      'void loop(){ Serial.println("LC4_TICK"); delay(1000); }',
    ].join('\n'),
    check: (ctx) => {
      const lines = (stOf(ctx, 'lcdp1').lines || []).join(' ');
      console.log(`SWEEP ${name} lines=`, JSON.stringify(stOf(ctx, 'lcdp1').lines));
      expect(lines).toContain('OpenHW');
      expect(lines).toContain('ESP32');
    },
  });
}

// ── T20: ePaper + TM1637 ─────────────────────────────────────────────────
// LIVE PASS 2026-12-16 (FE branch agent/limitation9-epaper, pin
// 1b9ae4e5164de7889588e271905d11eaca74f9e41f06d96f4d6444d0c3f008a5,
// served-wasm sha256 verified; serial --workers=1, software-GL env):
// combined cell green at FULL strength — EPD custom
// {"powerStatus":"On","resolution":"296x128","ramPointer":4736,
// "refreshCount":0} and TM1637 digits [63,6,91,79] (0x3f,0x06,0x5b,0x4f),
// serial EPD_READY/TM_DONE/EPD_DRAWN. This closes FEATURES #9's remaining
// assert (ramPointer expected 4736 got 0, synth-CS-deassert mid-transfer
// gating): runner guard 156f7b5a (synth CS deassert for DC-mapped slaves
// only on a real CS rise this slice) was already on md, and on pin
// 1b9ae4e5 the re-proof passes with NO runner change (spec-header only).
define('epaper-tm1637', {
  forMs: 60000, needle: 'EPD_DRAWN', sample: true,
  comps: [
    { id: 'epd1', type: 'openhw-ePaperDisplay' },
    { id: 'tm1', type: 'openhw-tm1637-7segment' },
  ],
  wires: [
    { from: 'esp1:5', to: 'epd1:CS' }, { from: 'esp1:22', to: 'epd1:RST' }, { from: 'esp1:21', to: 'epd1:DC' },
    { from: 'esp1:23', to: 'epd1:DIN' }, { from: 'esp1:18', to: 'epd1:CLK' }, { from: 'esp1:3V3', to: 'epd1:VCC' }, { from: 'esp1:GND', to: 'epd1:GND' },
    { from: 'esp1:25', to: 'tm1:CLK' }, { from: 'esp1:26', to: 'tm1:DIO' }, { from: 'esp1:3V3', to: 'tm1:VCC' }, { from: 'esp1:GND', to: 'tm1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'static void md(uint32_t us){uint32_t t0=micros();while((micros()-t0)<us){}}',
    'void bb(uint8_t b){for(uint8_t i=0;i<8;i++){digitalWrite(25,LOW);digitalWrite(26,(b>>i)&1);md(250);digitalWrite(25,HIGH);md(250);}digitalWrite(25,LOW);pinMode(26,INPUT);digitalWrite(25,HIGH);md(250);pinMode(26,OUTPUT);digitalWrite(25,LOW);}',
    'void st(){digitalWrite(25,HIGH);digitalWrite(26,HIGH);md(250);digitalWrite(26,LOW);md(250);}',
    'void sp(){digitalWrite(25,LOW);digitalWrite(26,LOW);md(250);digitalWrite(25,HIGH);md(250);digitalWrite(26,HIGH);md(250);}',
    'void epc(uint8_t c){digitalWrite(21,LOW);digitalWrite(5,LOW);SPI.transfer(c);digitalWrite(5,HIGH);}',
    'void setup(){ Serial.begin(115200); Serial.println("EPD_READY");',
    ' pinMode(25,OUTPUT); pinMode(26,OUTPUT); pinMode(5,OUTPUT); pinMode(21,OUTPUT); pinMode(22,OUTPUT);',
    ' st(); bb(0x40); sp(); st(); bb(0xC0); bb(0x3F); bb(0x06); bb(0x5B); bb(0x4F); sp(); st(); bb(0x8F); sp();',
    ' Serial.println("TM_DONE");',
    ' digitalWrite(5,HIGH); digitalWrite(22,HIGH); delay(20); digitalWrite(22,LOW); delay(20); digitalWrite(22,HIGH); delay(150);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(4000000,MSBFIRST,SPI_MODE0)); epc(0x24);',
    ' digitalWrite(21,HIGH); digitalWrite(5,LOW); for(int i=0;i<4736;i++) SPI.transfer(0x00); digitalWrite(5,HIGH);',
    ' Serial.println("EPD_DRAWN"); }',
    'void loop(){ Serial.println("EPD_TICK"); delay(2000); }',
  ].join('\n'),
  check: (ctx) => {
    expect(String(customOf(ctx, 'epd1').powerStatus)).toBe('On');
    expect(Number(customOf(ctx, 'epd1').ramPointer ?? -1)).toBe(4736);
    expect(anyState(ctx, 'tm1', (s) => JSON.stringify(s.digits) === JSON.stringify([0x3f, 0x06, 0x5b, 0x4f])), 'tm1637 digits').toBe(true);
  },
});

// ── T21a: DS18B20 (1-Wire) + DHT22 (RMT) ──────────────────────────────────
define('onewire-dht', {
  forMs: 90000, needle: 'DHT_READ',
  comps: [
    { id: 'ow1', type: 'openhw-ds18b20', attrs: { temperature: '25' } },
    { id: 'dht1', type: 'openhw-dht22', attrs: { temperature: 27.3, humidity: 61.2 } },
  ],
  wires: [
    { from: 'esp1:15', to: 'ow1:DQ' }, { from: 'esp1:3V3', to: 'ow1:VCC' }, { from: 'esp1:GND', to: 'ow1:GND' },
    { from: 'esp1:4', to: 'dht1:DATA' }, { from: 'esp1:3V3', to: 'dht1:VCC' }, { from: 'esp1:GND', to: 'dht1:GND' },
  ],
  code: [
    '#include <esp32-hal-rmt.h>',
    '#define OW_PIN 15',
    'static inline void owLow(){pinMode(OW_PIN,OUTPUT);digitalWrite(OW_PIN,LOW);}',
    'static inline void owRel(){pinMode(OW_PIN,INPUT);}',
    'void owWBit(int b){owLow();if(b){delayMicroseconds(6);owRel();delayMicroseconds(64);}else{delayMicroseconds(65);owRel();delayMicroseconds(5);}}',
    'void owW(uint8_t v){for(int i=0;i<8;i++)owWBit((v>>i)&1);}',
    'int owRBit(){owLow();delayMicroseconds(3);owRel();delayMicroseconds(12);int v=digitalRead(OW_PIN);delayMicroseconds(55);return v;}',
    'uint8_t owR(){uint8_t v=0;for(int i=0;i<8;i++)v|=(uint8_t)(owRBit()<<i);return v;}',
    'bool owReset(){owLow();delayMicroseconds(500);owRel();delayMicroseconds(70);int p=digitalRead(OW_PIN);delayMicroseconds(430);return p==0;}',
    'void dread(){rmt_data_t start;start.duration0=1100;start.level0=0;start.duration1=30;start.level1=1;rmtWrite(4,&start,1,2000);rmt_data_t rx[96];size_t n=96;if(!rmtRead(4,rx,&n,4000)){Serial.println("DHT_RDTIMEOUT");}int hi=-1;for(size_t i=0;i+40<n;i++){if(rx[i].duration0==80&&rx[i].level0==0&&rx[i].duration1==80&&rx[i].level1==1){hi=i;break;}}if(hi<0){Serial.println("DHT_NOHDR");return;}uint8_t d[5]={0,0,0,0,0};bool ok=true;for(int i=0;i<40;i++){rmt_data_t s=rx[hi+1+i];if(s.duration0!=50||s.level0!=0||s.level1!=1){ok=false;break;}if(s.duration1>=50)d[i/8]|=(uint8_t)(1<<(7-(i%8)));}if(!ok){Serial.println("DHT_SHAPE");return;}uint8_t ck=(uint8_t)(d[0]+d[1]+d[2]+d[3]);if(ck!=d[4]){Serial.println("DHT_CKSUM");return;}int hum=(d[0]<<8)|d[1];int tmp=(d[2]<<8)|d[3];if(tmp&0x8000)tmp=-(tmp&0x7FFF);Serial.print("DHT_READ DHT_T:");Serial.print(tmp/10);Serial.print(".");Serial.print(abs(tmp%10));Serial.print(" DHT_H:");Serial.print(hum/10);Serial.print(".");Serial.println(hum%10);}',
    'void setup(){ Serial.begin(115200); Serial.println("OW_READY");',
    ' if(!owReset()){Serial.println("OW_NOPRESENCE");} owW(0xCC); owW(0x44); delay(800);',
    ' if(!owReset()){Serial.println("OW_NOPRESENCE2");} owW(0xCC); owW(0xBE); uint8_t sp[9]; for(int i=0;i<9;i++) sp[i]=owR();',
    ' int16_t raw=(sp[1]<<8)|sp[0]; Serial.print("OW_TEMP:"); Serial.println(raw/16.0);',
    ' pinMode(4,OUTPUT); digitalWrite(4,HIGH); bool okt=rmtInit(4,RMT_TX_MODE,RMT_MEM_NUM_BLOCKS_1,1000000); Serial.print("INIT_TX:"); Serial.println(okt?1:0); rmtSetEOT(4,1); bool okr=rmtInit(4,RMT_RX_MODE,RMT_MEM_NUM_BLOCKS_1,1000000); Serial.print("INIT_RX:"); Serial.println(okr?1:0); dread(); }',
    'void loop(){ delay(15000); dread(); }',
  ].join('\n'),
  check: (ctx) => {
    const temps = [...ctx.serial.matchAll(/OW_TEMP:(-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(temps.length).toBeGreaterThan(0);
    expect(Math.abs(temps[0] - 25)).toBeLessThan(1.5);
    expect(ctx.serial).toContain('DHT_T:27.3');
    expect(ctx.serial).toContain('DHT_H:61.2');
  },
}, 360000);

// ── T21b: IR receiver NEC decode ──────────────────────────────────────────
define('ir-receiver', {
  forMs: 30000, needle: 'IR_HEX:',
  comps: [{ id: 'ir1', type: 'openhw-ir-receiver' }],
  wires: [
    { from: 'esp1:3V3', to: 'ir1:VCC' }, { from: 'esp1:GND', to: 'ir1:GND' }, { from: 'esp1:16', to: 'ir1:OUT' },
  ],
  events: [{ compId: 'ir1', event: { type: 'ir-send', button: 'POWER' }, afterMs: 3500 }],
  code: [
    'const int IR_PIN=16; uint32_t lastUs=0,markUs=0,code=0,leadLo=0,leadHi=0; int lastLevel=1,phase=0,bits=0,edges=0; bool done=false;',
    'void setup(){ Serial.begin(115200); Serial.println("IRD_RDY"); pinMode(IR_PIN,INPUT); }',
    'void loop(){ int l=digitalRead(IR_PIN); uint32_t now=micros();',
    ' if(l!=lastLevel){ uint32_t dur=now-lastUs; edges++;',
    '  if(l==0){ if(phase==1){ leadLo=markUs; leadHi=dur; if(markUs>6000&&markUs<13000&&dur>2500&&dur<7000){phase=2;bits=0;code=0;} else phase=0; }',
    '   else if(phase==2){ if(dur>1000) code|=(1UL<<bits); bits++; if(bits>=32){ Serial.print("IR_LEAD:"); Serial.print(leadLo); Serial.print(","); Serial.println(leadHi); Serial.print("IR_HEX:"); Serial.println(code,HEX); Serial.print("IR_EDGES:"); Serial.println(edges); phase=3; done=true; } } }',
    '  else { markUs=dur; if(phase==0&&dur>6000&&dur<13000) phase=1; }',
    '  lastUs=now; lastLevel=l; }',
    ' if(!done&&edges>2&&l==1&&(now-lastUs)>50000){ Serial.print("IR_LEAD:"); Serial.print(leadLo?leadLo:markUs); Serial.print(","); Serial.println(leadHi); Serial.print("IR_EDGES:"); Serial.println(edges); done=true; phase=0; } }',
  ].join('\n'),
  check: (ctx) => {
    const hex = [...ctx.serial.matchAll(/IR_HEX:([0-9A-Fa-f]+)/g)].map((m) => m[1].toUpperCase());
    expect(hex.at(-1)).toBe('E0E040BF');
    expect(String(stOf(ctx, 'ir1').lastButton).toUpperCase()).toBe('POWER');
  },
});

// ── T21c: HC-SR04 (documented ESP32 edge-timestamp blocker candidate) ────
define('hc-sr04', {
  forMs: 30000, needle: 'SR:',
  comps: [{ id: 'sr1', type: 'openhw-hc-sr04' }],
  wires: [
    { from: 'esp1:3V3', to: 'sr1:VCC' }, { from: 'esp1:GND', to: 'sr1:GND' },
    { from: 'esp1:15', to: 'sr1:TRIG' }, { from: 'esp1:16', to: 'sr1:ECHO' },
  ],
  code: [
    'static void md(uint32_t us){uint32_t t0=micros();while((micros()-t0)<us){}}',
    'void setup(){ Serial.begin(115200); Serial.println("SR_RDY"); pinMode(15,OUTPUT); pinMode(16,INPUT); }',
    'void loop(){ digitalWrite(15,LOW); md(2); digitalWrite(15,HIGH); md(10); digitalWrite(15,LOW);',
    ' uint32_t t0=micros(); while(digitalRead(16)==LOW&&(micros()-t0)<30000){}',
    ' uint32_t t1=micros(); while(digitalRead(16)==HIGH&&(micros()-t1)<30000){}',
    ' uint32_t t2=micros(); Serial.print("SR:"); Serial.println(t2-t1); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    const vals = serialNums(ctx.serial, /SR:(\d+)/g);
    expect(vals.length).toBeGreaterThan(2);
    expect(vals.at(-1)).toBeGreaterThan(4000); expect(vals.at(-1)).toBeLessThan(8000);
    expect(Number(stOf(ctx, 'sr1').distance)).toBe(100);
  },
});

// ── T22: I2S TX DACs (MAX98357 + PCM5102 on one bus) + mic block check ───
define('i2s-audio', {
  forMs: 60000, needle: 'I2S_FRAMES_SENT',
  comps: [
    { id: 'dac1', type: 'openhw-max98357' },
    { id: 'pcm1', type: 'openhw-pcm5102' },
    { id: 'mic1', type: 'openhw-inmp441' },
    { id: 'mic2', type: 'openhw-sph0645' },
  ],
  wires: [
    { from: 'esp1:25', to: 'dac1:LRC' }, { from: 'esp1:26', to: 'dac1:BCLK' }, { from: 'esp1:22', to: 'dac1:DIN' }, { from: 'esp1:3V3', to: 'dac1:VIN' }, { from: 'esp1:GND', to: 'dac1:GND' },
    { from: 'esp1:25', to: 'pcm1:LCK' }, { from: 'esp1:26', to: 'pcm1:BCK' }, { from: 'esp1:22', to: 'pcm1:DIN' }, { from: 'esp1:3V3', to: 'pcm1:VCC' }, { from: 'esp1:GND', to: 'pcm1:GND' },
    { from: 'esp1:3V3', to: 'mic1:VDD' }, { from: 'esp1:GND', to: 'mic1:GND' }, { from: 'esp1:GND', to: 'mic1:L/R' }, { from: 'esp1:25', to: 'mic1:WS' }, { from: 'esp1:26', to: 'mic1:SCK' }, { from: 'esp1:21', to: 'mic1:SD' },
    { from: 'esp1:3V3', to: 'mic2:3V' }, { from: 'esp1:GND', to: 'mic2:GND' }, { from: 'esp1:26', to: 'mic2:BCLK' }, { from: 'esp1:21', to: 'mic2:DOUT' }, { from: 'esp1:25', to: 'mic2:LRCL' }, { from: 'esp1:GND', to: 'mic2:SEL' },
  ],
  // Core 3.x std driver: the legacy <driver/i2s.h> include resolves to a
  // third-party zip library in browser compile (its I2S.h then fails on
  // AudioBufferManager.h), while the backend core 2.x toolchain compiles it.
  code: [
    '#include <driver/i2s_std.h>',
    '#define I2S_BCK 26',
    '#define I2S_WS 25',
    '#define I2S_DOUT 22',
    'i2s_chan_handle_t ch;',
    'void sendFrame(uint16_t l,uint16_t r){ uint16_t f[2]={l,r}; size_t w=0; if(ch) i2s_channel_write(ch,f,sizeof(f),&w,1000); }',
    'void setup(){ Serial.begin(115200); Serial.println("I2S_READY");',
    ' i2s_chan_config_t ccfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);',
    ' esp_err_t err = i2s_new_channel(&ccfg,&ch,NULL); Serial.print("NEWCH:"); Serial.println(err==ESP_OK?1:0);',
    ' i2s_std_config_t scfg = { .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(44100), .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO), .gpio_cfg = { .mclk = I2S_GPIO_UNUSED, .bclk = GPIO_NUM_26, .ws = GPIO_NUM_25, .dout = GPIO_NUM_22, .din = I2S_GPIO_UNUSED } };',
    ' err = i2s_channel_init_std_mode(ch,&scfg); Serial.print("INITSTD:"); Serial.println(err==ESP_OK?1:0);',
    ' err = i2s_channel_enable(ch); Serial.print("ENABLE:"); Serial.println(err==ESP_OK?1:0);',
    ' for(int f=0;f<40;f++) sendFrame(0x4000,0xC000);',
    ' Serial.println("I2S_FRAMES_SENT"); }',
    'void loop(){ sendFrame(0x4000,0xC000); delay(50); }',
  ].join('\n'),
  check: (ctx) => {
    expect(Number(stOf(ctx, 'dac1').totalFrameCount || 0)).toBeGreaterThan(0);
    const pcm = { ...stOf(ctx, 'pcm1'), ...customOf(ctx, 'pcm1') };
    console.log('SWEEP i2s-audio pcm5102=', JSON.stringify(pcm).slice(0, 300), 'inmp=', JSON.stringify(stOf(ctx, 'mic1')).slice(0, 200), 'sph=', JSON.stringify(stOf(ctx, 'mic2')).slice(0, 200));
    const pcmFrames = Number(pcm.totalFrameCount ?? pcm.frameCount ?? pcm.framesReceived ?? 0);
    expect(pcmFrames).toBeGreaterThan(0);
  },
});

// ── T23: HX711 x2 + 74HC165 bit-bang inputs ──────────────────────────────
define('bitbang-inputs', {
  forMs: 35000, needle: 'HX_DONE',
  comps: [
    { id: 'hx5', type: 'openhw-hx711_5', attrs: { load: 2.5 } },
    { id: 'hx50', type: 'openhw-hx711_50', attrs: { load: 2.5 } },
    { id: 'hc165', type: 'openhw-74hc165' },
  ],
  wires: [
    { from: 'esp1:16', to: 'hx5:DT' }, { from: 'esp1:17', to: 'hx5:SCK' }, { from: 'esp1:3V3', to: 'hx5:VCC' }, { from: 'esp1:GND', to: 'hx5:GND' },
    { from: 'esp1:18', to: 'hx50:DT' }, { from: 'esp1:19', to: 'hx50:SCK' }, { from: 'esp1:3V3', to: 'hx50:VCC' }, { from: 'esp1:GND', to: 'hx50:GND' },
    { from: 'esp1:3V3', to: 'hc165:vcc' }, { from: 'esp1:GND', to: 'hc165:gnd' }, { from: 'esp1:GND', to: 'hc165:ce' },
    { from: 'esp1:3V3', to: 'hc165:d7' },
    { from: 'esp1:GND', to: 'hc165:d0' }, { from: 'esp1:GND', to: 'hc165:d1' }, { from: 'esp1:GND', to: 'hc165:d2' },
    { from: 'esp1:GND', to: 'hc165:d3' }, { from: 'esp1:GND', to: 'hc165:d4' }, { from: 'esp1:GND', to: 'hc165:d5' }, { from: 'esp1:GND', to: 'hc165:d6' },
    { from: 'esp1:21', to: 'hc165:pl' }, { from: 'esp1:22', to: 'hc165:cp' }, { from: 'esp1:23', to: 'hc165:q7' },
  ],
  code: [
    'unsigned long readHx(int dt,int sck){ unsigned long v=0; for(int i=0;i<24;i++){ digitalWrite(sck,HIGH); delay(40); v=(v<<1)|(digitalRead(dt)?1:0); digitalWrite(sck,LOW); delay(40); } digitalWrite(sck,HIGH); delay(40); digitalWrite(sck,LOW); delay(40); return v; }',
    'void setup(){ Serial.begin(115200); Serial.println("HX_READY");',
    ' pinMode(16,INPUT); pinMode(17,OUTPUT); digitalWrite(17,LOW); pinMode(18,INPUT); pinMode(19,OUTPUT); digitalWrite(19,LOW); delay(500);',
    ' Serial.print("HX5:"); Serial.println(readHx(16,17));',
    ' Serial.print("HX50:"); Serial.println(readHx(18,19));',
    ' pinMode(23,INPUT); pinMode(21,OUTPUT); pinMode(22,OUTPUT); digitalWrite(22,LOW); digitalWrite(21,HIGH); delay(60);',
    ' digitalWrite(21,LOW); delay(60); digitalWrite(21,HIGH); delay(60);',
    ' int v=0; for(int i=0;i<8;i++){ v=(v<<1)|(digitalRead(23)?1:0); digitalWrite(22,HIGH); delay(60); digitalWrite(22,LOW); delay(60); }',
    ' Serial.print("HC165:"); Serial.println(v); Serial.println("HX_DONE"); }',
    'void loop(){ Serial.println("HX_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    expect(serialNums(ctx.serial, /HX5:(\d+)/g).at(-1)).toBe(1050);
    expect(serialNums(ctx.serial, /HX50:(\d+)/g).at(-1)).toBe(1050);
    expect(serialNums(ctx.serial, /HC165:(\d+)/g).at(-1)).toBe(128);
    expect(Number(customOf(ctx, 'hx5').rawValue)).toBe(1050);
    expect(Number(customOf(ctx, 'hx50').rawValue)).toBe(1050);
  },
});

// ── T24: NeoPixel ring+matrix over RMT (documented engine blocker?) ──────
define('neopixel-rmt', {
  forMs: 30000, needle: 'NEO_DONE', librariesTxt: 'Adafruit NeoPixel\n',
  comps: [
    { id: 'ring1', type: 'openhw-neopixel-ring' },
    { id: 'mat1', type: 'openhw-neopixel-matrix' },
  ],
  wires: [
    { from: 'esp1:4', to: 'ring1:DIN' }, { from: 'esp1:3V3', to: 'ring1:VCC' }, { from: 'esp1:GND', to: 'ring1:GND' },
    { from: 'esp1:5', to: 'mat1:DIN' }, { from: 'esp1:3V3', to: 'mat1:VCC' }, { from: 'esp1:GND', to: 'mat1:GND' },
  ],
  code: [
    '#include <Adafruit_NeoPixel.h>',
    'Adafruit_NeoPixel ring(3,4,NEO_GRB+NEO_KHZ800);',
    'Adafruit_NeoPixel mat(3,5,NEO_GRB+NEO_KHZ800);',
    'void setup(){ Serial.begin(115200); ring.begin(); mat.begin();',
    ' ring.setPixelColor(0,255,0,0); ring.setPixelColor(1,0,255,0); ring.setPixelColor(2,0,0,255); ring.show();',
    ' mat.setPixelColor(0,255,0,0); mat.setPixelColor(1,0,255,0); mat.setPixelColor(2,0,0,255); mat.show();',
    ' Serial.println("NEO_DONE"); }',
    'void loop(){ delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP neopixel-rmt ring=', JSON.stringify(customOf(ctx, 'ring1')), 'mat=', JSON.stringify(customOf(ctx, 'mat1')));
    expect(Number(customOf(ctx, 'ring1').activePixels)).toBe(3);
    expect(Number(customOf(ctx, 'mat1').activePixels)).toBe(3);
  },
});

// ── T25: HP4067 mux + TTP already done; joystick/external already covered.
// Infra/UI-only placements: text/image/camera/ble-network/usb-device ─────
define('infra-ui', {
  forMs: 15000, needle: 'INFRA_RDY',
  comps: [
    { id: 'txt1', type: 'openhw-text' },
    { id: 'img1', type: 'openhw-image' },
    { id: 'cam1', type: 'openhw-camera-module' },
    { id: 'ble1', type: 'openhw-ble-network' },
    { id: 'usb1', type: 'openhw-usb-device' },
  ],
  wires: [
    { from: 'esp1:3V3', to: 'usb1:VCC' }, { from: 'esp1:GND', to: 'usb1:GND' },
  ],
  code: 'void setup(){Serial.begin(115200);Serial.println("INFRA_RDY");}\nvoid loop(){Serial.println("INFRA_TICK");delay(700);}',
  check: (ctx) => {
    console.log('SWEEP infra-ui usb=', JSON.stringify(stOf(ctx, 'usb1')), 'text=', JSON.stringify(stOf(ctx, 'txt1')).slice(0, 150), 'ble=', JSON.stringify(customOf(ctx, 'ble1')).slice(0, 200));
    // USB-device host emulation is an STM32F4-runner feature; on ESP32 the
    // honest state is 'detached'. Recorded as evidence, not asserted here.
    expect(ctx.serial).toContain('INFRA_TICK');
  },
});

// ── T26: ESP32 library smokes — Preferences + SPIFFS + SD(SD.h) ──────────
define('lib-prefs-spiffs-sd', {
  forMs: 25000, needle: 'LIB_DONE',
  comps: [{ id: 'sd1', type: 'openhw-sd-card' }],
  wires: [
    { from: 'esp1:23', to: 'sd1:MOSI' }, { from: 'esp1:19', to: 'sd1:MISO' }, { from: 'esp1:18', to: 'sd1:SCK' },
    { from: 'esp1:5', to: 'sd1:CS' }, { from: 'esp1:3V3', to: 'sd1:VCC' }, { from: 'esp1:GND', to: 'sd1:GND' }, { from: 'esp1:GND', to: 'sd1:CD' },
  ],
  code: [
    '#include <Preferences.h>',
    '#include <SPIFFS.h>',
    '#include <SD.h>',
    '#include <SPI.h>',
    'void setup(){ Serial.begin(115200); delay(300); Serial.println("LIB_RDY");',
    ' Preferences p; p.begin("sweep",false); p.putUInt("n",42);',
    ' Serial.print("PREF_N:"); Serial.println(p.getUInt("n",0)); p.end();',
    ' bool sp=SPIFFS.begin(true); Serial.print("SPIFFS_OK:"); Serial.println(sp?1:0);',
    ' if(sp){ File f=SPIFFS.open("/t.txt",FILE_WRITE); if(f){f.println("hi"); f.close();} File g=SPIFFS.open("/t.txt"); if(g){ Serial.print("SPIFFS_FILE:"); Serial.print(g.readString()); g.close(); } }',
    ' SPI.begin(18,19,23,5); bool sdok=SD.begin(5); Serial.print("SD_LIB_OK:"); Serial.println(sdok?1:0);',
    ' if(sdok){ Serial.print("SD_TYPE:"); Serial.println(SD.cardType()); File w=SD.open("/w.txt",FILE_WRITE); if(w){w.println("x"); w.close(); Serial.println("SD_WRITE_OK");} }',
    ' Serial.println("LIB_DONE"); }',
    'void loop(){ delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('PREF_N:42');
    expect(ctx.serial).toContain('SPIFFS_OK:1');
    expect(ctx.serial).toContain('SPIFFS_FILE:hi');
    expect(ctx.serial).toContain('SD_LIB_OK:1');
    console.log('SWEEP lib-prefs-spiffs-sd SD lines:', ctx.serial.match(/SD_[A-Z_]+:?\d*/g));
  },
});

// ── T27: WiFi scan smoke (join needs unified gateway :5030) ──────────────
define('lib-wifi-scan', {
  forMs: 45000, needle: 'WIFI_SCAN_DONE', boardAttrs: { gateway: '1' },
  comps: [],
  wires: [],
  code: [
    '#include <WiFi.h>',
    'void setup(){ Serial.begin(115200); delay(1000); Serial.println("WIFI_SCAN_START");',
    ' WiFi.mode(WIFI_STA); WiFi.disconnect(); delay(200);',
    ' int n=WiFi.scanNetworks(); Serial.print("SCAN n="); Serial.println(n);',
    ' for(int i=0;i<n&&i<3;i++){ Serial.print("AP:"); Serial.println(WiFi.SSID(i)); }',
    ' Serial.println("WIFI_SCAN_DONE"); }',
    'void loop(){ delay(5000); }',
  ].join('\n'),
  check: (ctx) => {
    const n = Number((ctx.serial.match(/SCAN n=(-?\d+)/) || [])[1]);
    console.log('SWEEP lib-wifi-scan n=', n);
    expect(n).toBeGreaterThanOrEqual(1);
  },
});

// ── T27b: isolated ADXL345 (batch FIFO interference isolation) ───────────
define('iso-adxl345', {
  forMs: 25000, needle: 'ISOADX_RDY',
  comps: [{ id: 'adx1', type: 'openhw-adxl345' }],
  wires: [
    { from: 'esp1:21', to: 'adx1:SDA' }, { from: 'esp1:22', to: 'adx1:SCL' },
    { from: 'esp1:3V3', to: 'adx1:VCC' }, { from: 'esp1:3V3', to: 'adx1:CS' },
    { from: 'esp1:GND', to: 'adx1:SDO' }, { from: 'esp1:GND', to: 'adx1:GND' },
  ],
  code: [
    '#include <Wire.h>',
    'int rd(uint8_t r){Wire.beginTransmission(0x53);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(0x53,(uint8_t)1);return Wire.read();}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial.println("ISOADX_RDY");',
    ' Wire.beginTransmission(0x53); Wire.write(0x2D); Wire.write(0x08); Wire.endTransmission(); delay(150); }',
    'void loop(){',
    ' Serial.print("ADX_ID:"); Serial.println(rd(0x00),HEX);',
    ' Wire.beginTransmission(0x53); Wire.write(0x32); Wire.endTransmission(false); Wire.requestFrom(0x53,(uint8_t)6);',
    ' int x=Wire.read()|(Wire.read()<<8); int y=Wire.read()|(Wire.read()<<8); int z=Wire.read()|(Wire.read()<<8);',
    ' Serial.print("ADX:"); Serial.print(x); Serial.print(","); Serial.print(y); Serial.print(","); Serial.println(z); delay(600); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('ADX_ID:E5');
    const xyz = [...ctx.serial.matchAll(/ADX:(-?\d+),(-?\d+),(-?\d+)/g)].at(-1);
    expect(xyz).toBeTruthy();
    expect(Math.abs(Number(xyz[1]))).toBeLessThan(50);
    expect(Math.abs(Number(xyz[2]))).toBeLessThan(50);
    expect(Math.abs(Number(xyz[3]) - 256)).toBeLessThan(60);
    expect(stOf(ctx, 'adx1').powered).toBe(true);
  },
});

// ── T27c: isolated MAX30102 (batch FIFO interference isolation) ──────────
define('iso-max30102', {
  forMs: 20000, needle: 'ISOMAX_RDY',
  comps: [{ id: 'max1', type: 'max30102' }],
  wires: [
    { from: 'esp1:21', to: 'max1:SDA' }, { from: 'esp1:22', to: 'max1:SCL' },
    { from: 'esp1:3V3', to: 'max1:VIN' }, { from: 'esp1:GND', to: 'max1:GND' },
  ],
  code: [
    '#include <Wire.h>',
    'int rd(uint8_t r){Wire.beginTransmission(0x57);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(0x57,(uint8_t)1);return Wire.read();}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial.println("ISOMAX_RDY"); }',
    'void loop(){ Serial.print("MAX_ID:"); Serial.println(rd(0xFF),HEX); delay(500); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('MAX_ID:15');
  },
});

// ── T27d: isolated SPI/MCP devices (batch bus-attribution isolation) ─────
define('iso-mcp23017', {
  forMs: 20000, needle: 'ISOMCP_RDY',
  comps: [{ id: 'mcp1', type: 'openhw-mcp23017' }],
  wires: [
    { from: 'esp1:21', to: 'mcp1:SDA' }, { from: 'esp1:22', to: 'mcp1:SCL' },
    { from: 'esp1:3V3', to: 'mcp1:VCC' }, { from: 'esp1:GND', to: 'mcp1:GND' },
    { from: 'esp1:3V3', to: 'mcp1:A0' }, { from: 'esp1:GND', to: 'mcp1:A1' }, { from: 'esp1:GND', to: 'mcp1:A2' },
  ],
  code: [
    '#include <Wire.h>',
    'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x21);Wire.write(r);Wire.write(v);Wire.endTransmission();}',
    'int rd(uint8_t r){Wire.beginTransmission(0x21);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(0x21,(uint8_t)1);return Wire.read();}',
    'void setup(){ Serial.begin(115200); Wire.begin(21,22); Serial.println("ISOMCP_RDY");',
    ' wr(0x00,0x00); wr(0x14,0xA5); delay(120); }',
    'void loop(){ Serial.print("MCP_OLATA:"); Serial.println(rd(0x14),HEX); Serial.print("MCP_GPIO:"); Serial.println(rd(0x12),HEX); delay(600); }',
  ].join('\n'),
  check: (ctx) => {
    expect(ctx.serial).toContain('MCP_OLATA:A5');
    expect(Number(stOf(ctx, 'mcp1').iodira)).toBe(0);
  },
});

define('iso-max7219', {
  forMs: 20000, needle: 'ISOMX_DRAWN',
  comps: [{ id: 'mx1', type: 'openhw-max7219' }],
  wires: [
    { from: 'esp1:23', to: 'mx1:DIN' }, { from: 'esp1:18', to: 'mx1:CLK' }, { from: 'esp1:5', to: 'mx1:CS' },
    { from: 'esp1:3V3', to: 'mx1:VCC' }, { from: 'esp1:GND', to: 'mx1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'void wr(uint8_t r,uint8_t d){digitalWrite(5,LOW);delay(60);SPI.transfer(r);SPI.transfer(d);delay(30);digitalWrite(5,HIGH);delay(80);}',
    'void setup(){ Serial.begin(115200); Serial.println("ISOMX_RDY"); SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); pinMode(5,OUTPUT); digitalWrite(5,HIGH);',
    ' wr(0x0C,0x01); wr(0x0A,0x08); wr(0x0B,0x07); wr(0x01,0x7E); wr(0x02,0x30); Serial.println("ISOMX_DRAWN"); }',
    'void loop(){ Serial.println("ISOMX_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    const mx = customOf(ctx, 'mx1');
    expect(mx.shutdown === false || stOf(ctx, 'mx1').shutdown === false).toBe(true);
    expect((mx.matrix || stOf(ctx, 'mx1').matrix || [])[0]).toBe(0x7e);
    expect((mx.matrix || stOf(ctx, 'mx1').matrix || [])[1]).toBe(0x30);
  },
});

define('iso-74hc595', {
  forMs: 20000, needle: 'ISO595_RDY',
  comps: [{ id: 's595', type: 'openhw-74hc595' }],
  wires: [
    { from: 'esp1:23', to: 's595:ser' }, { from: 'esp1:18', to: 's595:srclk' }, { from: 'esp1:17', to: 's595:rclk' },
    { from: 'esp1:4', to: 's595:srclr' }, { from: 'esp1:GND', to: 's595:oe' },
    { from: 'esp1:3V3', to: 's595:vcc' }, { from: 'esp1:GND', to: 's595:gnd' },
  ],
  code: [
    '#include <SPI.h>',
    'void setup(){ Serial.begin(115200); Serial.println("ISO595_RDY"); pinMode(17,OUTPUT); pinMode(4,OUTPUT); digitalWrite(4,HIGH); digitalWrite(17,LOW);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(60);',
    ' SPI.transfer(0x81); delay(80); digitalWrite(17,HIGH); delay(80); Serial.println("ISO595_DONE"); }',
    'void loop(){ Serial.println("ISO595_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    expect(Number(stOf(ctx, 's595').storageReg)).toBe(0x81);
    expect(Number(stOf(ctx, 's595').outputs)).toBe(0x81);
  },
});

define('iso-nlsf595', {
  forMs: 20000, needle: 'ISONLS_RDY',
  comps: [{ id: 'nls1', type: 'openhw-nlsf595' }],
  wires: [
    { from: 'esp1:23', to: 'nls1:MOSI' }, { from: 'esp1:18', to: 'nls1:SCK' }, { from: 'esp1:17', to: 'nls1:CS' },
    { from: 'esp1:3V3', to: 'nls1:VCC' }, { from: 'esp1:GND', to: 'nls1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'void setup(){ Serial.begin(115200); Serial.println("ISONLS_RDY"); pinMode(17,OUTPUT); digitalWrite(17,HIGH);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(60);',
    ' digitalWrite(17,LOW); delay(60); SPI.transfer(0x00); SPI.transfer(0x00); SPI.transfer(0x04); delay(30); digitalWrite(17,HIGH);',
    ' Serial.println("ISONLS_DONE"); }',
    'void loop(){ Serial.println("ISONLS_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    expect(String(customOf(ctx, 'nls1').latchRegisterHex)).toBe('0x000004');
    expect(customOf(ctx, 'nls1').rOutput).toBe('HIGH');
  },
});

define('iso-ili9341', {
  forMs: 180000, needle: 'ISOILI_DRAWN',
  comps: [{ id: 'ili1', type: 'openhw-ili9341' }],
  wires: [
    { from: 'esp1:23', to: 'ili1:MOSI' }, { from: 'esp1:18', to: 'ili1:SCK' }, { from: 'esp1:21', to: 'ili1:CS' },
    { from: 'esp1:22', to: 'ili1:DC' }, { from: 'esp1:15', to: 'ili1:RESET' },
    { from: 'esp1:3V3', to: 'ili1:VCC' }, { from: 'esp1:GND', to: 'ili1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'void cmd(uint8_t c){digitalWrite(22,LOW);delay(25);digitalWrite(21,LOW);delay(20);SPI.transfer(c);delay(10);digitalWrite(21,HIGH);delay(25);}',
    'void dat4(uint8_t a,uint8_t b,uint8_t c,uint8_t d){digitalWrite(22,HIGH);delay(25);digitalWrite(21,LOW);delay(20);SPI.transfer(a);SPI.transfer(b);SPI.transfer(c);SPI.transfer(d);delay(10);digitalWrite(21,HIGH);delay(25);}',
    'void setup(){ Serial.begin(115200); Serial.println("ISOILI_RDY"); pinMode(21,OUTPUT); pinMode(22,OUTPUT); pinMode(15,OUTPUT);',
    ' digitalWrite(21,HIGH); digitalWrite(22,HIGH); SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(20);',
    ' cmd(0x2A); Serial.println("PH2A"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2A_DAT"); cmd(0x2B); Serial.println("PH2B"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2B_DAT"); cmd(0x2C); Serial.println("PH2C");',
    ' digitalWrite(22,HIGH); delay(25); digitalWrite(21,LOW); delay(20); for(int i=0;i<256;i++){SPI.transfer(0xF8);SPI.transfer(0x00);} delay(10); digitalWrite(21,HIGH);',
    ' Serial.println("ISOILI_DRAWN"); }',
    'void loop(){ Serial.println("ISOILI_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP iso-ili9341 custom=', JSON.stringify(customOf(ctx, 'ili1')), 'state=', JSON.stringify(stOf(ctx, 'ili1')).slice(0, 240));
    expect(Number(customOf(ctx, 'ili1').writeCount || stOf(ctx, 'ili1').writeCount || 0)).toBeGreaterThan(200);
  },
});

// Tight variant of iso-ili9341 (Known Limitation #1 proof): identical
// comps/wires/check/needle/probe lines, only the inter-transaction
// delay()s in cmd()/dat4() and the fill prologue/epilogue removed, so
// DC/CS/SPI.transfer edges land back-to-back within one engine tick
// slice. This is the sketch shape that stalled pre-59bedd98 when DC
// stamps were never registered (bare-w ReferenceError in
// wireBusBridges); the loose cell above masks that by spacing edges
// across ticks. Derived by stripping delays from iso-ili9341 only.
define('iso-ili9341-tight', {
  forMs: 60000, needle: 'ISOILI_DRAWN',
  comps: [{ id: 'ili1', type: 'openhw-ili9341' }],
  wires: [
    { from: 'esp1:23', to: 'ili1:MOSI' }, { from: 'esp1:18', to: 'ili1:SCK' }, { from: 'esp1:21', to: 'ili1:CS' },
    { from: 'esp1:22', to: 'ili1:DC' }, { from: 'esp1:15', to: 'ili1:RESET' },
    { from: 'esp1:3V3', to: 'ili1:VCC' }, { from: 'esp1:GND', to: 'ili1:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'void cmd(uint8_t c){digitalWrite(22,LOW);digitalWrite(21,LOW);SPI.transfer(c);digitalWrite(21,HIGH);}',
    'void dat4(uint8_t a,uint8_t b,uint8_t c,uint8_t d){digitalWrite(22,HIGH);digitalWrite(21,LOW);SPI.transfer(a);SPI.transfer(b);SPI.transfer(c);SPI.transfer(d);digitalWrite(21,HIGH);}',
    'void setup(){ Serial.begin(115200); Serial.println("ISOILI_RDY"); pinMode(21,OUTPUT); pinMode(22,OUTPUT); pinMode(15,OUTPUT);',
    ' digitalWrite(21,HIGH); digitalWrite(22,HIGH); SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(20);',
    ' cmd(0x2A); Serial.println("PH2A"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2A_DAT"); cmd(0x2B); Serial.println("PH2B"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2B_DAT"); cmd(0x2C); Serial.println("PH2C");',
    ' digitalWrite(22,HIGH); digitalWrite(21,LOW); for(int i=0;i<256;i++){SPI.transfer(0xF8);SPI.transfer(0x00);} digitalWrite(21,HIGH);',
    ' Serial.println("ISOILI_DRAWN"); }',
    'void loop(){ Serial.println("ISOILI_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP iso-ili9341-tight custom=', JSON.stringify(customOf(ctx, 'ili1')), 'state=', JSON.stringify(stOf(ctx, 'ili1')).slice(0, 240));
    expect(Number(customOf(ctx, 'ili1').writeCount || stOf(ctx, 'ili1').writeCount || 0)).toBeGreaterThan(200);
  },
});

define('iso-st7735', {
  forMs: 30000, needle: 'ISOST_DRAWN',
  comps: [{ id: 'st1', type: 'openhw-st7735' }],
  wires: [
    { from: 'esp1:23', to: 'st1:MOSI' }, { from: 'esp1:18', to: 'st1:SCK' }, { from: 'esp1:25', to: 'st1:CS' },
    { from: 'esp1:26', to: 'st1:DC' }, { from: 'esp1:27', to: 'st1:RESET' },
    { from: 'esp1:3V3', to: 'st1:VCC' }, { from: 'esp1:GND', to: 'st1:GND' }, { from: 'esp1:3V3', to: 'st1:LED' },
  ],
  code: [
    '#include <SPI.h>',
    'void cmd(uint8_t c){digitalWrite(26,LOW);delay(80);digitalWrite(25,LOW);delay(60);SPI.transfer(c);delay(30);digitalWrite(25,HIGH);delay(80);}',
    'void dat4(uint8_t a,uint8_t b,uint8_t c,uint8_t d){digitalWrite(26,HIGH);delay(80);digitalWrite(25,LOW);delay(60);SPI.transfer(a);SPI.transfer(b);SPI.transfer(c);SPI.transfer(d);delay(30);digitalWrite(25,HIGH);delay(80);}',
    'void setup(){ Serial.begin(115200); Serial.println("ISOST_RDY"); pinMode(25,OUTPUT); pinMode(26,OUTPUT); pinMode(27,OUTPUT);',
    ' digitalWrite(25,HIGH); digitalWrite(26,HIGH); SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(60);',
    ' cmd(0x11); delay(120); cmd(0x29); cmd(0x2A); Serial.println("PH2A"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2A_DAT"); cmd(0x2B); Serial.println("PH2B"); dat4(0x00,0x00,0x00,0x0F); Serial.println("PH2B_DAT"); cmd(0x2C); Serial.println("PH2C");',
    ' digitalWrite(26,HIGH); delay(80); digitalWrite(25,LOW); delay(60); for(int i=0;i<256;i++){SPI.transfer(0x00);SPI.transfer(0xF8);} delay(30); digitalWrite(25,HIGH);',
    ' Serial.println("ISOST_DRAWN"); }',
    'void loop(){ Serial.println("ISOST_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP iso-st7735 custom=', JSON.stringify(customOf(ctx, 'st1')), 'state=', JSON.stringify(stOf(ctx, 'st1')).slice(0, 240));
    const written = Number(customOf(ctx, 'st1').writeCount || stOf(ctx, 'st1').writeCount || stOf(ctx, 'st1').written || 0);
    expect(written).toBeGreaterThan(200);
  },
});

define('iso-nokia5110', {
  forMs: 30000, needle: 'ISON5110_DRAWN',
  comps: [{ id: 'n5110', type: 'openhw-nokia-5110' }],
  wires: [
    { from: 'esp1:5', to: 'n5110:SCE' }, { from: 'esp1:21', to: 'n5110:RST' }, { from: 'esp1:22', to: 'n5110:DC' },
    { from: 'esp1:23', to: 'n5110:DN' }, { from: 'esp1:18', to: 'n5110:SCLK' },
    { from: 'esp1:3V3', to: 'n5110:VCC' }, { from: 'esp1:3V3', to: 'n5110:LED' }, { from: 'esp1:GND', to: 'n5110:GND' },
  ],
  // Recipe mirrors esp32-n5110.spec.js (proven backend cell): SCE on the
  // VSPI HW-SS pin (5) frames the bridge capture; tight cmd/dat transfers.
  code: [
    '#include <SPI.h>',
    '#define SCE 5',
    '#define RST 21',
    '#define DC 22',
    'void cmd(uint8_t c){digitalWrite(DC,LOW);digitalWrite(SCE,LOW);SPI.transfer(c);digitalWrite(SCE,HIGH);}',
    'void dat(uint8_t d){digitalWrite(DC,HIGH);digitalWrite(SCE,LOW);SPI.transfer(d);digitalWrite(SCE,HIGH);}',
    'void setup(){ Serial.begin(115200); Serial.println("ISON5110_RDY"); pinMode(SCE,OUTPUT); pinMode(DC,OUTPUT); pinMode(RST,OUTPUT);',
    ' digitalWrite(SCE,HIGH); digitalWrite(RST,HIGH); delay(20); digitalWrite(RST,LOW); delay(20); digitalWrite(RST,HIGH); delay(20);',
    ' SPI.begin(); SPI.beginTransaction(SPISettings(4000000,MSBFIRST,SPI_MODE0));',
    ' cmd(0x21); cmd(0xC0); cmd(0x06); cmd(0x13); cmd(0x20); cmd(0x0C); for(int i=0;i<504;i++) dat(0xFF);',
    ' Serial.println("ISON5110_DRAWN"); }',
    'void loop(){ Serial.println("ISON5110_TICK"); delay(2000); }',
  ].join('\n'),
  check: (ctx) => {
    const fill = Number(customOf(ctx, 'n5110').fillPercent ?? NaN);
    const fb = String(stOf(ctx, 'n5110').fbStr || '');
    console.log('SWEEP iso-nokia5110 fill=', fill, 'fbLen=', fb.length);
    expect(Number.isFinite(fill) ? fill > 90 : fb.length === 1008 && fb.includes('ff')).toBe(true);
  },
});
define('iso-mcp3008', {
  forMs: 20000, needle: 'ISOMCP3_RDY',
  comps: [{ id: 'mcp3', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch0: '0.0', ch1: '1.0', ch2: '2.0', ch3: '3.0', ch4: '4.0', ch5: '1.5', ch6: '2.5', ch7: '3.5' } }],
  wires: [
    { from: 'esp1:23', to: 'mcp3:DIN' }, { from: 'esp1:18', to: 'mcp3:CLK' }, { from: 'esp1:19', to: 'mcp3:DOUT' }, { from: 'esp1:5', to: 'mcp3:CS' },
    { from: 'esp1:3V3', to: 'mcp3:VDD' }, { from: 'esp1:3V3', to: 'mcp3:VREF' }, { from: 'esp1:GND', to: 'mcp3:GND' },
  ],
  code: [
    '#include <SPI.h>',
    'int rd3008(){ digitalWrite(5,LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(5,HIGH); delay(80); return (b2<<2)|(b3>>6); }',
    'void setup(){ Serial.begin(115200); Serial.println("ISOMCP3_RDY"); pinMode(5,OUTPUT); digitalWrite(5,HIGH);',
    ' SPI.begin(18,19,23,5); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(60);',
    ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b); Serial.println("ISOMCP3_DONE"); }',
    'void loop(){ Serial.println("ISOMCP3_TICK"); delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    // Model-side verdict: the MCP3008 model must convert CH2 (2.0V on a
    // 3.3V VREF -> ~620). Guest-side bytes were historically FF when SPI
    // MISO replies were dropped (spi-c now PASS 2026-12-16, see the
    // evidence header above); this cell's verdict stays model-side.
    const st = stOf(ctx, 'mcp3');
    console.log('SWEEP iso-mcp3008 state=', JSON.stringify(st), 'serial=', JSON.stringify(ctx.serial.slice(0, 300)));
    expect(Number(st.channel)).toBe(2);
    expect(Number(st.code)).toBeGreaterThan(400);
    expect(Number(st.code)).toBeLessThan(800);
  },
});

define('iso-tm1637', {
  forMs: 30000, needle: 'TM_RDY', sample: true,
  comps: [{ id: 'tm1', type: 'openhw-tm1637-7segment' }],
  wires: [
    { from: 'esp1:22', to: 'tm1:CLK' }, { from: 'esp1:23', to: 'tm1:DIO' },
    { from: 'esp1:3V3', to: 'tm1:VCC' }, { from: 'esp1:GND', to: 'tm1:GND' },
  ],
  code: [
    'void bb(uint8_t b){ for(uint8_t i=0;i<8;i++){ digitalWrite(22,LOW); digitalWrite(23,(b>>i)&1); delayMicroseconds(50); digitalWrite(22,HIGH); delayMicroseconds(50);} digitalWrite(22,LOW); pinMode(23,INPUT); digitalWrite(22,HIGH); delayMicroseconds(50); pinMode(23,OUTPUT); digitalWrite(22,LOW); }',
    'void st(){ digitalWrite(22,HIGH); digitalWrite(23,HIGH); delayMicroseconds(50); digitalWrite(23,LOW); delayMicroseconds(50); }',
    'void sp(){ digitalWrite(22,LOW); digitalWrite(23,LOW); delayMicroseconds(50); digitalWrite(22,HIGH); delayMicroseconds(50); digitalWrite(23,HIGH); delayMicroseconds(50); }',
    'void setup(){ Serial.begin(115200); pinMode(22,OUTPUT); pinMode(23,OUTPUT);',
    '  st(); bb(0x40); sp(); st(); bb(0xC0); bb(0x3F); bb(0x06); bb(0x5B); bb(0x4F); sp(); st(); bb(0x8F); sp();',
    '  Serial.println("TM_RDY"); }',
    'void loop(){ delay(500); }',
  ].join('\n'),
  check: (ctx) => {
    expect(anyState(ctx, 'tm1', (s) => JSON.stringify(s.digits) === JSON.stringify([0x3f, 0x06, 0x5b, 0x4f])), 'tm1637 digits').toBe(true);
  },
});

define('iso-hp4067', {
  forMs: 20000, needle: 'MUX_A:',
  comps: [{ id: 'mux1', type: 'openhw-hp4067' }],
  wires: [
    { from: 'esp1:14', to: 'mux1:S0' }, { from: 'esp1:15', to: 'mux1:S1' },
    { from: 'esp1:GND', to: 'mux1:S2' }, { from: 'esp1:GND', to: 'mux1:S3' },
    { from: 'esp1:16', to: 'mux1:C0' }, { from: 'esp1:17', to: 'mux1:C1' },
    { from: 'esp1:34', to: 'mux1:SIG' }, { from: 'esp1:GND', to: 'mux1:EN' },
    { from: 'esp1:3V3', to: 'mux1:VCC' }, { from: 'esp1:GND', to: 'mux1:GND' },
  ],
  code: [
    'void setup(){ Serial.begin(115200); Serial.println("MUX_RDY"); analogReadResolution(12);',
    ' pinMode(14,OUTPUT); pinMode(15,OUTPUT); pinMode(16,OUTPUT); pinMode(17,OUTPUT);',
    ' digitalWrite(15,LOW); digitalWrite(16,HIGH); digitalWrite(17,LOW); delay(300); }',
    'void loop(){ digitalWrite(14,LOW); delay(250); int a=analogRead(34);',
    ' digitalWrite(14,HIGH); delay(250); int b=analogRead(34);',
    ' Serial.print("MUX_A:"); Serial.print(a); Serial.print(" MUX_B:"); Serial.println(b); delay(500); }',
  ].join('\n'),
  check: (ctx) => {
    const a = [...ctx.serial.matchAll(/MUX_A:(\d+)/g)].map((m) => Number(m[1]));
    const b = [...ctx.serial.matchAll(/MUX_B:(\d+)/g)].map((m) => Number(m[1]));
    expect(a.length).toBeGreaterThan(2);
    expect(a.at(-1)).toBeGreaterThan(3500);
    expect(b.at(-1)).toBeLessThan(500);
    // activeChannel at snapshot time depends on loop phase (0 or 1); the
    // A/B value swing above is the channel-selection proof.
  },
});


// ── T27d: WiFi join + HTTPClient + WebServer smokes (gateway :5099) ──────
define('lib-wifi-join-http', {
  forMs: 90000, needle: 'WIFI_JOIN_DONE', boardAttrs: { gateway: '1', macAddress: '24:6F:28:00:00:31' },
  comps: [],
  wires: [],
  code: [
    '#include <WiFi.h>',
    '#include <HTTPClient.h>',
    'void setup(){ Serial.begin(115200); delay(1000); Serial.println("WIFI_JOIN_START");',
    ' WiFi.mode(WIFI_STA); WiFi.disconnect(); delay(200);',
    ' int n=WiFi.scanNetworks(); Serial.print("SCAN n="); Serial.println(n);',
    ' WiFi.begin("ESP-GUEST"); delay(10000);',
    ' Serial.print("STATUS="); Serial.println(WiFi.status()); Serial.print("IP="); Serial.println(WiFi.localIP());',
    ' HTTPClient http; http.begin("http://192.168.4.1:5099/"); int code=http.GET(); http.end();',
    ' Serial.print("HTTP_GW="); Serial.println(code);',
    ' http.begin("http://192.168.4.1:5000/api/health"); int code2=http.GET(); http.end();',
    ' Serial.print("HTTP_CODE="); Serial.println(code2);',
    ' http.begin("http://example.com/"); int code3=http.GET(); http.end();',
    ' Serial.print("HTTP_EX="); Serial.println(code3);',
    ' Serial.println("WIFI_JOIN_DONE"); }',
    'void loop(){ delay(5000); }',
  ].join('\n'),
  check: (ctx) => {
    const n = Number((ctx.serial.match(/SCAN n=(-?\d+)/) || [])[1]);
    console.log('SWEEP lib-wifi-join-http scan=', n, 'status=', (ctx.serial.match(/STATUS=(\d+)/) || [])[1], 'ip=', (ctx.serial.match(/IP=([0-9.]+)/) || [])[1], 'http=', (ctx.serial.match(/HTTP_CODE=(-?\d+)/) || [])[1]);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(ctx.serial).toContain('STATUS=3');
    expect(ctx.serial).toMatch(/IP=192\.168\.4\./);
    const codes = [/HTTP_GW=(-?\d+)/, /HTTP_CODE=(-?\d+)/, /HTTP_EX=(-?\d+)/].map((re) => Number((ctx.serial.match(re) || [])[1]));
    console.log('SWEEP lib-wifi-join-http codes=', codes.join(','));
    expect(Math.max(...codes)).toBeGreaterThanOrEqual(200);
  },
});

define('lib-webserver', {
  forMs: 90000, needle: 'WEBSERVER_UP', boardAttrs: { gateway: '1', macAddress: '24:6F:28:00:00:32' },
  comps: [],
  wires: [],
  code: [
    '#include <WiFi.h>',
    '#include <WebServer.h>',
    'WebServer server(80);',
    'void setup(){ Serial.begin(115200); delay(1000); Serial.println("WS_START");',
    ' WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST"); delay(10000);',
    ' if(WiFi.status()==WL_CONNECTED){ server.on("/",[]( ){ server.send(200,"text/plain","hello-from-esp32"); }); server.begin(); Serial.print("WEBSERVER_UP IP="); Serial.println(WiFi.localIP()); }',
    ' else { Serial.println("WS_NO_WIFI"); }',
    ' Serial.println("WEBSERVER_DONE"); }',
    'void loop(){ server.handleClient(); delay(10); }',
  ].join('\n'),
  check: (ctx) => {
    console.log('SWEEP lib-webserver serial=', JSON.stringify(ctx.serial.slice(0, 400)));
    expect(ctx.serial).toContain('WEBSERVER_UP');
    expect(ctx.serial).toMatch(/IP=192\.168\.4\./);
  },
});

// ── T28: BLE advertise smoke ──────────────────────────────────────────────
define('lib-ble', {
  forMs: 25000, needle: 'BLE_DONE',
  comps: [],
  wires: [],
  code: [
    '#include <BLEDevice.h>',
    '#include <BLEServer.h>',
    'void setup(){ Serial.begin(115200); delay(500); Serial.println("BLE_START");',
    ' BLEDevice::init("ESP32SWEEP");',
    ' BLEServer *srv=BLEDevice::createServer();',
    ' BLEService *svc=srv->createService("12345678-1234-1234-1234-1234567890AB");',
    ' svc->start();',
    ' BLEAdvertising *adv=BLEDevice::getAdvertising(); adv->addServiceUUID("12345678-1234-1234-1234-1234567890AB");',
    ' bool ok=adv->start(); Serial.print("BLE_ADV_OK:"); Serial.println(ok?1:0);',
    ' Serial.println("BLE_DONE"); }',
    'void loop(){ delay(1000); }',
  ].join('\n'),
  check: (ctx) => {
    // Host truth: runner publishes ble:{enabled,elfRc,...} on board state
    // (esp32sc-runner.ts publishBleState) — surface it whether or not the
    // guest reached BLE_ADV_OK, so a stall names the elfRc fork directly.
    const bleStates = [];
    for (const t of ctx.verdict?.telemetry || []) {
      const b = t?.details?.state?.ble || t?.details?.metrics?.state?.ble || t?.details?.custom?.ble;
      if (b) bleStates.push({ id: t.id, ble: b });
    }
    for (const s of ctx.samples || []) for (const [id, rec] of Object.entries(s || {})) {
      if (rec?.state?.ble) bleStates.push({ id, ble: rec.state.ble });
    }
    console.log('SWEEP lib-ble bleState=', JSON.stringify(bleStates.slice(-3)).slice(0, 900));
    expect(ctx.serial).toContain('BLE_ADV_OK:1');
  },
}, 900000);
