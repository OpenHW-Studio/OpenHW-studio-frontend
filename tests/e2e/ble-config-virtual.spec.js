import { test, expect } from '@playwright/test';

test.describe('Unified Wi-Fi | BLE Popover & GATT Builder', () => {
  test.setTimeout(120000);

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  });

  test('renders unified Wi-Fi | BLE tabs, GATT presets, R/W/N checkboxes, and virtual devices', async ({ page }) => {
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 120 },
        { id: 'pico1', type: 'openhw-pico-w', attrs: {}, x: 300, y: 120 },
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: {}, x: 500, y: 120 },
        { id: 'ble_net', type: 'openhw-ble-network', attrs: { bleVirtualDevices: '[{"name":"BLE-Sensor-1","mac":"11:22:33:44:55:66","rssi":-55}]' }, x: 300, y: 260 },
      ],
      wires: [],
      code: 'void setup(){} void loop(){}',
    }));

    // Verify shared BLE Network component manages Virtual Nearby BLE Devices, GATT builder, Virtual Phone, and Mirror Real BLE
    await page.waitForSelector('[data-testid="network-overlay-btn-ble_net"]', { timeout: 15000 });
    await page.getByTestId('network-overlay-btn-ble_net').click();
    await page.waitForSelector('[data-testid="ble-panel-ble_net"]', { timeout: 10000 });
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('Virtual Nearby BLE Devices (1)');
    await page.getByTestId('ble-air-mode-ble_net').selectOption('virtual-worker');
    await expect(page.getByTestId('ble-worker-engine-ble_net')).toBeVisible();
    await page.getByTestId('ble-worker-engine-ble_net').selectOption('smp-ecdh');
    await page.getByTestId('ble-air-mode-ble_net').selectOption('virtual');
    const [cfgDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByTestId('ble-export-config-ble_net').click(),
    ]);
    expect(cfgDl.suggestedFilename()).toBe('ble-network-ble_net.json');
    await page.getByTestId('ble-add-vdev-ble_net').click();
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('Virtual Nearby BLE Devices (2)');
    await page.getByTestId('ble-gatt-preset-ble_net').selectOption('0');
    await page.getByTestId('ble-prop-notify-ble_net').check();
    await page.getByTestId('ble-add-gatt-ble_net').click();
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('GATT (BLE-Sensor-1) (2)');
    await expect(page.getByTestId('ble-panel-ble_net')).toContainText('[R/W/N]');
    await page.getByTestId('ble-phone-connect-ble_net').click();
    await page.getByTestId('ble-phone-discover-ble_net').click();
    await page.getByTestId('ble-phone-read-ble_net').first().click();
    await expect(page.getByTestId('ble-phone-log-ble_net')).toContainText('READ');
    await page.getByTestId('ble-phone-sub-ble_net').first().click();
    await expect(page.getByTestId('ble-phone-log-ble_net')).toContainText('SUBSCRIBED');
    await expect(page.getByTestId('ble-mirror-webbt-ble_net')).toBeVisible();
    await page.getByTestId('network-overlay-btn-ble_net').click();

    for (const [id, hasWifi] of [['esp1', true], ['pico1', true], ['mb1', false]]) {
      await page.waitForSelector(`[data-testid="network-overlay-btn-${id}"]`, { timeout: 15000 });
      await page.getByTestId(`network-overlay-btn-${id}`).click();
      await page.waitForSelector(`[data-testid="network-panel-${id}"]`, { timeout: 10000 });

      if (hasWifi) {
        await expect(page.getByTestId(`wifi-tab-${id}`)).toBeVisible();
        await expect(page.getByTestId(`ble-tab-${id}`)).toBeVisible();
        await page.getByTestId(`ble-tab-${id}`).click();
      } else {
        await expect(page.getByTestId(`wifi-tab-${id}`)).toHaveCount(0);
        await expect(page.getByTestId(`ble-tab-${id}`)).toBeVisible();
      }

      await page.waitForSelector(`[data-testid="ble-panel-${id}"]`, { timeout: 10000 });

      // Switch to Virtual (In-Browser Air) and verify shared BLE Network link
      await page.getByTestId(`ble-mode-select-${id}`).selectOption('virtual');
      await page.getByTestId(`ble-name-input-${id}`).fill(`Device-${id}`);
      await expect(page.getByTestId(`ble-conn-status-${id}`)).toContainText('Browser: Connected (2 devs)');
      await expect(page.getByTestId(`ble-conn-status-${id}`)).toContainText('Host: Off');

      // Board panel keeps only board transport, identity, and PCAP (GATT/Virtual Phone/Mirror live on BLE Network)
      await expect(page.getByTestId(`ble-gatt-preset-${id}`)).toHaveCount(0);
      await expect(page.getByTestId(`ble-mirror-webbt-${id}`)).toHaveCount(0);
      const [bleDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.getByTestId(`ble-download-pcap-${id}`).click(),
      ]);
      expect(bleDl.suggestedFilename()).toBe(`capture-ble-${id}.pcap`);

      // When BLE Network is on canvas, board shows Off / On (Shared BLE Network) / Host Gateway (Direct)
      await expect(page.getByTestId(`ble-worker-engine-${id}`)).toHaveCount(0);

      // Switch to Host Gateway and verify URL + CLI hint
      await page.getByTestId(`ble-mode-select-${id}`).selectOption('hci');
      await expect(page.getByTestId(`ble-gateway-url-${id}`)).toBeVisible();
      await expect(page.getByTestId(`ble-host-cli-hint-${id}`)).toContainText('virtual_ble_cli.py');

      // Switch back to Off (zero overhead)
      await page.getByTestId(`ble-mode-select-${id}`).selectOption('off');
      await page.getByTestId(`network-overlay-btn-${id}`).click();
    }
  });

  test('Network panel wheel scrolls panel without zooming canvas, and serial monitor preserves output with run-start divider', async ({ page }) => {
    test.setTimeout(180000);
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        {
          id: 'blenet1',
          type: 'openhw-ble-network',
          x: 120,
          y: 120,
          attrs: {
            bleAirMode: 'virtual-worker',
            bleVirtualDevices: JSON.stringify([
              { name: 'Dev-1', mac: '11:22:33:44:55:66', rssi: -55, gattDb: [{ handle: '0x0015', uuid: '0x2A6E', props: 0x0A, value: '4865' }] },
              { name: 'Dev-2', mac: '11:22:33:44:55:67', rssi: -60, gattDb: [{ handle: '0x0015', uuid: '0x2A6E', props: 0x0A, value: '4865' }, { handle: '0x0019', uuid: '0xFFE1', props: 0x0A, value: '4865' }] },
              { name: 'Dev-3', mac: '11:22:33:44:55:68', rssi: -65, gattDb: [] },
            ]),
          },
        },
        { id: 'esp1', type: 'openhw-esp32c3-devkit', x: 360, y: 120, attrs: {} },
      ],
      wires: [],
      code: 'void setup() { Serial.begin(115200); Serial.println("SERIAL_PERSIST_OK"); }\nvoid loop() { delay(200); }\n',
    }));
    expect(setup?.ok).toBe(true);

    // 1. Wheel over BLE Network panel must scroll .openhw-net-scroll, NOT zoom canvas
    await page.getByTestId('network-overlay-btn-blenet1').click();
    const bleTab = page.getByTestId('ble-tab-blenet1');
    if (await bleTab.isVisible().catch(() => false)) await bleTab.click();
    const airMode = page.getByTestId('ble-air-mode-blenet1');
    if (await airMode.isVisible().catch(() => false)) await airMode.selectOption('virtual-worker');
    const scrollEl = page.locator('[data-testid="network-panel-blenet1"] .openhw-net-scroll');
    await expect(scrollEl).toBeVisible({ timeout: 10000 });
    const dims = await scrollEl.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
    console.log('NET_SCROLL_DIMS:', JSON.stringify(dims));
    const box = await scrollEl.boundingBox();
    expect(box).toBeTruthy();
    const zoomBefore = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="network-panel-blenet1"]')?.closest('[style*="scale("]');
      return el ? getComputedStyle(el).transform : '';
    });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(250);
    const scrollAfter = await scrollEl.evaluate((el) => el.scrollTop);
    const zoomAfter = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="network-panel-blenet1"]')?.closest('[style*="scale("]');
      return el ? getComputedStyle(el).transform : '';
    });
    expect(scrollAfter).toBeGreaterThan(0);
    expect(zoomAfter).toBe(zoomBefore);

    // 2. Serial monitor preserves output on stop() and adds timestamped divider on next run()
    const run1 = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      serialNeedle: 'SERIAL_PERSIST_OK',
    }));
    expect(run1?.pass).toBe(true);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(300);

    // Open Serial tab if not active and verify SERIAL_PERSIST_OK is still there
    const serialTab = page.getByRole('button', { name: /Serial/i }).first();
    if (await serialTab.isVisible().catch(() => false)) await serialTab.click();
    await expect(page.locator('body')).toContainText('SERIAL_PERSIST_OK');

    const run2 = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      serialNeedle: 'SERIAL_PERSIST_OK',
    }));
    expect(run2?.pass).toBe(true);
    await expect(page.getByTestId('serial-run-divider')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('serial-run-divider')).toContainText(/New Run • \d{2}:\d{2}:\d{2}/);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
