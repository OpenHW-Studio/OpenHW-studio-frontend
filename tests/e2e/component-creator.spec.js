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
      // Enable the agent bridge so window.OpenHWAgent (agent.readFile) is
      // initialized on mount — file-content assertions below read project
      // files through it. The relay dial harmlessly fails in tests.
      try { window.localStorage.setItem('openhw.agentBridge', '1'); } catch { /* sandboxed frame */ }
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

    // Canvas instance ids (comp-master-<id> wrappers) must always be unique.
    const canvasComponentIds = () => page.evaluate(() =>
      [...document.querySelectorAll('[id^="comp-master-"]')].map((e) => e.id.replace('comp-master-', '')));
    const expectUniqueCanvasIds = async (label) => {
      const ids = await canvasComponentIds();
      expect(ids.length, `${label}: no canvas instances found`).toBeGreaterThan(0);
      expect(new Set(ids).size, `${label}: duplicate canvas ids in [${ids.join(', ')}]`).toBe(ids.length);
      return ids;
    };
    const readProjectFile = (path) => page.evaluate(async (p) => {
      const r = await window.OpenHWAgent?.call('agent.readFile', { path: p });
      return r?.ok ? r.content : null;
    }, path);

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

    // ── Templates gallery section is GONE from the Visual tab ──────────────
    await expect(panel, '"Start from template" section still present').not.toContainText('Start from template');
    await expect(panel.locator('[data-testid^="creator-template-"]'), 'template buttons still present').toHaveCount(0);
    await expectUniqueCanvasIds('after starter placement');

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
    await expectUniqueCanvasIds('after pre-Apply Custom placement');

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


    // ── Palette Edit → Duplicate (Custom): copy folder, original untouched ──
    const origManifestBefore = await readProjectFile('project/components/my-component/manifest.json');
    const origLogicBefore = await readProjectFile('project/components/my-component/logic.ts');
    expect(origManifestBefore, 'could not read original manifest via agent').toBeTruthy();
    await hoverPalette();
    await customTile.click({ button: 'right' });
    const dupMenu = page.locator('.canvas-menu').filter({ hasText: 'My Component' }).last();
    await expect(dupMenu).toBeVisible({ timeout: 15000 });
    await dupMenu.getByRole('button', { name: 'Edit', exact: true }).click();
    // Designer opens on the duplicate; label contains "Duplicate".
    await expect(panel, 'designer did not open on duplicate').toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('my-component-duplicate', { timeout: 30000 });
    await expect(panel).toContainText('My Component Duplicate', { timeout: 30000 });
    await expect(explorerFolder('my-component-duplicate')).toHaveCount(1, { timeout: 15000 });
    await expect(explorerFolder('my-component'), 'original folder vanished').toHaveCount(1, { timeout: 15000 });
    const dupManifestStr = await readProjectFile('project/components/my-component-duplicate/manifest.json');
    const dupManifest = JSON.parse(dupManifestStr);
    expect(dupManifest.type).toBe('my-component-duplicate');
    expect(dupManifest.label).toContain('Duplicate');
    // Copied files verbatim (logic identical), original contents unchanged.
    expect(await readProjectFile('project/components/my-component-duplicate/logic.ts')).toBe(origLogicBefore);
    expect(await readProjectFile('project/components/my-component/manifest.json')).toBe(origManifestBefore);
    expect(await readProjectFile('project/components/my-component/logic.ts')).toBe(origLogicBefore);
    // Custom palette entry for the duplicate appears immediately.
    await hoverPalette();
    const dupTile = page.locator('[data-tour-type="my-component-duplicate"]').first();
    await expect(dupTile, 'duplicate Custom tile missing').toBeVisible({ timeout: 30000 });
    await expect(dupTile).toContainText('Duplicate');
    // Placing the duplicate works (bound placeholder pre-Apply) with a unique id.
    await dupTile.click();
    await expect(canvasWith('My Component Duplicate'), 'duplicate placement missing').toHaveCount(1, { timeout: 30000 });
    await expectUniqueCanvasIds('after duplicate placement');
    // The duplicate can be Apply/Test-ed like any creator component.
    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText(/Applied:/, { timeout: 60000 });
    await expect(canvasWith('My Component Duplicate')).toHaveCount(1, { timeout: 30000 });
    await expectUniqueCanvasIds('after duplicate Apply');
    // Cleanup: delete the duplicate everywhere; the original must remain.
    await hoverPalette();
    await dupTile.click({ button: 'right' });
    const dupDeleteMenu = page.locator('.canvas-menu').filter({ hasText: 'Duplicate' }).last();
    await expect(dupDeleteMenu).toBeVisible({ timeout: 15000 });
    await dupDeleteMenu.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => dialogs.some((m) => /everywhere/.test(m)), { timeout: 15000 }).toBe(true);
    await expect(dupTile, 'duplicate tile still present after Delete').toHaveCount(0, { timeout: 30000 });
    await expect(canvasWith('My Component Duplicate'), 'duplicate instances still present').toHaveCount(0, { timeout: 30000 });
    await expect(explorerFolder('my-component-duplicate')).toHaveCount(0, { timeout: 15000 });
    await expect(customTile, 'original Custom entry damaged by duplicate delete').toBeAttached({ timeout: 30000 });
    await expect(explorerFolder('my-component'), 'original folder damaged by duplicate delete').toHaveCount(1, { timeout: 15000 });

    // ── Palette Edit → Duplicate (built-in): generated Custom duplicate ──────
    await hoverPalette();
    const ledTile = page.locator('[data-tour-type="openhw-led"]').first();
    await expect(ledTile, 'builtin LED tile missing').toBeAttached({ timeout: 30000 });
    await ledTile.scrollIntoViewIfNeeded();
    await ledTile.click({ button: 'right' });
    const ledMenu = page.locator('.canvas-menu').filter({ hasText: 'LED' }).last();
    await expect(ledMenu).toBeVisible({ timeout: 15000 });
    // Builtins have no Delete, but DO get Edit.
    await expect(ledMenu.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
    await ledMenu.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(panel, 'designer did not open on builtin duplicate').toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('openhw-led-duplicate', { timeout: 30000 });
    await expect(panel).toContainText('LED Duplicate', { timeout: 30000 });
    await expect(explorerFolder('openhw-led-duplicate')).toHaveCount(1, { timeout: 15000 });
    const ledDupManifest = JSON.parse(await readProjectFile('project/components/openhw-led-duplicate/manifest.json'));
    expect(ledDupManifest.type).toBe('openhw-led-duplicate');
    expect(ledDupManifest.label).toContain('Duplicate');
    expect((ledDupManifest.pins || []).map((pin) => pin.id)).toEqual(['A', 'K']);
    await hoverPalette();
    const ledDupTile = page.locator('[data-tour-type="openhw-led-duplicate"]').first();
    await expect(ledDupTile, 'builtin duplicate Custom tile missing').toBeVisible({ timeout: 30000 });
    await expect(ledDupTile).toContainText('Duplicate');
    // Apply/Test the builtin duplicate, place it, then delete it everywhere.
    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText(/Applied:/, { timeout: 60000 });
    await hoverPalette();
    await ledDupTile.click();
    await expect(canvasWith('LED Duplicate'), 'builtin duplicate placement missing').toHaveCount(1, { timeout: 30000 });
    await expectUniqueCanvasIds('after builtin duplicate placement');
    await hoverPalette();
    await ledDupTile.click({ button: 'right' });
    const ledDupDeleteMenu = page.locator('.canvas-menu').filter({ hasText: 'LED Duplicate' }).last();
    await expect(ledDupDeleteMenu).toBeVisible({ timeout: 15000 });
    await ledDupDeleteMenu.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(ledDupTile, 'builtin duplicate tile still present after Delete').toHaveCount(0, { timeout: 30000 });
    await expect(explorerFolder('openhw-led-duplicate')).toHaveCount(0, { timeout: 15000 });
    await expect(ledTile, 'original LED tile damaged').toBeAttached({ timeout: 30000 });

    // ── Palette context menu: starter tile NEVER gets Delete ────────────────
    await hoverPalette();
    await starterTile.click({ button: 'right' });
    const starterMenu = page.locator('.canvas-menu').filter({ hasText: 'Create Component' }).last();
    await expect(starterMenu).toBeVisible({ timeout: 15000 });
    await expect(starterMenu.getByRole('button', { name: 'Delete', exact: true }))
      .toHaveCount(0, { timeout: 15000 });
    await expect(starterMenu.getByRole('button', { name: 'Edit', exact: true }),
      'starter tile must not offer Edit-duplicate')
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


    // ── Create WASM Component tile: logicKind wasm folder + badge ───────────
    await hoverPalette();
    const wasmStarterTile = page.locator('[data-tour-type="openhw-create-wasm-component"]').first();
    await expect(wasmStarterTile, 'missing "Create WASM Component" palette tile').toBeVisible({ timeout: 30000 });
    await expect(wasmStarterTile).toContainText('Create WASM Component');
    // Action tile: no Edit-duplicate and no Delete in its context menu.
    await wasmStarterTile.click({ button: 'right' });
    const wasmMenu = page.locator('.canvas-menu').filter({ hasText: 'Create WASM Component' }).last();
    await expect(wasmMenu).toBeVisible({ timeout: 15000 });
    await expect(wasmMenu.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0, { timeout: 15000 });
    await expect(wasmMenu.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0, { timeout: 15000 });
    await page.mouse.click(900, 200);
    await page.waitForTimeout(300);
    await expect(page.locator('.canvas-menu').filter({ hasText: 'Create WASM Component' }))
      .toHaveCount(0, { timeout: 15000 });

    await hoverPalette();
    await wasmStarterTile.click();
    await expect(panel, 'designer did not open for WASM starter').toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('wasm-component', { timeout: 30000 });
    await expect(panel).toContainText('WASM', { timeout: 30000 });
    await expect(explorerFolder('wasm-component')).toHaveCount(1, { timeout: 15000 });
    const wasmManifest = JSON.parse(await readProjectFile('project/components/wasm-component/manifest.json'));
    expect(wasmManifest.type).toBe('wasm-component');
    expect(wasmManifest.logicKind).toBe('wasm');
    const wasmLogic = await readProjectFile('project/components/wasm-component/logic.ts');
    expect(wasmLogic).toContain('WebAssembly.instantiate');
    expect(wasmLogic).toContain('and2');
    // Custom palette entry appears immediately; placing it works pre-Apply.
    await hoverPalette();
    const wasmCustomTile = page.locator('[data-tour-type="wasm-component"]').first();
    await expect(wasmCustomTile, 'WASM Custom entry missing').toBeVisible({ timeout: 30000 });
    await wasmCustomTile.click();
    await expect(canvasWith('Create Component')).toHaveCount(2, { timeout: 30000 });
    await expectUniqueCanvasIds('after WASM Custom placement');
    // Second WASM starter placement gets wasm-component-2 with unique ids.
    await wasmStarterTile.click();
    await expect(panel).toContainText('wasm-component-2', { timeout: 30000 });
    // WASM starter instances render "Create WASM Component" (not a substring
    // match for 'Create Component'); the pre-Apply Custom placeholder and
    // the leftover my-component-2 placeholder render "Create Component".
    await expect(canvasWith('Create WASM Component'), 'WASM starter instances missing').toHaveCount(2, { timeout: 30000 });
    await expect(canvasWith('Create Component')).toHaveCount(2, { timeout: 30000 });
    await expectUniqueCanvasIds('after second WASM starter placement');
    // The WASM starter passes designer checks + Apply (JS fallback path).
    await panel.getByRole('button', { name: 'Run Checks' }).click();
    await expect(panel).toContainText('logic.ts runtime smoke: OK', { timeout: 60000 });
    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText(/Applied:/, { timeout: 60000 });
    await expectUniqueCanvasIds('after WASM Apply');

    expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
  });

  test('canvas-direct editing: bounds resize + pin move/add on canvas, exit cleanly', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('dialog', async (dialog) => { await dialog.accept(); });

    await page.addInitScript(() => {
      try { window.localStorage.setItem('openhw-tour-completed', 'true'); } catch { /* sandboxed frame */ }
      try { window.localStorage.setItem('openhw.agentBridge', '1'); } catch { /* sandboxed frame */ }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    const readProjectFile = (path) => page.evaluate(async (p) => {
      const r = await window.OpenHWAgent?.call('agent.readFile', { path: p });
      return r?.ok ? r.content : null;
    }, path);
    const masterPos = () => page.evaluate(() => {
      const el = document.querySelector('[id^="comp-master-"]');
      return el ? { left: el.style.left, top: el.style.top } : null;
    });
    const zoomLabel = () => page.locator('button').filter({ hasText: /^\d+%$/ }).first().innerText();

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-tour-id="palette-panel"]', { timeout: 60000 });
    await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(400);
    await page.locator('[data-tour-type="openhw-create-component"]').first().click();
    const panel = page.locator('[data-testid="component-creator-panel"]');
    await expect(panel).toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('my-component', { timeout: 30000 });

    const posBefore = await masterPos();
    const zoomBefore = await zoomLabel();
    const uiBefore = await readProjectFile('project/components/my-component/ui.tsx');
    expect(uiBefore).toContain('BOUNDS = { x: 6, y: 6, w: 128, h: 84 }');

    // ── Enter canvas edit mode ──────────────────────────────────────────────
    await panel.locator('[data-testid="creator-edit-on-canvas"]').click();
    const overlay = page.locator('[data-testid="creator-canvas-edit-overlay"]');
    await expect(overlay, 'canvas edit overlay missing').toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="creator-canvas-bounds-box"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="creator-canvas-pin-dot"]')).toHaveCount(2, { timeout: 15000 });
    await expect(page.locator('[data-testid="creator-canvas-edit-toolbar"]')).toBeVisible({ timeout: 15000 });

    // ── Drag the bounds SE handle (-24,-24 at 100% zoom) ────────────────────
    // Panel-consistent GRID snap: {6,6,128,84} -24/-24 → snap {0,0,104,60} →
    // snapped {0,0,96,72}. Settle first (canvas slide transition after the
    // palette hover can stale the measured handle box), poll via the file.
    await page.waitForTimeout(700);
    const readBoundsLine = async () => {
      const ui = await readProjectFile('project/components/my-component/ui.tsx');
      return ui?.match(/BOUNDS = \{[^}]+\}/)?.[0] || '';
    };
    let boundsLine = await readBoundsLine();
    for (let attempt = 0; attempt < 3 && boundsLine === 'BOUNDS = { x: 6, y: 6, w: 128, h: 84 }'; attempt += 1) {
      const se = page.locator('[data-testid="creator-canvas-bounds-handle-se"]').first();
      const seBox = await se.boundingBox();
      await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(seBox.x + seBox.width / 2 - 24, seBox.y + seBox.height / 2 - 24, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      boundsLine = await readBoundsLine();
    }
    expect(boundsLine, 'bounds resize did not write ui.tsx BOUNDS').toBe('BOUNDS = { x: 0, y: 0, w: 96, h: 72 }');
    // Panel preview reflects the same source live.
    await expect(panel).toContainText('BOUNDS 0,0 96×72', { timeout: 15000 });

    // ── Drag the IN pin dot (+24,+24) ───────────────────────────────────────
    let inPos = null;
    for (let attempt = 0; attempt < 3 && !inPos; attempt += 1) {
      const dot = page.locator('[data-testid="creator-canvas-pin-dot"][data-pin-id="IN"]').first();
      const dotBox = await dot.boundingBox();
      await page.mouse.move(dotBox.x + dotBox.width / 2, dotBox.y + dotBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(dotBox.x + dotBox.width / 2 + 24, dotBox.y + dotBox.height / 2 + 24, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      const man = JSON.parse(await readProjectFile('project/components/my-component/manifest.json'));
      const pin = man.pins.find((p) => p.id === 'IN');
      if (pin && !(pin.x === 0 && pin.y === 48)) inPos = [pin.x, pin.y];
    }
    expect(inPos, 'IN pin did not move on canvas drag').toEqual([24, 72]);

    // ── Add Pin on canvas: toolbar Add Pin, click component centre ──────────
    await page.locator('[data-testid="creator-canvas-tool-addpin"]').click();
    const ovBox = await overlay.boundingBox();
    await page.mouse.click(ovBox.x + ovBox.width / 2, ovBox.y + ovBox.height / 2);
    await page.waitForTimeout(500);
    const manAfterAdd = JSON.parse(await readProjectFile('project/components/my-component/manifest.json'));
    expect(manAfterAdd.pins.map((pin) => pin.id)).toContain('P3');
    await expect(page.locator('[data-testid="creator-canvas-pin-dot"]')).toHaveCount(3, { timeout: 15000 });

    // ── Overlay drags must not pan the canvas or zoom it ────────────────────
    expect(await masterPos(), 'canvas instance moved during overlay drags').toEqual(posBefore);
    await page.mouse.move(ovBox.x + ovBox.width / 2, ovBox.y + ovBox.height / 2);
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(400);
    expect(await zoomLabel(), 'wheel over overlay zoomed the canvas').toBe(zoomBefore);
    expect(await masterPos()).toEqual(posBefore);

    // ── Exit via Done, re-enter, exit via ESC ───────────────────────────────
    await page.locator('[data-testid="creator-canvas-tool-done"]').click();
    await page.waitForTimeout(400);
    await expect(overlay, 'overlay still present after Done').toHaveCount(0, { timeout: 15000 });
    await panel.locator('[data-testid="creator-edit-on-canvas"]').click();
    await expect(overlay).toBeVisible({ timeout: 15000 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await expect(overlay, 'overlay still present after ESC').toHaveCount(0, { timeout: 15000 });

    expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
  });

});
