import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';

// ESP32-S31 FIXEDBIN stimulus fixtures #6 (engine
// docs/evidence/s31-fixtures6/README.md; IDF v6.1 guests, merged images
// bootloader@0x2000/ptable@0x8000/app@0x10000, flash 2 MiB). FE copies
// committed at FE md 412e9d55 (see
// public/firmware/esp32s31-fixtures6-NOTICE.txt):
//   esp32s31-i2s-fixture.bin  4f6cc5b04cbc343d97d47c4d69a3d35c91fe62ae3349170ed9224fd87e3bbb9b
//   esp32s31-twai-fixture.bin 2a61e2ade17c899802ef7c566b5fc7b46fb30273b76712c1b89cd2df10c9c14e
// PARLIO (esp32s31-parlio-fixture.bin, same commit) stays
// BLOCKED-engine (AXI-GDMA IN-trigger seam absent; guest hangs after
// PARLIO_EN:0 natively) — deliberately NOT wired in this spec.
//
// Pin: 5bf4cf9576ceaf65f9e9583266d1faed510b22f6e9a99eaa209387e4ba6b7b50
// (repin-22). Cells are FIXEDBIN loads, pin-agnostic across repins
// (guest images unchanged); the per-cell bridge probe asserts served
// sha == PINNED below.
//
// Recipes per the evidence README "FE-cell recipes" section. Asserts
// are the guests' own marker lines, verbatim vs the native boots — no
// loosening. Per-cell circuit notes:
//  - I2S (duplex std 16 kHz/16-bit, BCLK GPIO2 / WS GPIO3 / DOUT GPIO4
//    / DIN GPIO5): ONE boot carries both proofs, in guest order.
//    TX: MAX98357 DAC on BCLK/WS/DOUT (mirror esp32sim-i2s-chips TX
//    cells); runner driveEsp32I2s() drains esp32sim_bridge_i2s_take
//    (port 0) into the DAC model — host truth dacTotalFrameCount > 0
//    asserted alongside I2S6_TX_OK.
//    RX: INMP441 mic on WS/SCK/SD (mirror i2s-chips RX cells); runner
//    driveEsp32I2sRx() polls the first wired mic model
//    (onMicrophoneRequest) and pushes stereo i16 via the i2sPcm
//    service (esp32sim_bridge_i2s_feed) — runner audit 2026-12-15:
//    BOTH pumps are chip-generic (esp32sc-runner.ts driveEsp32I2s /
//    driveEsp32I2sRx, gated only on bridgeLive / a wired model; no
//    per-family gate excludes esp32s31), so no runner change was
//    needed for the S31 family. The mic models' idle pattern is
//    4660,-2345,22136,4369,-30000,30000,-1,1 (PATTERN in
//    esp32sim-i2s-chips.spec.js, hex 1234/f6d7/5678/1111/...); the
//    guest prints its first four RX words w0..w3 as hex, so the fed
//    words must appear verbatim (native no-stimulus boot prints
//    w0..w3=0x0000 silence — asserted ABSENT here so an unpumped run
//    fails loudly instead of passing on the native zeros).
//  - TWAI-FD: board ALONE (no canPeer attr, no peer component). The
//    guest's own ILBP loopback+self-test FD frame (id 0x123, len 20,
//    dlc 11, data i*3+5) round-trips guest-internally exactly as the
//    native boot; only guest tokens are asserted. The pinned wasm's
//    S31 CAN host-dispatch arm does NOT exist yet (engine lane
//    agent/s31-can-dispatch in flight; peer cell follows after its
//    repin): the bridge probe asserts esp32sim_can_receive ctrl0/1
//    rc=[1,1] (no such controller in the host dispatch) +
//    esp32sim_can_take=0 on this pin, documenting the absence. A
//    loopback frame by design never reaches take_tx, so no
//    HOST_TWAI_TX / canPeer loopback is asserted (its absence is
//    asserted to pin that).
//
// Browser run 2026-12-15 (pin 5bf4cf95 = repin-22, preview :5569
// strictPort served-sha verified 5bf4cf95 over HTTP, serial
// S31F6_ONLY=i2s then =twai --workers=1, build green 42.2s fresh
// rm -rf dist, software-GL env (mesa lvp ICD + 50_mesa verified),
// TMPDIR=<wt>/.tmp-vitest; gates: build MemAvailable 6967/6967 MiB
// load1 10.60 PSI-full-avg10 0.00, i2s 7126/7126 load1 7.95 PSI
// 0.01, twai 7539/7539 load1 6.27 PSI 0.00):
//   PASS i2s (probe digest 5bf4cf95 bridge @320MHz i2sFeedRc=2
//        i2sTakeIdle=0; TX_WRITE bytes=1024 frames=256, TX_OK,
//        host dacTotalFrameCount=481 > 0; RX_READ w0=0x1234
//        w1=0xf6d7 w2=0x5678 w3=0x1111 — the mic idle pattern at
//        phase 0, silence-zeros line absent; RX_OK/DONE). RSS 473 MB.
//   PASS twai (probe canReceiveRc=[1,1] canReceiveFdRc=[1,1]
//        canTake=0 — S31 host CAN dispatch absent on this pin as
//        expected; guest loopback verbatim: TX_WAIT tx_cb=1,
//        RX_WAIT taken=1 rx_cb=1, RX id=0x123 len=20 dlc=11 fdf=1
//        data=05080b0e1114171a, RX_OK/DONE; no HOST_TWAI_TX line).
//        RSS 474 MB. Peer cell follows the agent/s31-can-dispatch
//        repin (main lane) — this cell's [1,1] probe assert will
//        fail loudly there by design; replace board-alone proof
//        with the canPeer cell then, do not loosen.
//
// Env: S31F6_ONLY=i2s|twai

const ONLY = process.env.S31F6_ONLY || '';
const onlyOk = (g) => !ONLY || ONLY === g;

const PINNED_WASM_SHA256 = '3dd85acb1ae5145d77abeb0e4d129276227fa7910db34220a0a9149fd3fe0b6f';
// Mic models' idle pattern (esp32sim-i2s-chips.spec.js PATTERN):
// 4660=0x1234, -2345=0xf6d7, 22136=0x5678, 4369=0x1111.
const PATTERN_HEX = ['1234', 'f6d7', '5678', '1111'];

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
  page.on('pageerror', (e) => console.log('S31F6_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim/i.test(t)) {
      workerLines.push(t);
      console.log('S31F6_WORKER:', t.slice(0, 600));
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

// In-page bridge probe of the served pinned wasm (fixtures4/5 shape):
// sha256 == PINNED, esp32sim_new_bridge('esp32s31') constructs @320 MHz.
// kind 'i2s': also esp32sim_bridge_i2s_feed/_take idle truth (mirror
// esp32sim-i2s-chips s31 probe: feed(8B) rc=2 frames, take idle 0).
// kind 'twai': also esp32sim_can_receive ctrl0/1 (+FD-flagged offers)
// and esp32sim_can_take (mirror esp32sim-twai-chips probeCan).
async function probeBridge(page, kind) {
  const probe = await page.evaluate(async (k) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const buf = new TextEncoder().encode('esp32s31');
    const p = w.esp32sim_alloc(buf.length);
    let emu = 0;
    try {
      mem().set(buf, p);
      emu = Number(w.esp32sim_new_bridge(p, buf.length, 2, 0)) || 0;
    } finally { w.esp32sim_free(p, buf.length); }
    const out = {
      digest,
      bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      hasI2sFeed: typeof w.esp32sim_bridge_i2s_feed === 'function',
      hasI2sTake: typeof w.esp32sim_bridge_i2s_take === 'function',
      i2sFeedRc: null, i2sTakeIdle: null,
      hasCanReceive: typeof w.esp32sim_can_receive === 'function',
      hasCanTake: typeof w.esp32sim_can_take === 'function',
      canReceiveRc: null, canReceiveFdRc: null, canTake: null,
    };
    if (emu && k === 'i2s' && out.hasI2sFeed) {
      const q = w.esp32sim_alloc(8);
      mem().set(new Uint8Array([0, 0, 0x10, 0, 0, 0, 0x20, 0]), q);
      out.i2sFeedRc = Number(w.esp32sim_bridge_i2s_feed(emu, 0, q, 8));
      w.esp32sim_free(q, 8);
      const cap = 256; const p2 = w.esp32sim_alloc(cap);
      if (out.hasI2sTake) out.i2sTakeIdle = Number(w.esp32sim_bridge_i2s_take(emu, 0, p2, cap));
      w.esp32sim_free(p2, cap);
    }
    if (emu && k === 'twai' && out.hasCanReceive && out.hasCanTake) {
      const q = w.esp32sim_alloc(4);
      try {
        mem().set([0xde, 0xad, 0xbe, 0xef], q);
        out.canReceiveRc = [0, 1].map((ctrl) => Number(w.esp32sim_can_receive(emu, ctrl, q, 4, 0x123, 0)));
        out.canReceiveFdRc = [0, 1].map((ctrl) => Number(w.esp32sim_can_receive(emu, ctrl, q, 4, 0x123, 4)));
      } finally { w.esp32sim_free(q, 4); }
      out.canTake = Number(w.esp32sim_can_take(emu)) || 0;
    }
    if (emu) { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
    return out;
  }, kind);
  console.log(`S31F6_${kind.toUpperCase()}_BRIDGE_PROBE`, JSON.stringify(probe));
  expect(probe.digest).toBe(PINNED_WASM_SHA256);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(320000000);
  return probe;
}

test.describe('ESP32-S31 FIXEDBIN fixtures #6 (i2s/twai)', () => {
  test.setTimeout(420000);
  let workerLines = [];
  test.beforeEach(async ({ page }) => { workerLines = []; await setupPage(page, workerLines); });

  test('I2S S31: TX 1024B/256f to DAC tap (frames>0) + RX mic stimulus w0..w3=1234/f6d7/5678/1111 (duplex GPIO2/3/4/5)', async ({ page }) => {
    test.skip(!onlyOk('i2s'), 'S31F6_ONLY filter');
    const probe = await probeBridge(page, 'i2s');
    expect(probe.hasI2sFeed).toBe(true);
    expect(probe.hasI2sTake).toBe(true);
    // Idle truth on this pin (i2s-chips s31 probe): feed accepts
    // frames, take drains nothing on a fresh bridge.
    expect(probe.i2sFeedRc).toBe(2);
    expect(probe.i2sTakeIdle).toBe(0);

    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          attrs: { firmware: '/firmware/esp32s31-i2s-fixture.bin' },
        },
        { id: 'dac1', type: 'openhw-max98357', attrs: {}, x: 450, y: 80 },
        { id: 'mic1', type: 'openhw-inmp441', attrs: {}, x: 450, y: 220 },
      ],
      wires: [
        // TX tap: BCLK GPIO2 / WS GPIO3 / DOUT GPIO4 -> DAC.
        { from: 'board1:GPIO3', to: 'dac1:LRC' },
        { from: 'board1:GPIO2', to: 'dac1:BCLK' },
        { from: 'board1:GPIO4', to: 'dac1:DIN' },
        { from: 'board1:3V3', to: 'dac1:VIN' },
        { from: 'board1:GND.1', to: 'dac1:GND' },
        // RX stimulus: BCLK GPIO2 / WS GPIO3 / DIN GPIO5 -> mic.
        { from: 'board1:3V3', to: 'mic1:VDD' },
        { from: 'board1:GND.1', to: 'mic1:GND' },
        { from: 'board1:GND.1', to: 'mic1:L/R' },
        { from: 'board1:GPIO3', to: 'mic1:WS' },
        { from: 'board1:GPIO2', to: 'mic1:SCK' },
        { from: 'board1:GPIO5', to: 'mic1:SD' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'I2S6_DONE', { selectTelemetry: ['dac1', 'mic1'] });
    dumpSerial('s31fix6-i2s-serial.txt', serial);
    const i2sLines = serial.split('\n').filter((l) => l.includes('I2S6_'));
    console.log('S31F6_I2S_LINES', JSON.stringify(i2sLines));
    const dac = (verdict.liveOop || {}).dac1 || {};
    console.log('S31F6_I2S_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      dacTotalFrameCount: dac.totalFrameCount, dacPeak: dac.peakAmplitude,
      tail: serial.slice(-1200),
    }));
    console.log('S31F6_I2S_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // TX stage (native boot verbatim).
    expect(serial).toContain('I2S6_BOOT');
    expect(serial).toContain('I2S6_NEW err=0x0 tx=1 rx=1');
    expect(serial).toContain('I2S6_TX_INIT err=0x0');
    expect(serial).toContain('I2S6_RX_INIT err=0x0');
    expect(serial).toContain('I2S6_TX_ENABLE err=0x0');
    expect(serial).toContain('I2S6_TX_WRITE err=0x0 bytes=1024 frames=256');
    expect(serial).toContain('I2S6_TX_OK frames=256 bytes=1024');
    // Host truth: guest DMA frames decoded by the wired DAC model
    // (runner driveEsp32I2s tap, mirror i2s-chips TX cells).
    expect(Number(dac.totalFrameCount || 0)).toBeGreaterThan(0);
    // RX stage: mic stimulus fed words (native no-stimulus boot
    // prints w0..w3=0x0000 — that silence line must be ABSENT here,
    // proving the runner mic pump seeded the engine RX seam).
    expect(serial).toContain('I2S6_RX_ENABLE err=0x0');
    expect(serial).toContain(
      `I2S6_RX_READ err=0x0 bytes=1024 frames=256 w0=0x${PATTERN_HEX[0]} w1=0x${PATTERN_HEX[1]} w2=0x${PATTERN_HEX[2]} w3=0x${PATTERN_HEX[3]}`);
    expect(serial).not.toContain('w0=0x0000 w1=0x0000 w2=0x0000 w3=0x0000');
    expect(serial).toContain('I2S6_RX_OK bytes=1024');
    expect(serial).toContain('I2S6_TX_DISABLE err=0x0');
    expect(serial).toContain('I2S6_RX_DISABLE err=0x0');
    expect(serial).toContain('I2S6_DEL err=0x0');
    expect(serial).toContain('I2S6_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('TWAI S31: FD loopback id0x123 len20 dlc11 TWAI6 sequence (board alone; host CAN dispatch absent rc=[1,1])', async ({ page }) => {
    test.skip(!onlyOk('twai'), 'S31F6_ONLY filter');
    const probe = await probeBridge(page, 'twai');
    // Dispatch-absence truth on this pin: no S31 arm in the pinned
    // wasm host CAN dispatch (engine lane agent/s31-can-dispatch in
    // flight; peer cell follows after its repin). rc 1 = no such
    // controller; can_take drains nothing. If a future pin mounts
    // the S31 dispatch this assert fails loudly and the peer cell
    // replaces the board-alone loopback proof — do not loosen.
    expect(probe.hasCanReceive).toBe(true);
    expect(probe.hasCanTake).toBe(true);
    expect(probe.canReceiveRc).toEqual([1, 1]);
    expect(probe.canTake).toBe(0);

    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s31-twai-fixture.bin' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }, 'TWAI6_DONE');
    dumpSerial('s31fix6-twai-serial.txt', serial);
    const twaiLines = serial.split('\n').filter((l) => l.includes('TWAI6_'));
    console.log('S31F6_TWAI_LINES', JSON.stringify(twaiLines));
    console.log('S31F6_TWAI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    console.log('S31F6_TWAI_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest-internal loopback sequence (native boot verbatim).
    expect(serial).toContain('TWAI6_BOOT');
    expect(serial).toContain('TWAI6_NEW err=0x0');
    expect(serial).toContain('TWAI6_CB_REG err=0x0');
    expect(serial).toContain('TWAI6_ENABLE err=0x0');
    expect(serial).toContain('TWAI6_TX err=0x0 id=0x123 len=20 dlc=11 fdf=1');
    expect(serial).toContain('TWAI6_TX_WAIT err=0x0 tx_cb=1');
    expect(serial).toContain('TWAI6_RX_WAIT taken=1 rx_cb=1');
    expect(serial).toContain('TWAI6_RX id=0x123 len=20 dlc=11 fdf=1 data=05080b0e1114171a');
    expect(serial).toContain('TWAI6_RX_OK id=0x123 len=20');
    expect(serial).toContain('TWAI6_DISABLE err=0x0');
    expect(serial).toContain('TWAI6_DEL err=0x0');
    expect(serial).toContain('TWAI6_DONE');
    // No host peer on this cell by design (board alone, no canPeer):
    // a loopback frame never reaches the wire tap, so no
    // HOST_TWAI_TX line may appear — its presence would mean the
    // circuit silently gained a peer this proof does not claim.
    expect(serial).not.toContain('HOST_TWAI_TX');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
