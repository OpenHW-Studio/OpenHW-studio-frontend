import { test, expect } from '@playwright/test';

const SCREENSHOT_PATH = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6/flipper-zero-ui.png';
const SCREENSHOT_AFTER_BTN_PATH = '/home/danish1075/.gemini/antigravity/brain/20e0979f-2665-48de-b5cc-63efcab364a6/flipper-zero-ui-after-btn.png';

const CODE = `#include <Arduino.h>
#include <SPI.h>

extern "C" void SystemClock_Config(void) {}

static const int PIN_CS  = PA4;
static const int PIN_DC  = PB0;
static const int PIN_RST = PB1;
static const int PIN_BTN = PC13; // BACK button on FlipperZeroLogic

static void lcdCmd(uint8_t cmd) {
  digitalWrite(PIN_DC, LOW);
  digitalWrite(PIN_CS, LOW);
  SPI.transfer(cmd);
  digitalWrite(PIN_CS, HIGH);
}

static bool btnHandled = false;
static int lastBtn = HIGH;

void setup() {
  Serial.begin(115200);
  Serial.println("FLIPPER_UI_OK");

  pinMode(PIN_CS, OUTPUT);
  pinMode(PIN_DC, OUTPUT);
  pinMode(PIN_RST, OUTPUT);
  pinMode(PIN_BTN, INPUT_PULLUP);
  digitalWrite(PIN_CS, HIGH);
  digitalWrite(PIN_DC, LOW);
  digitalWrite(PIN_RST, LOW);
  delay(5);
  digitalWrite(PIN_RST, HIGH);
  delay(5);
  Serial.println("FLIPPER_STEP1");

  SPI.setMISO(PA6);
  SPI.setSCLK(PA5);
  SPI.setMOSI(PA7);
  SPI.begin();
  Serial.println("FLIPPER_STEP2");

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
  Serial.flush();
}

void loop() {
  int v = digitalRead(PIN_BTN);
  if (v == LOW && lastBtn == HIGH && !btnHandled) {
    btnHandled = true;
    lcdCmd(0xB2); // Page 2
    lcdCmd(0x10);
    lcdCmd(0x00);
    digitalWrite(PIN_DC, HIGH);
    digitalWrite(PIN_CS, LOW);
    for (int i = 0; i < 64; i++) {
      SPI.transfer(0xFF);
    }
    digitalWrite(PIN_CS, HIGH);
    Serial.println("FLIPPER_BTN_LCD_UPDATED");
  }
  lastBtn = v;
  delay(30);
}
`;

test.describe('Flipper Zero UI + WB55 render', () => {
  test.setTimeout(240000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile') || url.includes('/api/firmware')) return route.continue();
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

  test('plain openhw-flipper-zero placement creates no Explorer .ino/libraries.txt files', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const setupPlain = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'fz1', type: 'openhw-flipper-zero', attrs: {}, x: 180, y: 140 },
      ],
      wires: [],
      code: '',
    }));
    expect(setupPlain.ok).toBe(true);
    await expect(page.locator('text=fz1.ino')).toHaveCount(0);
    await expect(page.locator('text=libraries.txt')).toHaveCount(0);
  });

  test('openhw-flipper-zero renders live SPI1 LCD pixels and updates LCD on BACK button click', async ({ page }) => {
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

    // Drive internal SPI1 -> St7565Logic so visible pixels render on the Flipper LCD
    const setupSpi = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'fz1', type: 'openhw-flipper-zero', attrs: {}, x: 180, y: 140 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setupSpi.ok).toBe(true);

    // Scope to the placed canvas instance (palette thumbnails carry data-thumb-id);
    // the outer #comp-master-* wrapper is position:absolute 0x0, so assert visibility on its inner <svg>.
    const root = page.locator('#comp-master-fz1:not([data-thumb-id])').last();
    const svg = root.locator('svg').first();
    await svg.waitFor({ state: 'visible', timeout: 15000 });
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    expect(box.width).toBeGreaterThan(200);
    expect(box.height).toBeGreaterThan(100);

    await expect(root.locator('text', { hasText: 'FLIPPER ZERO' })).toBeVisible();
    await expect(root.locator('rect[data-flipper-lcd="true"]')).toBeVisible();

    // Verify clickable D-pad OK button and BACK button
    await expect(root.locator('[data-flipper-btn="OK"]')).toBeVisible();
    const backBtn = root.locator('[data-flipper-btn="BACK"]');
    await expect(backBtn).toBeVisible();
    const backBox = await backBtn.boundingBox();
    expect(backBox).not.toBeNull();

    // 1. Start run (exits early once FLIPPER_BTN_LCD_UPDATED arrives, max 80s)
    const verdictPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 80000,
      selectTelemetry: ['fz1'],
      serialNeedle: 'FLIPPER_BTN_LCD_UPDATED',
    }));

    // Wait for compile + WB55 boot + initial SPI1 LCD draw
    await page.waitForFunction(
      () => String(window.OpenHWE2E?.snapshot?.()?.serialText || '').includes('FLIPPER_LCD_DRAWN'),
      null,
      { timeout: 60000 },
    );
    await page.waitForTimeout(400);

    await page.waitForFunction(
      () => {
        const roots = document.querySelectorAll('#comp-master-fz1:not([data-thumb-id])');
        const lastRoot = roots[roots.length - 1];
        const el = lastRoot?.querySelector('g[transform="translate(41, 54)"] path');
        return !!el && (el.getAttribute('d') || '').length > 10;
      },
      null,
      { timeout: 10000 },
    ).catch(() => {});
    const domDiag = await page.evaluate(() => {
      const fzAll = Array.from(document.querySelectorAll('#comp-master-fz1:not([data-thumb-id])'));
      const lcdAll = Array.from(document.querySelectorAll('rect[data-flipper-lcd="true"]'));
      const pathAll = Array.from(document.querySelectorAll('g[transform="translate(41, 54)"] path'));
      return {
        fzCount: fzAll.length,
        lcdCount: lcdAll.length,
        pathCount: pathAll.length,
        pathLens: pathAll.map((p) => (p.getAttribute('d') || '').length),
        telemetry: window.OpenHWE2E?.snapshot?.()?.telemetry || null,
      };
    });
    const pixelPathBefore = await page.evaluate(() => {
      const paths = Array.from(document.querySelectorAll('g[transform="translate(41, 54)"] path'));
      const nonEmpty = paths.find((p) => (p.getAttribute('d') || '').length > 10);
      return nonEmpty?.getAttribute('d') || '';
    });
    await page.screenshot({ path: SCREENSHOT_PATH, animations: 'disabled', timeout: 15000 }).catch(() => {});
    console.log('FLIPPER_ZERO_UI before:', JSON.stringify({ beforeLen: pixelPathBefore.length, domDiag }));
    expect(pixelPathBefore.length).toBeGreaterThan(10);

    // 2. Click BACK button (PC13) while running and verify LCD pixels update
    const freshBackBox = await backBtn.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    expect(freshBackBox.width).toBeGreaterThan(5);
    await page.mouse.move(freshBackBox.x + freshBackBox.width / 2, freshBackBox.y + freshBackBox.height / 2);
    await page.mouse.down();
    await page.waitForFunction(
      () => String(window.OpenHWE2E?.snapshot?.()?.serialText || '').includes('FLIPPER_BTN_LCD_UPDATED'),
      null,
      { timeout: 20000 },
    );
    await page.mouse.up();
    await page.waitForTimeout(600);

    const verdict = await verdictPromise;
    const pixelPathAfter = await page.evaluate(() => {
      const paths = Array.from(document.querySelectorAll('g[transform="translate(41, 54)"] path'));
      const nonEmpty = paths[paths.length - 1];
      return nonEmpty?.getAttribute('d') || '';
    });
    await page.screenshot({ path: SCREENSHOT_AFTER_BTN_PATH, animations: 'disabled', timeout: 15000 }).catch(() => {});
    console.log('FLIPPER_ZERO_UI verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines, 'vramFill:', verdict.liveOop?.fz1?.vramFillPercent, 'beforeLen:', String(pixelPathBefore || '').length, 'afterLen:', String(pixelPathAfter || '').length, 'box:', JSON.stringify(box), 'errors:', JSON.stringify(errors.slice(0, 5)));

    expect(errors).toEqual([]);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('FLIPPER_LCD_DRAWN');
    expect(verdict.serial || '').toContain('FLIPPER_BTN_LCD_UPDATED');
    expect(Number(verdict.liveOop?.fz1?.vramFillPercent ?? 0)).toBeGreaterThan(0);
    expect(String(pixelPathAfter || '').length).toBeGreaterThan(String(pixelPathBefore || '').length);
    expect(pixelPathAfter).not.toBe(pixelPathBefore);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});
