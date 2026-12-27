import { test, expect } from '@playwright/test';

// WIZnet W6300-EVB-Pico / W6300-EVB-Pico2 first-class board shells via
// unified gateway (:5030): Wiznet6300lwIP does full DHCP DORA
// (DISCOVER -> OFFER -> REQUEST -> ACK) over PIO+DMA QSPI + INTn (GPIO15).
const CODE = [
  '#include <W6300lwIP.h>',
  'Wiznet6300lwIP eth(16, SPI, 15);',
  'static unsigned long spin_until(unsigned long ms) {',
  '  unsigned long t0 = millis();',
  '  while (millis() - t0 < ms) { }',
  '  return millis();',
  '}',
  'void setup() {',
  '  Serial.begin(115200);',
  '  spin_until(2000);',
  '  Serial.println("W6300DHCP-START");',
  '  bool ok = eth.begin();',
  '  Serial.println(ok ? "ETH-BEGIN-OK" : "ETH-BEGIN-FAIL");',
  '}',
  'static bool reported = false;',
  'void loop() {',
  '  if (!reported && eth.connected()) {',
  '    reported = true;',
  '    Serial.print("W6300-IP=");',
  '    Serial.println(eth.localIP());',
  '    Serial.println("W6300DHCP-DONE");',
  '  }',
  '  spin_until(500);',
  '}',
].join('\n');

test.describe('Pico-W6300 board shells (DORA via gateway)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('openhw-pico-w6300 (RP2040) DHCP DORA via gateway', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.evaluate(() => {
      window.localStorage.setItem('NETWORK_ROOM_CODE', 'w6300shell1');
    });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'w6300_rp2040', type: 'openhw-pico-w6300', attrs: { tickMHz: '125' }, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 240000, serialNeedle: 'W6300DHCP-DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('ETH-BEGIN-OK');
    expect(verdict.serial || '').toContain('W6300-IP=192.168.4.');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });

  test('openhw-pico-2-w6300 (RP2350-M33) DHCP DORA via gateway', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.evaluate(() => {
      window.localStorage.setItem('NETWORK_ROOM_CODE', 'w6300shell2');
    });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'w6300_rp2350', type: 'openhw-pico-2-w6300', attrs: { tickMHz: '125' }, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 240000, serialNeedle: 'W6300DHCP-DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('ETH-BEGIN-OK');
    expect(verdict.serial || '').toContain('W6300-IP=192.168.4.');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});

