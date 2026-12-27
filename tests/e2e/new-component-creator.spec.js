import { test, expect } from '@playwright/test';

/**
 * Newer SimulatorPage Component Creator E2E:
 *  (a) Open the in-simulator Component Designer via the "Create Component" starter tile.
 *  (b) Click the `?` API Help button and verify the Unified Component API v1 reference modal.
 *  (c) Run Checks + Apply/Test end-to-end and verify v1 manifest + canvas registration.
 */
test.describe.configure({ mode: 'serial' });

test.describe('SimulatorPage Component Creator (v1 API + Help)', () => {
  test.setTimeout(180000);

  test('opens creator UI, shows v1 API Help reference, and creates + applies a v1 component', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.addInitScript(() => {
      try { window.localStorage.setItem('openhw-tour-completed', 'true'); } catch { /* sandboxed */ }
      try { window.localStorage.setItem('openhw.agentBridge', '1'); } catch { /* sandboxed */ }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile') || url.includes('/health')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-tour-id="palette-panel"]', { timeout: 60000 });
    await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });

    // (a) Open the newer Component Creator panel via "Create Component"
    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(300);
    const starterTile = page.locator('[data-tour-type="openhw-create-component"]').first();
    await expect(starterTile).toBeVisible({ timeout: 30000 });
    await starterTile.click();

    const panel = page.locator('[data-testid="component-creator-panel"]');
    await expect(panel).toBeVisible({ timeout: 30000 });
    await expect(panel).toContainText('my-component');

    // (b) Click Help (?) button and verify v1 API docs
    const helpBtn = panel.locator('[data-testid="creator-api-help-btn"]');
    await expect(helpBtn).toBeVisible();
    await helpBtn.click();

    const helpModal = panel.locator('[data-testid="creator-api-help-modal"]');
    await expect(helpModal).toBeVisible();
    for (const token of [
      'IComponent',
      'init(ctx)',
      'update(ctx: StepContext | number)',
      'ProtocolHandler',
      "'can'",
      'StimulusTarget',
      'onEnvironmentChanged',
      'stimuli[]',
      'AnalogDevice',
      'PhysicsDevice',
      'HostProvider',
      'AudioSink',
      'FaultModel',
      'ManifestV1',
    ]) {
      await expect(helpModal).toContainText(token);
    }
    await panel.locator('[data-testid="creator-api-help-close"]').click();
    await expect(helpModal).toBeHidden();

    // (c) Verify generated v1 manifest + Run Checks + Apply/Test end-to-end
    const manifestStr = await page.evaluate(async () => {
      const r = await window.OpenHWAgent?.call('agent.readFile', { path: 'project/components/my-component/manifest.json' });
      return r?.ok ? r.content : null;
    });
    expect(manifestStr).toBeTruthy();
    const manifest = JSON.parse(manifestStr);
    expect(manifest.apiVersion).toBe(1);
    expect(manifest.capabilities).toEqual(['gpio']);

    await panel.getByRole('button', { name: 'Run Checks' }).click();
    await expect(panel).toContainText('Logic checks passed', { timeout: 30000 });

    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText('Applied:', { timeout: 30000 });
    await expect(page.locator('[id^="comp-master-"]').filter({ hasText: 'My Component' })).toHaveCount(1, { timeout: 30000 });

    expect(pageErrors).toEqual([]);
  });

  test('creates and applies a v1 CAN component (apiVersion: 1, capabilities: ["can"])', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.addInitScript(() => {
      try { window.localStorage.setItem('openhw-tour-completed', 'true'); } catch { /* sandboxed */ }
      try { window.localStorage.setItem('openhw.agentBridge', '1'); } catch { /* sandboxed */ }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile') || url.includes('/health')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-tour-id="palette-panel"]', { timeout: 60000 });
    await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });

    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(300);
    await page.locator('[data-tour-type="openhw-create-component"]').first().click();

    const panel = page.locator('[data-testid="component-creator-panel"]');
    await expect(panel).toBeVisible({ timeout: 30000 });

    // Upgrade the generated starter to a v1 CAN transceiver component.
    const wrote = await page.evaluate(async () => {
      const manifestRes = await window.OpenHWAgent?.call('agent.readFile', { path: 'project/components/my-component/manifest.json' });
      const manifest = JSON.parse(manifestRes.content);
      manifest.apiVersion = 1;
      manifest.capabilities = ['can'];
      manifest.label = 'My CAN Transceiver';
      manifest.pins = [
        { id: 'CANH', x: 0, y: 32, type: 'digital', direction: 'inout', description: 'CAN High' },
        { id: 'CANL', x: 0, y: 64, type: 'digital', direction: 'inout', description: 'CAN Low' },
      ];
      await window.OpenHWAgent?.call('agent.writeFile', {
        path: 'project/components/my-component/manifest.json',
        content: JSON.stringify(manifest, null, 2),
      });
      await window.OpenHWAgent?.call('agent.writeFile', {
        path: 'project/components/my-component/logic.ts',
        content: `import { BaseComponent } from '../BaseComponent';
export class MyComponentLogic extends BaseComponent {
  private lastId = 0;
  reset() { super.reset(); this.lastId = 0; }
  onCANFrame(frame: any) { this.lastId = frame?.id ?? 0; return [frame]; }
  update(_ctx: any) {}
}
`,
      });
      return manifest;
    });
    expect(wrote.apiVersion).toBe(1);
    expect(wrote.capabilities).toEqual(['can']);

    await panel.getByRole('button', { name: 'Run Checks' }).click();
    await expect(panel).toContainText('Logic checks passed', { timeout: 30000 });

    await panel.getByRole('button', { name: 'Apply / Test' }).click();
    await expect(panel).toContainText('Applied:', { timeout: 30000 });
    await expect(page.locator('[id^="comp-master-"]').filter({ hasText: 'My CAN Transceiver' })).toHaveCount(1, { timeout: 30000 });

    expect(pageErrors).toEqual([]);
  });
});

