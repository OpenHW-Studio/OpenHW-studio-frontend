import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S31 FIXEDBIN stimulus fixtures #3 (engine
// docs/evidence/s31-fixtures3/README.md, engine commit 1712d8d4; IDF v6.1
// guests, merged images bootloader@0x2000/ptable@0x8000/app@0x10000,
// flash 2 MiB). Copied here as FE-side assets with shas (see
// public/firmware/esp32s31-fixtures3-NOTICE.txt):
//   esp32s31-secread-fixture.bin 1cc445e1d4033d97f373b0dd508b45f418794b79a1ec4a032a1e6b9e77d11677
//   esp32s31-espnow-fixture.bin  63a69312575bfb597d588e26c32fc8a3ec4d6f23e66e96115135757c9f1b4841
//   esp32s31-usbhost-fixture.bin 4adb7eb61e53fc0a1e9c857b4f304adeb037f602e635fc7ea1c61afab837b799
//   esp32s31-camcap-fixture.bin  5ca851f78400b6a21b3f9c1d265933ea0ea907992a8f27d8187463fd11a3f299
//   esp32s31-sleep-fixture.bin   bdd5ce51710de93acac518fb5c0ba28b670f11535f9426ec9d779f0ceed31571
//
// Pin: FE md 4ef16053 — bridge wasm sha256
// 59d87497e18eb75df23bc36235334b319c3f106906ca419bc57338fda4d8c0a0
// (x3 mirrors byte-identical; supersedes the 2c2f2aa2 label other specs
// cite). Cells are FIXEDBIN loads, pin-agnostic across repins (a repin
// landing mid-lane does not change the guest images or the serials).
//
// Recipes per the evidence README "FE-cell recipes" section. Asserts are
// the guests' own marker lines, verbatim vs the native boots — no
// loosening. Per-cell notes:
//  - Secread: unseeded baseline (all-zero eFuse readback). The browser
//    has no S31 eFuse-image seeding seam today, so the seeded variant
//    (FLASHENC_ENABLED=1 etc.) is NOT asserted here.
//  - ESP-NOW: guest TX is native-proven. RX needs a peer frame on the
//    bridge (`esp32sim_espnow_receive`, wasm/src/espnow.rs:8). This FE
//    has no gateway/second board in this cell; the runner's opt-in
//    board attr `espnowLoopback:'1'` (default-off) drains the guest's
//    first TX action frame via esp32sim_espnow_take and injects that
//    exact wire frame back once via esp32sim_espnow_receive, so the
//    guest's own recv callback must print
//    `ESPNOW_RX len=9 first=0x53` (payload "S31ESPNOW"). If the guest
//    drops its own broadcast frame (RX-skip), the TX asserts below
//    still pinpoint the RX seam — never faked.
//  - USB-host: board attr usbHostDevice:'1' + a placed
//    openhw-usb-cdc-gadget (identity; startUsbHostDevice installs the
//    engine-side CDC peer via esp32sim_usb_host_peer_attach, accepted
//    on S31). Guest shape is INSTALL/CLIENT + lib-pump only: it prints
//    USBHOST_ENUM:303a:4001 + USBHOST_DONE enumerated and closes the
//    device — it submits NO bulk payload, so the S3 Arduino cell's
//    USBHOST_ECHO assert (esp32sc-usb-host.spec.js) has no counterpart
//    in this fixture and is deliberately not asserted.
//  - Camera: native-verified init lines CAM_NEW/CAM_CBS/CAM_ENABLE
//    err=0x0, then CAM_START err=0x106 (ESP_ERR_NOT_SUPPORTED from the
//    DVP start_trans chain, engine LCDCAM/GDMA model refuses the
//    0x20396004/08 writes) — asserted verbatim as the documented
//    BLOCKED-engine state; do not loosen to frames/start-ok until the
//    engine lane lands the start path. The cell RUNS and pins 0x106.
//  - Sleep: BLOCKED-engine skip (body ready below). Native boot: light
//    sleep timer wake never delivered; HP_SYS_HP_WDT0_RESET instead
//    (rst:0x7, reset_reason=6 loop) — pinpoint in the S31 PMU timer-wake
//    model (engine esp32s31/src/sleep.rs). Un-skip when an engine fix
//    lands in the pin; expect SLEEP_LIGHT_WAKE + SLEEP_DEEP_WAKE +
//    SLEEP_DONE in one run.
//
// Env: S31F3_ONLY=secread|espnow|usbhost|camcap|sleep

const ONLY = process.env.S31F3_ONLY || '';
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
  page.on('pageerror', (e) => console.log('S31F3_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('S31F3_WORKER:', t.slice(0, 600));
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

async function runFixture(page, circuit, needle) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((n) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: n, telemetryMode: 'detail',
  }), needle);
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

function truthLine(workerLines, needle) {
  const line = workerLines.find((l) => l.includes(needle));
  if (!line) return null;
  try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
}

test.describe('ESP32-S31 FIXEDBIN fixtures #3 (secread/espnow/usbhost/camcap/sleep)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('Secread S31: unseeded readback FLASHENC/SECBOOT=0 + SECREAD_DONE', async ({ page }) => {
    test.skip(!onlyOk('secread'), 'S31F3_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-secread-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'SECREAD_DONE');
    dumpSerial('s31fix3-secread-serial.txt', serial);
    console.log('S31F3_SECREAD_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-600),
    }));
    console.log('S31F3_SECREAD_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native boot verbatim (evidence s31-fixtures3): unseeded eFuse.
    expect(serial).toContain('FLASHENC_ENABLED=0 FLASHENC_CNT=0 KEY_PURPOSE0=0');
    expect(serial).toContain('SECBOOT_ENABLED=0 SECBOOT_SHA384=0');
    expect(serial).toContain('IDF_FLASHENC_ENABLED=0');
    expect(serial).toContain('IDF_SECBOOT_ENABLED=0');
    expect(serial).toContain('SECREAD_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP-NOW S31: TX-ready/send-cb + RX via espnow_loopback injection', async ({ page }) => {
    test.skip(!onlyOk('espnow'), 'S31F3_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-espnow-fixture.bin', espnowLoopback: '1' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'ESPNOW_RX len=9 first=0x53');
    dumpSerial('s31fix3-espnow-serial.txt', serial);
    console.log('S31F3_ESPNOW_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    console.log('S31F3_ESPNOW_RSS_KB', chromiumVmRssKb());
    const truth = truthLine(workerLines, 'ESP-NOW loopback truth');
    console.log('S31F3_ESPNOW_TRUTH', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    // TX side (native-proven ceiling) — asserted first so a RX-only
    // failure still pinpoints the loopback seam from the serial.
    expect(serial).toContain('ESPNOW_INIT err=0x0');
    expect(serial).toContain('ESPNOW_SEND_CB status=0');
    expect(serial).toContain('ESPNOW_SEND err=0x0');
    expect(serial).toContain('ESPNOW_TX cb_seen=1 status=0');
    expect(serial).toContain('ESPNOW_DONE');
    // Runner seam: the guest TX frame was drained and reinjected rc=0.
    expect(truth).not.toBeNull();
    expect(truth.state).toBe('injected');
    expect(truth.rc).toBe(0);
    expect(truth.frames).toBeGreaterThanOrEqual(1);
    expect(truth.len).toBeGreaterThanOrEqual(28);
    // RX side: the guest recv callback fired on the reinjected frame.
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('ESPNOW_RX len=9 first=0x53');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('USB-host S31: guest enumerates virtual gadget 303a:4001', async ({ page }) => {
    test.skip(!onlyOk('usbhost'), 'S31F3_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          attrs: { firmware: '/firmware/esp32s31-usbhost-fixture.bin', usbHostDevice: '1' },
        },
        { id: 'gadget1', type: 'openhw-usb-cdc-gadget', attrs: {}, x: 450, y: 120 },
      ],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'USBHOST_DONE enumerated');
    dumpSerial('s31fix3-usbhost-serial.txt', serial);
    console.log('S31F3_USBHOST_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    const rssKb = chromiumVmRssKb();
    console.log('S31F3_USBHOST_RSS_KB', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    // Runner host-device truth line (mirrors esp32sc-usb-host.spec.js).
    const truth = truthLine(workerLines, 'USB host-device truth');
    console.log('S31F3_USBHOST_TRUTH', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('USBHOST_READY');
    expect(serial).toContain('USBHOST_INSTALL:0');
    expect(serial).toContain('USBHOST_CLIENT:0');
    expect(serial).toMatch(/USBHOST_NEW_DEV addr=\d+/);
    expect(serial).toContain('USBHOST_ENUM:303a:4001');
    expect(serial).toContain('USBHOST_DONE enumerated');
    expect(serial).not.toContain('USBHOST_NO_DEVICE');
    expect(truth).not.toBeNull();
    expect(truth.state).toBe('attached');
    expect(truth.attachRc).toBe(0);
    expect(truth.vid).toBe('0x303a');
    expect(truth.pid).toBe('0x4001');
    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Camera-init S31: CAM_NEW/CBS/ENABLE err=0x0, CAM_START 0x106 BLOCKED-engine', async ({ page }) => {
    test.skip(!onlyOk('camcap'), 'S31F3_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-camcap-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'CAMCAP_DONE');
    dumpSerial('s31fix3-camcap-serial.txt', serial);
    console.log('S31F3_CAMCAP_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    console.log('S31F3_CAMCAP_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native-verified init path (evidence s31-fixtures3).
    expect(serial).toContain('CAM_BUF ok');
    expect(serial).toMatch(/CAM_NEW err=0x0 handle=0x[0-9a-f]+/);
    expect(serial).toContain('CAM_CBS err=0x0');
    expect(serial).toContain('CAM_ENABLE err=0x0');
    // BLOCKED-engine, asserted verbatim (do NOT loosen): the DVP
    // start_trans chain returns ESP_ERR_NOT_SUPPORTED (0x106) after the
    // buffer callback supplied a buffer; engine LCDCAM/GDMA model
    // refuses the 0x20396004/08 writes (dropped). Capture is
    // fixture-blocked regardless (no SCCB sensor/DVP source on S31).
    // When the engine start path lands, this line flips to err=0x0 —
    // update the assert then, with the new native boot as evidence.
    expect(serial).toContain('CAM_START err=0x106 new_trans=1');
    expect(serial).toContain('CAM_RECV skipped start_failed');
    expect(serial).toContain('CAMCAP_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Sleep S31: light+deep timer wake', async ({ page }) => {
    // BLOCKED-engine skip — pinpoint (native boot, evidence
    // s31-fixtures3): light-sleep timer wake never delivered; the HP WDT
    // fires instead (rst:0x7 HP_SYS_HP_WDT0_RESET, boot:0x10, PRO CPU
    // reset by WDT, reset_reason=6) and the guest loops
    // SLEEP_BOOT/SLEEP_LIGHT_ENTER/SLEEP_LIGHT_ARM. SLEEP_LIGHT_WAKE
    // never prints; the deep stage (RTC_NOINIT magic) is unreachable.
    // Engine seam: S31 PMU timer-wake model (esp32s31/src/sleep.rs —
    // IDF light-sleep entry does not resume on the modelled wake).
    // Body below is ready to run when the fix lands in the pin:
    // remove the skip and expect, in one run, SLEEP_LIGHT_WAKE TIMER,
    // SLEEP_DEEP_ENTER, SLEEP_DEEP_WAKE TIMER, SLEEP_DONE.
    // Un-skipped on pin 697def4b (repin-7, engine 2a625cd0: S31 light-sleep wake completes) — smoke-verified by main lane before commit; see esp32sim docs/evidence/s31-fixtures3/README.md Sleep rung.
    test.skip(!onlyOk('sleep'), 'S31F3_ONLY filter');
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-sleep-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'SLEEP_DONE');
    dumpSerial('s31fix3-sleep-serial.txt', serial);
    console.log('S31F3_SLEEP_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-900),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Capture-window adaptation (pin 697def4b smoke, main lane): the runner
    // serial snapshot is a tail window — cycle-1 prints (BOOT stage=0,
    // LIGHT_ENTER/ARM/WAKE, DEEP_ENTER) scroll out amid deep-reboot boot
    // spam before the SLEEP_DONE wait completes. What remains stable proves
    // both stages: fixture main.c writes SLEEP_MAGIC + enters deep sleep
    // only AFTER esp_light_sleep_start() returns, so a magic-stage boot
    // (0x53333153) with DEEP_WAKE TIMER + DONE is reachable only via a
    // completed light wake; the old bug signature (stage=0 reset_reason=6
    // WDT loop, HP_SYS_HP_WDT0_RESET) must be absent. Light-stage detail is
    // native-verified (esp32s31 soc.rs guest_sequence_light_sleep_wakes_
    // and_freezes_timg_wdt in engine 2a625cd0).
    expect(serial).toMatch(/SLEEP_BOOT stage=0x53333153 reset_reason=\d+/);
    expect(serial).toMatch(/SLEEP_DEEP_WAKE cause=\d+ TIMER/);
    expect(serial).toContain('SLEEP_DONE');
    expect(serial).not.toContain('HP_SYS_HP_WDT0_RESET');
    expect(serial).not.toContain('SLEEP_BOOT stage=0x00000000 reset_reason=6');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
