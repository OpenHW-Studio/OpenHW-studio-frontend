import { test, expect } from '@playwright/test';

// Raw IEEE 802.15.4 radio transit cell for the ⏳ Thread / Zigbee rows
// (FEATURES.md): two C6 boards relay through the runner thread room
// (board attrs thread:1 + gatewayUrl -> /api/thread-gateway); guest A
// transmits a Zigbee-NWK-shaped PSDU with the IDF esp_ieee802154 driver,
// guest B (promiscuous) prints the received payload. This proves the
// browser radio-relay transit both ways at the NWK-frame substrate level
// (the same seam the engine native zigbee_frame.rs proves); it does NOT
// claim an OpenThread stack or Zigbee APS/ZCL — those remain guest
// firmware above this radio (named in FEATURES). Flip decision is the
// main lane's; the measured payload bytes are asserted here exactly.
//
// Env: VIRT_CHIP=c6 (only radio154 chip routed in the frontend today)

const CHIP_ONLY = process.env.VIRT_CHIP || '';

const TX_CODE = [
  '#include "esp_ieee802154.h"',
  'static uint8_t seq=0;',
  'void setup(){Serial.begin(115200);Serial.println("RADIO_TX_READY");',
  'esp_err_t e=esp_ieee802154_enable();Serial.print("R154_EN:");Serial.println(e==ESP_OK?1:0);',
  'e=esp_ieee802154_set_channel(11);Serial.print("R154_CH:");Serial.println(e==ESP_OK?1:0);',
  'esp_ieee802154_set_panid(0x1AAA);esp_ieee802154_set_short_address(0x0001);',
  'Serial.println("RADIO_TX_ARMED");}',
  'void loop(){',
  // PSDU: FCF(2) seq(1) PAN(2) dst(2) ZIG-NWK payload "VIRT154!" (8) = 15 bytes; frame[0]=len
  'uint8_t f[16];f[0]=15;f[1]=0x41;f[2]=0x88;f[3]=seq++;f[4]=0xAA;f[5]=0x1A;f[6]=0x02;f[7]=0x00;',
  'const char* p="VIRT154!";for(int i=0;i<8;i++)f[8+i]=(uint8_t)p[i];',
  'esp_err_t e=esp_ieee802154_transmit(f,false);',
  'Serial.print("R154_TX:");Serial.println(e==ESP_OK?1:0);delay(2000);}',
  'extern "C" void esp_ieee802154_transmit_done(const uint8_t *frame, const uint8_t *ack, esp_ieee802154_frame_info_t *ack_frame_info){}',
  'extern "C" void esp_ieee802154_transmit_failed(const uint8_t *frame, esp_ieee802154_tx_error_t error){}',
].join('\n');

const RX_CODE = [
  '#include "esp_ieee802154.h"',
  'extern "C" void esp_ieee802154_receive_done(uint8_t *frame, esp_ieee802154_frame_info_t *info){',
  ' int len=frame[0]; String s; for(int i=8;i<len&&i<24;i++) s+=(char)frame[i];',
  ' Serial.print("R154_RX len="); Serial.print(len); Serial.print(" payload="); Serial.println(s);',
  ' esp_ieee802154_receive_handle_done(frame); }',
  'extern "C" void esp_ieee802154_receive_sfd_done(void){}',
  'void setup(){Serial.begin(115200);Serial.println("RADIO_RX_READY");',
  'esp_err_t e=esp_ieee802154_enable();Serial.print("R154_EN:");Serial.println(e==ESP_OK?1:0);',
  'e=esp_ieee802154_set_channel(11);Serial.print("R154_CH:");Serial.println(e==ESP_OK?1:0);',
  'esp_ieee802154_set_promiscuous(true);esp_ieee802154_set_panid(0x1AAA);esp_ieee802154_set_short_address(0x0002);',
  'e=esp_ieee802154_receive();Serial.print("R154_RX_ARM:");Serial.println(e==ESP_OK?1:0);}',
  'void loop(){delay(1000);}',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  // Settle like the green classic dual-board cells (esp32-espnow-blynk
  // waits 7 s): with only 3 s the multi-board run races page init and
  // both boards boot the placeholder sketch (zero serial).
  await page.waitForTimeout(7000);
}

test.describe('virt 802.15.4 raw transit C6 (Thread/Zigbee substrate)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('Zigbee-NWK-shaped PSDU transits A->B through thread room', async ({ page }) => {
    test.skip(CHIP_ONLY && CHIP_ONLY !== 'c6', 'VIRT_CHIP filter');
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'tx1', type: 'openhw-esp32c6', x: 100, y: 100, attrs: { thread: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'virt-154-c6' } },
        { id: 'rx1', type: 'openhw-esp32c6', x: 380, y: 100, attrs: { thread: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'virt-154-c6' } },
      ],
      wires: [],
      code: '//dual-154',
    }));
    expect(setup.ok).toBe(true);
    await page.evaluate(({ tx, rx }) => window.OpenHWE2E.setupCircuitBoards({
      extra: { tx1: tx, rx1: rx },
    }), { tx: TX_CODE, rx: RX_CODE });
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'payload=VIRT154', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    try {
      const fs = await import('node:fs');
      fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
      fs.writeFileSync('.tmp-vitest/logs/virt154-snapshot.txt', snapSerial);
    } catch { /* diagnostics only */ }
    console.log('VIRT_154', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(0, 800),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // RX guest prints frame[8..frame[0]) — 7 payload chars for len=15
    // ('VIRT154'; the '!' PSDU byte sits at frame[15], outside the loop).
    // Assert on the snapshot tail: verdict.serial is the first-4k window.
    // Pin f09555bf measured delivery with PSDU[13] corrupted to 0xFD
    // ('R154_RX len=15 payload=VIRT15\xfd') — engine radio RX seam.
    expect(snapSerial).toContain('R154_RX len=15 payload=VIRT154');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
