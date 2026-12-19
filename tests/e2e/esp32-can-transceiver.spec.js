import { test, expect } from '@playwright/test';

// ESP32 TWAI (CAN 2.0) wired with openhw-can-transceiver (channel: 'TWAI', variant: 'SN65HVD230').
// Uses esp32sc-runner's built-in virtual peer (canPeer: 1) injecting 0x123 DEADBEEF
// while the v1 openhw-can-transceiver component is mounted and wired on GPIO21/GPIO22.
test.describe('ESP32 TWAI + openhw-can-transceiver', () => {
  test.setTimeout(600000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
      const server = ws.connectToServer();
      server.onMessage((msg) => {
        if (/"type":"(update|full-reload)"/.test(String(msg))) return;
        ws.send(msg);
      });
    });
  });

  test('receives virtual peer CAN frame with openhw-can-transceiver wired', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: { canPeer: 1 }, x: 100, y: 100 },
        { id: 'can1', type: 'openhw-can-transceiver', attrs: { channel: 'TWAI', variant: 'SN65HVD230' }, x: 460, y: 120 },
      ],
      wires: [
        { from: 'esp1:3V3', to: 'can1:VCC' },
        { from: 'esp1:GND.1', to: 'can1:GND' },
        { from: 'esp1:21', to: 'can1:TX' },
        { from: 'esp1:22', to: 'can1:RX' },
      ],
      code: '#include "driver/twai.h"\nvoid setup(){Serial.begin(115200);Serial.println("CAN_READY");twai_general_config_t g=TWAI_GENERAL_CONFIG_DEFAULT((gpio_num_t)21,(gpio_num_t)22,TWAI_MODE_NORMAL);twai_timing_config_t t=TWAI_TIMING_CONFIG_500KBITS();twai_filter_config_t f=TWAI_FILTER_CONFIG_ACCEPT_ALL();if(twai_driver_install(&g,&t,&f)==ESP_OK){Serial.println("CAN_DRV_OK");}if(twai_start()==ESP_OK){Serial.println("CAN_START_OK");}}\nvoid loop(){twai_message_t m;if(twai_receive(&m,pdMS_TO_TICKS(100))==ESP_OK){Serial.print("CAN_RX:id=");Serial.print(m.identifier);Serial.print(",dlc=");Serial.print(m.data_length_code);Serial.print(",b0=");Serial.println(m.data[0]);}delay(200);}\n',
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'CAN_START_OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('ESP32_CAN_TRANSCEIVER reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('ESP32_CAN_TRANSCEIVER serial:', JSON.stringify((verdict.serial || '').slice(0, 300)));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('CAN_RX:id=291');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});

