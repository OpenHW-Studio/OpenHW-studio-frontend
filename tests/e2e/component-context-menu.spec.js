import { test, expect } from '@playwright/test';

/**
 * Real-browser proof for the right-click component context menu.
 *
 * Covers the whole representative set: an LED and a passive (ordinary
 * components), an ESP32 MCU board, the Pi 3 / rp4a (Pi 4) / Pi 5 boards,
 * and rp4b (a DIFFERENT sbc-emu Linux identity). Every assertion is live;
 * nothing is skipped. Screenshots are written under /tmp/opencode/context-menu.
 */
const SHOTS = '/tmp/opencode/context-menu';
const VIEWPORT = { width: 1280, height: 800 };

// Non-overlapping, fully inside the canvas viewport (the right panel starts
// at ~x=704 in a 1280px window).
const COMPONENTS = [
  { id: 'led1', type: 'openhw-led', label: 'LED' },
  { id: 'res1', type: 'openhw-resistor', label: 'Passive' },
  { id: 'esp321', type: 'openhw-esp32', label: 'ESP32 board' },
  { id: 'pi31', type: 'openhw-pi3', label: 'Pi 3 board' },
  { id: 'rp4a1', type: 'openhw-rp4a', label: 'rp4a / Pi 4 board' },
  { id: 'pi51', type: 'openhw-pi5', label: 'Pi 5 board' },
  { id: 'rp4b1', type: 'openhw-rp4b', label: 'rp4b sbc-emu board' },
];

function layout(i) {
  const col = i % 3;
  const row = Math.floor(i / 3);
  const board = !['led1', 'res1'].includes(COMPONENTS[i].id);
  const w = board ? 170 : 60;
  // 3 columns max: with the default +38px canvas pan, column 3 would be
  // behind the right editor panel (x>=704 at a 1280px viewport).
  return { x: 60 + col * 190, y: 80 + row * 240, w, h: w };
}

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
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  const res = await page.evaluate(
    (components) => window.OpenHWE2E.setupCircuit({ components, wires: [], code: '' }),
    COMPONENTS.map((c, i) => ({ ...c, attrs: {}, ...layout(i) })),
  );
  expect(res.ok).toBe(true);
  await page.waitForTimeout(800);
  return errors;
}

async function rightClick(page, id) {
  await page.locator(`#comp-master-${id}`).scrollIntoViewIfNeeded();
  const b = await page.locator(`#comp-master-${id}`).boundingBox();
  expect(b, `component ${id} has a box`).not.toBeNull();
  await page.mouse.click(b.x + 12, b.y + 12, { button: 'right' });
  await expect(page.locator('.canvas-menu').first()).toBeVisible();
  return b;
}

async function items(page) {
  return (await page.locator('.canvas-menu .canvas-menu-item').allTextContents())
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

async function expectInViewport(page, box, label) {
  const vp = page.viewportSize();
  expect(box, `${label} has a box`).not.toBeNull();
  expect(box.x, `${label} left`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${label} top`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(vp.width);
  expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(vp.height);
}

test.use({ viewport: VIEWPORT });
test.setTimeout(180000);

test('ordinary components: LED + passive right-click menus', async ({ page }) => {
  const errors = await setup(page);
  await rightClick(page, 'led1');
  let box = await page.locator('.canvas-menu').first().boundingBox();
  await expectInViewport(page, box, 'LED menu');
  const led = await items(page);
  expect(led).toContain('RenameID');
  expect(led).toContain('Properties');
  expect(led).toContain('Duplicate');
  expect(led.some((s) => s.startsWith('Color'))).toBe(true);
  expect(led).toContain('Pin Map');
  expect(led).toContain('AutoCode');
  expect(led).toContain('Wire to');
  expect(led).toContain('Delete');
  await page.screenshot({ path: `${SHOTS}/e2e-led-menu.png` });

  await page.mouse.click(5, 5);
  await rightClick(page, 'res1');
  box = await page.locator('.canvas-menu').first().boundingBox();
  await expectInViewport(page, box, 'resistor menu');
  const res = await items(page);
  expect(res.some((s) => s.startsWith('Value'))).toBe(true);
  expect(res).toContain('Delete');
  await page.screenshot({ path: `${SHOTS}/e2e-resistor-menu.png` });
  expect(errors).toEqual([]);
});

test('MCU + Pi boards: board-specific items, no component-only actions', async ({ page }) => {
  const errors = await setup(page);
  await rightClick(page, 'esp321');
  await expectInViewport(page, await page.locator('.canvas-menu').first().boundingBox(), 'ESP32 menu');
  const esp = await items(page);
  expect(esp).toContain('Env');
  expect(esp).toContain('Clock');
  expect(esp).toContain('Code');
  expect(esp).not.toContain('AutoCode');
  expect(esp).not.toContain('Wire to');
  expect(esp).toContain('Delete');
  await page.screenshot({ path: `${SHOTS}/e2e-esp32-menu.png` });
  await page.mouse.click(5, 5);

  for (const id of ['pi31', 'rp4a1', 'pi51']) {
    await rightClick(page, id);
    await expectInViewport(page, await page.locator('.canvas-menu').first().boundingBox(), `${id} menu`);
    const its = await items(page);
    expect(its, `${id} Engine item`).toContain('Engine');
    expect(its, `${id} Code item`).toContain('Code');
    expect(its, `${id} no AutoCode`).not.toContain('AutoCode');
    expect(its, `${id} no Wire to`).not.toContain('Wire to');
    expect(its, `${id} Properties`).toContain('Properties');
    expect(its, `${id} Duplicate`).toContain('Duplicate');
    expect(its, `${id} Delete`).toContain('Delete');
    await page.screenshot({ path: `${SHOTS}/e2e-${id}-menu.png` });
    await page.mouse.click(5, 5);
  }

  // rp4b is a separate Linux/sbc-emu identity: it must NOT gain the
  // unkernel/Pyodide engine selector.
  await rightClick(page, 'rp4b1');
  const rp4b = await items(page);
  expect(rp4b).not.toContain('Engine');
  expect(rp4b).toContain('Code');
  const probe = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['rp4b1'] }));
  expect(probe.boards[0]).toMatchObject({ family: 'rp4b', engine: 'sbc-emu', wired: true });
  await page.screenshot({ path: `${SHOTS}/e2e-rp4b-menu.png` });
  expect(errors).toEqual([]);
});

test('menu near a viewport edge is clamped inside the viewport', async ({ page }) => {
  const errors = await setup(page);
  const vp = page.viewportSize();
  for (const point of [
    { x: vp.width - 3, y: vp.height - 3, name: 'bottom-right' },
    { x: 3, y: vp.height - 3, name: 'bottom-left' },
    { x: vp.width - 3, y: 3, name: 'top-right' },
  ]) {
    await page.evaluate(({ x, y }) => {
      const el = document.getElementById('comp-master-led1');
      el.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
      }));
    }, point);
    await expect(page.locator('.canvas-menu').first()).toBeVisible();
    await expectInViewport(page, await page.locator('.canvas-menu').first().boundingBox(), `${point.name} menu`);
    await page.screenshot({ path: `${SHOTS}/e2e-edge-${point.name}.png` });
    await page.mouse.click(5, 5);
  }
  expect(errors).toEqual([]);
});

test('Properties and Duplicate actions work from the menu', async ({ page }) => {
  const errors = await setup(page);
  const before = await page.evaluate(() => window.OpenHWE2E.snapshot().components);

  await rightClick(page, 'pi31');
  await page.locator('.canvas-menu button.canvas-menu-item', { hasText: 'Properties' }).first().click();
  await expect(page.locator('[data-export-ignore="true"]').first()).toBeVisible();
  await expect(page.locator('[data-export-ignore="true"]').first()).toContainText(/Pi 3 board/i);

  await rightClick(page, 'led1');
  await page.locator('.canvas-menu button.canvas-menu-item', { hasText: 'Duplicate' }).first().click();
  await expect(page.locator('#comp-master-led1_copy')).toHaveCount(1);
  const after = await page.evaluate(() => window.OpenHWE2E.snapshot().components);
  expect(after).toBe(before + 1);
  const clone = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['led1_copy'] }));
  expect(clone.boards[0].type).toBe('openhw-led');
  await page.screenshot({ path: `${SHOTS}/e2e-after-duplicate.png` });
  expect(errors).toEqual([]);
});
