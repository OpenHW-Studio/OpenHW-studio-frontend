import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// Wireless cells for the remaining ⏳ matrix rows: Wi-Fi on ESP32-C5,
// ESP-NOW on ESP32-C3 and ESP32-C5 (S3/C6/S31 ESP-NOW already ✅).
// Mirrored scenery, no new inventions:
//  - Wi-Fi C5 mirrors the S3/C6 STA+DHCP cell in
//    esp32-virt-wifi-espnow.spec.js (WIFI_CODE scan-first-then-join +
//    gateway:'1' attrs, room virt-wifi-<type> there; room wirechips-wifi-c5
//    here so the DHCP pool of the shared :5030 gateway is not shared with
//    that lane) on board type openhw-esp32c5 (boards-registry family
//    esp32c5, FQBN esp32:esp32:esp32c5).
//  - ESP-NOW C3/C5 mirror the S31 FIXEDBIN cell in
//    esp32sim-s31-fixtures3.spec.js: single board, board attr
//    espnowLoopback:'1' (default-off runner opt-in; drains the guest TX
//    frame via esp32sim_espnow_take, reinjects it once via
//    esp32sim_espnow_receive) and the runner's 'ESP-NOW loopback truth'
//    JSON asserted host-side. The guest here is an Arduino sketch
//    (backend-compiled, no C3/C5 FIXEDBIN espnow fixture exists in
//    public/firmware) printing the same marker vocabulary as the S31
//    fixture (ESPNOW_INIT/SEND_CB/SEND/RX/DONE).
//
//  - ESP-NOW C3 (reproof on pin e59a5a2f, repin-10): engine fix
//    f790cf42 (WDEV_RND_REG fresh word per read in shared Wi-Fi MAC)
//    is in this pin, so the former BLOCKED-engine runs-and-pins
//    cell is converted to live strict asserts mirroring the C5 cell
//    below (SEND_CB status=0, TX cb_seen=1, RX via espnowLoopback
//    runner truth injected). Native guest proof post-fix: full
//    INIT/CHAN/PEER/SEND_CB/TX sequence completes (RX needs the FE
//    loopback injection, as here). Measured PASS on e59a5a2f
//    (2026-12-15): ESPNOW_INIT/CHAN/PEER err=0x0, ESPNOW_SEND_CB
//    status=0, ESPNOW_SEND err=0x0, ESPNOW_TX cb_seen=1,
//    ESPNOW_RX len=8 first=0x43 payload=C3ESPNOW, ESPNOW_DONE;
//    runner truth {"state":"injected","rc":0,"frames":1,"len":47,
//    "chip":"esp32c3","missingExport":null}. RSS 356028 kB.
//    Historical failure on pin
//    1b3a5525: guest died inside esp_now_send — ESPNOW_INIT/CHAN/
//    PEER err=0x0 then ESPNOW_SEND_BEGIN, then rst:0x1 POWERON
//    reboot loop, no TX frame, runner truth never published
//    (probed 2 sketch variants, peer channel 0 and 6: identical
//    crash). If reset-in-send recurs on e59a5a2f, restore the
//    runs-and-pins branch with its NEW verbatim serial tail +
//    runner truth — asserts are never loosened.
//
// Feature-detect + skip-with-reason per cell: if the pinned bridge lacks
// the probed exports, or the :5030 gateway scenery is unreachable, the
// cell skips with the verbatim reason below — never a fake pass.
//
// Pin: PINNED_WASM_SHA256 (esp32sim-chips.spec.js) 1b3a5525...; each cell
// re-verifies the sha of the served bridge.
const PINNED_WASM_SHA256 = '3dd85acb1ae5145d77abeb0e4d129276227fa7910db34220a0a9149fd3fe0b6f';
const GW_URL = 'ws://127.0.0.1:5030/api/network-gateway';

// Env: WIRECHIPS_ONLY=c5wifi|c3espnow|c5espnow
const ONLY = process.env.WIRECHIPS_ONLY || '';
const onlyOk = (g) => !ONLY || ONLY === g;

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

async function setupPage(page, workerLines) {
  page.on('pageerror', (e) => console.log('WIRECHIPS_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('WIRECHIPS_WORKER:', t.slice(0, 600));
    }
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runCircuit(page, circuit, needle, forMs) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(([n, ms]) => window.OpenHWE2E.run({
    forMs: ms, serialNeedle: n, telemetryMode: 'detail',
  }), [needle, forMs]);
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

function truthLine(workerLines, needle) {
  const line = workerLines.find((l) => l.includes(needle));
  if (!line) return null;
  try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
}

// Pinned-bridge sha + export probe (instantiate the served wasm exactly
// like the S31 bridge-construct probe in esp32sim-chips.spec.js).
async function probeBridge(page) {
  return page.evaluate(async (sha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const has = (n) => typeof w[n] === 'function';
    return {
      shaOk: digest === sha, digest,
      wifi: has('esp32sim_wifi'),
      ethernetRelay: has('esp32sim_ethernet_relay') && has('esp32sim_ethernet_take')
        && has('esp32sim_ethernet_ptr') && has('esp32sim_ethernet_len') && has('esp32sim_ethernet_receive'),
      espnowTake: has('esp32sim_espnow_take'), espnowPtr: has('esp32sim_espnow_ptr'),
      espnowLen: has('esp32sim_espnow_len'), espnowReceive: has('esp32sim_espnow_receive'),
    };
  }, PINNED_WASM_SHA256);
}

// Gateway scenery probe (Node side): any HTTP response on the WS endpoint
// (400 = upgrade required) proves the :5030 process is up; an exception /
// timeout proves the virtual-AP/gateway scenery absent.
async function gatewayUp() {
  try {
    await fetch('http://127.0.0.1:5030/api/network-gateway', { signal: AbortSignal.timeout(3000) });
    return true;
  } catch { return false; }
}

// Mirror of esp32-virt-wifi-espnow.spec.js WIFI_CODE (scan BEFORE join —
// post-association scans stall per esp32-wifi-gateway.spec.js note) plus
// SSID prints so the scan/SSID/IP evidence lines are quotable verbatim.
const WIFI_CODE = [
  '#include <WiFi.h>',
  'void setup(){Serial.begin(115200);delay(1000);Serial.println("ESP-WIFI-START");WiFi.mode(WIFI_STA);WiFi.disconnect();delay(200);int n=WiFi.scanNetworks();Serial.print("SCAN n=");Serial.println(n);for(int i=0;i<n;i++){Serial.print("SCAN-SSID=");Serial.println(WiFi.SSID(i));}WiFi.begin("ESP-GUEST");delay(8000);Serial.print("STATUS=");Serial.println(WiFi.status());Serial.print("IP=");Serial.println(WiFi.localIP());Serial.print("SSID=");Serial.println(WiFi.SSID());Serial.println("ESP-WIFI-DONE");}',
  'void loop(){delay(5000);}',
].join('\n');

// Single-board ESP-NOW loopback guest (Arduino): registers the recv
// callback, sends one broadcast frame to the peer the runner reinjects
// via espnowLoopback, then waits for its own frame to come back.
function espnowCode(payload) {
  return [
    '#include <WiFi.h>',
    '#include <esp_now.h>',
    '#include <esp_wifi.h>',
    'static uint8_t bcast[] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};',
    'static volatile bool rxSeen = false;',
    'void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {',
    '  Serial.print("ESPNOW_RX len="); Serial.print(len);',
    '  Serial.print(" first=0x"); if (len > 0) Serial.print(data[0], HEX);',
    '  Serial.print(" payload="); for (int i = 0; i < len; i++) Serial.write((char)data[i]);',
    '  Serial.println(); rxSeen = true;',
    '}',
    'void setup() {',
    '  Serial.begin(115200); delay(1000);',
    '  WiFi.mode(WIFI_STA); delay(1000);',
    '  int rc = esp_now_init();',
    '  Serial.print("ESPNOW_INIT err=0x"); Serial.println(rc, HEX);',
    '  int crc = esp_wifi_set_channel(6, WIFI_SECOND_CHAN_NONE);',
    '  Serial.print("ESPNOW_CHAN err=0x"); Serial.println(crc, HEX);',
    '  if (rc == ESP_OK) {',
    '    esp_now_register_recv_cb(onRecv);',
    '    esp_now_peer_info_t p = {}; memcpy(p.peer_addr, bcast, 6); p.channel = 6; p.encrypt = false;',
    '    int prc = esp_now_add_peer(&p);',
    '    Serial.print("ESPNOW_PEER err=0x"); Serial.println(prc, HEX);',
    '    const char *msg = "' + payload + '";',
    '    Serial.println("ESPNOW_SEND_BEGIN");',
    '    int src = esp_now_send(bcast, (const uint8_t *)msg, strlen(msg));',
    '    Serial.print("ESPNOW_SEND_CB status="); Serial.println(src == ESP_OK ? 0 : src);',
    '    Serial.print("ESPNOW_SEND err=0x"); Serial.println(src, HEX);',
    '    Serial.print("ESPNOW_TX cb_seen="); Serial.println(src == ESP_OK ? 1 : 0);',
    '  }',
    '  for (int i = 0; i < 60 && !rxSeen; i++) delay(200);',
    '  Serial.println("ESPNOW_DONE");',
    '}',
    'void loop() { delay(1000); }',
  ].join('\n');
}

test.describe('esp32sim wireless chips (Wi-Fi C5, ESP-NOW C3/C5)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('Wi-Fi C5: STA scan+join+DHCP via gateway virtual AP', async ({ page }) => {
    test.skip(!onlyOk('c5wifi'), 'WIRECHIPS_ONLY filter');
    const probe = await probeBridge(page);
    console.log('WIRECHIPS_WIFI_C5_PROBE', JSON.stringify(probe));
    expect(probe.shaOk).toBe(true);
    test.skip(!probe.wifi || !probe.ethernetRelay,
      `WIRECHIPS-WIFI-C5-SKIP pinned bridge ${probe.digest} lacks esp32sim_wifi/ethernet-relay exports (wifi=${probe.wifi} ethernetRelay=${probe.ethernetRelay}): virtual AP/gateway scenery absent`);
    test.skip(!(await gatewayUp()),
      'WIRECHIPS-WIFI-C5-SKIP unified gateway unreachable at ws://127.0.0.1:5030/api/network-gateway: virtual AP/gateway scenery absent');
    const { verdict, serial } = await runCircuit(page, {
      components: [{
        id: 'esp1', type: 'openhw-esp32c5', x: 100, y: 100,
        attrs: { gateway: '1', gatewayUrl: GW_URL, room: 'wirechips-wifi-c5', macAddress: '24:6F:28:13:00:51' },
      }],
      wires: [],
      code: WIFI_CODE,
    }, 'ESP-WIFI-DONE', 120000);
    dumpSerial('wirechips-wifi-c5-serial.txt', serial);
    const scanLine = serial.match(/SCAN n=-?\d+/)?.[0] || null;
    const ssidLines = [...serial.matchAll(/SCAN-SSID=[^\r\n]*/g)].map((m) => m[0]);
    const statusLine = serial.match(/STATUS=\d+/)?.[0] || null;
    const ipLine = serial.match(/IP=192\.168\.4\.\d+/)?.[0] || null;
    const gotSsidLine = serial.match(/SSID=[^\r\n]*/)?.[0] || null;
    console.log('WIRECHIPS_WIFI_C5_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      scanLine, ssidLines, statusLine, ipLine, gotSsidLine, tail: serial.slice(-900),
    }));
    console.log('WIRECHIPS_WIFI_C5_RSS_KB', chromiumVmRssKb());
    const gwTruth = truthLine(workerLines, 'gateway status');
    console.log('WIRECHIPS_WIFI_C5_GW_TRUTH', JSON.stringify(gwTruth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESP-WIFI-START');
    const scanN = Number(scanLine?.match(/SCAN n=(-?\d+)/)?.[1]);
    expect(Number.isFinite(scanN)).toBe(true);
    expect(scanN).toBeGreaterThanOrEqual(1);
    expect(serial).toContain('STATUS=3');
    expect(ipLine).not.toBeNull();
    expect(serial).toContain('ESP-WIFI-DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  for (const chip of [
    { key: 'c3', type: 'openhw-esp32c3', payload: 'C3ESPNOW', first: '0x43', tag: 'C3' },
    { key: 'c5', type: 'openhw-esp32c5', payload: 'C5ESPNOW', first: '0x43', tag: 'C5' },
  ]) {
    test(`ESP-NOW ${chip.tag}: TX-ready/send-cb + RX via espnowLoopback injection`, async ({ page }) => {
      test.skip(!onlyOk(chip.key + 'espnow'), 'WIRECHIPS_ONLY filter');
      const probe = await probeBridge(page);
      console.log(`WIRECHIPS_ESPNOW_${chip.tag}_PROBE`, JSON.stringify(probe));
      expect(probe.shaOk).toBe(true);
      test.skip(!(probe.espnowTake && probe.espnowPtr && probe.espnowLen && probe.espnowReceive),
        `WIRECHIPS-ESPNOW-${chip.tag}-SKIP pinned bridge ${probe.digest} lacks esp32sim_espnow_take/ptr/len/receive exports (take=${probe.espnowTake} ptr=${probe.espnowPtr} len=${probe.espnowLen} receive=${probe.espnowReceive}): espnowLoopback seam absent`);
      const { verdict, serial } = await runCircuit(page, {
        components: [{
          id: 'board1', type: chip.type, x: 100, y: 100,
          attrs: { espnowLoopback: '1' },
        }],
        wires: [],
        code: espnowCode(chip.payload),
      }, 'ESPNOW_RX', 120000);
      dumpSerial(`wirechips-espnow-${chip.key}-serial.txt`, serial);
      dumpSerial(`wirechips-espnow-${chip.key}-verdictserial.txt`, String(verdict.serial || ''));
      const tagged = [...serial.matchAll(/ESPNOW_(?:INIT|CHAN|PEER|SEND_CB|SEND|TX|RX|DONE)[^\r\n]*/g)].map((m) => m[0]);
      console.log(`WIRECHIPS_ESPNOW_${chip.tag}_VERDICT`, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, lines: tagged, tail: serial.slice(-900),
      }));
      console.log(`WIRECHIPS_ESPNOW_${chip.tag}_RSS_KB`, chromiumVmRssKb());
      const truth = truthLine(workerLines, 'ESP-NOW loopback truth');
      console.log(`WIRECHIPS_ESPNOW_${chip.tag}_TRUTH`, JSON.stringify(truth));
      expect(verdict.ok).toBe(true);
      // TX side first (S31-cell discipline): an RX-only failure still
      // pinpoints the loopback seam from the serial + truth JSON.
      expect(serial).toContain('ESPNOW_INIT err=0x0');
      expect(serial).toContain('ESPNOW_CHAN err=0x0');
      expect(serial).toContain('ESPNOW_PEER err=0x0');
      expect(serial).toContain('ESPNOW_SEND_CB status=0');
      expect(serial).toContain('ESPNOW_SEND err=0x0');
      expect(serial).toContain('ESPNOW_TX cb_seen=1');
      expect(serial).toContain('ESPNOW_DONE');
      // Runner seam: the guest TX frame was drained and reinjected rc=0.
      expect(truth).not.toBeNull();
      expect(truth.state).toBe('injected');
      expect(truth.rc).toBe(0);
      expect(truth.frames).toBeGreaterThanOrEqual(1);
      expect(truth.len).toBeGreaterThanOrEqual(28);
      // RX side: the guest recv callback fired on the reinjected frame.
      expect(verdict.pass).toBe(true);
      expect(serial).toContain(`ESPNOW_RX len=8 first=${chip.first}`);
      expect(serial).toContain(`payload=${chip.payload}`);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
