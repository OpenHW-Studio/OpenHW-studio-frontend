import { test, expect } from '@playwright/test';

// W5500 INTn/GPIO21 interrupt-driven ETH path on openhw-pico-eth:
// Wiznet5500lwIP eth(17, SPI, 21) arms a level-low GPIO interrupt on GPIO21
// (no polled handler is registered), so RX frames arrive exclusively via INTn.
const CODE = [
  '#include <W5500lwIP.h>',
  '#include <hardware/irq.h>',
  '#include <hardware/gpio.h>',
  'Wiznet5500lwIP eth(17, SPI, 21);',
  'static uint32_t inteLevelLow(uint32_t pin) {',
  '  return io_bank0_hw->irq_ctrl[0].inte[pin / 8] & (1u << (4 * (pin % 8)));',
  '}',
  'static volatile uint32_t g_irqCount = 0;',
  'static void extraGpioBank0Irq() { g_irqCount++; }',
  'static unsigned long spin_until(unsigned long ms) {',
  '  unsigned long t0 = millis();',
  '  while (millis() - t0 < ms) { }',
  '  return millis();',
  '}',
  'void setup() {',
  '  Serial.begin(115200);',
  '  // Register the shared NVIC counter BEFORE eth.begin() so it observes',
  '  // the INTn/GPIO21 deliveries that happen during DHCP inside begin().',
  '  irq_add_shared_handler(IO_IRQ_BANK0, extraGpioBank0Irq, GPIO_IRQ_CALLBACK_ORDER_PRIORITY);',
  '  spin_until(2000);',
  '  Serial.println("INTN-START");',
  '  bool ok = eth.begin();',
  '  Serial.println(ok ? "ETH-BEGIN-OK" : "ETH-BEGIN-FAIL");',
  '  Serial.print("IRQ-ARMED-PIN21=");',
  '  Serial.println(inteLevelLow(21) ? 1 : 0);',
  '}',
  'static unsigned long last = 0;',
  'static int phase = 0;',
  'void loop() {',
  '  unsigned long now = millis();',
  '  if (now - last > 2000) {',
  '    last = now;',
  '    phase++;',
  '    Serial.print("ETH-TICK conn=");',
  '    Serial.print(eth.connected() ? 1 : 0);',
  '    Serial.print(" ip=");',
  '    Serial.print(eth.localIP());',
  '    Serial.print(" irq=");',
  '    Serial.println((unsigned long)g_irqCount);',
  '    if (eth.connected() && g_irqCount > 0) Serial.println("INTN-DONE");',
  '    if (phase >= 12) Serial.println("INTN-DONE");',
  '  }',
  '  spin_until(500);',
  '}',
].join('\n');

test.describe('Pico-ETH W5500 INTn/GPIO21 interrupt path', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('W5500 INTn/GPIO21 delivers DHCP lease without polling', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.evaluate(() => {
      window.localStorage.setItem('NETWORK_ROOM_CODE', 'w5500intn1');
    });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'eth_intn', type: 'openhw-pico-eth', attrs: { tickMHz: '125' }, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 180000, serialNeedle: 'INTN-DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const serial = verdict.serial || '';
    expect(serial).toContain('ETH-BEGIN-OK');
    expect(serial).toContain('IRQ-ARMED-PIN21=1');
    expect(serial).toContain('ip=192.168.4.');
    const irqMatch = serial.match(/irq=(\d+)/);
    expect(irqMatch).toBeTruthy();
    expect(Number(irqMatch[1])).toBeGreaterThan(0);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
