import { test, expect } from '@playwright/test';

// Discovery F407 bxCAN wired to openhw-can-transceiver (CAN1 / TJA1050).
// Verifies F407 CAN1 loopback alongside the v1 openhw-can-transceiver model.
const CODE = '#include <Arduino.h>\n#define CAN1_BASE 0x40006400UL\n#define CAN_MCR   (*(volatile uint32_t*)(CAN1_BASE+0x00))\n#define CAN_MSR   (*(volatile uint32_t*)(CAN1_BASE+0x04))\n#define CAN_TSR   (*(volatile uint32_t*)(CAN1_BASE+0x08))\n#define CAN_RF0R  (*(volatile uint32_t*)(CAN1_BASE+0x0C))\n#define CAN_BTR   (*(volatile uint32_t*)(CAN1_BASE+0x1C))\n#define CAN_TI0R  (*(volatile uint32_t*)(CAN1_BASE+0x180))\n#define CAN_TDT0R (*(volatile uint32_t*)(CAN1_BASE+0x184))\n#define CAN_TDL0R (*(volatile uint32_t*)(CAN1_BASE+0x188))\n#define CAN_TDH0R (*(volatile uint32_t*)(CAN1_BASE+0x18C))\n#define CAN_RI0R  (*(volatile uint32_t*)(CAN1_BASE+0x1B0))\n#define CAN_RDT0R (*(volatile uint32_t*)(CAN1_BASE+0x1B4))\n#define CAN_RDL0R (*(volatile uint32_t*)(CAN1_BASE+0x1B8))\n#define CAN_RDH0R (*(volatile uint32_t*)(CAN1_BASE+0x1BC))\n#define CAN_FMR   (*(volatile uint32_t*)(CAN1_BASE+0x200))\n#define CAN_FS1R  (*(volatile uint32_t*)(CAN1_BASE+0x20C))\n#define CAN_FA1R  (*(volatile uint32_t*)(CAN1_BASE+0x21C))\n#define CAN_F0R1  (*(volatile uint32_t*)(CAN1_BASE+0x240))\n#define CAN_F0R2  (*(volatile uint32_t*)(CAN1_BASE+0x244))\n#define RCC_APB1ENR (*(volatile uint32_t*)0x40023840UL)\n\nstatic bool canOk = false;\n\nstatic bool canInit() {\n  RCC_APB1ENR |= (1UL<<25);\n  CAN_MCR &= ~(1UL<<1);\n  CAN_MCR |= 0x1;\n  unsigned long to = 0;\n  while (!(CAN_MSR & 0x1) && ++to < 200000) {}\n  if (!(CAN_MSR & 0x1)) return false;\n  CAN_BTR = (1UL<<31)|(1UL<<30)|(2UL<<20)|(11UL<<16)|3UL;\n  CAN_FMR |= 0x1;\n  CAN_FS1R |= 0x1;\n  CAN_F0R1 = (0x123UL<<21)|0x123UL; CAN_F0R2 = 0xFFE00000UL;\n  CAN_FA1R |= 0x1;\n  CAN_FMR &= ~0x1;\n  CAN_MCR &= ~0x1;\n  to = 0;\n  while ((CAN_MSR & 0x1) && ++to < 200000) {}\n  return !(CAN_MSR & 0x1);\n}\n\nvoid setup() {\n  Serial.begin(9600);\n  Serial.println("CAN_READY");\n  canOk = canInit();\n  Serial.println(canOk ? "CAN_INIT_OK" : "CAN_INIT_FAIL");\n}\n\nvoid loop() {\n  if (!canOk) { delay(2000); return; }\n  unsigned long to = 0;\n  while (!(CAN_TSR & (1UL<<26)) && ++to < 200000) {}\n  CAN_TI0R = (0x123UL<<21);\n  CAN_TDT0R = 8;\n  CAN_TDL0R = 0x03020100UL; CAN_TDH0R = 0x07060504UL;\n  CAN_TI0R |= 0x1;\n  to = 0;\n  while (!(CAN_TSR & 0x1) && ++to < 500000) {}\n  bool txok = (CAN_TSR & 0x1) != 0;\n  CAN_TSR = 0x1;\n  to = 0;\n  while (!(CAN_RF0R & 0x3) && ++to < 500000) {}\n  bool rxok = (CAN_RF0R & 0x3) != 0;\n  uint32_t id = 0, dlc = 0, d0 = 0, d1 = 0;\n  if (rxok) {\n    id = (CAN_RI0R>>21)&0x7FF;\n    dlc = CAN_RDT0R & 0xF;\n    d0 = CAN_RDL0R; d1 = CAN_RDH0R;\n    CAN_RF0R |= (1UL<<5);\n  }\n  Serial.print("CAN_LOOP TX:");\n  Serial.print(txok ? 1 : 0);\n  Serial.print(" RX:");\n  Serial.print(rxok ? 1 : 0);\n  Serial.print(" ID:");\n  Serial.print(id, HEX);\n  Serial.print(" DLC:");\n  Serial.print(dlc);\n  Serial.print(" D0:");\n  Serial.print(d0, HEX);\n  Serial.print(" D1:");\n  Serial.println(d1, HEX);\n  delay(2000);\n}\n';

test.describe('F407 bxCAN + openhw-can-transceiver', () => {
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

  test('Discovery F407 with openhw-can-transceiver loops CAN frame', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror:${String(e?.message || e)}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console:${m.text()}`); });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 100, y: 100 },
        { id: 'can1', type: 'openhw-can-transceiver', attrs: { channel: 'CAN1', variant: 'TJA1050' }, x: 460, y: 120 },
      ],
      wires: [
        { from: 'f41:5V', to: 'can1:VCC' },
        { from: 'f41:GND.1', to: 'can1:GND' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'CAN_LOOP', telemetryMode: 'detail',
    }));
    console.log('F4CAN_TRANSCEIVER verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines, 'errors:', JSON.stringify(errors.slice(0, 5)));
    console.log('F4CAN_TRANSCEIVER serial:', String(verdict.serial || '').slice(0, 400));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toMatch(/CAN_LOOP TX:1 RX:1 ID:123 DLC:8 D0:3020100 D1:7060504/);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
