import { test, expect } from '@playwright/test';

/**
 * Compile-tier probe (Part A): cold (Tier 2) -> identical (Tier 0 reuse) ->
 * one-line edit (Tier 1: only sketch TU recompiles, tab TU cached) ->
 * fresh-context cold compile of the edited source (Tier 2) hash-compared
 * against the Tier 1 artifact (must be byte-identical; PCH stays off).
 * Logs TIER_RESULT {json} per phase with per-step ms/cached/sha256.
 */
async function gotoSim(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

async function compileOnce(page, payload) {
  return page.evaluate(async (item) => {
    const t0 = Date.now();
    const { compileInBrowser } = await import('/src/compile/browserCompile.js');
    const out = await compileInBrowser(item);
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(out.artifactPayload || '')));
    const sha = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return {
      wallMs: Date.now() - t0,
      totalMs: out.totalMs,
      compileSource: out.compileSource,
      artifactType: out.artifactType,
      artifactSha256: sha,
      cache: out.browserCompile?.cache || null,
      steps: (out.browserCompile?.steps || []).map((s) => ({
        name: s.name, tool: s.tool, ms: s.ms, cached: !!s.cached, bytes: s.bytes, exit: s.exit,
        sha256: s.sha256 ? String(s.sha256).slice(0, 16) : null,
      })),
    };
  }, payload);
}

const CASES = [
  {
    label: 'uno', fqbn: 'arduino:avr:uno', libraries_txt: '',
    codeV1: 'int helperVal();\nvoid setup(){Serial.begin(9600);delay(200);Serial.println("TIER_UNO_V1");Serial.println(helperVal());}\nvoid loop(){delay(500);}\n',
    codeV2: 'int helperVal();\nvoid setup(){Serial.begin(9600);delay(201);Serial.println("TIER_UNO_V2");Serial.println(helperVal());}\nvoid loop(){delay(500);}\n',
  },
  {
    label: 'pico', fqbn: 'rp2040:rp2040:rpipico', libraries_txt: 'Servo\n',
    codeV1: '#include <Servo.h>\nint helperVal();\nServo s;\nvoid setup(){Serial1.begin(115200);delay(200);Serial1.println("TIER_PICO_V1");Serial1.println(helperVal());s.attach(2);s.write(45);}\nvoid loop(){delay(500);}\n',
    codeV2: '#include <Servo.h>\nint helperVal();\nServo s;\nvoid setup(){Serial1.begin(115200);delay(201);Serial1.println("TIER_PICO_V2");Serial1.println(helperVal());s.attach(2);s.write(45);}\nvoid loop(){delay(500);}\n',
  },
];
const HELPER = { name: 'helper.cpp', content: 'int helperVal(){return 42;}\n' };

test.describe('browser compile tiers', () => {
  for (const c of CASES) {
    test(`tiers ${c.label}: cold/reuse/edit/hash-compare`, async ({ page, context, browser }) => {
      test.setTimeout(900000);
      await context.route('**/api/compile**', (route) => route.abort());
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('openhw.compiler.mode', 'browser');
      });
      await gotoSim(page);
      const base = { fqbn: c.fqbn, libraries_txt: c.libraries_txt, files: [HELPER] };

      const cold = await compileOnce(page, { ...base, code: c.codeV1 });
      console.log(`TIER_RESULT ${JSON.stringify({ label: c.label, phase: 'cold-tier2', ...cold })}`);
      expect(cold.compileSource).toBe('browser');

      const again = await compileOnce(page, { ...base, code: c.codeV1 });
      console.log(`TIER_RESULT ${JSON.stringify({ label: c.label, phase: 'identical-tier0', ...again })}`);
      expect(again.compileSource).toBe('browser');
      expect(again.cache?.reused, 'tier0 reuse flag').toBe(true);
      expect(again.artifactSha256).toBe(cold.artifactSha256);

      const edited = await compileOnce(page, { ...base, code: c.codeV2 });
      console.log(`TIER_RESULT ${JSON.stringify({ label: c.label, phase: 'edit-tier1', ...edited })}`);
      expect(edited.compileSource).toBe('browser');
      const sketchSteps = edited.steps.filter((s) => /sketch/.test(s.name) && s.tool === 'clang');
      const tabSteps = edited.steps.filter((s) => /helper\.cpp|tab\d/.test(s.name));
      console.log(`TIER_RESULT ${JSON.stringify({ label: c.label, phase: 'edit-steps', sketchSteps, tabSteps })}`);
      expect(sketchSteps.length, 'sketch clang step present').toBeGreaterThan(0);
      expect(sketchSteps.every((s) => !s.cached), 'sketch TU recompiled').toBe(true);
      expect(tabSteps.length, 'tab TU step present').toBeGreaterThan(0);
      expect(tabSteps.every((s) => s.cached), 'unchanged tab TU cached').toBe(true);

      // Fresh context = empty Cache API/worker memory => genuine Tier 2 full
      // compile of the edited source. Artifact must match Tier 1 bytes.
      const ctx2 = await browser.newContext();
      const page2 = await ctx2.newPage();
      await page2.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('openhw.compiler.mode', 'browser');
      });
      await gotoSim(page2);
      const fresh = await compileOnce(page2, { ...base, code: c.codeV2 });
      console.log(`TIER_RESULT ${JSON.stringify({ label: c.label, phase: 'fresh-tier2-edited', ...fresh })}`);
      expect(fresh.compileSource).toBe('browser');
      expect(fresh.artifactSha256, 'tier1 vs tier2 artifact byte-identical').toBe(edited.artifactSha256);
      await ctx2.close();
    });
  }
});
