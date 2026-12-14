import { test, expect } from '@playwright/test';

/**
 * In-Simulator Component Creator smoke + Option A lifecycle:
 *  - palette "Create Component" starter places a placeholder instance and
 *    auto-creates project/components/my-component/ (then -2) with no prompt
 *  - the Custom palette entry appears IMMEDIATELY (before Apply); placing it
 *    pre-Apply resurrects the bound placeholder, post-Apply the real type
 *  - designer panel opens for component files (Visual preview renders)
 *  - Apply/Test registers the component (palette gains it, canvas swaps)
 *  - deleting a canvas instance leaves the Custom entry intact; deleting
 *    the LAST instance soft-hides (not deletes) the Explorer folder, and
 *    clicking the Custom entry brings the instance + folder back
 *  - right-click Custom -> Delete (confirm) removes entry + folder + all
 *    instances, leaving other creator folders untouched; builtins/starter
 *    tiles never get a Delete item
 *  - Run Checks passes on the starter logic/validation; Bounds + Pins tabs
 *    edit the folder files; Docs tab renders the doc page
 */
test.describe.configure({ mode: 'serial' });

test.describe('Component Creator', () => {
  test.setTimeout(300000);

  test('place starter -> immediate Custom entry -> checks -> apply -> canvas-delete/resurrect -> right-click delete everywhere', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    const dialogs = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });

    await page.addInitScript(() => {
      // Guarded: addInitScript also runs inside the sandboxed Docs srcDoc
      // frame, where localStorage access throws a SecurityError.
      try { window.localStorage.setItem('openhw-tour-completed', 'true'); } catch { /* sandboxed frame */ }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    const canvasWith = (text) =>
      page.locator('[id^="comp-master-"]').filter({ hasText: text });
    const explorerFolder = (name) =>
      page.locator('.code-explorer-container').getByText(name, { exact: true });
    const customTile = page.locator('[data-tour-type="my-component"]').first();
    const hoverPalette = async () => {
      await page.locator('[data-tour-id="palette-panel"]').hover();
      await page.waitForTimeout(400);
    };

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-tour-id="palette-panel"]', { timeout: 60000 });
    await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });

    // ── Place the starter ───────────────────────────────────────────────────
    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(400);
    const starterTile = page.locator('[data-tour-type="openhw-create-component"]').first();
    await expect(starterTile, 'missing "Create Component" palette tile').toBeVisible({ timeout: 30000 });
    await expect(starterTile).toContainText('Create Component');
    await starterTile.click();

    // Placeholder on canvas + designer panel for the new folder.
    const panel = page.locator('[data-testid="component-creator-panel"]');
    await expect(panel, 'designer panel did not open').toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('my-component');
    await expect(canvasWith('Create Component'))
      .toHaveCount(1, { timeout: 30000 });

    // Explorer shows a Components section with the folder.
    await expect(page.locator('.code-explorer-container')).toContainText('Components', { timeout: 15000 });
    await expect(explorerFolder('my-component')).toHaveCount(1, { timeout: 15000 });

    // Visual preview rendered the starter SVG (img with svg data URL).
    await expect(panel.locator('img[src^="data:image/svg+xml"]')).toHaveCount(1, { timeout: 30000 });

    // ── IMMEDIATELY (pre-Apply) the Custom palette entry exists ─────────────
    await hoverPalette();
    await expect(customTile, 'Custom entry missing before Apply').toBeVisible({ timeout: 30000 });
    await expect(customTile).toContainText('My Component');

    // Placing the pre-Apply Custom entry places the bound placeholder
    // (labelled from the manifest), without duplicating the folder.
    await customTile.click();
    await expect(canvasWith('My Component'), 'pre-Apply Custom placement missing').toHaveCount(1, { timeout: 30000 });
    // Both bound placeholders render the starter UI ("Create Component" text
    // inside the box), so the substring filter matches both pre-Apply.
    await expect(canvasWith('Create Component')).toHaveCount(2, { timeout: 30000 });
    await expect(explorerFolder('my-component')).toHaveCount(1, { timeout: 15000 });

    // ── Run Checks on starter logic/validation ──────────────────────────────
    await panel.getByRole('button', { name: 'Run Checks' }).click();
    await expect(panel).toContainText('logic.ts runtime smoke: OK', { timeout: 60000 });

    // ── Apply/Test registers + swaps BOTH bound placeholder instances ───────
    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText(/Applied:/, { timeout: 60000 });
    await expect(canvasWith('My Component')).toHaveCount(2, { timeout: 30000 });
    await expect(canvasWith('Create Component')).toHaveCount(0, { timeout: 30000 });

    // Palette gained (retained) the real component; placing it now places
    // a REAL instance.
    await hoverPalette();
    await expect(customTile, 'applied component missing from palette').toBeAttached({ timeout: 30000 });
    await customTile.click();
    await expect(canvasWith('My Component')).toHaveCount(3, { timeout: 30000 });

    // ── Second placement gets the -2 folder ─────────────────────────────────
    await starterTile.click();
    await expect(panel).toContainText('my-component-2', { timeout: 30000 });
    await expect(canvasWith('Create Component')).toHaveCount(1, { timeout: 30000 });

    // ── Bounds tab: canvas w/h numeric edit writes manifest ─────────────────
    await panel.getByRole('tab', { name: 'Bounds' }).click();
    const canvasW = panel.locator('input[type="number"]').first();
    await canvasW.fill('168');
    await expect(panel).toContainText('168 ×', { timeout: 15000 });

    // ── Pins tab: click-to-place adds a pin ─────────────────────────────────
    await panel.getByRole('tab', { name: 'Pins' }).click();
    await expect(panel).toContainText('Pins (2)', { timeout: 15000 });
    await panel.getByRole('button', { name: 'Add Pin' }).click();
    // Click the centre of the preview stage (the scaled component box).
    const stage = panel.locator('[data-testid="component-creator-preview-stage"]');
    await stage.click({ position: { x: 80, y: 48 } });
    await expect(panel).toContainText('Pins (3)', { timeout: 15000 });

    // ── Docs tab renders doc/index.html in a sandboxed iframe ───────────────
    await panel.getByRole('tab', { name: 'Docs' }).click();
    const docFrame = panel.locator('iframe');
    await expect(docFrame).toHaveCount(1, { timeout: 15000 });
    await expect(docFrame).toHaveAttribute('sandbox', '', { timeout: 15000 });

    // ── Delete ONE canvas instance: entry + folder must REMAIN ──────────────
    // comp-master wrappers are unsized (absolutely-positioned children), so
    // Playwright reports them "not visible" with a 0x0 rect; click the centre
    // of the largest real descendant rect (the sized component body) instead.
    const deleteFirstCanvasInstance = async (text) => {
      const compRect = await page.evaluate((t) => {
        const el = [...document.querySelectorAll('[id^="comp-master-"]')]
          .find((e) => e.textContent.includes(t));
        if (!el) return null;
        let best = null;
        for (const d of el.querySelectorAll('*')) {
          const r = d.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && (!best || r.width * r.height > best.width * best.height)) {
            best = { x: r.x, y: r.y, width: r.width, height: r.height };
          }
        }
        return best;
      }, text);
      expect(compRect, 'no on-screen rect for canvas instance').toBeTruthy();
      expect(compRect.width, 'canvas instance has zero width').toBeGreaterThan(0);
      await page.mouse.click(compRect.x + compRect.width / 2, compRect.y + compRect.height / 2);
      await expect(page.getByRole('button', { name: /Delete selected/i }),
        'canvas click did not select the instance').toBeEnabled({ timeout: 15000 });
      await page.getByRole('button', { name: /Delete selected/i }).click();
    };
    await deleteFirstCanvasInstance('My Component');
    await expect(canvasWith('My Component')).toHaveCount(2, { timeout: 30000 });
    await hoverPalette();
    await expect(customTile, 'Custom entry vanished after canvas delete').toBeAttached({ timeout: 30000 });
    await expect(explorerFolder('my-component'), 'folder vanished while instances remain').toHaveCount(1, { timeout: 15000 });

    // ── Resurrect: click the Custom entry -> instance back ──────────────────
    await customTile.click();
    await expect(canvasWith('My Component')).toHaveCount(3, { timeout: 30000 });
    await expect(canvasWith('Create Component')).toHaveCount(1, { timeout: 30000 });
    await expect(explorerFolder('my-component')).toHaveCount(1, { timeout: 15000 });

    // ── Soft-hide: remove EVERY canvas instance -> folder hides (files stay),
    // Custom entry remains, and re-placing restores the same folder ─────────
    for (let remaining = 2; remaining >= 0; remaining -= 1) {
      await deleteFirstCanvasInstance('My Component');
      await expect(canvasWith('My Component')).toHaveCount(remaining, { timeout: 30000 });
    }
    await hoverPalette();
    await expect(customTile, 'Custom entry vanished after last canvas delete').toBeAttached({ timeout: 30000 });
    await expect(explorerFolder('my-component'), 'folder should soft-hide after last canvas delete').toHaveCount(0, { timeout: 15000 });
    await customTile.click();
    await expect(canvasWith('My Component')).toHaveCount(1, { timeout: 30000 });
    await expect(explorerFolder('my-component'), 'folder did not return exactly on resurrect').toHaveCount(1, { timeout: 15000 });

    // ── Palette context menu: starter tile NEVER gets Delete ────────────────
    await hoverPalette();
    await starterTile.click({ button: 'right' });
    const starterMenu = page.locator('.canvas-menu').filter({ hasText: 'Create Component' }).last();
    await expect(starterMenu).toBeVisible({ timeout: 15000 });
    await expect(starterMenu.getByRole('button', { name: 'Delete', exact: true }))
      .toHaveCount(0, { timeout: 15000 });
    // Dismiss the menu with a real mousedown elsewhere: the palette menu
    // closes on document mousedown, and merely teleporting the pointer away
    // does not fire its mouseleave when the pointer sat at the menu corner.
    await page.mouse.click(900, 200);
    await page.waitForTimeout(300);
    await expect(page.locator('.canvas-menu').filter({ hasText: 'Create Component' }))
      .toHaveCount(0, { timeout: 15000 });

    // ── Right-click Custom -> Delete (confirm): EVERYTHING goes ─────────────
    await hoverPalette();
    await customTile.click({ button: 'right' });
    const customMenu = page.locator('.canvas-menu').filter({ hasText: 'My Component' }).last();
    await expect(customMenu).toBeVisible({ timeout: 15000 });
    const deleteBtn = customMenu.getByRole('button', { name: 'Delete', exact: true });
    await expect(deleteBtn, 'Delete missing on Custom entry').toBeVisible({ timeout: 15000 });
    await deleteBtn.click();
    await expect.poll(
      () => dialogs.some((m) => /everywhere/.test(m)),
      { timeout: 15000 },
    ).toBe(true);

    await expect(customTile, 'Custom entry still present after Delete').toHaveCount(0, { timeout: 30000 });
    await expect(canvasWith('My Component'), 'instances still present after Delete').toHaveCount(0, { timeout: 30000 });
    await expect(explorerFolder('my-component'), 'folder still present after Delete').toHaveCount(0, { timeout: 15000 });

    // Isolation: the -2 folder, its placeholder instance and the starter
    // tile are untouched.
    await expect(explorerFolder('my-component-2')).toHaveCount(1, { timeout: 15000 });
    await expect(canvasWith('Create Component')).toHaveCount(1, { timeout: 30000 });
    await expect(starterTile).toBeAttached({ timeout: 15000 });

    expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
  });
});
