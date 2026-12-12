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
});
