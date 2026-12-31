import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S3 USB-OTG CDC device cell (openhw-esp32s3 on the esp32sim runner).
//
// WHAT THIS PROVES: an Arduino-ESP32 3.x sketch that drives the TinyUSB CDC
// device explicitly (`USBCDC SerialUSB(0)` + `USB.begin()` on the DWC2
// USB-OTG port) enumerates against the RUNNER playing USB host
// (src/worker/runners/esp32sc-runner.ts startUsb/pumpUsb: VBUS on -> port
// reset -> chapter-9 GET_DESCRIPTOR/SET_ADDRESS/SET_CONFIGURATION ->
// CDC SET_LINE_CODING + SET_CONTROL_LINE_STATE(DTR)) and the host's
// bulk-OUT byte `P` (board attr `usbEcho:'P'` — the UART serial-input path
// feeds UART0 only and never reaches a CDC guest) is echoed back on the CDC
// bulk-IN endpoint, which the runner forwards to the serial tap.
//
// COMPILE PATH (spiked 2026-12-13 against backend :5000, POST
// /api/compile/async, FQBN esp32:esp32:esp32s3): OK — arduino-cli 3.3.10
// builds the unguarded USBCDC sketch (376,108 bytes, 28% of 1,310,720;
// ELF links tinyusb + dwc2). This spec therefore rides the normal backend
// compile route like pico-usb.spec.js (no FIXEDBIN fixture needed).
//
// The sketch prints its ready marker on UART `Serial` and its echo ONLY on
// `SerialUSB`, so `USBCDC_ECHO:P` in the browser serial proves the CDC-IN
// leg, not a UART mirror. Enumeration is asserted from runner-published
// state (board instance `usb` object: enumerated/vid/pid/cdcInEp/cdcOutEp),
// corroborated by the runner's `[Esp32ScRunner] USB host truth` console
// line. The `openhw-usb-device` sink is placed as in pico-usb.spec.js; on
// ESP32 the runner publishes to the BOARD instance (the sink's enumState is
// an F4/F1-runner feature), so the sink state is logged, not asserted.
const CODE = [
  '#include "USB.h"',
  'USBCDC SerialUSB(0);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  SerialUSB.begin(115200);',
  '  USB.begin();',
  '  Serial.println("S3_USB_CDC_READY");',
  '}',
  'void loop() {',
  '  if (SerialUSB.available()) {',
  '    int c = SerialUSB.read();',
  '    SerialUSB.print("USBCDC_ECHO:");',
  '    SerialUSB.print((char)c);',
  '    SerialUSB.println();',
  '  }',
  '  delay(20);',
  '}',
].join('\n');

// Runner-published USB state, wherever the harness surfaces it for the
// board: liveOop board state, or the detail-telemetry state mirror.
// publishUsbState() sets { usb: {...} } on the board instance.
function usbStateOf(verdict) {
  const live = (verdict.liveOop || {}).board1 || {};
  if (live.usb) return live.usb;
  if (live.state && live.state.usb) return live.state.usb;
  const tel = (verdict.telemetry || []).find((t) => t.id === 'board1');
  const st = tel?.details?.state || tel?.details?.metrics?.state || {};
  if (st.usb) return st.usb;
  if (tel?.details?.usb) return tel.details.usb;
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

test.describe('ESP32-S3 USB-OTG CDC device (TinyUSB, runner-hosted)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SC_USB_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('SC_USB_WORKER:', t.slice(0, 600));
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

  function hostTruth() {
    const line = workerLines.find((l) => l.includes('USB host truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  test('TinyUSB CDC enumerates (VID/PID/endpoints) and echoes the host byte', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        // usb:'1' opts into the runner USB host (truthyBoardAttr);
        // usbEcho:'P' is sent once as CDC bulk OUT after enumeration.
        { id: 'board1', type: 'openhw-esp32s3', attrs: { usb: '1', usbEcho: 'P' }, x: 100, y: 100 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    let verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'USBCDC_ECHO:P',
      selectTelemetry: ['board1', 'usb1'], telemetryMode: 'detail',
    }));
    // One retry when the attempt never booted (empty serial): the shared
    // backend compile queue can starve the run past its window on a busy
    // box (observed 2026-12-13: serialLines=0, no worker boot line). A
    // booted-but-not-echoing guest is NOT retried — that failure is real.
    if (!verdict.serialLines) {
      const compileResult = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
      console.log('SC_USB_RETRY_EMPTY:', JSON.stringify(compileResult).slice(0, 600));
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(3000);
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type: 'openhw-esp32s3', attrs: { usb: '1', usbEcho: 'P' }, x: 100, y: 100 },
          { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
        ],
        wires: [], code,
      }), CODE);
      verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'USBCDC_ECHO:P',
        selectTelemetry: ['board1', 'usb1'], telemetryMode: 'detail',
      }));
    }
    const rssKb = chromiumVmRssKb();
    console.log('SC_USB_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    console.log('SC_USB_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-800),
    }));
    console.log('SC_USB_LIVEOOP_BOARD:', JSON.stringify((verdict.liveOop || {}).board1 || {}).slice(0, 1200));
    console.log('SC_USB_LIVEOOP_SINK:', JSON.stringify((verdict.liveOop || {}).usb1 || {}).slice(0, 400));
    console.log('SC_USB_TELEMETRY_BOARD:', JSON.stringify(
      (verdict.telemetry || []).find((t) => t.id === 'board1') || null).slice(0, 1200));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest booted on UART and announced itself...
    expect(String(verdict.serial)).toContain('S3_USB_CDC_READY');
    // ...and the CDC-IN echo leg carried the host byte back.
    expect(String(verdict.serial)).toContain('USBCDC_ECHO:P');

    // Runner host-truth console line (set-config completion).
    const truth = hostTruth();
    console.log('SC_USB_HOST:', JSON.stringify(truth));
    expect(truth).not.toBeNull();
    expect(truth.enumerated).toBe(true);
    // Recorded actuals from the first run (2026-12-13): Arduino-ESP32
    // TinyUSB device descriptor VID 0x303a (Espressif), PID 0x1001.
    expect(truth.vid).toBe('0x303a');
    expect(truth.pid).toBe('0x1001');
    expect(truth.cdcInEp).not.toBeNull();
    expect(truth.cdcOutEp).not.toBeNull();
    expect(Number(truth.cdcInEp.addr) & 0x80).toBeTruthy();

    // Same state published on the board instance (liveOop/telemetry) when
    // the harness mirrors board state there; the host-truth line above is
    // the same runner state machine's primary channel (esp32sc-ble
    // precedent). If mirrored, it must agree.
    const usb = usbStateOf(verdict);
    console.log('SC_USB_STATE:', JSON.stringify(usb));
    if (usb) {
      expect(usb.enumerated).toBe(true);
      expect(usb.vidHex || (usb.vid != null ? `0x${Number(usb.vid).toString(16).padStart(4, '0')}` : null)).toBe('0x303a');
      expect(usb.pidHex || (usb.pid != null ? `0x${Number(usb.pid).toString(16).padStart(4, '0')}` : null)).toBe('0x1001');
      expect(usb.cdcInEp).not.toBeNull();
      expect(usb.cdcOutEp).not.toBeNull();
    }

    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });

  // P4 USB-OTG device variant (sweep-a2): same TinyUSB CDC sketch on the
  // esp32p4 FQBN (FlashSize=2M,PartitionScheme=minimal per BOARD_FQBN;
  // backend compile probed DONE 2026-12-14). The runner USB host path is
  // chip-generic (startUsb has no chip gate; attach rc=1 = unsupported),
  // and the engine mounts a DWC2 HS device core on P4. Same exact assert
  // shape as S3 (VID/PID/endpoints + CDC echo) — P4 PID is 0x0002, not
  // S3's 0x1001 (see below); no loosening.
  test('P4 TinyUSB CDC enumerates (VID/PID/endpoints) and echoes the host byte', async ({ page }) => {
    const CODE_P4 = CODE.replace('S3_USB_CDC_READY', 'P4_USB_CDC_READY');
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: { usb: '1', usbEcho: 'P' }, x: 100, y: 100 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code,
    }), CODE_P4);
    expect(setup.ok).toBe(true);

    let verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'USBCDC_ECHO:P',
      selectTelemetry: ['board1', 'usb1'], telemetryMode: 'detail',
    }));
    if (!verdict.serialLines) {
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(3000);
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type: 'openhw-esp32p4', attrs: { usb: '1', usbEcho: 'P' }, x: 100, y: 100 },
          { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
        ],
        wires: [], code,
      }), CODE_P4);
      verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'USBCDC_ECHO:P',
        selectTelemetry: ['board1', 'usb1'], telemetryMode: 'detail',
      }));
    }
    const rssKb = chromiumVmRssKb();
    console.log('SC_USB_P4_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    console.log('SC_USB_P4_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-800),
    }));
    console.log('SC_USB_P4_LIVEOOP_BOARD:', JSON.stringify((verdict.liveOop || {}).board1 || {}).slice(0, 1200));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial)).toContain('P4_USB_CDC_READY');
    expect(String(verdict.serial)).toContain('USBCDC_ECHO:P');

    const truth = hostTruth();
    console.log('SC_USB_P4_HOST:', JSON.stringify(truth));
    expect(truth).not.toBeNull();
    expect(truth.enumerated).toBe(true);
    expect(truth.vid).toBe('0x303a');
    // P4 TinyUSB device PID is 0x0002 (recorded actual 2026-12-15 on pin
    // 2c2f2aa2: enumerated config 1, CDC IN 0x84/512, OUT 0x03/512) —
    // differs from the S3 descriptor PID 0x1001 above.
    expect(truth.pid).toBe('0x0002');
    expect(truth.cdcInEp).not.toBeNull();
    expect(truth.cdcOutEp).not.toBeNull();
    expect(Number(truth.cdcInEp.addr) & 0x80).toBeTruthy();

    const usb = usbStateOf(verdict);
    console.log('SC_USB_P4_STATE:', JSON.stringify(usb));
    if (usb) {
      expect(usb.enumerated).toBe(true);
      expect(usb.vidHex || (usb.vid != null ? `0x${Number(usb.vid).toString(16).padStart(4, '0')}` : null)).toBe('0x303a');
      expect(usb.pidHex || (usb.pid != null ? `0x${Number(usb.pid).toString(16).padStart(4, '0')}` : null)).toBe('0x0002');
      expect(usb.cdcInEp).not.toBeNull();
      expect(usb.cdcOutEp).not.toBeNull();
    }

    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });

  // S31 USB-OTG device: no guest path — no esp32s31 Arduino FQBN in
  // arduino-esp32 3.3.10 and no TinyUSB/CDC fixture in esp32s31/firmware
  // (hello/lcd/mosaico/sdmmc/sdspi/wifi only, engine repo; checked
  // 2026-12-14). The engine mounts a DWC2 HS core on S31, but with no
  // IDF 6.1 fixture build available there is nothing to boot.
  test.skip('S31 TinyUSB CDC device (BLOCKED: no guest firmware path — no FQBN, no CDC FIXEDBIN fixture in esp32s31/firmware)', async () => {});
});
