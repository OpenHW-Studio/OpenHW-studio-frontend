import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// MULTI-NODE Thread/Zigbee frame transit in the browser: two simulated
// ESP32-C6 boards in one circuit, exchanging real 802.15.4 frames.
//
// Relay mechanism (runner audit, esp32sc-runner.ts):
// - Opt-in per board: attr `thread:1` (or explicit `threadGatewayUrl`);
//   `startThread` (~:1144) silently returns unless the wasm exports
//   esp32sim_radio154_take + esp32sim_radio154_receive_ch.
// - URL: network-gateway URL with /api/network-gateway replaced by
//   /api/thread-gateway (default ws://127.0.0.1:5030/... from
//   gateway-link.ts), room = attrs.room || attrs.sessionId || netRoom
//   || boardId — boards WITHOUT a shared room attr sit in private
//   rooms and never hear each other.
// - `pumpThread` (~:1291) drains esp32sim_radio154_take frames as
//   [channel][rssi -65][PSDU] WS binary messages and injects peer
//   frames via esp32sim_radio154_receive_ch (<=8/tick).
// - The Go gateway (openhw-unified-gateway ble_thread.go
//   handleThreadGateway) broadcasts binary frames verbatim to the
//   other clients in the same ?sessionId= room. No in-page JS->JS
//   injection exists on this path.
// - Distinct per-board MAC via attr macAddress (startThread :1162),
//   applied before boot; required so the two guests have distinct
//   EUI-64s (the native two-instance proof uses 02:00:00:00:00:01/02).
//
// Thread leg mirrors the engine native two-instance proof
// (esp32sim wasm/openhw-probe/thread-two-instance-proof.mjs): both
// ot_cli guests get the same fixed active dataset, board1 forms the
// partition (leader), board2 attaches (child/router), then
// `ot ping` board1 -> board2 mesh-local IPv6. The single-board boot
// cells in esp32-virt-thread-boot.spec.js explicitly do NOT claim
// this transit; esp32-virt-154.spec.js proves only raw PSDU transit
// with Arduino esp_ieee802154 sketches.
//
// Zigbee leg: the only C6-classic Zigbee fixture in public/firmware
// is esp32sc-c6-zigbee-switch.bin, the HA_on_off_switch COORDINATOR
// (it forms a network and opens steering; see
// esp32sc-c6-thread-zigbee-NOTICE.txt). There is no HA_on_off_light
// END-DEVICE fixture for C6/C5/H2 (the S31 light bin is also a
// coordinator, SDK v2), so a coordinator+end-device join/toggle cell
// cannot be built from stocked fixtures. This leg therefore runs
// two coordinator boards in one thread room and records what
// actually happens (formed PANs); the join/toggle claim stays
// blocked on the missing ED fixture.
//
// MEASURED 2026-12-15 (FE tip 6692d4f6, bridge pin 5bf4cf95 =
// repin-22, served-sha verified; preview :5577 strictPort, build
// fresh green 43.27s; software-GL LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe, mesa swrast
// /usr/lib64/dri/swrast_dri.so verified; backend :5000 ok and
// gateway :5030 (openhw-gw) already up — thread relay connects
// both boards: `[Esp32ScRunner] thread relay
// {"url":"ws://127.0.0.1:5030/api/thread-gateway?sessionId=thread-transit-c6","queued":0}`):
//   THREAD PASS (run3, this file, TRANSIT_ONLY=thread --workers=1):
//     board2 pre-role `disabled`; board1 `Role detached -> leader`
//     (Partition ID 0x3499bd2e in run3; 0x68cec272 in run2),
//     `ot state` -> leader; board2 `Role detached -> child`,
//     `ot state` -> child; shared mesh-local prefix
//     fd75:cbde:7c66:47bd::/64 (leader ML-EID
//     fd75:cbde:7c66:47bd:ee2:6fe3:8f82:d629, child ML-EID
//     fd75:cbde:7c66:47bd:a383:15d6:cf4c:7560 — the dataset's random
//     mesh-local prefix, identical in both runs2/3 because the
//     fixed dataset carries it); ping board1 -> child ML-EID:
//     `16 bytes from fd75:cbde:7c66:47bd:a383:15d6:cf4c:7560:
//     icmp_seq=2 hlim=255 time=51ms`, stats 3 transmitted /
//     3 received. So the :5030 thread-gateway room relay carries
//     full OpenThread MLE attach + ICMP above it between two
//     in-page emu instances — this is no longer substrate-only.
//     Final-form rerun (run4, after the skip-convert edits below):
//     PASS again — board1 leader, board2 child->router by ping
//     time, ping 3 transmitted / 3 received to
//     fd75:cbde:7c66:47bd:48d5:b803:827e:8b5f (`icmp_seq=2
//     hlim=255 time=73ms`).
//     Caveats seen in-stream (non-fatal): board2 attach logs
//     `Failed to process Child ID Request: Security` and
//     ChannelAccessFailure/NoAck MeshForwarder retries (channel 24
//     from the fixed dataset; WS hop latency vs the guest ACK
//     budget) — attach still completed first attempt in both runs.
//   ZIGBEE BLOCKED-fixture (run1, TRANSIT_ONLY=zigbee): two
//     coordinators in room thread-transit-zb-c6 formed SEPARATE
//     networks — verbatim: `Formed network successfully (Extended
//     PAN ID: 02:00:00:ff:fe:00:00:01, PAN ID: 0x00b0, Channel:13,`
//     + `Network(0x00b0) is open for 180 seconds`, and `Extended
//     PAN ID: 02:00:00:ff:fe:00:00:02, PAN ID: 0x23e6, Channel:13`
//     + `Network(0x23e6) is open for 180 seconds`; steering started
//     on both; zero joined/associated lines. Missing leg = the
//     end-device fixture (no ED bin stocked), NOT the relay: both
//     boards were in the same thread room and the Thread leg above
//     proves the same relay carries stack traffic. Test below is
//     therefore skip-converted BLOCKED-fixture with its diagnostic
//     body preserved; stock an HA_on_off_light ED bin for C6,
//     point board2 at it, drop the skip, and assert join+toggle.
//
// Env: TRANSIT_ONLY=thread|zigbee (default: both)

const ONLY = process.env.TRANSIT_ONLY || '';

const OT_FW = '/firmware/esp32sc-c6-thread-otcli.bin';
const ZB_FW = '/firmware/esp32sc-c6-zigbee-switch.bin';
// Fixed active dataset from the engine native two-instance proof
// (IDF ot_cli README sample): both nodes join the one partition.
const DATASET = '0e080000000000010000000300001835060004001fffe00208fe7bb701f5f1125d0708fd75cbde7c6647bd0510b3914792d44f45b6c7d76eb9306eec94030f4f70656e5468726561642d35383332010258320410e35c581af5029b054fc904a24c2b27700c0402a0fff8';
const THREAD_ROOM = 'thread-transit-c6';
const ZIGBEE_ROOM = 'thread-transit-zb-c6';

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('TRANSIT_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/thread relay|Esp32ScRunner/.test(t)) console.log('TRANSIT_CONSOLE:', t.slice(0, 400));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  // Dual-board settle like esp32-virt-154 (3 s races page init and
  // both boards boot the placeholder sketch).
  await page.waitForTimeout(7000);
}

const radioAttrs = (room, mac) => ({
  thread: '1',
  gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway',
  room,
  macAddress: mac,
});

// snapshot().serialText is only the last 4000 chars of the MERGED
// two-board stream. Accumulate it with an anchor-overlap merge so
// mark-relative searches (answers attributed to the board injected
// most recently) work across the whole run.
function mergeTail(acc, tail) {
  if (!tail) return;
  const anchor = tail.slice(0, 32);
  const idx = acc.text.lastIndexOf(anchor);
  if (idx >= 0) {
    const skipped = acc.text.length - idx;
    if (skipped < tail.length) acc.text += tail.slice(skipped);
    return;
  }
  acc.text += tail;
  if (acc.text.length > 600000) acc.text = acc.text.slice(-400000);
}

async function poll(page, acc, ms = 1500) {
  await page.waitForTimeout(ms);
  const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
  const tail = String(snap?.serialText || '');
  mergeTail(acc, tail);
  acc.lastTail = tail;
  return snap;
}

async function waitFor(page, acc, pred, timeoutMs, label) {
  const t0 = Date.now();
  let lastLog = 0;
  while (Date.now() - t0 < timeoutMs) {
    await poll(page, acc, 1500);
    const r = pred(acc.text);
    if (r) {
      console.log('TRANSIT_WAIT_OK', label, JSON.stringify(r).slice(0, 400));
      return r;
    }
    if (Date.now() - lastLog > 30000) {
      lastLog = Date.now();
      console.log('TRANSIT_WAITING', label, 'accLen', acc.text.length,
        'tail=', JSON.stringify(acc.text.slice(-300)));
    }
  }
  throw new Error(`timeout waiting for ${label}; tail=${JSON.stringify(acc.text.slice(-800))}`);
}

async function inject(page, acc, boardId, cmd) {
  await poll(page, acc, 400);
  const mark = acc.text.length;
  const r = await page.evaluate(
    ([t, b]) => window.OpenHWE2E.serialInput(t, b),
    [`${cmd}\n`, boardId],
  );
  console.log('TRANSIT_INJECT', boardId, cmd, JSON.stringify(r));
  return mark;
}

// Inject one ot command and wait for its `Done` after the mark.
async function injectDone(page, acc, boardId, cmd, timeoutMs = 60000) {
  const mark = await inject(page, acc, boardId, cmd);
  await waitFor(page, acc, (t) => (t.slice(mark).includes('Done') ? true : null), timeoutMs, `${boardId}:${cmd}`);
  return mark;
}

// Inject `ot state` and return the parsed role from the answer segment.
// Retries the (idempotent) inject when no Done lands — a single early
// inject can be dropped — and never throws: a stall is reported as
// '(timeout)' so the caller can cross-check the other board and still
// attempt the join leg. Role parse is token-based (the duplicated tap
// garbles line adjacency: 'ot sot statetate').
async function queryState(page, acc, boardId, timeoutMs = 90000) {
  const t0 = Date.now();
  let mark = await inject(page, acc, boardId, 'ot state');
  while (Date.now() - t0 < timeoutMs) {
    try {
      await waitFor(page, acc, (t) => (t.slice(mark).includes('Done') ? true : null), 20000, `${boardId}:ot state`);
      break;
    } catch {
      console.log('TRANSIT_STATE_RETRY', boardId, 'tail=', JSON.stringify((acc.lastTail || '').slice(-200)));
      if (Date.now() - t0 >= timeoutMs) return '(timeout)';
      mark = await inject(page, acc, boardId, 'ot state');
    }
  }
  const seg = acc.text.slice(mark);
  const doneIdx = seg.indexOf('Done');
  const toks = [...seg.slice(0, Math.max(doneIdx, 0)).matchAll(/\b(leader|router|child|detached|disabled)\b/g)];
  return toks.length ? toks[toks.length - 1][1] : '(unparsed)';
}

// `ot ipaddr` -> mesh-local EID (full 8-group match; not fe80, not an
// RLOC ff:fe00 locator), mirroring the native probe's meshLocalEid.
// The duplicated tap garbles the merged stream: spanning false
// candidates appear once, the true ML-EID repeats in both tap copies,
// so pick the most frequent passing candidate in the answer window
// (window ends at the second `Done` — one per tap copy).
function meshLocalEid(segment) {
  const counts = new Map();
  for (const m of segment.matchAll(/[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}/gi)) {
    const a = m[0].toLowerCase();
    if (a.split(':').length !== 8) continue;
    if (a.startsWith('fe80') || a.includes(':ff:fe00:') || a.endsWith(':fc00')) continue;
    if (!/^fd[0-9a-f]{2}:/.test(a)) continue;
    counts.set(a, (counts.get(a) || 0) + 1);
  }
  let best = null;
  let bestN = 0;
  for (const [a, n] of counts) {
    if (n > bestN) { best = a; bestN = n; }
  }
  return best;
}

async function queryIpaddr(page, acc, boardId, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const mark = await inject(page, acc, boardId, 'ot ipaddr');
    try {
      await waitFor(page, acc, (t) => (t.slice(mark).includes('Done') ? true : null), 25000, `${boardId}:ot ipaddr`);
    } catch {
      console.log('TRANSIT_IPADDR_RETRY', boardId, '(no Done)');
      continue;
    }
    // Settle: the clean second tap copy of the answer flushes after
    // the first post-Done poll (observed: Done triggers before the
    // ML-EID line is merged cleanly).
    await poll(page, acc, 2000);
    await poll(page, acc, 2000);
    let seg = acc.text.slice(mark, mark + 6000);
    const done1 = seg.indexOf('Done');
    if (done1 >= 0) {
      const done2 = seg.indexOf('Done', done1 + 4);
      if (done2 >= 0) seg = seg.slice(0, done2);
    }
    const mle = meshLocalEid(seg);
    console.log('TRANSIT_IPADDR_PARSE', boardId, mle);
    if (mle) return mle;
    console.log('TRANSIT_IPADDR_RETRY', boardId, '(unparsed; seg tail=', JSON.stringify(seg.slice(-300)), ')');
  }
  return null;
}

test.describe('Multi-node Thread transit on C6 pair (browser)', () => {
  test.setTimeout(900000);

  test('two ot_cli boards join one network (leader+child) and ping', async ({ page }) => {
    test.skip(ONLY && ONLY !== 'thread', 'TRANSIT_ONLY filter');
    await setupPage(page);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
      components: [
        { id: 'board1', type: 'openhw-esp32c6', x: 100, y: 100, attrs: { firmware: OT_FW, ...radioAttrs(THREAD_ROOM, '02:00:00:00:00:01') } },
        { id: 'board2', type: 'openhw-esp32c6', x: 380, y: 100, attrs: { firmware: OT_FW, ...radioAttrs(THREAD_ROOM, '02:00:00:00:00:02') } },
      ],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const acc = { text: '' };
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 480000, serialNeedle: 'Role detached -> leader',
      telemetryMode: 'detail', selectTelemetry: ['board1', 'board2'],
    }));

    let leaderRole = '(never queried)';
    let joinerRole = '(never queried)';
    let mle1 = null;
    let mle2 = null;
    let pingStats = null;
    let pingReplies = 0;
    try {
      // Both guests boot to the ot_cli prompt (merged stream).
      await waitFor(page, acc, (t) => (t.includes('OpenThread attached to netif') && t.includes('esp32c6>') ? true : null), 180000, 'both-boot-prompt');
      // Sanity: board2 console answers before board1 starts anything.
      joinerRole = await queryState(page, acc, 'board2');
      console.log('TRANSIT_BOARD2_PRE_ROLE', joinerRole);

      // Board1 forms the partition with the fixed dataset.
      await injectDone(page, acc, 'board1', `ot dataset set active ${DATASET}`);
      await injectDone(page, acc, 'board1', 'ot ifconfig up');
      await injectDone(page, acc, 'board1', 'ot thread start');
      await waitFor(page, acc, (t) => (t.includes('Role detached -> leader') ? true : null), 240000, 'board1-leader-line');
      leaderRole = await queryState(page, acc, 'board1');
      console.log('TRANSIT_BOARD1_ROLE', leaderRole);

      // Board2 attaches to the same partition.
      const joinMark = acc.text.length;
      for (const cmd of [`ot dataset set active ${DATASET}`, 'ot ifconfig up', 'ot thread start']) {
        try {
          await injectDone(page, acc, 'board2', cmd, 45000);
        } catch (e) {
          console.log('TRANSIT_BOARD2_INJECT_SOFTFAIL', cmd, String(e.message || e).slice(0, 250));
        }
      }
      const t0 = Date.now();
      let joined = false;
      while (!joined && Date.now() - t0 < 300000) {
        try {
          joined = await waitFor(page, acc, (t) => {
            const seg = t.slice(joinMark);
            return (seg.includes('Role detached -> child') || seg.includes('Role child -> router')) ? true : null;
          }, 45000, 'board2-child-line');
        } catch { /* poll state below, then keep waiting */ }
        joinerRole = await queryState(page, acc, 'board2', 45000).catch(() => '(state-timeout)');
        console.log('TRANSIT_BOARD2_ROLE_POLL', joinerRole, 'joined=', joined);
        if (/^(child|router)$/.test(joinerRole)) joined = true;
        if (joinerRole === 'leader') break;
      }
      console.log('TRANSIT_BOARD2_ROLE_FINAL', joinerRole, 'joined=', joined);

      if (/^(child|router)$/.test(joinerRole)) {
        mle2 = await queryIpaddr(page, acc, 'board2');
        mle1 = await queryIpaddr(page, acc, 'board1');
        console.log('TRANSIT_MLE', mle1, mle2);
        if (mle1 && mle2) {
          for (let attempt = 1; attempt <= 2 && (!pingStats || pingStats.rx < 1); attempt++) {
            const mark = await inject(page, acc, 'board1', `ot ping ${mle2} 8 3 1`);
            try {
              await waitFor(page, acc, (t) => {
                const seg = t.slice(mark);
                pingReplies = Math.max(pingReplies, [...seg.matchAll(/bytes from [0-9a-f:]+: icmp_seq=/gi)].length);
                const m = seg.match(/(\d+) packets transmitted, (\d+) packets received/);
                if (m) pingStats = { tx: +m[1], rx: +m[2] };
                return pingStats ? true : null;
              }, 90000, 'board1-ping-stats');
            } catch {
              console.log('TRANSIT_PING_RETRY', attempt, 'no stats; tail=', JSON.stringify(acc.text.slice(-300)));
            }
            console.log('TRANSIT_PING', JSON.stringify({ attempt, to: mle2, pingReplies, pingStats }));
          }
        }
      }
    } finally {
      dumpSerial('thread-transit-serial.txt', acc.text);
      try {
        const verdict = await runP;
        console.log('TRANSIT_RUN_VERDICT', JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
          liveOopThread: {
            board1: verdict.liveOop?.board1?.thread || verdict.liveOop?.board1?.diag?.thread || null,
            board2: verdict.liveOop?.board2?.thread || verdict.liveOop?.board2?.diag?.thread || null,
          },
        }));
        dumpSerial('thread-transit-verdict-liveoop.txt', JSON.stringify(verdict.liveOop || {}, null, 2).slice(0, 20000));
      } catch (e) {
        console.log('TRANSIT_RUN_VERDICT_ERROR', String(e).slice(0, 300));
      }
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    }

    expect(leaderRole).toBe('leader');
    expect(joinerRole).toMatch(/^(child|router)$/);
    expect(mle1).toBeTruthy();
    expect(mle2).toBeTruthy();
    expect(mle1.split(':').slice(0, 4).join(':')).toBe(mle2.split(':').slice(0, 4).join(':'));
    expect(pingStats).toBeTruthy();
    expect(pingStats.rx).toBeGreaterThanOrEqual(1);
    expect(pingReplies).toBeGreaterThanOrEqual(1);
  });
});

const BLOCKED_ZB_REASON =
  'BLOCKED-fixture: no Zigbee END-DEVICE firmware is stocked in public/firmware '
  + '(esp32sc-c6-zigbee-switch.bin is the HA_on_off_switch coordinator; the S31 light bin is also a '
  + 'coordinator). Measured 2026-12-15 with both boards in one thread room: two coordinators formed '
  + 'separate PANs (verbatim: Extended PAN 02:00:00:ff:fe:00:00:01 -> PAN 0x00b0 ch13, Extended PAN '
  + '02:00:00:ff:fe:00:00:02 -> PAN 0x23e6 ch13, both "is open for 180 seconds" + steering started, '
  + 'zero joined/associated lines). Missing leg = ED fixture, not the relay (Thread leg proves the '
  + 'same :5030 thread room carries MLE+ICMP). Un-skip when an HA_on_off_light ED bin for C6 is '
  + 'stocked: point board2 at it and assert join + on/off toggle lines.';

test.describe('Multi-node Zigbee pair on C6 (browser)', () => {
  test.setTimeout(900000);

  test('Zigbee end-device joins coordinator and on/off toggle transits (BLOCKED-fixture)', async ({ page }) => {
    test.skip(true, BLOCKED_ZB_REASON);
    test.skip(ONLY && ONLY !== 'zigbee', 'TRANSIT_ONLY filter');
    await setupPage(page);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
      components: [
        { id: 'board1', type: 'openhw-esp32c6', x: 100, y: 100, attrs: { firmware: ZB_FW, ...radioAttrs(ZIGBEE_ROOM, '02:00:00:00:00:01') } },
        { id: 'board2', type: 'openhw-esp32c6', x: 380, y: 100, attrs: { firmware: ZB_FW, ...radioAttrs(ZIGBEE_ROOM, '02:00:00:00:00:02') } },
      ],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const acc = { text: '' };
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 180000, serialNeedle: 'Network steering started',
      telemetryMode: 'detail', selectTelemetry: ['board1', 'board2'],
    }));
    const pans = () => [...new Set([...acc.text.matchAll(/PAN ID: (0x[0-9a-f]+)/g)].map((m) => m[1]))];
    try {
      await waitFor(page, acc, (t) => (t.includes('Network steering started') ? true : null), 240000, 'zigbee-steering');
      // Let both coordinators beacon inside the shared room.
      await poll(page, acc, 30000);
      console.log('TRANSIT_ZB_PANS', JSON.stringify(pans()));
      console.log('TRANSIT_ZB_JOIN_LINES', JSON.stringify({
        joined: (acc.text.match(/joined|Joined|associated|Associated/g) || []).length,
        formedCount: (acc.text.match(/Formed network successfully/g) || []).length,
      }));
    } finally {
      dumpSerial('zigbee-transit-serial.txt', acc.text);
      try {
        const verdict = await runP;
        console.log('TRANSIT_ZB_VERDICT', JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
          liveOopThread: {
            board1: verdict.liveOop?.board1?.thread || verdict.liveOop?.board1?.diag?.thread || null,
            board2: verdict.liveOop?.board2?.thread || verdict.liveOop?.board2?.diag?.thread || null,
          },
        }));
        dumpSerial('zigbee-transit-verdict-liveoop.txt', JSON.stringify(verdict.liveOop || {}, null, 2).slice(0, 20000));
      } catch (e) {
        console.log('TRANSIT_ZB_VERDICT_ERROR', String(e).slice(0, 300));
      }
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    }
    // Diagnostic asserts (this body is the measured two-coordinator
    // run preserved under the BLOCKED-fixture skip above): both
    // guests formed + steering, PAN set logged above. On un-skip
    // with a real ED board2, replace these with join + toggle
    // line asserts.
    expect(pans().length).toBeGreaterThanOrEqual(1);
    expect(acc.text).toContain('Formed network successfully');
    expect(acc.text).toContain('Network steering started');
    expect(acc.text).not.toContain('Guru Meditation');
  });
});
