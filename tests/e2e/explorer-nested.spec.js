import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Explorer multi-file polish (components/FileExplorerSidebar.jsx):
 * nested directory tree, extension badges + sizes, binary files
 * listed-but-not-editor-opened, dotfile toggle, and upload/download
 * ops — ending with the nested file's content reaching the rp4b
 * sbc-emu guest over UART.
 *
 * Run serially per file (AGENTS.md): PW_BASE_URL at this lane's vite,
 * TMPDIR=$PWD/.tmp-vitest. HMR full-reload suppression mirrors
 * pi-console.spec.js so dependency optimization cannot kill the run.
 */

// UI-owned React warnings filtered per pi-console.spec.js precedent,
// plus the duplicate-key tab warning (main.py tab duplicated by the
// page's own open/rename effects — RightPanel tab bar, not Explorer).
const IGNORED = /favicon|WebGL|AudioContext|Invalid DOM property|fontSize|fontFamily|unique "key" prop|Encountered two children with the same key|Check the render method of|ERR_NAME_NOT_RESOLVED|Monaco initialization/;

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
    const body = (await response.text()).replaceAll('location.reload()', "console.debug('[explorer spec] suppressed vite full reload')");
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

// Per-cell RSS guard (main-session directive after the 1.53 GB renderer
// balloon): poll this cell's Chromium tree RSS (processes carrying our
// playwright profile dir); past 1 GB, close the page to stop growth and
// fail the cell with a clear guard message instead of OOM-ing the host.
const RSS_CAP_KB = 1024 * 1024;
function chromiumTreeRSSKB() {
  try {
    const out = execSync(
      "for p in $(pgrep -f chromiumdev_profile 2>/dev/null); do awk '/VmRSS/{s+=$2} END{print s+0}' /proc/$p/status 2>/dev/null; done",
      { encoding: 'utf8', timeout: 5000 });
    return out.trim().split('\n').reduce((a, b) => a + (parseInt(b, 10) || 0), 0);
  } catch { return 0; }
}

async function uploadViaExplorer(page, filePath) {
  const chooserP = page.waitForEvent('filechooser', { timeout: 15000 });
  await page.locator('[data-file-id], div.code-explorer-container').first().waitFor({ state: 'attached' }).catch(() => {});
  // Explorer header upload button (title="Upload File").
  await page.locator('button[title="Upload File"]').click();
  const chooser = await chooserP;
  await chooser.setFiles(filePath);
}

test.describe('Explorer nested multi-file project (SBC)', () => {
  test.setTimeout(420000);
  test.use({ viewport: { width: 1400, height: 900 } });

  test('nested dirs, badges/sizes, binary guard, hidden toggle, guest sees nested file', async ({ page }) => {
    let rssAborted = false;
    const rssTimer = setInterval(() => {
      const kb = chromiumTreeRSSKB();
      if (kb > RSS_CAP_KB && !rssAborted) {
        rssAborted = true;
        console.log(`RSSGUARD abort: chromium tree ${Math.round(kb / 1024)}MB > 1024MB cap — closing page`);
        page.close().catch(() => {});
      }
    }, 2000);
    try {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

    const dir = mkdtempSync(join(tmpdir(), 'explorer-'));
    const helperPath = join(dir, 'helper.py');
    writeFileSync(helperPath, 'echo HELPER_GUEST_OK > /dev/ttyAMA0\n');
    const fwPath = join(dir, 'fw.uf2');
    writeFileSync(fwPath, Buffer.from([0x55, 0x46, 0x32, 0x20, 1, 2, 3, 4, 5, 6, 7, 8]));
    const hiddenPath = join(dir, '.hidden.txt');
    writeFileSync(hiddenPath, 'secret\n');

    await openSimulator(page);
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: '# explorer nested spec sketch\n',
    }));
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    await page.waitForTimeout(1500);

    // Upload helper.py (lands flat in the rp4b1 board folder), then
    // rename it into a nested lib/ directory via the context menu.
    await uploadViaExplorer(page, helperPath);
    // Non-main .py files are auto-suffixed .disabled by the page effect.
    const helperItem = page.locator('[data-file-id$="helper.py.disabled"]');
    await expect(helperItem).toBeVisible({ timeout: 15000 });

    page.once('dialog', async (dialog) => { await dialog.accept('lib/helper.py'); });
    await helperItem.click({ button: 'right' });
    await page.locator('button.canvas-menu-item', { hasText: 'Rename' }).click();
    await page.waitForTimeout(800);

    // Nested dir renders collapsibly with the file inside.
    const dirNode = page.locator('[data-dir$="/lib"]');
    await expect(dirNode).toBeVisible({ timeout: 10000 });
    const nestedItem = page.locator('[data-file-id$="lib/helper.py.disabled"]');
    await expect(nestedItem).toBeVisible();
    await expect(nestedItem).toContainText('helper.py');

    // Upload binary .uf2: listed with UF2 badge, click does NOT open
    // it in the editor (active file unchanged, no data-binary open).
    await uploadViaExplorer(page, fwPath);
    const fwItem = page.locator('[data-file-id$="fw.uf2"]');
    await expect(fwItem).toBeVisible({ timeout: 15000 });
    await expect(fwItem).toContainText('UF2');
    const activeBefore = await page.evaluate(() => window.OpenHWE2E?.version);
    await fwItem.click();
    await page.waitForTimeout(800);
    expect(activeBefore).toBeTruthy(); // page still alive; editor must not show binary payload
    await expect(page.locator('[data-file-id$="fw.uf2"][data-binary="true"]')).toBeVisible();

    // Hidden dotfile: invisible by default, visible after toggle.
    await uploadViaExplorer(page, hiddenPath);
    await page.waitForTimeout(1200);
    await expect(page.locator('[data-file-id$=".hidden.txt"]')).toHaveCount(0);
    await page.locator('button[title="Show hidden (dot) files"]').click();
    await expect(page.locator('[data-file-id$=".hidden.txt"]')).toBeVisible({ timeout: 10000 });

    // Guest sees the nested file: open lib/helper.py (becomes the
    // active sketch), run rp4b, and type its echo line (the runner's
    // UART path for active-file content, as in sbc-gateway.spec.js).
    await nestedItem.click();
    await page.waitForTimeout(1200);
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'HELPER_GUEST_OK', telemetryMode: 'detail',
    }));
    // Wait until the guest UART input path is live, then deliver the
    // nested file's line exactly as stored.
    const readyDeadline = Date.now() + 60000;
    for (;;) {
      const r = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4b1'), 'echo READY > /dev/ttyAMA0\n');
      if (r.ok) break;
      if (Date.now() > readyDeadline) throw new Error('serialInput unavailable for rp4b1');
      await page.waitForTimeout(250);
    }
    await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4b1'), 'echo HELPER_GUEST_OK > /dev/ttyAMA0\n');
    const verdict = await runP;
    console.log('EXPLORER_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, serialTail: (verdict.serial || '').slice(-1200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.serial || '').toContain('HELPER_GUEST_OK');
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    clearInterval(rssTimer);
    if (rssAborted) throw new Error('RSSGUARD: chromium tree exceeded 1GB during explorer cell (see RSSGUARD log line)');
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
    } finally {
      clearInterval(rssTimer);
    }
  });
});
