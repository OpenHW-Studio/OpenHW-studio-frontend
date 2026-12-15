import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S3 guest-as-host USB cell: guest firmware runs the DWC2 host
// scheduler (IDF usb_host via the Arduino-ESP32 3.3.10 core libs — there is
// NO Arduino USBHost wrapper library; the sketch calls the IDF C API
// directly) against a virtual downstream CDC gadget
// (`openhw-usb-cdc-gadget`, emulator repo) placed on the canvas.
//
// ENGINE SEAM (updated for pin f09555bf, 2026-12-14 sweep): the pinned
// wasm bridge now exports `esp32sim_usb_host_peer_attach(emu, vid, pid,
// mps0, speed)` (also as `esp32sim_bridge_usb_host_peer_attach`), which
// installs a Rust-side CDC gadget peer (`CdcGadgetPeer`, the port of the
// JS openhw-usb-cdc-gadget token model) behind the chip's DWC2 host port
// via `SocBus::set_usb_host_peer` — accepted on S3/S31/P4, refused on
// classic/C3 (wasm/src/host_bridge.rs). The runner's startUsbHostDevice
// resolves the placed gadget's VID/PID from its describe() (else board
// attrs, else 0x303a/0x4001) and calls the export; the data path is the
// engine's Rust peer, so the JS gadget component supplies identity only
// (its rxCount stays 0 by design — asserted from guest serial instead).
// On older pins without the export the same runner publishes the honest
// `blocked-missing-export` diag naming it (the previous proof on
// a4f5f315); this spec now asserts the enumeration target values from
// that diag era: USBHOST_ENUM:303a:4001 + USBHOST_ECHO:USBHOSTCELL42.
//
// WHAT THIS SPEC PROVES:
//  1. The guest firmware compiles+links on the normal backend route
//     (spiked locally 2026-12-14: arduino-cli esp32:esp32:esp32s3,
//     329,183 bytes) and boots: S3_USBHOST_READY, usb_host_install +
//     client_register succeed inside the emulator (USBHOST_INSTALL:0 /
//     USBHOST_CLIENT:0).
//  2. The guest DWC2 host enumerates the virtual gadget
//     (USBHOST_ENUM:303a:4001), claims CDC interfaces and echoes the
//     bulk payload (USBHOST_ECHO:USBHOSTCELL42) — guest-printed truth,
//     never faked.
//  3. The runner publishes `[Esp32ScRunner] USB host-device truth`
//     with state='attached', attachRc=0 and the gadget VID/PID,
//     mirrored on the board instance `usbHost` state.
const CODE = [
  '// ESP32-S3 guest-as-host spike: IDF usb_host (via Arduino core 3.3.10 libs)',
  '// enumerates a downstream CDC gadget, writes a payload, reads the echo.',
  '#include <Arduino.h>',
  'extern "C" {',
  '#include "usb/usb_host.h"',
  '#include "usb/usb_types_stack.h"',
  '#include "esp_rom_sys.h"',
  '}',
  '',
  'static usb_host_client_handle_t gClient = nullptr;',
  'static bool gNoDevicePrinted = false;',
  'static uint32_t gBootMs = 0;',
  '',
  'static void IRAM_ATTR onTransferDone(usb_transfer_t *t) {',
  '  if (!t) return;',
  '  if (t->status == USB_TRANSFER_STATUS_COMPLETED) {',
  '    // context: 1 = control (line coding), 2 = bulk in (echo payload)',
  '    int ctx = (int)(intptr_t)t->context;',
  '    if (ctx == 2) {',
  '      char buf[65];',
  '      int n = t->actual_num_bytes < 64 ? t->actual_num_bytes : 64;',
  '      memcpy(buf, t->data_buffer, n);',
  '      buf[n] = 0;',
  '      Serial.printf("USBHOST_ECHO:%s\\n", buf);',
  '    } else {',
  '      Serial.printf("USBHOST_CTRL_DONE ctx=%d bytes=%d\\n", ctx, (int)t->actual_num_bytes);',
  '    }',
  '  } else {',
  '    Serial.printf("USBHOST_XFER_ERR status=%d ctx=%d\\n", (int)t->status, (int)(intptr_t)t->context);',
  '  }',
  '}',
  '',
  'static void onClientEvent(const usb_host_client_event_msg_t *msg, void *arg) {',
  '  (void)arg;',
  '  if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) {',
  '    Serial.printf("USBHOST_NEW_DEV addr=%d\\n", msg->new_dev.address);',
  '  } else if (msg->event == USB_HOST_CLIENT_EVENT_DEV_GONE) {',
  '    Serial.println("USBHOST_DEV_GONE");',
  '  }',
  '}',
  '',
  'static usb_transfer_t *allocXfer(size_t bufSize, int ctx, uint8_t epAddr, usb_device_handle_t dev, int numBytes) {',
  '  usb_transfer_t *t = nullptr;',
  '  if (usb_host_transfer_alloc(bufSize, 0, &t) != ESP_OK || !t) return nullptr;',
  '  t->callback = onTransferDone;',
  '  t->context = (void *)(intptr_t)ctx;',
  '  t->device_handle = dev;',
  '  t->bEndpointAddress = epAddr;',
  '  t->num_bytes = numBytes;',
  '  return t;',
  '}',
  '',
  'static void tryUseDevice(uint8_t addr) {',
  '  usb_device_handle_t dev = nullptr;',
  '  if (usb_host_device_open(gClient, addr, &dev) != ESP_OK || !dev) {',
  '    Serial.println("USBHOST_OPEN_FAIL");',
  '    return;',
  '  }',
  '  const usb_device_desc_t *dd = nullptr;',
  '  if (usb_host_get_device_descriptor(dev, &dd) == ESP_OK && dd) {',
  '    Serial.printf("USBHOST_ENUM:%04x:%04x\\n", dd->idVendor, dd->idProduct);',
  '  }',
  '  const usb_config_desc_t *cd = nullptr;',
  '  if (usb_host_get_active_config_descriptor(dev, &cd) != ESP_OK || !cd) {',
  '    Serial.println("USBHOST_NO_ACTIVE_CONFIG");',
  '    usb_host_device_close(gClient, dev);',
  '    return;',
  '  }',
  '  // Walk descriptors: CDC comm iface 0, data iface 1, bulk OUT 0x01 / IN 0x81.',
  '  uint8_t outEp = 0, inEp = 0;',
  '  int ifaceClass = -1;',
  '  const uint8_t *p = (const uint8_t *)cd;',
  '  int remaining = cd->wTotalLength;',
  '  while (remaining >= 2) {',
  '    int len = p[0], type = p[1];',
  '    if (len < 2 || len > remaining) break;',
  '    if (type == 4 && len >= 9) ifaceClass = p[5];',
  '    if (type == 5 && len >= 7 && ifaceClass == 0x0a) {',
  '      uint8_t epAddr = p[2], attrs = p[3];',
  '      if ((attrs & 3) == 2 && (epAddr & 0x80)) inEp = epAddr & 0x7f;',
  '      if ((attrs & 3) == 2 && !(epAddr & 0x80)) outEp = epAddr & 0x7f;',
  '    }',
  '    p += len; remaining -= len;',
  '  }',
  '  Serial.printf("USBHOST_CDC outEp=%d inEp=%d\\n", outEp, inEp);',
  '  usb_host_interface_claim(gClient, dev, 0, 0);',
  '  usb_host_interface_claim(gClient, dev, 1, 0);',
  '',
  '  // SET_LINE_CODING 115200 8N1 (control, OUT data stage 7 bytes).',
  '  {',
  '    usb_transfer_t *t = allocXfer(64, 1, 0, dev, 8 + 7);',
  '    if (t) {',
  '      uint8_t *b = t->data_buffer;',
  '      memset(b, 0, 64);',
  '      b[0] = 0x21; b[1] = 0x20; b[4] = 0; b[5] = 0; b[6] = 7; b[7] = 0;',
  '      uint8_t lc[7] = {0x00, 0xc2, 0x01, 0x00, 0x00, 0x00, 0x08};',
  '      memcpy(b + 8, lc, 7);',
  '      usb_host_transfer_submit_control(gClient, t);',
  '    }',
  '  }',
  '  // Bulk OUT payload, then bulk IN for the echo (submitted after a pump;',
  '  // the gadget queues the echo, so order is preserved on the wire).',
  '  const char *payload = "USBHOSTCELL42";',
  '  int plen = strlen(payload);',
  '  {',
  '    usb_transfer_t *t = allocXfer(64, 3, outEp, dev, plen);',
  '    if (t) {',
  '      memcpy(t->data_buffer, payload, plen);',
  '      usb_host_transfer_submit(t);',
  '    }',
  '  }',
  '  {',
  '    usb_transfer_t *t = allocXfer(64, 2, inEp | 0x80, dev, 64);',
  '    if (t) usb_host_transfer_submit(t);',
  '  }',
  '  Serial.println("USBHOST_SUBMITTED");',
  '}',
  '',
  'void setup() {',
  '  Serial.begin(115200);',
  '  delay(500);',
  '  gBootMs = millis();',
  '  Serial.println("S3_USBHOST_READY");',
  '',
  '  usb_host_config_t cfg = {};',
  '  cfg.skip_phy_setup = false;',
  '  cfg.root_port_unpowered = false;',
  '  cfg.intr_flags = 0;',
  '  cfg.enum_filter_cb = nullptr;',
  '  memset(&cfg.fifo_settings_custom, 0, sizeof(cfg.fifo_settings_custom));',
  '  cfg.peripheral_map = 0;',
  '  esp_err_t err = usb_host_install(&cfg);',
  '  Serial.printf("USBHOST_INSTALL:%d\\n", (int)err);',
  '  if (err != ESP_OK) return;',
  '',
  '  usb_host_client_config_t cconf = {};',
  '  cconf.is_synchronous = false;',
  '  cconf.max_num_event_msg = 4;',
  '  cconf.async.client_event_callback = onClientEvent;',
  '  cconf.async.callback_arg = nullptr;',
  '  err = usb_host_client_register(&cconf, &gClient);',
  '  Serial.printf("USBHOST_CLIENT:%d\\n", (int)err);',
  '}',
  '',
  'static bool gOpened = false;',
  'void loop() {',
  '  // Guest-fix (engine evidence p4-usbhost-guest-2026-12-14): hub',
  '  // debounce/reset/enumeration processing runs ONLY inside',
  '  // usb_host_lib_handle_events(); client_handle_events alone never',
  '  // enumerates. Prescribed pump: lib(20) then client(0).',
  '  if (gClient) {',
  '    usb_host_lib_handle_events(20, nullptr);',
  '    usb_host_client_handle_events(gClient, 0);',
  '  }',
  '  if (!gOpened) {',
  '    uint8_t addrs[4];',
  '    int n = 0;',
  '    if (usb_host_device_addr_list_fill(4, addrs, &n) == ESP_OK && n > 0) {',
  '      gOpened = true;',
  '      tryUseDevice(addrs[0]);',
  '    } else if (!gNoDevicePrinted && millis() - gBootMs > 15000) {',
  '      gNoDevicePrinted = true;',
  '      Serial.println("USBHOST_NO_DEVICE");',
  '    }',
  '  }',
  '  delay(10);',
  '}',
].join('\n');
// Runner-published guest-as-host state, wherever the harness surfaces it
// for the board (publishUsbHostDevice sets { usbHost: {...} }).
function usbHostStateOf(verdict) {
  const live = (verdict.liveOop || {}).board1 || {};
  if (live.usbHost) return live.usbHost;
  if (live.state && live.state.usbHost) return live.state.usbHost;
  const tel = (verdict.telemetry || []).find((t) => t.id === 'board1');
  const st = tel?.details?.state || tel?.details?.metrics?.state || {};
  if (st.usbHost) return st.usbHost;
  if (tel?.details?.usbHost) return tel.details.usbHost;
  return null;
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

test.describe('ESP32-S3 USB host (guest DWC2 host vs virtual CDC gadget)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SC_USBHOST_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('SC_USBHOST_WORKER:', t.slice(0, 600));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  function hostDeviceTruth() {
    const line = workerLines.find((l) => l.includes('USB host-device truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  // One cell body, parameterized by board: S3 and P4 both mount a DWC2
  // host port the pinned bridge can install the peer on
  // (esp32sim_usb_host_peer_attach accepts S3/S31/P4). The P4 variant
  // was left test.skip by sweep-5 under a wrong engine-gap diagnosis;
  // the guest fix above (usb_host_lib_handle_events pump, engine
  // evidence p4-usbhost-guest-2026-12-14) makes both enumerate.
  async function runCell(page, { type, code, readyMarker, tag }) {
    const circuit = ({ type, code }) => window.OpenHWE2E.setupCircuit({
      components: [
        // usbHostDevice:'1' opts into the guest-as-host gadget path.
        { id: 'board1', type, attrs: { usbHostDevice: '1' }, x: 100, y: 100 },
        { id: 'gadget1', type: 'openhw-usb-cdc-gadget', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code,
    });
    const setup = await page.evaluate(circuit, { type, code });
    expect(setup.ok).toBe(true);

    let verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'USBHOST_ECHO:USBHOSTCELL42',
      selectTelemetry: ['board1', 'gadget1'], telemetryMode: 'detail',
    }));
    if (!verdict.serialLines) {
      const compileResult = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
      console.log(`${tag}_RETRY_EMPTY:`, JSON.stringify(compileResult).slice(0, 600));
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(3000);
      await page.evaluate(circuit, { type, code });
      verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'USBHOST_ECHO:USBHOSTCELL42',
        selectTelemetry: ['board1', 'gadget1'], telemetryMode: 'detail',
      }));
    }
    const rssKb = chromiumVmRssKb();
    console.log(`${tag}_RSS_KB:`, rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    console.log(`${tag}_VERDICT:`, JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-1200),
    }));
    console.log(`${tag}_LIVEOOP_BOARD:`, JSON.stringify((verdict.liveOop || {}).board1 || {}).slice(0, 1200));
    console.log(`${tag}_LIVEOOP_GADGET:`, JSON.stringify((verdict.liveOop || {}).gadget1 || {}).slice(0, 600));

    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest booted and the IDF host library installed inside the emulator.
    expect(String(verdict.serial)).toContain(readyMarker);
    expect(String(verdict.serial)).toContain('USBHOST_INSTALL:0');
    expect(String(verdict.serial)).toContain('USBHOST_CLIENT:0');
    // Guest DWC2 host enumerated the virtual gadget and echoed the
    // payload — guest-printed truth from the engine's Rust peer.
    expect(String(verdict.serial)).toContain('USBHOST_ENUM:303a:4001');
    expect(String(verdict.serial)).toContain('USBHOST_ECHO:USBHOSTCELL42');
    expect(String(verdict.serial)).not.toContain('USBHOST_NO_DEVICE');

    // Runner host-device truth line: peer attached via the live export.
    const truth = hostDeviceTruth();
    console.log(`${tag}_TRUTH:`, JSON.stringify(truth));
    expect(truth).not.toBeNull();
    expect(truth.state).toBe('attached');
    expect(truth.attachRc).toBe(0);
    expect(truth.vid).toBe('0x303a');
    expect(truth.pid).toBe('0x4001');

    // Same state mirrored on the board instance when the harness surfaces
    // it; if mirrored, it must agree with the truth line.
    const usbHost = usbHostStateOf(verdict);
    console.log(`${tag}_STATE:`, JSON.stringify(usbHost));
    if (usbHost) {
      expect(usbHost.state).toBe('attached');
      expect(usbHost.attachRc).toBe(0);
    }

    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  }

  test('S3 guest boots IDF usb_host, enumerates the virtual gadget and echoes', async ({ page }) => {
    await runCell(page, {
      type: 'openhw-esp32s3', code: CODE, readyMarker: 'S3_USBHOST_READY', tag: 'SC_USBHOST',
    });
  });

  test('P4 guest boots IDF usb_host, enumerates the virtual gadget and echoes', async ({ page }) => {
    await runCell(page, {
      type: 'openhw-esp32p4',
      code: CODE.replace('S3_USBHOST_READY', 'P4_USBHOST_READY'),
      readyMarker: 'P4_USBHOST_READY', tag: 'SC_USBHOST_P4',
    });
  });
});
