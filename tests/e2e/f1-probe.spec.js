import { test, expect } from '@playwright/test';
import fs from 'fs';
test('probe catalog', async ({ page }) => {
  test.setTimeout(120000);
  await page.addInitScript(() => { window.localStorage.setItem('openhw-tour-completed','true'); window.localStorage.setItem('openhw.compiler.mode','browser'); });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(async () => {
    const mod = await import('/src/pages/simulationpage/utils/emulatorLoader.js');
    await mod.ensureEmulatorRegistry();
    const bp = mod.COMPONENT_REGISTRY['openhw-stm32-bluepill'];
    return {
      builtin: [...mod.BUILTIN_COMPONENT_TYPES].sort(),
      catalog: mod.LOCAL_CATALOG.map(g=>({group:g.group, items:g.items})),
      registryKeys: Object.keys(mod.COMPONENT_REGISTRY).sort(),
      bluepillManifest: bp?.manifest,
      bluepillKeys: bp ? Object.keys(bp) : [],
      manifests: Object.fromEntries(Object.entries(mod.COMPONENT_REGISTRY).map(([k,v])=>[k, v?.manifest ? {pins:(v.manifest.pins||[]).map(p=>p.id||p.name), label:v.manifest.label, group:v.manifest.group} : null])),
    };
  });
  fs.writeFileSync('/tmp/opencode/f1-catalog.json', JSON.stringify(info,null,1));
  console.log('F1_PROBE_LEN builtin='+info.builtin.length+' registry='+info.registryKeys.length+' catalogGroups='+info.catalog.length+' items='+info.catalog.reduce((a,g)=>a+g.items.length,0));
  expect(info.builtin.length).toBeGreaterThan(50);
});
