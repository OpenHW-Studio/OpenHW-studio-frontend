import { test, expect } from '@playwright/test';

// Flipper Zero shell: STM32WB55RG + ST7565 128x64 SPI LCD + Pushbutton.
// Verifies WB55 boots on stm32wb55xx.svd, drives ST7565 over SPI1,
// populates VRAM (vramFillPercent > 0), and reacts to a pushbutton press.
const CODE = `#include <Arduino.h>
#include <SPI.h>

// Override P_NUCLEO_WB55RG's weak SystemClock_Config() which switches SYSCLK
// to HSE (WB55 CFGR.SWS bits differ from F4 and time out in stm32_periph_wasm).
extern "C" void SystemClock_Config(void) {}

static const int PIN_CS  = PA4;
static const int PIN_DC  = PB0;
static const int PIN_RST = PB1;
static const int PIN_BTN = PC13;

static void lcdCmd(uint8_t cmd) {
  digitalWrite(PIN_DC, LOW);
  digitalWrite(PIN_CS, LOW);
  SPI.transfer(cmd);
  digitalWrite(PIN_CS, HIGH);
}

static void lcdData(const uint8_t* buf, size_t len) {
  digitalWrite(PIN_DC, HIGH);
  digitalWrite(PIN_CS, LOW);
  for (size_t i = 0; i < len; i++) {
    SPI.transfer(buf[i]);
  }
  digitalWrite(PIN_CS, HIGH);
}

static int lastBtn = HIGH;
static bool btnHandled = false;

void setup() {
  Serial.begin(115200);
  Serial.println("WB55_FLIPPER_READY");

  pinMode(PIN_CS, OUTPUT);
  pinMode(PIN_DC, OUTPUT);
  pinMode(PIN_RST, OUTPUT);
  pinMode(PIN_BTN, INPUT);
  digitalWrite(PIN_CS, HIGH);
  digitalWrite(PIN_DC, LOW);

  digitalWrite(PIN_RST, LOW);
  delay(10);
  digitalWrite(PIN_RST, HIGH);
  delay(10);

  SPI.setMISO(PA6);
  SPI.setSCLK(PA5);
  SPI.setMOSI(PA7);
  SPI.begin();

  lcdCmd(0xAE); // Display OFF
  lcdCmd(0x40); // Start line = 0
  lcdCmd(0xA6); // Normal (non-inverted)
  lcdCmd(0xAF); // Display ON

  // Draw initial Flipper banner into page 0 (columns 0..63)
  lcdCmd(0xB0); // Page 0
  lcdCmd(0x10); // Col hi = 0
  lcdCmd(0x00); // Col lo = 0
  uint8_t pattern[64];
  for (int i = 0; i < 64; i++) {
    pattern[i] = (i & 1) ? 0xAA : 0x55;
  }
  lcdData(pattern, sizeof(pattern));
  Serial.println("ST7565_DRAWN");
}

void loop() {
  int v = digitalRead(PIN_BTN);
  if (v == LOW && lastBtn == HIGH && !btnHandled) {
    btnHandled = true;
    lcdCmd(0xB2); // Page 2
    lcdCmd(0x10);
    lcdCmd(0x00);
    uint8_t bar[32];
    for (int i = 0; i < 32; i++) bar[i] = 0xFF;
    lcdData(bar, sizeof(bar));
    Serial.println("BTN_PRESSED");
  }
  lastBtn = v;
  delay(50);
}
`;

test.describe('Flipper Zero STM32WB55 + ST7565 SPI LCD + Pushbutton', () => {
  test.setTimeout(240000);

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

  test('WB55 initializes ST7565 over SPI, populates VRAM, and responds to button press', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror:${String(e?.message || e)}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console:${m.text()}`); });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });

    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'wb1',  type: 'openhw-stm32wb55', attrs: {}, x: 100, y: 100 },
        { id: 'lcd1', type: 'openhw-st7565',    attrs: {}, x: 340, y: 100 },
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 340, y: 270 },
        { id: 'r1',   type: 'openhw-resistor',   attrs: { value: '10000' }, x: 260, y: 270 },
      ],
      wires: [
        { from: 'wb1:3V3',   to: 'lcd1:VCC' },
        { from: 'wb1:GND.1', to: 'lcd1:GND' },
        { from: 'wb1:PA5',   to: 'lcd1:SCK' },
        { from: 'wb1:PA7',   to: 'lcd1:MOSI' },
        { from: 'wb1:PA4',   to: 'lcd1:CS' },
        { from: 'wb1:PB0',   to: 'lcd1:DC' },
        { from: 'wb1:PB1',   to: 'lcd1:RST' },
        { from: 'wb1:PC13',  to: 'btn1:1l' },
        { from: 'wb1:GND.2', to: 'btn1:2l' },
        { from: 'wb1:3V3',   to: 'r1:p1' },
        { from: 'r1:p2',     to: 'btn1:1l' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdictPromise = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 80000,
      selectTelemetry: ['lcd1', 'btn1'],
      serialNeedle: 'BTN_PRESSED',
      telemetryMode: 'detail',
    }));

    // Wait for compile + boot + initial ST7565 draw before pressing the button
    await page.waitForFunction(
      () => String(window.OpenHWE2E?.snapshot?.()?.serialText || '').includes('ST7565_DRAWN'),
      null,
      { timeout: 60000 },
    );

    await page.locator('#comp-master-btn1').scrollIntoViewIfNeeded().catch(() => {});
    const boxes = await page.locator('#comp-master-btn1 .btn-wrapper').evaluateAll((els) =>
      els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    const b = boxes.reduce((a, c) => (c.x > a.x ? c : a));
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.waitForFunction(
      () => String(window.OpenHWE2E?.snapshot?.()?.serialText || '').includes('BTN_PRESSED'),
      null,
      { timeout: 15000 },
    ).catch(() => {});
    await page.mouse.up();

    const verdict = await verdictPromise;
    console.log('FLIPPER_WB55 verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines, 'errors:', JSON.stringify(errors.slice(0, 5)));
    console.log('FLIPPER_WB55 serial:', String(verdict.serial || '').slice(0, 400));

    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('WB55_FLIPPER_READY');
    expect(verdict.serial || '').toContain('ST7565_DRAWN');
    expect(verdict.serial || '').toContain('BTN_PRESSED');

    const lcdEntry = Array.isArray(verdict.telemetry) ? verdict.telemetry.find((t) => t?.id === 'lcd1') : null;
    const lcdTelemetry = verdict.liveOop?.lcd1 || lcdEntry?.custom || lcdEntry || {};
    const fill = Number(lcdTelemetry.vramFillPercent ?? 0);
    console.log('FLIPPER_WB55 lcdTelemetry:', JSON.stringify(lcdTelemetry));
    expect(fill).toBeGreaterThan(0);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
