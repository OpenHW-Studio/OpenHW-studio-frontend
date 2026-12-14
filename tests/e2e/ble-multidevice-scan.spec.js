import { test, expect } from '@playwright/test';

const WORKFLOW_FILE = '/home/danish1075/Documents/simulator/ble-workflows/esp32c3-picow-ble-scan-workflow.json';

test.describe('Multi-device BLE Network scan, live add, Simple + Advanced modes & scroll', () => {
  test.setTimeout(240000);

  test('ESP32-C3 + Pico W scan multiple BLE Network devices in Simple & Advanced modes and live-added mid-run', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('input[accept=".png,image/png,.json,application/json"]', { state: 'attached', timeout: 30000 });
    await page.waitForTimeout(4000);

    await page.locator('input[accept=".png,image/png,.json,application/json"]').setInputFiles(WORKFLOW_FILE);
    await page.waitForSelector('[data-testid="network-overlay-btn-ble_net"]', { timeout: 15000 });

    // 1. Verify Network Panel scroll works
    await page.getByTestId('network-overlay-btn-ble_net').click();
    await page.waitForSelector('[data-testid="ble-panel-ble_net"]', { timeout: 10000 });
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('Virtual Nearby BLE Devices (2)');
    await page.getByTestId('ble-phone-connect-ble_net').click();
    await page.getByTestId('ble-phone-discover-ble_net').click();
    await page.getByTestId('ble-gatt-preset-ble_net').selectOption('1');
    await page.getByTestId('ble-gatt-preset-ble_net').selectOption('2');
    const scrollResult = await page.evaluate(() => {
      const el = document.querySelector('.openhw-net-scroll');
      if (!el) return { found: false, before: 0, after: 0, sh: 0, ch: 0 };
      const before = el.scrollTop;
      el.scrollTop = 120;
      return { found: true, before, after: el.scrollTop, sh: el.scrollHeight, ch: el.clientHeight };
    });
    expect(scrollResult.found).toBe(true);
    if (scrollResult.sh > scrollResult.ch) expect(scrollResult.after).toBeGreaterThan(0);
    await page.getByTestId('network-overlay-btn-ble_net').click();

    // 2. Simple (In-Browser Hub) mode + live mid-run virtual device addition
    const simpleRunPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 32000,
      serialNeedle: 'BLE-LiveAdded-3',
      telemetryMode: 'detail',
    }));

    // Wait for initial boot + scan, then add a 3rd device WHILE simulation is running
    await page.waitForTimeout(12000);
    await page.getByTestId('network-overlay-btn-ble_net').click();
    await page.waitForSelector('[data-testid="ble-panel-ble_net"]', { timeout: 10000 });
    const nameInput = page.locator('[data-testid="ble-panel-ble_net"] input[placeholder="Name"]');
    const macInput = page.locator('[data-testid="ble-panel-ble_net"] input[placeholder="MAC"]');
    await nameInput.fill('BLE-LiveAdded-3');
    await macInput.fill('11:22:33:44:55:68');
    await page.getByTestId('ble-add-vdev-ble_net').click();
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('Virtual Nearby BLE Devices (3)');
    await page.getByTestId('network-overlay-btn-ble_net').click();

    const simpleVerdict = await simpleRunPromise;
    console.log('SIMPLE_MULTI_SERIAL:', JSON.stringify(String(simpleVerdict.serial || '').slice(-1800)));
    expect(simpleVerdict.serial || '').toContain('BLE-Sensor-1');
    expect(simpleVerdict.serial || '').toContain('BLE-HeartRate-2');
    expect(simpleVerdict.serial || '').toContain('BLE-LiveAdded-3');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32-C3 scans multiple BLE Network devices in Advanced (Dedicated Thread + SMP-ECDH) mode', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('input[accept=".png,image/png,.json,application/json"]', { state: 'attached', timeout: 30000 });
    await page.waitForTimeout(4000);

    await page.locator('input[accept=".png,image/png,.json,application/json"]').setInputFiles(WORKFLOW_FILE);
    await page.waitForSelector('[data-testid="network-overlay-btn-ble_net"]', { timeout: 15000 });

    await page.getByTestId('network-overlay-btn-ble_net').click();
    await page.waitForSelector('[data-testid="ble-air-mode-ble_net"]', { timeout: 10000 });
    await page.getByTestId('ble-air-mode-ble_net').selectOption('virtual-worker');
    await page.getByTestId('ble-worker-engine-ble_net').selectOption('smp-ecdh');
    await page.getByTestId('network-overlay-btn-ble_net').click();

    const advVerdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 28000,
      serialNeedle: 'BLE-HeartRate-2',
      telemetryMode: 'detail',
    }));
    console.log('ADV_MULTI_VERDICT:', JSON.stringify(advVerdict));
    console.log('ADV_MULTI_SERIAL:', JSON.stringify(String(advVerdict.serial || '').slice(-1500)));
    expect(advVerdict.serial || '').toContain('BLE-Sensor-1');
    expect(advVerdict.serial || '').toContain('BLE-HeartRate-2');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
