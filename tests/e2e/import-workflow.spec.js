import { test, expect } from '@playwright/test';

const WORKFLOW_FILE = '/home/danish1075/Documents/simulator/ble-workflows/esp32c3-picow-ble-scan-workflow.json';

test.describe('Import BLE Workflow JSON', () => {
  test.setTimeout(90000);

  test('importing esp32c3-ble-workflow.json populates the code editor', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('input[accept=".png,image/png,.json,application/json"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('.monaco-editor', { state: 'visible', timeout: 30000 });
    const startFresh = page.getByRole('button', { name: /Start Fresh/i });
    await startFresh.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    if (await startFresh.isVisible().catch(() => false)) {
      await startFresh.click();
      await page.waitForTimeout(500);
    }

    const fileInput = page.locator('input[accept=".png,image/png,.json,application/json"]');
    await fileInput.setInputFiles(WORKFLOW_FILE);
    await expect.poll(async () => {
      return await page.evaluate(() => {
        const models = window.monaco?.editor?.getModels?.() || [];
        return models.some((m) => m.getValue().includes('BLEDevice::init'));
      });
    }, { timeout: 15000 }).toBe(true);

    const diag = await page.evaluate(() => {
      const models = window.monaco?.editor?.getModels?.() || [];
      const modelValues = models.map((m) => ({ uri: String(m.uri), val: m.getValue() }));
      const lines = Array.from(document.querySelectorAll('.monaco-editor .view-line'));
      const editorText = lines.map((l) => l.textContent).join('\n');
      return { modelValues, editorText };
    });
    console.log('IMPORT_DIAG:', JSON.stringify(diag));
    expect(diag.modelValues.some((m) => m.val.includes('BLEDevice::init'))).toBe(true);

    await page.waitForTimeout(2000);
    const runBtn = page.getByRole('button', { name: /^Run$/i }).first();
    await runBtn.click();
    await expect(page.getByRole('button', { name: /Running|Compiling/i }).first()).toBeVisible({ timeout: 10000 }).catch(async () => {
      if (await runBtn.isVisible().catch(() => false)) await runBtn.click();
    });
    const serialTab = page.locator('button:has-text("Serial")').first();
    await serialTab.click();
    await expect(page.locator('body')).toContainText('PicoW BLE READY (ADV + SCAN)', { timeout: 45000 });
    await page.waitForTimeout(8000);
    const picowSerial = await page.locator('.panel-scroll').first().innerText();
    console.log('PICOW_SERIAL:', JSON.stringify(picowSerial));
    // Verify Wi-Fi icon layering: opening esp1's panel lifts its wrapper above other icons
    await page.getByTestId('network-overlay-btn-esp1').click();
    await expect(page.getByTestId('network-panel-esp1')).toBeVisible({ timeout: 5000 });
    const zCheck = await page.evaluate(() => {
      const espWrap = document.querySelector('[data-testid="network-panel-esp1"]')?.parentElement;
      const bleWrap = document.querySelector('[data-testid="network-overlay-btn-ble_net"]')?.parentElement;
      return {
        espZ: Number(espWrap ? getComputedStyle(espWrap).zIndex : 0),
        bleZ: Number(bleWrap ? getComputedStyle(bleWrap).zIndex : 0),
      };
    });
    expect(zCheck.espZ).toBeGreaterThan(zCheck.bleZ);
    await page.getByTestId('network-overlay-btn-esp1').click();

    await page.getByRole('button', { name: 'esp1', exact: true }).click();
    await expect(page.locator('body')).toContainText('ESP32C3 BLE READY (ADV + SCAN)', { timeout: 30000 });
    await expect(page.locator('body')).toContainText('PicoW-Peer', { timeout: 25000 });
    const espSerial = await page.locator('.panel-scroll').last().innerText();
    console.log('ESP_SERIAL:', JSON.stringify(espSerial));
    expect(espSerial).toContain('[ESP32C3 SCAN] Devices=');
    expect(espSerial).toContain('PicoW-Peer');

    await page.getByRole('button', { name: 'picow1', exact: true }).click();
    await expect(page.locator('body')).toContainText('[PicoW SCAN]', { timeout: 15000 });
    const picowSerial2 = await page.locator('.panel-scroll').last().innerText();
    console.log('PICOW_SERIAL_AFTER_15S:', JSON.stringify(picowSerial2));
    expect(picowSerial2).toContain('[PicoW SCAN]');

    // Stop and re-run (uses cached compilation) to verify esp1 still boots and prints
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'esp1', exact: true }).click();
    await runBtn.click();
    await expect(page.getByTestId('serial-run-divider')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => {
      const txt = await page.locator('.panel-scroll').last().innerText();
      return txt.split('ESP32C3 BLE READY (ADV + SCAN)').length - 1;
    }, { timeout: 30000 }).toBeGreaterThanOrEqual(2);

    // Stop, delete picow1 from the canvas, and verify picow1 serial disappears while esp1 stays
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'picow1', exact: true }).click();
    await expect(page.locator('.panel-scroll').last()).toContainText('PicoW BLE READY (ADV + SCAN)');
    // Remove picow1 via canvas selection + Delete button
    const box = await page.getByTestId('network-overlay-btn-picow1').boundingBox();
    await page.mouse.click(box.x - 40, box.y + 40);
    await page.getByRole('button', { name: /Delete selected/i }).click();
    await expect(page.getByRole('button', { name: 'picow1', exact: true })).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('.panel-scroll').last()).not.toContainText('PicoW BLE READY (ADV + SCAN)');
    await expect(page.locator('.panel-scroll').last()).toContainText('ESP32C3 BLE READY (ADV + SCAN)');

    // Re-import picow-ble-workflow.json (accept confirm) and verify code section is populated
    page.once('dialog', (d) => d.accept());
    await fileInput.setInputFiles('/home/danish1075/Documents/simulator/ble-workflows/picow-ble-workflow.json');
    await page.getByRole('button', { name: /Code/i }).first().click();
    await expect.poll(async () => {
      return await page.evaluate(() => {
        const models = window.monaco?.editor?.getModels?.() || [];
        return models.some((m) => m.getValue().includes('OpenHW-PicoW'));
      });
    }, { timeout: 15000 }).toBe(true);
  });

  test('re-importing picow-ble-workflow.json after deleting picow1 populates code', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('input[accept=".png,image/png,.json,application/json"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('.monaco-editor', { state: 'visible', timeout: 30000 });
    const startFresh = page.getByRole('button', { name: /Start Fresh/i });
    await startFresh.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await startFresh.isVisible().catch(() => false)) await startFresh.click();

    const fileInput = page.locator('input[accept=".png,image/png,.json,application/json"]');
    await fileInput.setInputFiles(WORKFLOW_FILE);
    await expect.poll(async () => page.evaluate(() => (window.monaco?.editor?.getModels?.() || []).some((m) => m.getValue().includes('BLEDevice::init'))), { timeout: 15000 }).toBe(true);

    const box = await page.getByTestId('network-overlay-btn-picow1').boundingBox();
    await page.mouse.click(box.x - 40, box.y + 40);
    await page.getByRole('button', { name: /Delete selected/i }).click();
    await page.waitForTimeout(300);

    page.once('dialog', (d) => d.accept());
    await fileInput.setInputFiles('/home/danish1075/Documents/simulator/ble-workflows/picow-ble-workflow.json');
    await expect.poll(async () => page.evaluate(() => (window.monaco?.editor?.getModels?.() || []).some((m) => m.getValue().includes('OpenHW-PicoW'))), { timeout: 15000 }).toBe(true);
  });
});
