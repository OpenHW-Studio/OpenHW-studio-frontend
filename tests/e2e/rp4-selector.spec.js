import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * Merged RPi 4B engine selector: ONE board (openhw-rp4a) with
 * attrs.engine choosing pyodide (default) / unkernel / sbc-emu.
 * Legacy openhw-rp4b types resolve to sbc-emu (migration shim in
 * boards-registry resolveBoardEngineRequest). This file proves both
 * runnable engines boot from the same board type:
 *   - engine=sbc-emu → real Linux guest shell (serial echo needle)
 *   - default pyodide → CPython print needle
 * Serially per file (--workers=1), own vite via PW_BASE_URL.
 */

const IGNORED = /favicon|WebGL|AudioContext|Invalid DOM property|fontSize|fontFamily|unique "key" prop|Encountered two children with the same key|Check the render method of|ERR_NAME_NOT_RESOLVED|Monaco initialization/;

const RSS_CAP_KB = 1024 * 1024;
function chromiumTreeRSSKB() {
  try {
    const out = execSync(
      "for p in $(pgrep -f chromiumdev_profile 2>/dev/null); do awk '/VmRSS/{s+=$2} END{print s+0}' /proc/$p/status 2>/dev/null; done",
      { encoding: 'utf8', timeout: 5000 });
    return out.trim().split('\n').reduce((a, b) => a + (parseInt(b, 10) || 0), 0);
  } catch { return 0; }
}

async function openSimulator(page) {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.routeWebSocket((url) => url.host === 'localhost:5227', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.route('**/@vite/client*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll('location.reload()', "console.debug('[rp4-selector spec] suppressed vite full reload')");
    await route.fulfill({ response, body });
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
}

function watchRam(page) {
  const state = { aborted: false };
  const timer = setInterval(() => {
    const kb = chromiumTreeRSSKB();
    if (kb > RSS_CAP_KB && !state.aborted) {
      state.aborted = true;
      console.log(`RSSGUARD abort: chromium tree ${Math.round(kb / 1024)}MB > 1024MB cap — closing page`);
      page.close().catch(() => {});
    }
  }, 2000);
  return { state, stop: () => clearInterval(timer) };
}

test.describe('Merged RPi 4B engine selector', () => {
  test.setTimeout(420000);
  test.use({ viewport: { width: 1400, height: 900 } });

  test('rp4a + engine=sbc-emu boots the Linux guest', async ({ page }) => {
    const ram = watchRam(page);
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    try {
      await openSimulator(page);
      const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'rp4a1', type: 'openhw-rp4a', attrs: { engine: 'sbc-emu' }, x: 100, y: 100 }],
        wires: [],
        code: '# rp4a with engine=sbc-emu selector cell\n',
      }));
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      const probe = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['rp4a1'] }));
      expect(probe.boards[0]).toMatchObject({ family: 'rp4a', requested: 'sbc-emu', engine: 'sbc-emu', wired: true });
      await page.waitForTimeout(1000);
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'RP4_SBC_OK', telemetryMode: 'detail',
      }));
      const deadline = Date.now() + 60000;
      for (;;) {
        const r = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4a1'), 'echo READY > /dev/ttyAMA0\n');
        if (r.ok) break;
        if (Date.now() > deadline) throw new Error('serialInput unavailable for rp4a1');
        await page.waitForTimeout(250);
      }
      await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4a1'), 'echo RP4_SBC_OK > /dev/ttyAMA0\n');
      const verdict = await runP;
      console.log('RP4_SBC_VERDICT:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass }));
      expect(verdict.ok).toBe(true);
      expect(verdict.serial || '').toContain('RP4_SBC_OK');
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    } finally {
      ram.stop();
    }
    if (ram.state.aborted) throw new Error('RSSGUARD: chromium tree exceeded 1GB during rp4-sbc cell');
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
  });

  test('rp4a default (pyodide) runs Python', async ({ page }) => {
    const ram = watchRam(page);
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    try {
      await openSimulator(page);
      const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'rp4a1', type: 'openhw-rp4a', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: "print('RP4_PY_OK')\n",
      }));
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      const probe = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['rp4a1'] }));
      expect(probe.boards[0]).toMatchObject({ family: 'rp4a', requested: 'pyodide', engine: 'pyodide', wired: true });
      await page.waitForTimeout(800);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'RP4_PY_OK', telemetryMode: 'detail',
      }));
      console.log('RP4_PY_VERDICT:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass }));
      expect(verdict.ok).toBe(true);
      expect(verdict.serial || '').toContain('RP4_PY_OK');
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    } finally {
      ram.stop();
    }
    if (ram.state.aborted) throw new Error('RSSGUARD: chromium tree exceeded 1GB during rp4-py cell');
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
  });

  // Single-tile unification (palette layer): exactly ONE visible RPi 4 B
  // tile renders (canonical openhw-rp4a). The legacy openhw-rp4b tile is
  // hidden (componentVisibilityConfig hide) but its identity still
  // defaults to sbc-emu via the resolveBoardEngineRequest migration
  // shim — asserted directly below. The canonical tile itself keeps its
  // proven pyodide default (cells above); here we place it by clicking
  // the tile, switch its Engine menu to sbc-emu, and boot that engine.
  test('single RPi 4B palette tile: legacy rp4b defaults to sbc-emu; switching the tile engine boots sbc-emu', async ({ page }) => {
    const ram = watchRam(page);
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    try {
      await page.addInitScript(() => window.localStorage.setItem('openhw.boards.showRpi', 'true'));
      await openSimulator(page);

      // Migration-shim default: a legacy rp4b identity (saved project,
      // no engine attr) resolves to sbc-emu; canonical rp4a defaults
      // to pyodide. Pure registry truth — no boot needed for this leg.
      const shim = await page.evaluate(async () => {
        const reg = await import('/src/worker/boards-registry.ts');
        const pick = (r) => ({ family: r.family, requested: r.requested, engine: r.engine, wired: r.wired });
        return {
          legacyRp4b: pick(reg.resolveBoardEngineRequest({ type: 'openhw-rp4b', attrs: {} })),
          canonicalRp4a: pick(reg.resolveBoardEngineRequest({ type: 'openhw-rp4a', attrs: {} })),
        };
      });
      console.log('RP4_SHIM:', JSON.stringify(shim));
      expect(shim.legacyRp4b).toMatchObject({ family: 'rp4b', requested: 'sbc-emu', engine: 'sbc-emu', wired: true });
      expect(shim.canonicalRp4a).toMatchObject({ family: 'rp4a', requested: 'pyodide', engine: 'pyodide', wired: true });

      // Palette: exactly one RPi 4 B tile renders.
      await page.locator('[data-tour-id="palette-panel"]').hover();
      await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
      await page.waitForTimeout(400);
      await expect(page.locator('[data-tour-type="openhw-rp4a"]')).toHaveCount(1);
      await expect(page.locator('[data-tour-type="openhw-rp4b"]')).toHaveCount(0);
      await expect(page.locator('[data-tour-type="openhw-pi4"]')).toHaveCount(0);

      // Place the single tile by clicking it, then switch its engine
      // through the real right-click Engine menu.
      await page.locator('[data-tour-type="openhw-rp4a"]').click();
      await expect.poll(async () => {
        const p = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: [] }));
        return (p.boards || []).filter((b) => b.type === 'openhw-rp4a').length;
      }, { timeout: 30000 }).toBe(1);
      const placed = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: [] }));
      const tile = placed.boards.find((b) => b.type === 'openhw-rp4a');
      expect(tile).toMatchObject({ requested: 'pyodide', engine: 'pyodide', wired: true });
      const boardId = tile.id;

      const box = await page.locator(`#comp-master-${boardId}`).boundingBox();
      expect(box, `placed tile board ${boardId} has a box`).not.toBeNull();
      await page.mouse.click(box.x + 12, box.y + 12, { button: 'right' });
      await expect(page.locator('.canvas-menu').first()).toBeVisible();
      await page.locator('div.canvas-menu-item', { hasText: /^Engine/ }).first().hover();
      await expect(page.locator('button.canvas-menu-item', { hasText: /^sbc-emu/ })).toBeVisible();
      const engineMenuText = await page.locator('.canvas-menu').first().innerText();
      expect(engineMenuText).not.toMatch(/NOT WIRED|not wired/i);
      await page.locator('button.canvas-menu-item', { hasText: /^sbc-emu/ }).first().click();
      await page.waitForTimeout(500);

      const switched = await page.evaluate((id) => window.OpenHWE2E.boardProbe({ ids: [id] }), boardId);
      expect(switched.boards[0].attrs.engine).toBe('sbc-emu');
      expect(switched.boards[0]).toMatchObject({ requested: 'sbc-emu', engine: 'sbc-emu', wired: true });

      // Boot the switched engine: real Linux guest serial needle,
      // same pattern as the rp4a+engine=sbc-emu cell above.
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'RP4_TILE_SBC_OK', telemetryMode: 'detail',
      }));
      const deadline = Date.now() + 60000;
      for (;;) {
        const r = await page.evaluate(({ t, id }) => window.OpenHWE2E.serialInput(t, id), { t: 'echo READY > /dev/ttyAMA0\n', id: boardId });
        if (r.ok) break;
        if (Date.now() > deadline) throw new Error(`serialInput unavailable for ${boardId}`);
        await page.waitForTimeout(250);
      }
      await page.evaluate(({ t, id }) => window.OpenHWE2E.serialInput(t, id), { t: 'echo RP4_TILE_SBC_OK > /dev/ttyAMA0\n', id: boardId });
      const verdict = await runP;
      console.log('RP4_TILE_SBC_VERDICT:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass }));
      expect(verdict.ok).toBe(true);
      expect(verdict.serial || '').toContain('RP4_TILE_SBC_OK');
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    } finally {
      ram.stop();
    }
    if (ram.state.aborted) throw new Error('RSSGUARD: chromium tree exceeded 1GB during rp4-tile cell');
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
  });
});
