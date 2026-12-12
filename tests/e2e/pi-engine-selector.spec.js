import { test, expect } from '@playwright/test';

/**
 * Pi 3 B+ / Pi 4 B (rp4a) / Pi 5 right-click Engine selector — current
 * contract (2026-11-29, approach A), per docs/pi-unkernel.md.
 *
 * `attrs.engine='unkernel'` is no longer a selectable-but-fallback marker:
 * resolveBoardEngineRequest() returns {requested:'unkernel', engine:
 * 'unkernel', wired:true} and createRunnerForBoard() boots a real Debian
 * aarch64 Linux guest. Pyodide is the unchanged default; rp4b keeps its fixed
 * sbc-emu identity. The menu and the canvas must describe the wired engine,
 * never "NOT WIRED" / "Pyodide still runs" (that was approach B).
 */
const SHOTS = '/tmp/opencode/context-menu';
const BOARDS = [
  { id: 'pi31', type: 'openhw-pi3', family: 'pi3', x: 60, y: 100 },
  { id: 'rp4a1', type: 'openhw-rp4a', family: 'rp4a', x: 250, y: 100 },
  { id: 'pi51', type: 'openhw-pi5', family: 'pi5', x: 440, y: 100 },
  { id: 'rp4b1', type: 'openhw-rp4b', family: 'rp4b', x: 60, y: 330 },
];

// UI-owned React dev warnings from PalettePreviewGuard/Tb6612fngUI fire on
// every page load, independent of the Pi board engine. Filter ONLY these two
// exact first lines; every other console error and every pageerror still
// fails the cell. Reported to the UI owner, never patched from this spec.
const UI_WARNING = /^(Warning: Invalid DOM property `%s`\. Did you mean `%s`\?%s font-(size fontSize|family fontFamily)|Warning: Each child in a list should have a unique "key" prop\.)/;
const RELOAD_ERROR = /Execution context was destroyed|Target page, context or browser has been closed|Cannot read properties of undefined \(reading '(boardProbe|setupCircuit|run|snapshot|stop)'\)/;

function watchErrors(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 400)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (UI_WARNING.test(text.split('\n')[0].trim())) return;
    errors.push(`console.error: ${text.slice(0, 400)}`);
  });
}

async function setup(page) {
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  // Other agents keep editing sources; drop ONLY Vite HMR update/reload frames
  // so a source edit cannot destroy the live circuit's JS context mid-cell.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 60000 });
  await page.waitForTimeout(1200); // warm page after an HMR reconnect
  const res = await page.evaluate((boards) => window.OpenHWE2E.setupCircuit({
    components: boards.map((b) => ({ ...b, attrs: {}, w: 170, h: 170 })),
    wires: [], code: '',
  }), BOARDS);
  expect(res.ok).toBe(true);
  await page.waitForTimeout(800);
}

async function rightClick(page, id) {
  const b = await page.locator(`#comp-master-${id}`).boundingBox();
  expect(b, `board ${id} has a box`).not.toBeNull();
  await page.mouse.click(b.x + 12, b.y + 12, { button: 'right' });
  await expect(page.locator('.canvas-menu').first()).toBeVisible();
}

async function openEngine(page, id) {
  await rightClick(page, id);
  await page.locator('div.canvas-menu-item', { hasText: /^Engine/ }).first().hover();
  await expect(page.locator('button.canvas-menu-item', { hasText: /^Pyodide/ })).toBeVisible();
  await expect(page.locator('button.canvas-menu-item', { hasText: /^unkernel/ })).toBeVisible();
}

async function probe(page, id) {
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 30000 });
  return page.evaluate((id) => window.OpenHWE2E.boardProbe({ ids: [id] }), id);
}

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(240000);

for (const b of BOARDS.filter((x) => x.family !== 'rp4b')) {
  test(`${b.id} (${b.family}): Engine menu selects a WIRED unkernel and boots Linux`, async ({ page }) => {
    const errors = [];
    watchErrors(page, errors);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      errors.length = 0;
      try {
        await setup(page);
        let state = await probe(page, b.id);
        expect(state.boards[0]).toMatchObject({
          family: b.family, requested: 'pyodide', engine: 'pyodide', wired: true,
        });

        await openEngine(page, b.id);
        const py = await page.locator('button.canvas-menu-item', { hasText: /^Pyodide/ }).first().innerText();
        const un = await page.locator('button.canvas-menu-item', { hasText: /^unkernel/ }).first().innerText();
        expect(py).toContain('Pyodide');
        expect(un).toContain('unkernel');
        // Approach B wording is gone: the menu must describe the wired Linux
        // engine, not a "NOT WIRED" Pyodide fallback.
        expect(un).not.toMatch(/NOT WIRED|not wired/i);
        expect(un).toMatch(/linux|debian|aarch64/i);
        const menuBox = await page.locator('.canvas-menu').first().boundingBox();
        const vp = page.viewportSize();
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.y).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(vp.width);
        expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(vp.height);
        await page.screenshot({ path: `${SHOTS}/e2e-${b.id}-engine-menu.png` });

        // Selecting unkernel persists the attr and resolves to the REAL
        // engine — no fallback, no "wired:false" compromise.
        await page.locator('button.canvas-menu-item', { hasText: /^unkernel/ }).first().click();
        state = await probe(page, b.id);
        expect(state.boards[0].attrs.engine).toBe('unkernel');
        expect(state.boards[0]).toMatchObject({
          family: b.family, requested: 'unkernel', engine: 'unkernel', wired: true,
        });
        expect(state.boards[0].reason).toContain('real Debian aarch64');
        const banner = page.locator('[data-testid="unkernel-engine-banner"]');
        if (await banner.count()) {
          const text = await banner.innerText();
          expect(text).not.toMatch(/not wired/i);
          expect(text).toContain('real Debian aarch64');
        }
        // The value is part of the saved circuit document (diagram.json in
        // Monaco: innerText hides virtualised lines, so read textContent and
        // allow its non-breaking-space indentation).
        await expect.poll(() => page.evaluate(() =>
          /["']engine["']\s*:\s*["']unkernel["']/.test(
            document.body.textContent.replace(/\u00a0/g, ' '),
          ))).toBe(true);
        await page.screenshot({ path: `${SHOTS}/e2e-${b.id}-unkernel-banner.png` });

        // Registry is not enough: the selected engine must actually boot the
        // Linux guest and run the default gpiod script verbatim.
        const verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 8000, serialNeedle: 'UNKERNEL_PY_HIGH',
        }));
        const serial = String(verdict.serial || '');
        console.log(`${b.id} unkernel boot:`, JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, serial: serial.slice(0, 320),
        }));
        expect(verdict.ok).toBe(true);
        expect(verdict.pass).toBe(true);
        expect(serial).toContain('Welcome to Debian GNU/Linux 13 (trixie) on unkernel (aarch64)');
        expect(serial).toContain('UNKERNEL_PY_START');
        expect(serial).toContain('UNKERNEL_PY_HIGH');
        expect(serial).not.toContain('BOOT FAILED');
        await page.evaluate(() => window.OpenHWE2E.stop());

        // Switching back restores the default and removes the warning.
        await openEngine(page, b.id);
        await page.locator('button.canvas-menu-item', { hasText: /^Pyodide/ }).first().click();
        state = await probe(page, b.id);
        expect(state.boards[0].attrs.engine).toBe('pyodide');
        expect(state.boards[0]).toMatchObject({
          requested: 'pyodide', engine: 'pyodide', wired: true,
        });
        await expect(banner).toHaveCount(0);
        expect(errors, `unexpected console/page errors: ${errors.join('\n')}`).toEqual([]);
        return;
      } catch (err) {
        const msg = String(err?.message || err);
        if (attempt < 3 && RELOAD_ERROR.test(msg)) {
          console.log(`${b.id} RETRY ${attempt} after dev-server reload:`, msg.slice(0, 160));
          await page.waitForTimeout(2000);
          continue;
        }
        throw err;
      }
    }
  });
}

test('legacy rp4b type resolves to sbc-emu on the merged RPi 4B board', async ({ page }) => {
  const errors = [];
  watchErrors(page, errors);
  await setup(page);
  // Merged identity: the legacy rp4b board now exposes the Engine
  // selector too, with sbc-emu (Linux) as its effective default.
  await rightClick(page, 'rp4b1');
  const items = (await page.locator('.canvas-menu .canvas-menu-item').allTextContents())
    .map((s) => s.trim().replace(/\s+/g, ' '));
  expect(items).toContain('Engine');
  await page.locator('div.canvas-menu-item', { hasText: /^Engine/ }).first().hover();
  await expect(page.locator('button.canvas-menu-item', { hasText: /^sbc-emu/ })).toBeVisible();
  await page.mouse.move(10, 10);
  const state = await probe(page, 'rp4b1');
  expect(state.boards[0]).toMatchObject({
    family: 'rp4b', requested: 'sbc-emu', engine: 'sbc-emu', wired: true,
  });
  await expect(page.locator('[data-testid="unkernel-engine-banner"]')).toHaveCount(0);
  expect(errors, `unexpected console/page errors: ${errors.join('\n')}`).toEqual([]);
});
