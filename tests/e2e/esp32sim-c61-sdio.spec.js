import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 SDIO-slave HOST TRANSFER cell (FE lane, 2026-12-16) — the
// classic ESP32 SDIO-slave cell (tests/e2e/esp32-sdio-slave.spec.js,
// PROVEN shape) cloned onto openhw-esp32c61 with the packet-echo
// fixture. FULL proof, not init-level: the host packet must reach the
// guest (SDIO_SLAVE_RX len=16 + the INFO hexdump carrying the PING
// bytes) AND the guest echo must come back host-side byte-exact
// (host truth state==='echo', echoMatch, r4Hex — classic asserts
// verbatim). Init tokens alone (SDIO_SLAVE_READY) are NOT sufficient
// and are never asserted as a pass on their own; the c61-sec sdio
// cell (esp32sim-c61-sec.spec.js) remains the init-level proof.
//
// WHAT THIS PROVES (same seam as the classic cell):
//   1. The `openhw-sdio-host` component performs its host bring-up:
//      CMD5(0) -> R4 0x20ff8000, CMD5(OCR) -> R4 0xa0ff8000 (ready,
//      2 IO functions), CMD3 -> RCA 1, CMD7 -> Command, CMD52 CCCR
//      writes (IO_ENABLE fn1, INT_ENABLE, fn1 block size 512).
//   2. Its CMD53 function-1 FIFO packet ("OPENHW-SDIO-PING", 16 B) is
//      pushed through esp32sim_bridge_slc_host_push (runner transport
//      in esp32sc-runner.ts startSdioHost, pre-boot, NO chip gate —
//      attaches by component type) and, on the C61, the bridge
//      dispatch hits the esp32c61_bus arm (engine
//      wasm/src/host_bridge.rs:1136 esp32c61_bus, :1719 push arm,
//      :1765 take arm — landed d4efe6c9, in pin bb8199dd). The
//      guest's SLC receive DMA delivers it to real IDF sdio_slave
//      packet mode.
//   3. The guest echoes the packet back; the runner drains it with
//      esp32sim_bridge_slc_take and the host component's
//      received-bytes state (lastRxText/lastRxLen/echoMatch) is
//      asserted — host truth, never serial-only. Guest serial
//      markers SDIO_SLAVE_READY / SDIO_SLAVE_RX len=16 /
//      SDIO_SLAVE_ECHO_SENT len=16 + the guest INFO hexdump of the
//      received buffer corroborate.
//
// SEAM SPLIT (honest scope, carried over from the classic cell): the
// pinned bridge exports ONLY the SLC packet queues; CMD5/CCCR above
// are the component's host-driver bookkeeping mirroring the engine
// constants — no claim is made about an engine card_state. The
// packet echo itself is real guest DMA over the two bridge queues.
// The guest driver may also emit one 1-byte 0x00 frame at init (as
// on classic), so packetsReceived is asserted >= 1 and the LAST
// received packet is asserted byte-exact.
//
// FIRMWARE: FIXEDBIN merged flash (bootloader@0x0, ptable@0x8000,
// app@0x10000), public/firmware/esp32c61-sdio-fixture.bin sha256
// 92c78eb24697736f8fa8f4cc0edc7e0517dad3c7e420a0216b2ebc4eed655b20
// (248320 B; NOTICE esp32c61-sdio-NOTICE.txt). Guest: engine
// tools/c61-sdio/main/main.c (IDF v5.5.4 packet-mode echo, verbatim
// classic flow/tokens), native evidence
// docs/evidence/c61-sdio-fixture/README.md (esp32sim tree; CLI
// ceiling READY+RX-wait, browser cell = transfer proof per its
// recipe). No backend compile is involved (board `firmware` attr ->
// FIXEDBIN:), so a production preview serves this cell.
//
// PIN: PINNED_WASM_SHA256 parsed live from esp32sim-chips.spec.js
// (bb8199dd0d06c25435845216e0ad30440a4cbb178ec92d30b8523b41779e6a26
// at lane start, repin-28 incl. the esp32c61_bus SLC wasm arm).
// Recorded live at runtime, never hardcoded as the gate.
//
// RUN (isolated lane): fresh build (rm -rf dist), own preview
// strictPort, then
//   PW_BASE_URL=http://localhost:<free> npx playwright test tests/e2e/esp32sim-c61-sdio.spec.js --workers=1
// Filter: C61SDIO_ONLY=probe|sdio (serial, --workers=1).
//
// === LIVE RUN 2026-12-16 (FE md e3798bce, pin bb8199dd repin-28) ===
// Fresh build (rm -rf dist, vite built in 46.34s RC=0,
// public/version.json reverted; disk guard df free 3298MiB >= 2560MiB
// before build, 3186MiB after), own preview :5607 strictPort
// (127.0.0.1, ss-checked free), served wasm sha256 bb8199dd… ==
// PINNED (live parse from esp32sim-chips.spec.js; curl + in-cell
// asserted) and served esp32c61-sdio-fixture.bin sha256 92c78eb2…
// == disk (curl + in-cell asserted), serial --workers=1 per cell +
// one full-spec run, software-GL (LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe;
// /usr/lib64/dri/swrast_dri.so + lvp_icd.x86_64.json verified),
// TMPDIR=<wt>/.tmp-vitest, backend :5000 health ok (already up;
// FIXEDBIN — health only, no compile). Memory gates (two readings
// >=4096MiB + PSI-full-avg10 <=2 per launch; load1 reported
// honestly, launches per the >=4096MiB+PSI rule):
//   build 8379+8489MiB PSI 0.00/0.00 load1 5.11/6.30;
//   preview 7861+7528 PSI 0.37/0.20 load1 12.10/11.53;
//   probe 6841+6397 PSI 0.06/0.04 load1 10.68/10.23;
//   sdio 5772+6123 PSI 0.00/0.00 load1 8.52/8.24;
//   full 9933+9688 PSI 0.00/0.00 load1 12.43/12.88.
// Per-cell filtered runs (1 passed 1 skipped each, RC=0), then a
// full-spec run (2 passed, 2.6m, RC=0):
//   probe PASS: C61SDIO_BRIDGE_PROBE shaOk=true
//     digest=bb8199dd0d06c25435845216e0ad30440a4cbb178ec92d30b8523b41779e6a26
//     bridge=1998752 cpuHz=160000000, all lifecycle + SLC-queue
//     exports (esp32sim_bridge_slc_host_push/take) true,
//     fixtureDigest=92c78eb2… fixtureBytes=248320.
//   sdio HOST TRANSFER PASS (filtered + full, identical tokens):
//     SDIO_SLAVE_READY
//     SDIO_SLAVE_RX len=16
//     I (88) sdio_slave_echo: 0x4080c2f0   4f 50 45 4e 48 57 2d 53  44 49 4f 2d 50 49 4e 47  |OPENHW-SDIO-PING|
//     SDIO_SLAVE_ECHO_SENT len=16
//     (guest lines appear twice in the log — verdict.serial +
//     snapshot concatenation, classic harness shape; hexdump form
//     asserted 'ascii', spaced-hex bytes also verbatim above.)
//     Host truth (verbatim): {"state":"echo","packetsReceived":2,
//     "packetsSent":1,"lastRxText":"OPENHW-SDIO-PING",
//     "lastRxLen":16,"echoMatch":true,"r4Hex":"0xa0ff8000"} —
//     packetsReceived=2 includes the guest's 1-byte 0x00 init
//     frame (CMD53 R len=1 echoMatch=0) before the echo; the LAST
//     packet is byte-exact (classic carry-over). Component state
//     sdioState=command negotiated=true lastRxText=
//     OPENHW-SDIO-PING lastRxLen=16 echoMatch=true
//     packetsSent=1 packetsReceived=2 r4Hex=0xa0ff8000.
//     attach log chip=esp32c61 (startSdioHost: esp32sc-runner.ts
//     :2024, pre-boot call :4236, push :2045 / take :2060; engine
//     esp32c61_bus wasm/src/host_bridge.rs:1136, push arm :1719,
//     take arm :1765). RSS 158088kB.
// FULL host-transfer proof on openhw-esp32c61 (guest RX + guest
// hexdump payload + guest ECHO_SENT + host-side byte-exact echo) —
// supersedes the init-level-only verdict of the c61-sec sdio cell
// for the transfer claim; FEATURES flip judgement stays with the
// main lane.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);

const PACKET = 'OPENHW-SDIO-PING';
const PACKET_LEN = 16;
const FIXTURE = 'esp32c61-sdio-fixture.bin';
const FIXTURE_URL = '/firmware/esp32c61-sdio-fixture.bin';
const FIXTURE_SHA256 = '92c78eb24697736f8fa8f4cc0edc7e0517dad3c7e420a0216b2ebc4eed655b20';
const FIXTURE_BYTES = 248320;
// Guest ESP_LOG_BUFFER_HEXDUMP (INFO, tools/c61-sdio/main/main.c:108)
// of the received buffer: the 16 PING bytes as a spaced hex dump.
const PING_HEX_SPACED = '4f 50 45 4e 48 57 2d 53 44 49 4f 2d 50 49 4e 47';
const fixturePath = (name) => join(HERE, '..', '..', 'public', 'firmware', name);

const ONLY = process.env.C61SDIO_ONLY || '';
const on = (g) => !ONLY || ONLY === g;

// Runner/component SDIO state, wherever the harness surfaces it:
// component instance telemetry (state spread by getSyncState) or the
// board-instance `sdio` mirror published by the runner. (Classic
// esp32-sdio-slave.spec.js helper, verbatim.)
function sdioStateOf(verdict, id) {
  const live = (verdict.liveOop || {})[id] || {};
  if (live.sdioState || live.lastRxText || live.r4Hex) return live;
  const st = live.state || {};
  if (st.lastRxText || st.sdio) return st.sdio || st;
  const tel = (verdict.telemetry || []).find((t) => t.id === id);
  const d = tel?.details || {};
  const cand = d.state || d.metrics?.state || d.custom || d.metrics?.custom || {};
  if (cand.lastRxText || cand.sdioState || cand.sdio) return cand.sdio || cand;
  const boardTel = (verdict.telemetry || []).find((t) => t.id === 'board1');
  const bs = boardTel?.details?.state || boardTel?.details?.metrics?.state || {};
  if (bs.sdio) return bs.sdio;
  if (live.sdio) return live.sdio;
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

// Guest hexdump evidence: 'ascii' when the dump's ASCII column carries
// the packet text, 'spaced-hex' when the 16 PING bytes appear as the
// spaced hex sequence, null when neither is present (logged lines
// carry the raw dump so a FAIL is pinpointable).
function hexdumpForm(serial) {
  const s = String(serial || '');
  if (s.includes(PACKET)) return 'ascii';
  const norm = s.toLowerCase().replace(/\s+/g, ' ');
  if (norm.includes(PING_HEX_SPACED)) return 'spaced-hex';
  return null;
}

function guestEchoLines(serial) {
  return String(serial || '').split('\n').filter((l) =>
    l.includes('SDIO_SLAVE_') || l.includes('sdio_slave_echo'));
}

// In-page bridge probe of the served pinned wasm (c61-sec/c61-core
// shape): sha256 == PINNED (parsed live from esp32sim-chips.spec.js),
// esp32sim_new_bridge('esp32c61') constructs @160MHz, lifecycle +
// SLC-queue exports present, and the served sdio-fixture digest/bytes
// match the in-tree bin (92c78eb2… / 248320).
async function probeBridge(page) {
  const probe = await page.evaluate(async (expectedSha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const exportNames = [
      'esp32sim_alloc', 'esp32sim_free', 'esp32sim_new_bridge',
      'esp32sim_cpu_hz', 'esp32sim_load', 'esp32sim_boot',
      'esp32sim_run', 'esp32sim_out_take', 'esp32sim_delete',
      'esp32sim_bridge_slc_host_push', 'esp32sim_bridge_slc_take',
    ];
    const exportsPresent = {};
    for (const n of exportNames) exportsPresent[n] = typeof w[n] === 'function';
    const buf = new TextEncoder().encode('esp32c61');
    const p = w.esp32sim_alloc(buf.length);
    let emu = 0;
    try {
      mem().set(buf, p);
      emu = Number(w.esp32sim_new_bridge(p, buf.length, 4, 0)) || 0;
    } finally { w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(await (await fetch('/firmware/esp32c61-sdio-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      exportsPresent,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('C61SDIO_PIN', JSON.stringify({ pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8 }));
  console.log('C61SDIO_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk, 'served wasm sha256 != PINNED (live parse from esp32sim-chips.spec.js)').toBe(true);
  expect(probe.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
  expect(probe.cpuHz).toBe(160000000);
  for (const [name, present] of Object.entries(probe.exportsPresent)) {
    expect(present, `bridge export ${name} missing on pinned wasm`).toBe(true);
  }
  expect(probe.fixtureDigest, 'served sdio-fixture sha256 != 92c78eb2… (FE committed bin)').toBe(FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(FIXTURE_BYTES);
  return probe;
}

// Served fixture sha must equal disk sha (c61-sec/wireless shape).
async function assertServedFixture(page, name, expectedSha) {
  const diskPath = fixturePath(name);
  const served = await page.evaluate(async (n) => {
    const bytes = new Uint8Array(await (await fetch(`/firmware/${n}`)).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }, name);
  const disk = createHash('sha256').update(readFileSync(diskPath)).digest('hex');
  console.log('C61SDIO_FIXTURE_SHA', JSON.stringify({ name, served, disk, expected: expectedSha }));
  expect(served, `${name} served sha != disk sha`).toBe(disk);
  expect(served, `${name} sha != pinned fixture sha`).toBe(expectedSha);
}

test.describe('esp32sim C61 SDIO slave host transfer (classic cell shape on openhw-esp32c61)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('C61SDIO_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('C61SDIO_WORKER:', t.slice(0, 600));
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

  function sdioTruthLines() {
    return workerLines
      .filter((l) => l.includes('SDIO host truth'))
      .map((l) => { try { return JSON.parse(l.slice(l.indexOf('{'))); } catch { return null; } })
      .filter(Boolean);
  }

  test('probe: served sha == PINNED (live), esp32c61 @160MHz + SLC exports, sdio-fixture sha 92c78eb2', async ({ page }) => {
    test.skip(!on('probe'), 'C61SDIO_ONLY filter');
    console.log('C61SDIO_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8,
      fixture: FIXTURE, fixtureSha256: FIXTURE_SHA256, fixtureBytes: FIXTURE_BYTES,
      haveFixture: existsSync(fixturePath(FIXTURE)),
    }));
    await probeBridge(page);
    console.log('C61SDIO_RSS_KB:', chromiumVmRssKb());
  });

  test('CMD5 negotiation + CMD53 packet echo through slc_host_push/take (openhw-esp32c61)', async ({ page }) => {
    test.skip(!on('sdio'), 'C61SDIO_ONLY filter');
    await probeBridge(page);
    await assertServedFixture(page, FIXTURE, FIXTURE_SHA256);
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
      components: [
        // C61 board booting the committed IDF sdio_slave flash (FIXEDBIN).
        { id: 'board1', type: args.type, attrs: { firmware: args.firmware }, x: 100, y: 100 },
        // Pin-less virtual SDIO host: placed (floating, like ble-network);
        // the runner attaches the SLC queue transport to it by type.
        { id: 'sdio1', type: 'openhw-sdio-host', attrs: { packet: args.packet }, x: 450, y: 120 },
      ],
      wires: [],
      code: '// fixed C61 sdio-slave firmware (FIXEDBIN)',
    }), { type: 'openhw-esp32c61', packet: PACKET, firmware: FIXTURE_URL });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate((packet) => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'SDIO_SLAVE_ECHO_SENT',
      selectTelemetry: ['board1', 'sdio1'], telemetryMode: 'detail',
    }), PACKET);
    const rssKb = chromiumVmRssKb();
    console.log('C61SDIO_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    console.log('C61SDIO_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-1000),
    }));
    console.log('C61SDIO_LIVEOOP_SDIO1:', JSON.stringify((verdict.liveOop || {}).sdio1 || {}).slice(0, 1200));
    console.log('C61SDIO_TELEMETRY_SDIO1:', JSON.stringify(
      (verdict.telemetry || []).find((t) => t.id === 'sdio1') || null).slice(0, 1600));
    console.log('C61SDIO_TELEMETRY_BOARD:', JSON.stringify(
      (verdict.telemetry || []).find((t) => t.id === 'board1') || null).slice(0, 800));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest booted the IDF sdio_slave driver, announced readiness, received
    // the exact host packet and queued the echo. verdict.serial is a capped
    // prefix window; the needle check above already ran over the full text,
    // and the snapshot tail (last window) is asserted as well. (Classic
    // shape, verbatim.)
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
    const allSerial = `${String(verdict.serial || '')}\n${String(snap?.serialText || '')}`;
    console.log('C61SDIO_SNAP_TAIL_HAS:', JSON.stringify({
      ready: String(snap?.serialText || '').includes('SDIO_SLAVE_READY'),
      echo: String(snap?.serialText || '').includes('SDIO_SLAVE_ECHO_SENT'),
    }));
    console.log('C61SDIO_GUEST_LINES:', JSON.stringify(guestEchoLines(allSerial)));
    expect(allSerial).toContain('SDIO_SLAVE_READY');
    expect(allSerial).toContain('SDIO_SLAVE_RX len=16');
    expect(allSerial).toContain('SDIO_SLAVE_ECHO_SENT len=16');
    // Payload corroboration: the guest INFO hexdump of the received
    // buffer carries the exact PING bytes (ascii column or spaced hex).
    const dumpForm = hexdumpForm(allSerial);
    console.log('C61SDIO_HEXDUMP_FORM:', dumpForm);
    expect(dumpForm, 'guest hexdump carries no OPENHW-SDIO-PING bytes (ascii column or spaced hex)').toBeTruthy();

    // Host truth: the echo packet arrived back at the SDIO host component
    // byte-exact (CMD5 R4 ready word recorded by its negotiation).
    const truths = sdioTruthLines();
    console.log('C61SDIO_HOST_TRUTHS:', JSON.stringify(truths));
    const echo = truths.find((t) => t.state === 'echo' && t.lastRxText === PACKET);
    expect(echo).toBeTruthy();
    expect(echo.echoMatch).toBe(true);
    expect(echo.lastRxLen).toBe(16);
    expect(echo.r4Hex).toBe('0xa0ff8000');

    // Same bytes on the component instance state (telemetry mirror).
    const st = sdioStateOf(verdict, 'sdio1');
    console.log('C61SDIO_STATE_SDIO1:', JSON.stringify(st));
    expect(st).not.toBeNull();
    expect(st.lastRxText).toBe(PACKET);
    expect(Number(st.lastRxLen)).toBe(16);
    expect(st.echoMatch).toBe(true);
    expect(Number(st.packetsReceived)).toBeGreaterThanOrEqual(1);
    expect(Number(st.packetsSent)).toBeGreaterThanOrEqual(1);
    expect(st.r4Hex || st.r4 || '').toBeTruthy();

    expect(rssKb).toBeLessThanOrEqual(2097152);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
