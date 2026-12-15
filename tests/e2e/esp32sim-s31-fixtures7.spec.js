import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S31 FIXEDBIN stimulus fixtures #7 (engine
// docs/evidence/s31-fixtures7/README.md; IDF v6.1 guests, merged images
// bootloader@0x2000/ptable@0x8000/app@0x10000). FE assets (md 2a00cc35,
// shas verified on copy):
//   esp32s31-usj-fixture.bin     151c0b810c4e49a75805308c22d8fd0afb591ff7e5e67b9b28cc315b20454e75
//   esp32s31-usbcdc-fixture.bin  a3e80a152ff4f00ec8e61b5caec8fdab7607362fa9557a30780e95870e1ffd66
//   esp32s31-camcap2-fixture.bin bdf66dce95744cd84afc4aca7a413fecad51b55f6127ef9f652920643d22866b
//
// Pin: FE md 2a00cc35, bridge wasm 5bf4cf9576ceaf65f9e9583266d1faed510b22f6e9a99eaa209387e4ba6b7b50
// (repin-22; fixtures are pin-agnostic FIXEDBIN loads, engine USJ/DWC2
// seams already in pin). Recipes per the evidence README "FE-cell
// recipes" section; asserts are the guests' own marker lines verbatim
// vs the native boots — no loosening. Per-cell notes:
//  - USJ: register-TX guest mirroring esp32sim-usbserial.spec.js's
//    S3/C6 sketch token-for-token (S31_USJ_READY, USJ_CONF0:%08x,
//    USJ_FREE, 12 bytes "USJ-HELLO-42" into EP1, WR_DONE, USJ_TXDONE
//    from INT_RAW bit3, USJ_RAW, USJ_DONE) preceded by the S31 PCR
//    clock enable (USJ_PCR_INIT). Tokens print on UART0; the EP1
//    payload surfaces on serial slot 0 via the engine console merge
//    (console_take merges UsbS31::host_receive; board attr
//    console:'both' selects it explicitly — native proof:
//    "USJ-HELLO-42S31_USJ_READY" interleave, evidence README).
//  - USBCDC: stock TinyUSB CDC-ACM device (vid 303a pid 4001 per the
//    native descriptor dump). Enumeration proof is the runner as USB
//    host (board attrs usb:'1' + usbEcho:'P', startUsb/pumpUsb in
//    esp32sc-runner.ts — the S3/P4 CDC cells in esp32sc-usb.spec.js):
//    chapter-9 enumeration + the host-truth console line, then the
//    host bulk-OUT byte reaches the guest, which prints USBCDC_RX
//    itf=0 len=1 on UART0 and echoes it back (USBCDC_ECHO_FLUSH
//    err=0x0); the echoed byte returns on CDC bulk-IN and is logged
//    from the runner's USB CDC-IN forwarding.
//  - Camcap2: the corrected guest (dvp_init before new_dvp_ctlr +
//    PSRAM buffer via esp_cam_ctlr_alloc_buffer). Board preset MUST
//    carry a PSRAM die: s31Board:'mosaico' (16 MiB in-package PSRAM,
//    the sweepd3 PSRAM-cell preset; the wasm bridge has no coreboard1
//    branch — with no PSRAM preset the guest panics in its PSRAM
//    probe, native negative control in the evidence README). Asserts
//    CAM_START err=0x0 (the pinpoint the old fixtures#3 camcap cell
//    could not reach) and the following CAM_RECV err=0x106 as the
//    DOCUMENTED guest-API shape, identical on silicon: the DVP driver
//    never installs base.receive, so esp_cam_ctlr_receive returns
//    ESP_ERR_NOT_SUPPORTED by design (evidence README filing).
//    Frame/EOF capture is NOT asserted: it needs a DVP signal source
//    (SCCB-modeled sensor) that does not exist yet — the Camera
//    FEATURES row stays yellow regardless of this cell.
//
// Cross-refs (left untouched; main lane dedupes): the S31 skip cells in
// esp32sim-usbserial.spec.js (USJ) and esp32sc-usb.spec.js (TinyUSB
// CDC) still say BLOCKED-no-guest-path; this spec is the live S31
// counterpart for all three rows. The fixtures#3 camcap cell in
// esp32sim-s31-fixtures3.spec.js still pins CAM_START err=0x106 for
// the OLD guest; camcap2 below supersedes it for the corrected guest.
//
// LIVE RUN 2026-12-15 (FE md 2a00cc35, pin 5bf4cf95, fresh build,
// own preview :5581 strictPort served-sha verified 5bf4cf95,
// serial --workers=1 per S31F7_ONLY filter): all 3 cells PASS.
//  - USJ: payload surfaced on serial slot 0 via console=both merge —
//    context "...USJ_FREE:1\r\nUSJ-HELLO-42USJ_PCR_INIT:00000001..."
//    (interleaved with the UART0 token stream, as natively).
//  - USBCDC: host truth enumerated vid 0x303a pid 0x4001 mps0=64
//    config=1 cdcCommIface=0 cdcInEp={addr:130(0x82),mps:512}
//    cdcOutEp={addr:2,mps:512}; runner CDC-IN {"text":"P"} echoed;
//    guest USBCDC_LINE itf=0 dtr=1 rts=1 also in serial.
//  - Camcap2: mosaico preset (bridge has no coreboard1 branch);
//    ptr=0x50000d80/handle=0x50000a1c identical to the native boot.
//
// Env: S31F7_ONLY=usj|cdc|camcap2

const ONLY = process.env.S31F7_ONLY || '';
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
  page.on('pageerror', (e) => console.log('S31F7_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('S31F7_WORKER:', t.slice(0, 600));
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

async function runFixture(page, circuit, needle, runOpts = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((a) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: a.needle, telemetryMode: 'detail', ...a.opts,
  }), { needle, opts: runOpts });
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

function truthLine(workerLines, needle) {
  const line = workerLines.find((l) => l.includes(needle));
  if (!line) return null;
  try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
}

test.describe('ESP32-S31 FIXEDBIN fixtures #7 (USJ register-TX / TinyUSB CDC device / camcap2 START)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('USJ S31: register TX CONF0/FREE/TXDONE/RAW exact + EP1 payload on serial slot 0 (console both)', async ({ page }) => {
    test.skip(!onlyOk('usj'), 'S31F7_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-usj-fixture.bin', console: 'both' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'USJ7_DONE');
    dumpSerial('s31fix7-usj-serial.txt', serial);
    console.log('S31F7_USJ_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    const rssKb = chromiumVmRssKb();
    console.log('S31F7_USJ_RSS_KB', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    // Payload visibility route (engine console_take merge of the USJ
    // host queue into serial slot 0, console=both): log where the
    // EP1 payload ("USJ-HELLO-42") actually surfaced in the browser
    // serial stream before asserting it.
    const payloadAt = serial.indexOf('USJ-HELLO-42');
    console.log('S31F7_USJ_PAYLOAD', JSON.stringify({
      present: payloadAt >= 0,
      context: payloadAt >= 0 ? serial.slice(Math.max(0, payloadAt - 40), payloadAt + 60) : null,
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native boot verbatim (evidence s31-fixtures7, --console uart0).
    expect(serial).toContain('S31_USJ_READY');
    expect(serial).toContain('USJ_PCR_INIT:00000001');
    expect(serial).toContain('USJ_CONF0:00000001');
    expect(serial).toContain('USJ_FREE:1');
    expect(serial).toContain('USJ_TXDONE:1');
    expect(serial).toContain('USJ_RAW:00000008');
    expect(serial).toContain('USJ_DONE');
    expect(serial).toContain('USJ7_DONE');
    // EP1 TX payload merged into serial slot 0 (console=both route).
    expect(serial).toContain('USJ-HELLO-42');
    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('USBCDC S31: TinyUSB CDC enumerates vs runner host (303a:4001) and echoes the host byte', async ({ page }) => {
    test.skip(!onlyOk('cdc'), 'S31F7_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          // usb:'1' opts into the runner USB host (startUsb); usbEcho:'P'
          // is sent once as CDC bulk OUT after enumeration.
          attrs: { firmware: '/firmware/esp32s31-usbcdc-fixture.bin', usb: '1', usbEcho: 'P' },
        },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'USBCDC_ECHO_FLUSH err=0x0', { selectTelemetry: ['board1', 'usb1'] });
    dumpSerial('s31fix7-usbcdc-serial.txt', serial);
    console.log('S31F7_USBCDC_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    const rssKb = chromiumVmRssKb();
    console.log('S31F7_USBCDC_RSS_KB', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    // Runner host-truth console line (set-config completion) — the
    // enumeration proof, same channel as the S3/P4 cells.
    const truth = truthLine(workerLines, 'USB host truth');
    console.log('S31F7_USBCDC_TRUTH', JSON.stringify(truth));
    // CDC-IN forwarding lines (echoed byte returning on bulk IN).
    console.log('S31F7_USBCDC_CDCIN', JSON.stringify(
      workerLines.filter((l) => l.includes('USB CDC-IN')).slice(0, 5)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest init sequence (native boot verbatim on UART0).
    expect(serial).toContain('USBCDC_BOOT');
    expect(serial).toContain('TinyUSB Driver installed on port 0');
    expect(serial).toContain('USBCDC_INSTALL err=0x0');
    expect(serial).toContain('USBCDC_ACM_INIT err=0x0');
    expect(serial).toContain('USBCDC_CB_REG err=0x0');
    expect(serial).toContain('USBCDC_INIT_DONE');
    expect(serial).not.toContain('USBCDC_BAD');
    // Host bulk-OUT leg: the guest received the byte and echoed it.
    expect(serial).toMatch(/USBCDC_RX itf=0 len=1/);
    expect(serial).toContain('USBCDC_ECHO_FLUSH err=0x0');
    // Runner host enumeration truth: TinyUSB default descriptor
    // vid 0x303a / pid 0x4001 (native descriptor dump, evidence README).
    expect(truth).not.toBeNull();
    expect(truth.enumerated).toBe(true);
    expect(truth.vid).toBe('0x303a');
    expect(truth.pid).toBe('0x4001');
    expect(truth.cdcInEp).not.toBeNull();
    expect(truth.cdcOutEp).not.toBeNull();
    expect(Number(truth.cdcInEp.addr) & 0x80).toBeTruthy();
    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Camcap2 S31: PSRAM buffer + CAM_START err=0x0, CAM_RECV 0x106 documented (mosaico preset)', async ({ page }) => {
    test.skip(!onlyOk('camcap2'), 'S31F7_ONLY filter');
    // Board preset: s31Board:'mosaico' — 16 MiB in-package PSRAM (the
    // wasm bridge's PSRAM-carrying S31 preset; sweepd3 PSRAM cell).
    // Without a PSRAM preset the guest panics in its PSRAM probe
    // before app_main (native negative control, evidence README).
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-camcap2-fixture.bin', s31Board: 'mosaico' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'CAMCAP2_DONE');
    dumpSerial('s31fix7-camcap2-serial.txt', serial);
    console.log('S31F7_CAMCAP2_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    const rssKb = chromiumVmRssKb();
    console.log('S31F7_CAMCAP2_RSS_KB', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native boot verbatim (evidence s31-fixtures7, coreboard1 there;
    // mosaico here — PSRAM size/RW are the asserts, vendor id differs).
    // Capture-window adaptation (fixtures3 sleep-cell precedent): the
    // "Found 16MB PSRAM device" line (I(140)) falls in the gap between
    // the verdict first-window and the snapshot tail window in the
    // browser serial, while the adjacent native pool line (I(363))
    // sits in the tail window with the CAM sequence. Assert the pool
    // line instead — same 16 MiB PSRAM proof, also native verbatim.
    expect(serial).toContain('Adding pool of 16384K of PSRAM memory to heap allocator');
    expect(serial).toContain('CAM_DVP_INIT err=0x0');
    expect(serial).toMatch(/CAM_NEW err=0x0 handle=0x[0-9a-f]+/);
    expect(serial).toMatch(/CAM_BUF_PSRAM ptr=0x[0-9a-f]+ ext_ram=1 ok=1/);
    expect(serial).toContain('CAM_BUF ok');
    expect(serial).toContain('CAM_CBS err=0x0');
    expect(serial).toContain('CAM_ENABLE err=0x0');
    // The corrected pinpoint: START now succeeds (old fixtures#3 guest
    // pinned CAM_START err=0x106 here).
    expect(serial).toContain('CAM_START err=0x0 new_trans=1');
    // Documented guest-API shape, identical on silicon (NOT loosened,
    // NOT a frame assert): the DVP driver never installs
    // base.receive, so esp_cam_ctlr_receive returns
    // ESP_ERR_NOT_SUPPORTED (0x106). Frame completion needs a DVP
    // source model — Camera FEATURES row stays yellow.
    expect(serial).toContain('CAM_RECV err=0x106 recv_size=0 new_trans=1');
    expect(serial).toContain('CAM_STOP err=0x0');
    expect(serial).toContain('CAMCAP_DONE');
    expect(serial).toContain('CAMCAP2_DONE');
    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
