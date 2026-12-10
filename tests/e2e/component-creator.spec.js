import { test, expect } from '@playwright/test';

/**
 * In-Simulator Component Creator smoke:
 *  - palette "Create Component" starter places a placeholder instance and
 *    auto-creates project/components/my-component/ (then -2) with no prompt
 *  - designer panel opens for component files (Visual preview renders)
 *  - Apply/Test registers the component (palette gains it, canvas swaps)
 *  - Run Checks passes on the starter logic/validation
 *  - Bounds + Pins tabs edit the folder files; Docs tab renders the doc page
 */
test.describe.configure({ mode: 'serial' });

test.describe('Component Creator', () => {
  test.setTimeout(240000);

  test('place starter -> files -> checks -> apply -> palette + canvas swap', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));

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
    await expect(page.locator('[id^="comp-master-"]').filter({ hasText: 'Create Component' }))
      .toHaveCount(1, { timeout: 30000 });

    // Explorer shows a Components section with the folder.
    await expect(page.locator('.code-explorer-container')).toContainText('Components', { timeout: 15000 });
    await expect(page.locator('.code-explorer-container')).toContainText('my-component', { timeout: 15000 });

    // Visual preview rendered the starter SVG (img with svg data URL).
    await expect(panel.locator('img[src^="data:image/svg+xml"]')).toHaveCount(1, { timeout: 30000 });

    // ── Run Checks on starter logic/validation ──────────────────────────────
    await panel.getByRole('button', { name: 'Run Checks' }).click();
    await expect(panel).toContainText('logic.ts runtime smoke: OK', { timeout: 60000 });

    // ── Apply/Test registers + swaps the placed instance ────────────────────
    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText(/Applied:/, { timeout: 60000 });
    await expect(page.locator('[id^="comp-master-"]').filter({ hasText: 'My Component' }))
      .toHaveCount(1, { timeout: 30000 });

    // Palette gained the real component.
    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(400);
    const appliedTile = page.locator('[data-tour-type="my-component"]').first();
    await expect(appliedTile, 'applied component missing from palette').toBeAttached({ timeout: 30000 });

    // ── Second placement gets the -2 folder ─────────────────────────────────
    await starterTile.click();
    await expect(panel).toContainText('my-component-2', { timeout: 30000 });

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

    expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
  });
});
