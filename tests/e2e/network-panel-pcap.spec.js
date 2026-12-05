import { test, expect } from '@playwright/test';
import fs from 'fs';

const PICO_WIFI_CODE = [
  '#include <WiFi.h>',
  'void setup(){',
  '  Serial1.begin(115200);',
  '  delay(800);',
  '  WiFi.begin("Pico-emuNet","testpassword");',
  '  delay(8000);',
  '  Serial1.print("STATUS="); Serial1.println(WiFi.status());',
  '  Serial1.print("IP="); Serial1.println(WiFi.localIP());',
  '  Serial1.println("PICO_NET_OK");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n');

const ESP32_WIFI_CODE = [
  '#include <WiFi.h>',
  'void setup(){',
  '  Serial.begin(115200);',
  '  delay(800);',
  '  WiFi.mode(WIFI_STA);',
  '  WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  Serial.print("STATUS="); Serial.println(WiFi.status());',
  '  Serial.print("IP="); Serial.println(WiFi.localIP());',
  '  Serial.println("ESP_NET_OK");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n');

test.describe('Network Panel UI + PCAP download + Gateway toggle', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('Pico W Network Panel shows stats, toggles Private/Public, and downloads valid PCAP', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

    await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'pico1', type: 'openhw-pico-w', attrs: {}, x: 120, y: 120 }],
      wires: [],
      code,
    }), PICO_WIFI_CODE);

    const runPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000,
      serialNeedle: 'PICO_NET_OK',
      telemetryMode: 'detail',
    }));

    await page.waitForSelector('[data-testid="network-overlay-btn-pico1"]', { timeout: 60000 });
    const verdict = await runPromise;
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('STATUS=3');

    await page.getByTestId('network-overlay-btn-pico1').click();
    const panel = page.getByTestId('network-panel-pico1');
    await expect(panel).toBeVisible();
    const panelText = await panel.textContent();
    expect(panelText).toContain('Speed:');
    expect(panelText).toContain('Gateway:');
    expect(panelText).not.toContain('0 B0 B');

    const gwToggle = page.getByTestId('network-gateway-toggle-pico1');
    const beforeLabel = await gwToggle.textContent();
    await gwToggle.click();
    const afterLabel = await gwToggle.textContent();
    expect(afterLabel).not.toBe(beforeLabel);

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByTestId('network-download-pcap-pico1').click(),
    ]);
    expect(download.suggestedFilename()).toBe('capture-pico1.pcap');
    const filePath = await download.path();
    const buf = fs.readFileSync(filePath);
    expect(buf.byteLength).toBeGreaterThan(24);
    expect([0xa1b2c3d4, 0xd4c3b2a1]).toContain(buf.readUInt32LE(0));

    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32 Network Panel shows stats, toggles Private/Public, and downloads valid PCAP', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

    await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'esp1', type: 'openhw-esp32', attrs: { macAddress: '24:6F:28:00:00:31' }, x: 120, y: 120 }],
      wires: [],
      code,
    }), ESP32_WIFI_CODE);

    const runPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000,
      serialNeedle: 'ESP_NET_OK',
      telemetryMode: 'detail',
    }));

    await page.waitForSelector('[data-testid="network-overlay-btn-esp1"]', { timeout: 45000 });
    const verdict = await runPromise;
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('STATUS=3');

    await page.getByTestId('network-overlay-btn-esp1').click();
    const panel = page.getByTestId('network-panel-esp1');
    await expect(panel).toBeVisible();
    const panelText = await panel.textContent();
    expect(panelText).toContain('Speed:');
    expect(panelText).toContain('Gateway:');

    const gwToggle = page.getByTestId('network-gateway-toggle-esp1');
    const beforeLabel = await gwToggle.textContent();
    await gwToggle.click();
    const afterLabel = await gwToggle.textContent();
    expect(afterLabel).not.toBe(beforeLabel);

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByTestId('network-download-pcap-esp1').click(),
    ]);
    expect(download.suggestedFilename()).toBe('capture-esp1.pcap');
    const filePath = await download.path();
    const buf = fs.readFileSync(filePath);
    expect(buf.byteLength).toBeGreaterThan(24);
    expect([0xa1b2c3d4, 0xd4c3b2a1]).toContain(buf.readUInt32LE(0));

    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

