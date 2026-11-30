import { test, expect } from '@playwright/test';

/**
 * Pi 3 B+ / Pi 4 B (rp4a) / Pi 5 right-click Engine selector.
 *
 * Approach B, deliberately: unkernel is shown and selectable so the attr is
 * persisted, but it is NOT wired into this frontend. The registry resolves
 * the request to the Pyodide runner, the reason is shown in the menu and on
 * a canvas banner, and no Linux/ARM boot is claimed. rp4b's sbc-emu Linux
 * identity is untouched.
 */
const SHOTS = '/tmp/opencode/context-menu';
const BOARDS = [
  { id: 'pi31', type: 'openhw-pi3', family: 'pi3', x: 60, y: 100 },
  { id: 'rp4a1', type: 'openhw-rp4a', family: 'rp4a', x: 250, y: 100 },
  { id: 'pi51', type: 'openhw-pi5', family: 'pi5', x: 440, y: 100 },
  { id: 'rp4b1', type: 'openhw-rp4b', family: 'rp4b', x: 60, y: 330 },
];

async function setup(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 400)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 400)}`);
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 60000 });
  const res = await page.evaluate((boards) => window.OpenHWE2E.setupCircuit({
    components: boards.map((b) => ({ ...b, attrs: {}, w: 170, h: 170 })),
    wires: [], code: '',
  }), BOARDS);
  expect(res.ok).toBe(true);
  await page.waitForTimeout(800);
  return errors;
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
test.setTimeout(180000);

for (const b of BOARDS.filter((x) => x.family !== 'rp4b')) {
  test(`${b.id} (${b.family}): Engine menu persists pyodide/unkernel with honest fallback`, async ({ page }) => {
    const errors = await setup(page);
    let state = await probe(page, b.id);
    expect(state.boards[0]).toMatchObject({
      family: b.family, requested: 'pyodide', engine: 'pyodide', wired: true,
    });

    await openEngine(page, b.id);
    const py = await page.locator('button.canvas-menu-item', { hasText: /^Pyodide/ }).first().innerText();
    const un = await page.locator('button.canvas-menu-item', { hasText: /^unkernel/ }).first().innerText();
    expect(py).toContain('Pyodide');
    expect(un).toContain('unkernel');
    expect(un).toContain('NOT WIRED');
    expect(un).toContain('no browser SDK bundle');
    const menuBox = await page.locator('.canvas-menu').first().boundingBox();
    const vp = page.viewportSize();
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.y).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(vp.width);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(vp.height);
    await page.screenshot({ path: `${SHOTS}/e2e-${b.id}-engine-menu.png` });

    // Select the experimental engine: the attr is persisted in the circuit
    // JSON, but resolution must stay on the wired Pyodide runner.
    await page.locator('button.canvas-menu-item', { hasText: /^unkernel/ }).first().click();
    state = await probe(page, b.id);
    expect(state.boards[0].attrs.engine).toBe('unkernel');
    expect(state.boards[0]).toMatchObject({
      family: b.family, requested: 'unkernel', engine: 'pyodide', wired: false,
    });
    expect(state.boards[0].reason).toContain('not wired');
    const banner = page.locator('[data-testid="unkernel-engine-banner"]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('experimental / not wired');
    // Visible in the saved circuit document (diagram.json in Monaco:
    // innerText hides virtualised lines, so read textContent and allow its
    // non-breaking-space indentation).
    await expect.poll(() => page.evaluate(() =>
      /["']engine["']\s*:\s*["']unkernel["']/.test(
        document.body.textContent.replace(/\u00a0/g, ' '),
      ))).toBe(true);
    await page.screenshot({ path: `${SHOTS}/e2e-${b.id}-unkernel-banner.png` });

    // Switching back restores the default and removes the warning.
    await openEngine(page, b.id);
    await page.locator('button.canvas-menu-item', { hasText: /^Pyodide/ }).first().click();
    state = await probe(page, b.id);
    expect(state.boards[0].attrs.engine).toBe('pyodide');
    expect(state.boards[0]).toMatchObject({
      requested: 'pyodide', engine: 'pyodide', wired: true,
    });
    await expect(banner).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('rp4b keeps its sbc-emu identity (no Engine selector)', async ({ page }) => {
  const errors = await setup(page);
  await rightClick(page, 'rp4b1');
  const items = (await page.locator('.canvas-menu .canvas-menu-item').allTextContents())
    .map((s) => s.trim().replace(/\s+/g, ' '));
  expect(items).not.toContain('Engine');
  const state = await probe(page, 'rp4b1');
  expect(state.boards[0]).toMatchObject({
    family: 'rp4b', requested: 'sbc-emu', engine: 'sbc-emu', wired: true,
  });
  await expect(page.locator('[data-testid="unkernel-engine-banner"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
