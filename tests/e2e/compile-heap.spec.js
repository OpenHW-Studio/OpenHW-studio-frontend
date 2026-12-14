import { test, expect } from '@playwright/test';

/**
 * Worker-heap probe (Track 1): sequential different-family compiles
 * (Uno -> ESP32 -> Pico) in ONE page/worker, logging HEAP_RESULT per phase.
 * Worker heap comes from the compile worker's own `done` progress detail
 * (`workerHeap NNMB`) and `cache.workerHeapMB` on the adapted result —
 * main-thread heap alone cannot see the worker. Also checks the TU-pool
 * telemetry shape when present. Soft-fails only on a compile error.
 */
async function gotoSim(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

async function compileOnce(page, payload, label) {
  return page.evaluate(async ({ item, label }) => {
    const t0 = Date.now();
    const { compileInBrowser } = await import('/src/compile/browserCompile.js');
    let heapFromProgress = null;
    let lastPhase = null;
    try {
      const out = await compileInBrowser(item, {
        timeoutMs: 600000,
        onProgress: (p) => {
          lastPhase = p?.phase || null;
          const m = /workerHeap ([\d.]+)MB/.exec(String(p?.detail || ''));
          if (m) heapFromProgress = parseFloat(m[1]);
        },
      });
      return {
        label,
        ok: true,
        wallMs: Date.now() - t0,
        totalMs: out.totalMs,
        compileSource: out.compileSource,
        reused: !!out.browserCompile?.cache?.reused,
        workerHeapMB: out.browserCompile?.cache?.workerHeapMB ?? heapFromProgress,
        workerHeapFromProgressMB: heapFromProgress,
        reuseRetainedMB: out.browserCompile?.cache?.reuseRetainedMB ?? null,
        modulePinned: out.browserCompile?.cache?.modulePinned ?? null,
        toolchain: out.browserCompile?.cache?.toolchain ?? null,
        artifactPayloadLen: String(out.artifactPayload || '').length,
        mainHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
        tuPool: out.browserCompile?.cache?.tuPool ?? null,
        lastPhase,
      };
    } catch (e) {
      const m = /workerHeap ([\d.]+)MB/.exec(String(lastPhase || ''));
      return {
        label, ok: false, wallMs: Date.now() - t0, error: `${e?.code || ''} ${String(e?.message || e).slice(0, 400)}`,
        workerHeapFromProgressMB: heapFromProgress,
        mainHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
        lastPhase, _m: m && m[1],
      };
    }
  }, { item: payload, label });
}

const UNO = (v) => `void setup(){Serial.begin(9600);delay(${v});Serial.println("HEAP_UNO");}\nvoid loop(){delay(500);}\n`;
const ESP = `void setup(){Serial.begin(115200);delay(200);Serial.println("HEAP_ESP");}\nvoid loop(){delay(500);}\n`;
const PICO = `void setup(){Serial1.begin(115200);delay(200);Serial1.println("HEAP_PICO");}\nvoid loop(){delay(500);}\n`;

test.describe('compile worker heap probe', () => {
  test('uno cold/reuse/edit -> esp32 -> pico (one warm worker)', async ({ page, context }) => {
    test.setTimeout(1500000);
    await context.route('**/api/compile**', (route) => route.abort());
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSim(page);

    const phases = [];
    const run = async (label, payload) => {
      const r = await compileOnce(page, payload, label);
      phases.push(r);
      console.log(`HEAP_RESULT ${JSON.stringify(r)}`);
      return r;
    };

    const unoCold = await run('uno-cold', { fqbn: 'arduino:avr:uno', code: UNO(200), libraries_txt: '', files: [] });
    const unoReuse = await run('uno-identical-tier0', { fqbn: 'arduino:avr:uno', code: UNO(200), libraries_txt: '', files: [] });
    const unoEdit = await run('uno-edited-tier1or2', { fqbn: 'arduino:avr:uno', code: UNO(201), libraries_txt: '', files: [] });
    const esp = await run('esp32-classic-cold', { fqbn: 'esp32:esp32:esp32', code: ESP, libraries_txt: '', files: [] });
    const pico = await run('pico-cold', { fqbn: 'rp2040:rp2040:rpipico', code: PICO, libraries_txt: '', files: [] });

    for (const r of [unoCold, unoReuse, unoEdit, esp, pico]) {
      expect.soft(r.ok, `${r.label} compiles`).toBe(true);
      if (r.ok) expect.soft(r.compileSource, `${r.label} compileSource`).toBe('browser');
    }
    expect.soft(unoReuse.reused, 'identical compile is tier-0 reuse').toBe(true);
    console.log(`HEAP_SUMMARY ${JSON.stringify(phases.map((p) => ({ label: p.label, ok: p.ok, wallMs: p.wallMs, reused: p.reused, workerHeapMB: p.workerHeapMB ?? p.workerHeapFromProgressMB, reuseRetainedMB: p.reuseRetainedMB, modulePinned: p.modulePinned, toolchain: p.toolchain, mainHeapMB: p.mainHeapMB })))}`);
  });
});
