import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// Classic ESP32 SDIO-slave cell (openhw-esp32 on the esp32sim runner).
//
// WHAT THIS PROVES: the browser SDIO host path end to end.
//   1. The `openhw-sdio-host` component (emulator repo) performs its host
//      bring-up: CMD5(0) -> R4 0x20ff8000, CMD5(OCR) -> R4 0xa0ff8000
//      (ready, 2 IO functions), CMD3 -> RCA 1, CMD7 -> Command, CMD52 CCCR
//      writes (IO_ENABLE fn1, INT_ENABLE, fn1 block size 512).
//   2. Its CMD53 function-1 FIFO packet ("OPENHW-SDIO-PING", 16 B) is pushed
//      through esp32sim_bridge_slc_host_push (runner transport in
//      esp32sc-runner.ts startSdioHost) and the guest's SLC receive DMA
//      delivers it to real IDF sdio_slave packet mode.
//   3. The guest echoes the packet back; the runner drains it with
//      esp32sim_bridge_slc_take and the host component's received-bytes
//      state (lastRxText/lastRxLen/echoMatch) is asserted — host truth,
//      never serial-only. Guest serial markers SDIO_SLAVE_READY /
//      SDIO_SLAVE_RX len=16 / SDIO_SLAVE_ECHO_SENT len=16 corroborate.
//
// SEAM SPLIT (honest scope): the pinned bridge (a4f5f315...) exports ONLY
// the SLC packet queues; the engine Rust peer CMD5/52/53 model
// (ClassicSlc::sdio_cmd5/52/53) has no wasm export, so CMD5/CCCR above are
// the component's host-driver bookkeeping mirroring the engine constants —
// no claim is made about engine card_state. The packet echo is real guest
// DMA over the two queue exports (Node-probed on the pinned wasm before
// this cell existed; see public/firmware/esp32-sdio-slave-NOTICE.txt).
// The guest driver also emits one 1-byte 0x00 frame at init (observed in
// the probe), so packetsReceived is asserted >= 1 and the LAST received
// packet is asserted byte-exact.
//
// FIRMWARE: FIXEDBIN merged 4 MiB flash (bootloader@0x1000, ptable@0x8000,
// app@0x10000) built from ESP-IDF v5.5.4's sdio_slave example reduced to a
// packet echo; build commands + source in esp32-sdio-slave-NOTICE.txt.
// No backend compile is involved (board `firmware` attr -> FIXEDBIN:).
//
// RUN (isolated lane): launch vite from this worktree with the emulator
// worktree on the alias (until both branches merge, the default
// ../openhw-studio-emulator does not contain the component):
//   VITE_EMULATOR_PATH=../wt-emu-sdiohost npm run dev -- --port <free>
//   PW_BASE_URL=http://localhost:<free> npx playwright test tests/e2e/esp32-sdio-slave.spec.js --workers=1
//
// SWEEP-A2 (2026-12-14): cherry-picked onto current md (FE edc7de94 +
// emulator landing prep 539de4d on agent/sweep-a2-emu, pin b06d3b65 —
// the pin DOES export esp32sim_bridge_slc_host_push/take, classic-only
// in wasm host_bridge.rs `esp32_bus` dispatch). C6/C5: an Arduino sketch
// calling the IDF sdio_slave_initialize compiles+links on the backend
// (probed 2026-12-14, esp32c6/esp32c5 FQBNs DONE) and the engine mounts the
// shared SDIO slave core natively, but there is no C6/C5 SLC-queue wasm
// export, so no browser loopback cell exists for them yet. P4: the same
// sketch FAILS to link (undefined reference to sdio_slave_initialize —
// P4 has an SDIO host, no slave driver in IDF v5.5.4), so P4 SDIO-slave
// guest firmware is impossible via the backend. S3 stays red ✗ (no SLC
// register map sourced — FEATURES.md/S3 SDIO BLOCKED evidence).
const PACKET = 'OPENHW-SDIO-PING';

// Runner/component SDIO state, wherever the harness surfaces it:
// component instance telemetry (state spread by getSyncState) or the
// board-instance `sdio` mirror published by the runner.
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

test.describe('classic ESP32 SDIO slave (browser SDIO host + SLC queues)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SDIO_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('SDIO_WORKER:', t.slice(0, 600));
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

  // Classic (ESP32) + SC + CAM share the classic SLC engine; the same
  // FIXEDBIN guest boots on all three board types (sweep-a2; CAM added
  // when its Ethernet cell proved the cam preset boots classic images).
  for (const boardType of ['openhw-esp32', 'openhw-esp32sc', 'openhw-esp32cam']) {
  test(`CMD5 negotiation + CMD53 packet echo through slc_host_push/take (${boardType})`, async ({ page }) => {
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
      components: [
        // Classic board booting the committed IDF sdio_slave flash (FIXEDBIN).
        { id: 'board1', type: args.type, attrs: { firmware: '/firmware/esp32-sdio-slave-flash.bin' }, x: 100, y: 100 },
        // Pin-less virtual SDIO host: placed (floating, like ble-network);
        // the runner attaches the SLC queue transport to it by type.
        { id: 'sdio1', type: 'openhw-sdio-host', attrs: { packet: args.packet }, x: 450, y: 120 },
      ],
      wires: [],
      code: '// fixed classic sdio-slave firmware (FIXEDBIN)',
    }), { type: boardType, packet: PACKET });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate((packet) => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'SDIO_SLAVE_ECHO_SENT',
      selectTelemetry: ['board1', 'sdio1'], telemetryMode: 'detail',
    }), PACKET);
    const rssKb = chromiumVmRssKb();
    console.log('SDIO_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
    console.log('SDIO_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-1000),
    }));
    console.log('SDIO_LIVEOOP_SDIO1:', JSON.stringify((verdict.liveOop || {}).sdio1 || {}).slice(0, 1200));
    console.log('SDIO_TELEMETRY_SDIO1:', JSON.stringify(
      (verdict.telemetry || []).find((t) => t.id === 'sdio1') || null).slice(0, 1600));
    console.log('SDIO_TELEMETRY_BOARD:', JSON.stringify(
      (verdict.telemetry || []).find((t) => t.id === 'board1') || null).slice(0, 800));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest booted the IDF sdio_slave driver, announced readiness, received
    // the exact host packet and queued the echo. verdict.serial is a capped
    // prefix window; the needle check above already ran over the full text,
    // and the snapshot tail (last window) is asserted as well.
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
    const allSerial = `${String(verdict.serial || '')}\n${String(snap?.serialText || '')}`;
    console.log('SDIO_SNAP_TAIL_HAS:', JSON.stringify({
      ready: String(snap?.serialText || '').includes('SDIO_SLAVE_READY'),
      echo: String(snap?.serialText || '').includes('SDIO_SLAVE_ECHO_SENT'),
    }));
    expect(allSerial).toContain('SDIO_SLAVE_READY');
    expect(allSerial).toContain('SDIO_SLAVE_RX len=16');
    expect(allSerial).toContain('SDIO_SLAVE_ECHO_SENT len=16');

    // Host truth: the echo packet arrived back at the SDIO host component
    // byte-exact (CMD5 R4 ready word recorded by its negotiation).
    const truths = sdioTruthLines();
    console.log('SDIO_HOST_TRUTHS:', JSON.stringify(truths));
    const echo = truths.find((t) => t.state === 'echo' && t.lastRxText === PACKET);
    expect(echo).toBeTruthy();
    expect(echo.echoMatch).toBe(true);
    expect(echo.lastRxLen).toBe(16);
    expect(echo.r4Hex).toBe('0xa0ff8000');

    // Same bytes on the component instance state (telemetry mirror).
    const st = sdioStateOf(verdict, 'sdio1');
    console.log('SDIO_STATE_SDIO1:', JSON.stringify(st));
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
  }
});
