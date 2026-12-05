import { test, expect } from '@playwright/test';

const GATEWAY_GUI_URL = 'http://127.0.0.1:5099/gui';

test.describe('OpenHW Unified Gateway GUI', () => {
  test.setTimeout(60000);

  test('renders status, toggles TAP bridge, and starts/stops managed Bumble', async ({ page }) => {
    await page.goto(GATEWAY_GUI_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });

    await expect(page.locator('h1')).toContainText('OpenHW Unified Gateway');
    await expect(page.locator('#gwBadge')).toHaveText('Running');
    await expect(page.locator('#netUrl')).toContainText('ws://127.0.0.1:5099/api/network-gateway');
    await expect(page.locator('#bleUrl')).toContainText('ws://127.0.0.1:5099/api/ble-gateway');

    // Toggle TAP Bridge on and back off
    const bridgeBadge = page.locator('#bridgeBadge');
    await expect(bridgeBadge).toHaveText('gVisor NAT');
    await page.getByRole('button', { name: 'Toggle TAP Bridge' }).click();
    await expect(bridgeBadge).toHaveText('TAP Bridge');
    await page.getByRole('button', { name: 'Toggle TAP Bridge' }).click();
    await expect(bridgeBadge).toHaveText('gVisor NAT');

    // Verify layout has no horizontal overflow
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    expect(noOverflow).toBe(true);

    // Verify Help & Examples modal opens and closes
    await page.getByRole('button', { name: 'Help & Examples' }).click();
    await expect(page.locator('#helpModal')).toHaveClass(/open/);
    await expect(page.locator('#helpModal')).toContainText('Assign Static IP');
    await page.locator('#helpModal').getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('#helpModal')).not.toHaveClass(/open/);

    // Verify Bumble version badge is populated
    await expect(page.locator('#bumbleVerBadge')).toContainText('Bumble', { timeout: 10000 });

    // Assign a static DHCP IP and release it
    await page.locator('#pinMac').fill('24:6f:28:11:22:33');
    await page.locator('#pinIp').fill('192.168.4.50');
    await page.getByRole('button', { name: 'Assign Static IP' }).click();
    await expect(page.locator('#leasesBox')).toContainText('192.168.4.50', { timeout: 10000 });
    await expect(page.locator('#wifiLogs')).toContainText('Assigned static DHCP IP', { timeout: 10000 });
    await expect(page.getByRole('button', { name: 'Download Log' })).toHaveCount(2);
    await page.getByRole('button', { name: 'Release' }).first().click();
    await expect(page.locator('#leasesBox')).toContainText('No active DHCP leases.', { timeout: 10000 });

    // Verify default virtual BLE device, add a new device, and export config JSON
    await expect(page.locator('#bleVDevsBox')).toContainText('BLE-Sensor-1', { timeout: 10000 });
    const beforeCount = Number(await page.locator('#bleVDevCount').textContent());
    expect(beforeCount).toBeGreaterThanOrEqual(1);
    await page.getByRole('button', { name: '+ Add Virtual Device' }).click();
    await expect(page.locator('#bleVDevCount')).toHaveText(String(beforeCount + 1), { timeout: 10000 });
    await expect(page.locator('#bleVDevsBox')).toContainText('BLE-Sensor-2');
    const [gwCfgDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('button', { name: 'Export Config JSON' }).click(),
    ]);
    expect(gwCfgDl.suggestedFilename()).toBe('ble-network-gateway.json');

    // Start managed Bumble and verify both devices advertise on shared LocalLink
    await page.getByRole('button', { name: 'Start Bumble' }).click();
    await expect(page.locator('#bleBadge')).toContainText('Managed (PID', { timeout: 10000 });
    await expect(page.locator('#logs')).toContainText('BLE-Sensor-1', { timeout: 10000 });
    await expect(page.locator('#logs')).toContainText('BLE-Sensor-2', { timeout: 10000 });

    // Connect a live BLE room client, verify it appears in Connected BLE Devices, and move its room
    const gotMsg = await page.evaluate(async () => {
      const ws = new WebSocket('ws://127.0.0.1:5099/api/ble-gateway?sessionId=gui-room-a');
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
      window.__testBleWs = ws;
      window.__testRoomMsg = new Promise((res) => {
        ws.onmessage = (ev) => { if (typeof ev.data === 'string') res(ev.data); };
      });
      return true;
    });
    expect(gotMsg).toBe(true);
    await expect(page.locator('#bleDevicesBox')).toContainText('gui-room-a', { timeout: 10000 });
    await page.locator('#bleDevicesBox input').first().fill('gui-room-b');
    await page.locator('#bleDevicesBox').getByRole('button', { name: 'Move' }).first().click();
    const setRoomMsg = await page.evaluate(() => window.__testRoomMsg);
    expect(setRoomMsg).toBe('SET_ROOM:gui-room-b');
    await page.evaluate(() => window.__testBleWs?.close());

    // Stop managed Bumble and verify clean stop state without error
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.locator('#bleBadge')).toContainText('Stopped', { timeout: 10000 });
    await expect(page.locator('#bleMeta')).not.toContainText('Error:');
  });
});

