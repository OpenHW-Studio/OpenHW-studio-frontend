import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 wireless rows — Wi-Fi / BLE / ESP-NOW (FE lane, 2026-12-15,
// FE md 6692d4f6 + pin 5bf4cf95 repin-22): browser evidence attempt via
// FIXEDBIN / native-probe routes ONLY. The compiled-app route is blocked
// upstream (below); no new C61 firmware fixture is built in this lane.
//
// Filter: C61W_ONLY=probe|wifi|ble|espnow (serial, --workers=1).
//
// === FIXEDBIN AUDIT (this lane, verbatim) ===
// FE public/firmware has NO C61 wireless fixture: `ls public/firmware`
// matching c61/wifi/ble/espnow yields only esp32c61_rev100_rom.elf (the
// ROM) plus other chips' bins (esp32sc-c3-ble-*, esp32sc-c6-hci-ble-*,
// esp32s31-{wifi,ble,espnow}-*). Engine esp32c61/ has NO firmware/ dir
// and no .bin at all (`find esp32c61 -iname '*.bin'` empty); its tests
// are native Rust (wifi.rs/net.rs/radio_thread.rs/zigbee_frame.rs/...).
// So no C6-style FIXEDBIN+symbols live cell can run today: the wifi/ble/
// espnow cells below bridge-probe, then skip-convert with the precise
// blocker. They un-skip when a C61 FIXEDBIN (or the compile path) lands
// and the mirrored live bodies (recipes at the bottom) are implemented.
//
// === COMPILE-PATH AUDIT (known blocked; one fresh re-probe in wifi cell) ===
// arduino-esp32 boards.txt has the hidden esp32c61 board (3.3.10 :991-992
// hide=true) but NO esp32c61-libs tool package in any published core
// (3.3.11/3.3.12/3.3.13/4.0.0, stable+dev — FQBN lane a249e3f0: backend
// :5000 job 1e32f705-ac7b-432b-8745-af09d0c84874 failed 400
// "Invalid value for 'FILENAME': Path
// '{runtime.tools.esp32c61-libs.path}/bin/bootloader_qio_80m.elf' does
// not exist"; control esp32c6 job bab31d58 done). On this md the FE
// resolver returns the sentinel unsupported:esp32c61:no-arduino-compile
// (hardwareUtils.js:121-122; BOARD_FQBN.esp32c61 deliberately absent,
// simulatorConstants.js:96-101) instead of falling back to Uno. The wifi
// live cell re-probes the explicit-FQBN backend compile ONCE per run and
// logs the stage/job/error verbatim; ble/espnow cite the same blocker.
//
// === ENGINE TRUTH BEHIND THE PROBE (pinned 5bf4cf95 wasm) ===
// Wi-Fi: esp32c61 WifiMac 802.11 MAC at 0x600A4000 + ModemBb (wifi.rs);
// SocBus::attach_wifi always Ok (soc.rs:113-116), attach_wifi_station
// (soc.rs:117ff). wasm esp32sim_wifi / esp32sim_wifi_sta return 0 on
// attach, 1 on bad spec / no-radio chip (P4 alone for _sta). C61-DELTA
// row "Wi-Fi / BLE / 802.15.4 kept": SOC_WIFI_SUPPORTED/HE, MAC v3.
// BLE: esp32c61/src/ble.rs:1 "Native NimBLE transport" — NOT Bluedroid
// VHCI like C5. enable() requires ELF symbols esp_bt_controller_init/
// _enable, hci_transport_host_callback_register, r_ble_hci_trans_buf_*,
// ble_transport_to_ll_{cmd,acl}_impl and esp_app_desc.idf_ver v5.5.x
// (ble.rs enable(); soc.rs:79). Without hooks, ble_virtual_command
// errors "BLE requires --ble and the application ELF" (ble.rs:142) ->
// wasm rc 1; HCI push without forwarding errors -> rc 1 (peer.rs
// push_hci). No guest ELF exists for C61, so esp32sim_ble_virtual can
// only be probed negatively (garbage ELF -> rc 1) in this lane.
// ESP-NOW: SocBus take/receive_espnow_frames delegate to the shared
// StationLink (soc.rs:148-152; native proof soc.rs:390-404). wasm
// esp32sim_espnow_receive refuses len outside 28..=1518 with rc 1 and
// queues a valid peer frame with rc 0; take drains guest TX (empty on
// a fresh construct).
// 802.15.4/Zigbee/Thread stay N/A for C61: SOC_IEEE802154_SUPPORTED is
// commented out in IDF v5.5.4 soc_caps.h:28 (ZB_MAC source exists) —
// not part of this lane's rows.
//
// === PROBE CELL (live-runnable now) ===
// Constructs esp32c61 bridges in-page from the served pinned wasm and
// records every wireless export + rc verbatim (C61CHIPW_PROBE log). The
// expects are the engine-contract rcs above, never loosened to fit.
//
// === LIVE RUN (2026-12-15, FE md 6692d4f6, pin 5bf4cf95 repin-22, fresh
// build 38.05s rm -rf dist, own preview :5573 strictPort served sha256
// 5bf4cf9576ceaf65... verified curl-side, serial --workers=1,
// software-GL LIBGL_ALWAYS_SOFTWARE=1 + MESA_LOADER_DRIVER_OVERRIDE=
// llvmpipe + GALLIUM_DRIVER=llvmpipe (mesa /usr/lib64/dri/swrast_dri.so
// verified), TMPDIR=<wt>/.tmp-vitest; gates: build 6161+6555 MiB avail
// load1 8.24/7.37 PSI-full 0.06; probe run 6410+8382 MiB load1 7.49/6.36
// PSI 0.04; full run 5073+4372 MiB load1 10.55/11.19 PSI 0.00 — waits
// taken when siblings pushed load1 to 16.75 / MemAvailable to 1324):
//   probe PASS (5.4s in full run; also PASS probe-only 20.4s):
//     C61CHIPW_BRIDGE_PROBE shaOk=true digest=5bf4cf95... bridge=1998720
//     cpuHz=160000000, ALL exports true (wifi/wifiSta/wifiNearby/netmon,
//     bleVirtual/Command/Take/Hci*/Forward*/Nearby, espnowTake/Ptr/Len/
//     Receive, ethernetRelay), wifiRc=0 wifiStaRc=0,
//     ble={commandConnectRc:1, virtualGarbageRc:1, virtualTakeLen:0,
//     hciTakeCount:0, hciRxPushRc:1, forwardMode0Rc:0, forwarding:0},
//     espnow={take0:0, lenBadIndex:0, ptrBadIndex:0, shortFrameRc:1,
//     receiveRc:0, takeAfterReceive:0, frameLen:31}.
//   wifi/ble/espnow SKIP-convert (BLOCKED precise, full skip text in
//     test annotations): fixture censuses hits=[] for all three kinds
//     (c61All=[esp32c61_rev100_rom.elf] only); fresh compile re-probe
//     job 518b3eff-e7ae-4b52-809e-178ac2c2e640 stage=failed httpStatus=
//     400 execMs=1308 — "Invalid value for 'FILENAME': Path
//     '{runtime.tools.esp32c61-libs.path}/bin/bootloader_qio_80m.elf'
//     does not exist" (identical to FQBN-lane job 1e32f705).
//   Full run: 1 passed, 3 skipped, 0 failed (21.1s, RC=0). Per-row:
//     Wi-Fi/BLE/ESP-NOW guest-live BLOCKED upstream; engine bridge
//     seams all READY at rc0/1-contract above — rows un-skip only with
//     a C61 FIXEDBIN or esp32c61-libs + FQBN flip (recipes below).
//
// === FOLLOW-UP RECIPES (when a fixture or esp32c61-libs lands) ===
// Wi-Fi: scan-first-then-join STA sketch + gateway bench scenery
//   (mirror esp32sim-wireless-chips.spec.js C5 wifi cell, room
//   wirechips-wifi-c61, board openhw-esp32c61) — needs FQBN flip or a
//   C61 FIXEDBIN wifi bin; assert guest join+DHCP serial + AP stats.
// BLE: NimBLE guest (the ble.rs hook set above + IDF v5.5.x ELF) via
//   FIXEDBIN+symbols ELF (mirror esp32sc-ble.spec.js C3 shape) or a
//   compiled NimBLE sketch once libs ship; assert advertising +
//   connected lines from the virtual controller host truth. Do NOT
//   clone the C5 Bluedroid VHCI shape blindly — check the fixture's
//   symbols against ble.rs enable() first.
// ESP-NOW: espnowLoopback:'1' single-board cell (mirror the S31
//   FIXEDBIN cell in esp32sim-s31-fixtures3.spec.js / C3-C5 cells in
//   esp32sim-wireless-chips.spec.js); assert ESPNOW_SEND_CB status=0
//   guest-side + runner 'ESP-NOW loopback truth' injected host-side.
// A C61 IDF build needs the v6.1/5.5.4 tree + esp32c61-libs-equivalent
// libs; that fixture build is explicitly out of scope here.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const ONLY = process.env.C61W_ONLY || '';
const on = (g) => !ONLY || ONLY === g;
const C61_FQBN = 'esp32:esp32:esp32c61';

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61W_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('C61W_CONSOLE:', t.slice(0, 350));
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

// In-page wireless bridge probe on fresh esp32c61 constructs (one per
// subsystem so attaches never interfere): served-wasm sha, export
// census, Wi-Fi AP + STA attach rcs, BLE negative rcs (command/garbage
// ELF/HCI push before any virtual controller), ESP-NOW take/receive
// rcs on the native synthetic frame from esp32c61/src/soc.rs tests.
async function bridgeProbe(page) {
  const r = await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const withBytes = (buf, f) => {
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const has = (n) => typeof w[n] === 'function';
    const names = Object.keys(w);
    const out = {
      digest,
      exports: {
        wifi: has('esp32sim_wifi'), wifiSta: has('esp32sim_wifi_sta'),
        wifiNearby: has('esp32sim_wifi_nearby'), netmon: has('esp32sim_netmon'),
        bleVirtual: has('esp32sim_ble_virtual'), bleVirtualCommand: has('esp32sim_ble_virtual_command'),
        bleVirtualTake: has('esp32sim_ble_virtual_take'), blePtr: has('esp32sim_ble_ptr'),
        bleHciTake: has('esp32sim_ble_hci_take'), bleHciPtr: has('esp32sim_ble_hci_ptr'),
        bleHciLen: has('esp32sim_ble_hci_len'), bleHciRxPush: has('esp32sim_ble_hci_rx_push'),
        bleForwardMode: has('esp32sim_ble_forward_mode'), bleForwarding: has('esp32sim_ble_forwarding'),
        bleNearby: has('esp32sim_ble_nearby'),
        espnowTake: has('esp32sim_espnow_take'), espnowPtr: has('esp32sim_espnow_ptr'),
        espnowLen: has('esp32sim_espnow_len'), espnowReceive: has('esp32sim_espnow_receive'),
        ethernetRelay: has('esp32sim_ethernet_relay'),
      },
      bleExports: names.filter((n) => n.startsWith('esp32sim_ble')).sort(),
      bridge: null, cpuHz: 0,
      wifiRc: null, wifiStaRc: null,
      ble: null, espnow: null,
    };
    const newBridge = () => Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
    const del = (emu) => { if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } } };

    // Wi-Fi AP attach on a fresh construct (attach_wifi always Ok on C61).
    let emu = newBridge();
    out.bridge = emu || null;
    if (emu) {
      out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
      if (out.exports.wifi) out.wifiRc = Number(withText('ssid=C61WPROBE', (p, n) => w.esp32sim_wifi(emu, p, n)));
      del(emu);
    }
    // Wi-Fi STA attach (virtual station joining the guest's own AP).
    emu = newBridge();
    if (emu) {
      if (out.exports.wifiSta) out.wifiStaRc = Number(withText('ssid=C61WPROBE', (p, n) => w.esp32sim_wifi_sta(emu, p, n)));
      del(emu);
    }
    // BLE negatives on a fresh construct with no virtual controller:
    // command -> rc1 (ble.rs:142 hooks-empty error), garbage ELF -> rc1
    // (elf parse refuses), takes -> 0 queued, HCI push -> rc1
    // (forwarding not enabled), forward-mode 0 -> rc0 (remembered).
    emu = newBridge();
    if (emu) {
      const ble = {};
      if (out.exports.bleVirtualCommand) ble.commandConnectRc = Number(withText('connect', (p, n) => w.esp32sim_ble_virtual_command(emu, p, n)));
      if (out.exports.bleVirtual) ble.virtualGarbageRc = Number(withBytes(new TextEncoder().encode('not-an-elf-c61wireless-probe'), (p, n) => w.esp32sim_ble_virtual(emu, p, n)));
      if (out.exports.bleVirtualTake) ble.virtualTakeLen = Number(w.esp32sim_ble_virtual_take(emu)) || 0;
      if (out.exports.bleHciTake) ble.hciTakeCount = Number(w.esp32sim_ble_hci_take(emu)) || 0;
      if (out.exports.bleHciRxPush) ble.hciRxPushRc = Number(withBytes(new Uint8Array([1, 0, 0, 3, 0, 0, 0]), (p, n) => w.esp32sim_ble_hci_rx_push(emu, p, n)));
      if (out.exports.bleForwardMode) ble.forwardMode0Rc = Number(w.esp32sim_ble_forward_mode(emu, 0));
      if (out.exports.bleForwarding) ble.forwarding = Number(w.esp32sim_ble_forwarding(emu)) || 0;
      out.ble = ble;
      del(emu);
    }
    // ESP-NOW on a fresh construct: take empty, bad-index ptr/len,
    // short frame refused (wasm 28..=1518 gate), valid peer frame from
    // esp32c61/src/soc.rs native test queued rc0, TX take still 0.
    emu = newBridge();
    if (emu) {
      const espnow = {};
      if (out.exports.espnowTake) espnow.take0 = Number(w.esp32sim_espnow_take(emu)) || 0;
      if (out.exports.espnowLen) espnow.lenBadIndex = Number(w.esp32sim_espnow_len(emu, 0)) || 0;
      if (out.exports.espnowPtr) espnow.ptrBadIndex = Number(w.esp32sim_espnow_ptr(emu, 0)) || 0;
      if (out.exports.espnowReceive) espnow.shortFrameRc = Number(withBytes(new Uint8Array(10), (p, n) => w.esp32sim_espnow_receive(emu, p, n)));
      const frame = [0xd0, 0x00, 0x00, 0x00,
        2, 3, 4, 5, 6, 8, 2, 3, 4, 5, 6, 7, 2, 3, 4, 5, 6, 7,
        0x10, 0x00, 0x7f, 0x18, 0xfe, 0x34, 0x01, 0x68, 0x69];
      if (out.exports.espnowReceive) espnow.receiveRc = Number(withBytes(new Uint8Array(frame), (p, n) => w.esp32sim_espnow_receive(emu, p, n)));
      if (out.exports.espnowTake) espnow.takeAfterReceive = Number(w.esp32sim_espnow_take(emu)) || 0;
      espnow.frameLen = frame.length;
      out.espnow = espnow;
      del(emu);
    }
    return out;
  });
  console.log('C61CHIPW_BRIDGE_PROBE', JSON.stringify({
    shaOk: r.digest === PINNED_WASM_SHA256, digest: r.digest, bridge: r.bridge, cpuHz: r.cpuHz,
    exports: r.exports, bleExports: r.bleExports,
    wifiRc: r.wifiRc, wifiStaRc: r.wifiStaRc, ble: r.ble, espnow: r.espnow,
  }).slice(0, 2400));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(r.digest).toBe(PINNED_WASM_SHA256);
  return r;
}

// Node-side FIXEDBIN census: FE public/firmware entries naming both
// c61 and the wireless kind (either order). Empty today (header audit).
function fixtureCensus(kind) {
  const dir = join(HERE, '..', '..', 'public', 'firmware');
  let names = [];
  try { names = readdirSync(dir); } catch { /* missing dir reads as none */ }
  const hits = names.filter((n) => /c61/i.test(n) && new RegExp(kind, 'i').test(n));
  console.log(`C61W_FIXTURE_${kind.toUpperCase()}`, JSON.stringify({ dir, hits, c61All: names.filter((n) => /c61/i.test(n)) }));
  return hits;
}

const BLOCKER = (kind, extra = '') =>
  `C61 ${kind} LIVE BLOCKED (no fixture + no compile path): no C61 ${kind} FIXEDBIN in FE public/firmware (census above; only esp32c61_rev100_rom.elf matches c61) and none in engine esp32c61/ (no firmware/ dir, no .bin); backend compile esp32:esp32:esp32c61 is blocked upstream — esp32c61-libs unpublished in all published arduino-esp32 cores thru 4.0.0 (FQBN lane a249e3f0 job 1e32f705 failed 400 bootloader_qio_80m.elf missing; FE resolver sentinel unsupported:esp32c61:no-arduino-compile hardwareUtils.js:121-122). Bridge probe in this run shows the engine seam state verbatim; guest live asserts are NOT claimed (no fake pass). Un-skips when a C61 ${kind} FIXEDBIN lands (then mirror the recipes in this file's header) or esp32c61-libs ships + BOARD_FQBN flip. ${extra}`;

// One verbatim compile re-probe (wifi cell only, explicit FQBN — the
// c61-chips compileProbe shape). Logged, never asserted on: its stage/
// job/error feed the skip reason so the run carries current evidence.
async function compileReprobe(page) {
  const code = [
    '#include <WiFi.h>',
    'void setup(){Serial.begin(115200);Serial.println("C61W_WIFI_READY");}',
    'void loop(){delay(1000);}',
  ].join('\n') + '\n';
  let r;
  try {
    r = await page.evaluate(async (code) => {
      const base = 'http://localhost:5000/api';
      const start = await (await fetch(base + '/compile/async', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, files: [], fqbn: 'esp32:esp32:esp32c61', board: 'board1', sketchName: 'c61wireless', target: 'esp32c61', artifacts: ['bin', 'elf'] }),
      })).json();
      if (!start?.jobId) return { stage: 'start-failed', start: JSON.stringify(start).slice(0, 400) };
      for (let i = 0; i < 30; i++) {
        await new Promise((s) => setTimeout(s, 2000));
        const job = await (await fetch(base + '/compile/jobs/' + start.jobId)).json().catch(() => ({}));
        if (job.status === 'done') return { stage: 'done', jobId: start.jobId, artifacts: job.result?.artifacts ? Object.keys(job.result.artifacts) : [] };
        if (job.status === 'failed' || job.error) {
          const det = job.error?.details || job.error?.error || JSON.stringify(job.error || job);
          return { stage: 'failed', jobId: start.jobId, httpStatus: job.httpStatus ?? null, errorSnippet: String(det).slice(0, 500) };
        }
      }
      return { stage: 'timeout', jobId: start.jobId };
    }, code);
  } catch (e) {
    r = { stage: 'unreachable', error: String(e && e.message || e).slice(0, 300) };
  }
  console.log('C61W_COMPILE_REPROBE', JSON.stringify(r).slice(0, 1200));
  return r;
}

test.describe('esp32sim C61 wireless (probe + Wi-Fi/BLE/ESP-NOW live-gated)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: esp32c61 constructs @160MHz; wifi/ble/espnow exports + rcs verbatim on pinned bridge', async ({ page }) => {
    test.skip(!on('probe'), 'C61W_ONLY filter');
    const r = await bridgeProbe(page);
    expect(r.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    // Export census (engine-contract names, wasm/src/{s3,ble,espnow}.rs).
    for (const [k, v] of Object.entries(r.exports)) expect(v, `bridge export ${k} missing on pinned wasm`).toBe(true);
    // Wi-Fi: AP attach + virtual-STA attach both rc0 on a C61 construct.
    expect(r.wifiRc, 'esp32sim_wifi(ssid=C61WPROBE) on esp32c61').toBe(0);
    expect(r.wifiStaRc, 'esp32sim_wifi_sta(ssid=C61WPROBE) on esp32c61').toBe(0);
    // BLE negatives (no guest ELF exists for C61; positives need one).
    expect(r.ble, 'ble probe section ran').toBeTruthy();
    expect(r.ble.commandConnectRc, 'ble_virtual_command(connect) without controller ELF').toBe(1);
    expect(r.ble.virtualGarbageRc, 'ble_virtual(garbage ELF)').toBe(1);
    expect(r.ble.virtualTakeLen, 'ble_virtual_take with nothing queued').toBe(0);
    expect(r.ble.hciTakeCount, 'ble_hci_take with forwarding off').toBe(0);
    expect(r.ble.hciRxPushRc, 'ble_hci_rx_push without forwarding').toBe(1);
    expect(r.ble.forwardMode0Rc, 'ble_forward_mode(0) remembered pre-boot').toBe(0);
    expect(r.ble.forwarding, 'ble_forwarding after mode 0').toBe(0);
    expect(r.bleExports).toContain('esp32sim_ble_virtual');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_command');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_take');
    expect(r.bleExports).toContain('esp32sim_ble_hci_rx_push');
    // ESP-NOW: empty TX take, short frame refused, valid peer queued.
    expect(r.espnow, 'espnow probe section ran').toBeTruthy();
    expect(r.espnow.take0, 'espnow_take on fresh construct').toBe(0);
    expect(r.espnow.lenBadIndex, 'espnow_len(0) with nothing taken').toBe(0);
    expect(r.espnow.ptrBadIndex, 'espnow_ptr(0) with nothing taken').toBe(0);
    expect(r.espnow.shortFrameRc, 'espnow_receive(10-byte frame) below the 28-byte wasm gate').toBe(1);
    expect(r.espnow.receiveRc, 'espnow_receive(valid ESP-NOW action frame)').toBe(0);
    expect(r.espnow.takeAfterReceive, 'espnow_take after peer receive (no guest TX)').toBe(0);
  });

  test('wifi: guest STA joins virtual AP (FIXEDBIN/compile-gated, skip-convert while blocked)', async ({ page }) => {
    test.skip(!on('wifi'), 'C61W_ONLY filter');
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.wifiRc).toBe(0);
    const hits = fixtureCensus('wifi');
    const cp = await compileReprobe(page);
    if (hits.length) {
      test.skip(true, `C61 wifi FIXEDBIN present (${hits.join(', ')}) but the live mirror body (wireless-chips C5 shape: scan+join, gateway scenery, DHCP/join serial asserts) is not implemented in this probe-only lane — no fake pass. Compile re-probe: stage=${cp.stage} job=${cp.jobId ?? '-'} error="${cp.errorSnippet || cp.error || ''}"`);
    }
    // Gateway scenery is up on this host (:5030 answered at setup time in
    // sibling lanes) but irrelevant while there is no guest binary to join.
    test.skip(true, BLOCKER('wifi', `Fresh compile re-probe this run: stage=${cp.stage} job=${cp.jobId ?? '-'} httpStatus=${cp.httpStatus ?? '-'} error="${cp.errorSnippet || cp.error || cp.start || ''}" artifacts=${JSON.stringify(cp.artifacts || [])}.`));
  });

  test('ble: NimBLE guest advertises + virtual peer connects (FIXEDBIN/compile-gated, skip-convert while blocked)', async ({ page }) => {
    test.skip(!on('ble'), 'C61W_ONLY filter');
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.exports.bleVirtual).toBe(true);
    const hits = fixtureCensus('ble');
    if (hits.length) {
      test.skip(true, `C61 ble FIXEDBIN present (${hits.join(', ')}) but the live mirror body (esp32sc-ble/h2-ble shape, NimBLE symbols per esp32c61/src/ble.rs enable()) is not implemented in this probe-only lane — no fake pass.`);
    }
    test.skip(true, BLOCKER('ble', 'C61 BLE transport is the native NimBLE model (esp32c61/src/ble.rs) requiring esp_app_desc.idf_ver v5.5.x + its hook symbols from a guest ELF; neither a FIXEDBIN+symbols ELF nor a compilable guest exists today.'));
  });

  test('espnow: guest TX/RX via espnowLoopback (FIXEDBIN/compile-gated, skip-convert while blocked)', async ({ page }) => {
    test.skip(!on('espnow'), 'C61W_ONLY filter');
    const r = await bridgeProbe(page);
    expect(r.bridge).toBeTruthy();
    expect(r.espnow.receiveRc).toBe(0);
    const hits = fixtureCensus('espnow');
    if (hits.length) {
      test.skip(true, `C61 espnow FIXEDBIN present (${hits.join(', ')}) but the live mirror body (S31 FIXEDBIN espnowLoopback shape: SEND_CB/TX/RX serial + runner loopback truth) is not implemented in this probe-only lane — no fake pass.`);
    }
    test.skip(true, BLOCKER('espnow', 'Engine seam is ready (probe receiveRc=0 above; native soc.rs ESP-NOW test) — only the guest binary is missing.'));
  });
});
