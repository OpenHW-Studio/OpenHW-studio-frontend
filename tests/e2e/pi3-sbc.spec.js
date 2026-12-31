import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';

/**
 * Pi 3 B on sbc-emu (snapshot guest) via attrs.engine='sbc-emu' on
 * openhw-pi3 — the Pi3 twin of the merged RPi4B selector. The snapshot
 * guest is plain BusyBox (no OpenSSL): HTTPS there is BusyBox-internal
 * TLS only, documented in FEATURES.md — this cell proves boot + UART
 * shell + engine resolution, not HTTPS.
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
    const body = (await response.text()).replaceAll('location.reload()', "console.debug('[pi3-sbc spec] suppressed vite full reload')");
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

test.describe('Pi 3 B sbc-emu snapshot board', () => {
  test.setTimeout(420000);
  test.use({ viewport: { width: 1400, height: 900 } });

  test('pi3 + engine=sbc-emu boots snapshot guest shell', async ({ page }) => {
    let rssAborted = false;
    const rssTimer = setInterval(() => {
      if (chromiumTreeRSSKB() > RSS_CAP_KB && !rssAborted) {
        rssAborted = true;
        console.log('RSSGUARD abort: chromium tree >1GB — closing page');
        page.close().catch(() => {});
      }
    }, 2000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    try {
      await openSimulator(page);
      const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'pi31', type: 'openhw-pi3', attrs: { engine: 'sbc-emu' }, x: 100, y: 100 }],
        wires: [],
        code: '# pi3 sbc-emu selector cell\n',
      }));
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      const probe = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['pi31'] }));
      expect(probe.boards[0]).toMatchObject({ family: 'pi3', requested: 'sbc-emu', engine: 'sbc-emu', wired: true });
      await page.waitForTimeout(1000);
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'PI3_SBC_OK', telemetryMode: 'detail',
      }));
      const deadline = Date.now() + 60000;
      for (;;) {
        const r = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'pi31'), 'echo READY > /dev/ttyS0\n');
        if (r.ok) break;
        if (Date.now() > deadline) throw new Error('serialInput unavailable for pi31');
        await page.waitForTimeout(250);
      }
      await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'pi31'), 'echo PI3_SBC_OK > /dev/ttyS0\n');
      const verdict = await runP;
      console.log('PI3_SBC_VERDICT:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass }));
      expect(verdict.ok).toBe(true);
      expect(verdict.serial || '').toContain('PI3_SBC_OK');
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    } finally {
      clearInterval(rssTimer);
    }
    if (rssAborted) throw new Error('RSSGUARD: chromium tree exceeded 1GB during pi3-sbc cell');
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
  });
});
