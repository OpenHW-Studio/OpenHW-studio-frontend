import { test, expect } from '@playwright/test';

async function importAndRunWorkflow(page, workflowPath, readyText) {
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[accept=".png,image/png,.json,application/json"]', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('.monaco-editor', { state: 'visible', timeout: 30000 });
  const startFresh = page.getByRole('button', { name: /Start Fresh/i });
  await startFresh.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  if (await startFresh.isVisible().catch(() => false)) {
    await startFresh.click();
    await page.waitForTimeout(500);
  }

  const fileInput = page.locator('input[accept=".png,image/png,.json,application/json"]');
  await fileInput.setInputFiles(workflowPath);
  await page.waitForTimeout(2000);

  await page.addLocatorHandler(page.getByRole('button', { name: /Restore Project/i }), async (btn) => {
    await btn.click();
  });
  await page.waitForTimeout(1000);
  const runBtn = page.getByRole('button', { name: /^Run$/i }).first();
  await runBtn.click();
  await expect(page.getByRole('button', { name: /Running|Compiling/i }).first()).toBeVisible({ timeout: 10000 }).catch(async () => {
    await runBtn.click();
  });

  const serialTab = page.getByRole('button', { name: /Serial/i }).first();
  if (await serialTab.isVisible().catch(() => false)) await serialTab.click();
  await expect(page.locator('body')).toContainText(readyText, { timeout: 60000 });
}

test.describe('BLE Workflows (Pico W, Pico 2 W, micro:bit v2, All Four)', () => {
  test.setTimeout(150000);

  test('picow-ble-workflow.json compiles, advertises, and scans', async ({ page }) => {
    await importAndRunWorkflow(
      page,
      '/home/danish1075/Documents/simulator/ble-workflows/picow-ble-workflow.json',
      'PicoW BLE READY (ADV + SCAN)',
    );
    await expect(page.locator('body')).toContainText('[PicoW SCAN] 11:22:33:44:55:66', { timeout: 25000 });
  });

  test('pico2w-ble-workflow.json compiles, advertises, and scans', async ({ page }) => {
    await importAndRunWorkflow(
      page,
      '/home/danish1075/Documents/simulator/ble-workflows/pico2w-ble-workflow.json',
      'Pico2W BLE READY (ADV + SCAN)',
    );
    await expect(page.locator('body')).toContainText('[Pico2W SCAN] 11:22:33:44:55:66', { timeout: 25000 });
  });

  test('microbit-v2-ble-workflow.json runs BLE SoftDevice firmware', async ({ page }) => {
    await importAndRunWorkflow(
      page,
      '/home/danish1075/Documents/simulator/ble-workflows/microbit-v2-ble-workflow.json',
      'C:ALL-OK',
    );
  });

  test('all-four-ble-workflow.json runs all 4 boards together', async ({ page }) => {
    await importAndRunWorkflow(
      page,
      '/home/danish1075/Documents/simulator/ble-workflows/all-four-ble-workflow.json',
      'ESP32C3 BLE READY (ADV + SCAN)',
    );
    await expect(page.locator('body')).toContainText('PicoW-Peer', { timeout: 30000 });
    await expect(page.locator('body')).toContainText('Pico2W-Peer', { timeout: 30000 });

    await page.getByRole('button', { name: 'picow1', exact: true }).click();
    await expect(page.locator('body')).toContainText('PicoW BLE READY (ADV + SCAN)', { timeout: 15000 });
    await expect(page.locator('body')).toContainText('[PicoW SCAN]', { timeout: 20000 });

    await page.getByRole('button', { name: 'pico2w1', exact: true }).click();
    await expect(page.locator('body')).toContainText('Pico2W BLE READY (ADV + SCAN)', { timeout: 15000 });
    await expect(page.locator('body')).toContainText('[Pico2W SCAN]', { timeout: 20000 });

    await page.getByRole('button', { name: 'mb1', exact: true }).click();
    await expect(page.locator('body')).toContainText('C:ALL-OK', { timeout: 20000 });
  });
});

