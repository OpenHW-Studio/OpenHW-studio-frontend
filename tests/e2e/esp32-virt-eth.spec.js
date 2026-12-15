import { test, expect } from '@playwright/test';
import http from 'node:http';

// Virtual-component cell for the ⏳ Ethernet row (classic EMAC, FEATURES.md
// "Ethernet (classic)"): guest EMAC driver (Arduino ETH, LAN8720 PHY model
// in-engine) sends frames through the runner ethernet relay to the unified
// gateway NAT; verdict = host HTTP server on 127.0.0.1:8092 actually
// receives the guest GET and replies, guest prints the reply body.
// Same NAT map as esp32-cam-http-gateway / esp32sc-iot-protocols
// (10.150.211.85 -> 127.0.0.1:8092). Chips: ESP32 + SC (CAM has no EMAC
// breakout in this shell; S31 EMAC is a different sourced subset, no
// guest firmware exists — see report).
//
// Env: VIRT_CHIP=esp32|sc|cam
//
// SWEEP-A2 guest-path audit (2026-12-14): S31 mounts a sourced GMAC ch0
// subset engine-side but there is no guest firmware (no esp32s31 Arduino
// FQBN; esp32s31/firmware has no eth/GMAC fixture), so no S31 cell can
// exist yet. P4: an Arduino ETH.h sketch compiles on the backend
// (esp32p4 FQBN, ETH.begin() DONE probed 2026-12-14) but the engine has
// NO Ethernet/GMAC mount in esp32p4/src at all (no eth module, no GMAC
// registers), so a P4 GMAC cell is blocked engine-side, not guest-side.

const CHIP_ONLY = process.env.VIRT_CHIP || '';
const CHIPS = [
  { key: 'esp32', type: 'openhw-esp32' },
  { key: 'sc', type: 'openhw-esp32sc' },
  // CAM (sweep-a2): same classic EMAC silicon as ESP32/SC under the
  // esp32cam preset; added to re-prove the matrix CAM Ethernet cell.
  { key: 'cam', type: 'openhw-esp32cam' },
].filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

// Guest sketch (inlined in the test below): Arduino-ESP32 ETH.begin(
// ETH_PHY_LAN8720, 0, 5) with default classic RMII pins; link from the
// engine PHY model, DHCP/ARP/TCP via the gateway relay.

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner\] ethernet/.test(t)) console.log('VIRT_ETH_WORKER:', t.slice(0, 300));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

test.describe('virt Ethernet EMAC relay HTTP (ESP32/SC)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of CHIPS) {
    test(`EMAC DHCP+HTTP through gateway on ${chip.type}`, async ({ page }) => {
      let sawPath = '';
      const srv = http.createServer((req, res) => {
        sawPath = req.url;
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('eth-pong');
      });
      await new Promise((r) => srv.listen(8092, '127.0.0.1', r));
      try {
        const setup = await page.evaluate((type) => window.OpenHWE2E.setupCircuit({
          components: [{
            id: 'esp1', type, x: 100, y: 100,
            attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'virt-eth-' + type, macAddress: '24:6F:28:13:00:01', eth: '1' },
          }],
          wires: [],
          code: [
            '#include <ETH.h>',
            '#include <HTTPClient.h>',
            'void setup(){',
            '  Serial.begin(115200); delay(1000);',
            '  Serial.println("ETH-START");',
            '  ETH.begin(ETH_PHY_LAN8720, 0, 23, 18, -1, ETH_CLOCK_GPIO0_IN);',
            '  delay(3000);',
            '  Serial.print("ETH-LINK:"); Serial.println(ETH.linkUp() ? 1 : 0);',
            '  Serial.print("ETH-IP="); Serial.println(ETH.localIP());',
            '  HTTPClient http; http.setTimeout(15000);',
            '  http.begin("http://10.150.211.85:8092/eth-ping");',
            '  int code = http.GET();',
            '  Serial.print("ETH-HTTP:"); Serial.println(code);',
            '  if (code == 200) { Serial.print("ETH-BODY:"); Serial.println(http.getString()); Serial.println("ETH-DONE"); }',
            '  http.end();',
            '}',
            'void loop(){ delay(5000); }',
          ].join('\n'),
        }), chip.type);
        expect(setup.ok).toBe(true);
        const verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 120000, serialNeedle: 'ETH-DONE', telemetryMode: 'detail',
        }));
        console.log('VIRT_ETH', chip.key, JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
          serial: String(verdict.serial || '').slice(0, 700), sawPath,
        }));
        expect(verdict.ok).toBe(true);
        expect(verdict.pass).toBe(true);
        expect(sawPath).toContain('/eth-ping');
        expect(verdict.serial || '').toContain('ETH-LINK:1');
        expect(verdict.serial || '').toMatch(/ETH-IP=(?!0\.0\.0\.0)\d+\.\d+\.\d+\.\d+/);
        expect(verdict.serial || '').toContain('ETH-HTTP:200');
        expect(verdict.serial || '').toContain('ETH-BODY:eth-pong');
      } finally {
        srv.close();
      }
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
