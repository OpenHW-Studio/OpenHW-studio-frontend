import { test, expect } from '@playwright/test';

const SCREENSHOT_PATH = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6/flipper-zero-ui.png';

const CODE = `#include <Arduino.h>
#include <SPI.h>

extern "C" void SystemClock_Config(void) {}

static const int PIN_CS  = PA4;
static const int PIN_DC  = PB0;
static const int PIN_RST = PB1;

static void lcdCmd(uint8_t cmd) {
  digitalWrite(PIN_DC, LOW);
  digitalWrite(PIN_CS, LOW);
  SPI.transfer(cmd);
  digitalWrite(PIN_CS, HIGH);
}

void setup() {
  Serial.begin(115200);
  Serial.println("FLIPPER_UI_OK");

  pinMode(PIN_CS, OUTPUT);
  pinMode(PIN_DC, OUTPUT);
  pinMode(PIN_RST, OUTPUT);
  digitalWrite(PIN_CS, HIGH);
  digitalWrite(PIN_DC, LOW);
  digitalWrite(PIN_RST, LOW);
  delay(5);
  digitalWrite(PIN_RST, HIGH);
  delay(5);

  SPI.setMISO(PA6);
  SPI.setSCLK(PA5);
  SPI.setMOSI(PA7);
  SPI.begin();

  lcdCmd(0xAE);
  lcdCmd(0x40);
  lcdCmd(0xA6);
  lcdCmd(0xAF);
  lcdCmd(0xB0);
  lcdCmd(0x10);
  lcdCmd(0x00);

  digitalWrite(PIN_DC, HIGH);
  digitalWrite(PIN_CS, LOW);
  for (int i = 0; i < 64; i++) {
    SPI.transfer((i & 1) ? 0xAA : 0x55);
  }
  digitalWrite(PIN_CS, HIGH);
  Serial.println("FLIPPER_LCD_DRAWN");
}

void loop() {
  delay(100);
}
`;

test.describe('Flipper Zero UI + WB55 render', () => {
  test.setTimeout(180000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
      const server = ws.connectToServer();
      server.onMessage((msg) => {
        if (/"type":"(update|full-reload)"/.test(String(msg))) return;
        ws.send(msg);
      });
    });
  });

  test('openhw-flipper-zero renders SVG, LCD, clickable D-pad/Back, and boots WB55 sketch', async ({ page }) => {
    const errors = [];
    const isMonacoNoise = (s) => /Monaco initialization|ERR_CONNECTION_CLOSED|Failed to load resource|^(pageerror|console):Event$/i.test(s);
    page.on('pageerror', (e) => {
      const msg = `pageerror:${String(e?.message || e)}`;
      if (!isMonacoNoise(msg)) errors.push(msg);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        const msg = `console:${m.text()}`;
        if (!isMonacoNoise(msg)) errors.push(msg);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'fz1', type: 'openhw-flipper-zero', attrs: {}, x: 180, y: 140 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    // Scope to the placed canvas instance (palette thumbnails carry data-thumb-id);
    // the outer #comp-master-* wrapper is position:absolute 0x0, so assert visibility on its inner <svg>.
    const root = page.locator('#comp-master-fz1:not([data-thumb-id])').last();
    const svg = root.locator('svg').first();
    await svg.waitFor({ state: 'visible', timeout: 15000 });
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    expect(box.width).toBeGreaterThan(200);
    expect(box.height).toBeGreaterThan(100);

    // Verify Flipper Zero branding and 128x64 LCD rect render cleanly
    await expect(root.locator('text', { hasText: 'FLIPPER ZERO' })).toBeVisible();
    await expect(root.locator('rect[data-flipper-lcd="true"]')).toBeVisible();

    // Verify clickable D-pad OK button and Back button
    const okBtn = root.locator('[data-flipper-btn="OK"]');
    await expect(okBtn).toBeVisible();
    const okBox = await okBtn.boundingBox();
    expect(okBox).not.toBeNull();
    await page.mouse.click(okBox.x + okBox.width / 2, okBox.y + okBox.height / 2);

    const backBtn = root.locator('[data-flipper-btn="BACK"]');
    await expect(backBtn).toBeVisible();
    const backBox = await backBtn.boundingBox();
    expect(backBox).not.toBeNull();
    await page.mouse.click(backBox.x + backBox.width / 2, backBox.y + backBox.height / 2);

    // Verify Explorer creates a project file for openhw-flipper-zero on placement
    await expect(page.locator('text=fz1.ino').first()).toBeVisible({ timeout: 10000 });

    // Run WB55 sketch on openhw-flipper-zero and capture full-window screenshot
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000,
      selectTelemetry: ['fz1'],
      serialNeedle: 'FLIPPER_LCD_DRAWN',
    }));
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
    console.log('FLIPPER_ZERO_UI verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines, 'box:', JSON.stringify(box), 'errors:', JSON.stringify(errors.slice(0, 5)));

    expect(errors).toEqual([]);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('FLIPPER_UI_OK');
    expect(verdict.serial || '').toContain('FLIPPER_LCD_DRAWN');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});
