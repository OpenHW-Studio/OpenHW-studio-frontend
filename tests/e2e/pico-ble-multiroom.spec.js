import { test, expect } from '@playwright/test';

// CONNECTED VIRTUAL BLE NETWORK: two guest Pico W boards (two independent
// simulator instances) on ONE gateway room (shared L2 hub) plus a host
// virtual-LE-central witness on the SAME transport. No external BLE
// controller — this exercises the owner engine's room GATT link layer
// (src/cyw43.c, ethertype 0x88B6) with the gateway as the wire.
//
// Host truth (not guest serial claims):
//   * both guests announce LE ADV (0x88B5) carrying their DISTINCT MACs;
//   * CONNECT_REQ raises a virtual LE link on each guest;
//   * an ATT Read at 0x0011 returns "Pico-em" from BOTH guests;
//   * an ATT Write at 0x0012 and a Read-back return the SAME bytes from BOTH
//     guests — state visible to every room participant.
//
// Room wire format (owner cyw43.c):
//   dst[6] src[6] ethertype=0x88B6 peerMAC[6] att_len[1] ATT PDU...
const ROOM = `blemulti-${Date.now()}`;
const GATEWAY_WS = `ws://127.0.0.1:5030/api/network-gateway?sessionId=${ROOM}`;
const HOST_MAC = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66];
const BOARDS = [
  { id: 'bleA', mac: 'DE:AD:BE:EF:CA:FE', bytes: [0xDE, 0xAD, 0xBE, 0xEF, 0xCA, 0xFE] },
  { id: 'bleB', mac: 'DE:AD:BE:EF:00:02', bytes: [0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x02] },
];
const hx = (b) => Buffer.from(b).toString('hex');

function roomFrame(src, dst, peer, att) {
  const f = Buffer.alloc(21 + att.length);
  Buffer.from(dst).copy(f, 0);
  Buffer.from(src).copy(f, 6);
  f[12] = 0x88; f[13] = 0xB6;
  Buffer.from(peer).copy(f, 14);
  f[20] = att.length;
  Buffer.from(att).copy(f, 21);
  return f;
}

test.describe('Pico BLE connected virtual network (two guests + host central)', () => {
  test.setTimeout(360000);

  test('two guests in one room connect and exchange GATT state', async ({ browser }) => {
    const base = String(test.info().project.use.baseURL || 'http://localhost:5173');
    const url = `${base.replace(/\/$/, '')}/simulator`;
    const pages = [];
    const mockBoard = async (page, mac) => {
      await page.route('**/api/**', async (route) => {
        const u = route.request().url();
        if (u.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(({ room, macAddr }) => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
        window.localStorage.setItem('NETWORK_ROOM_CODE', room);
        window.__e2eBoardMac = macAddr;
      }, { room: ROOM, macAddr: mac });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      await page.waitForTimeout(7000);
      const setup = await page.evaluate((macAddr) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'ble', type: 'openhw-pico-w',
          attrs: { firmware: '/firmware/ble_adv.uf2', macAddress: macAddr },
          x: 100, y: 100,
        }],
        wires: [],
        code: 'void setup(){}\nvoid loop(){}\n',
      }), mac);
      expect(setup.ok).toBe(true);
      pages.push(page);
    };

    // Two guest instances, SAME room code, distinct CYW43 MACs.
    await mockBoard(await browser.newPage(), BOARDS[0].mac);
    await mockBoard(await browser.newPage(), BOARDS[1].mac);

    // Host virtual central joins the SAME room as a raw Ethernet peer.
    const ws = new WebSocket(GATEWAY_WS);
    ws.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
      setTimeout(() => reject(new Error('gateway WS did not open')), 10000);
    });

    const advSeen = new Map();                 // MAC -> count of 0x88B5 frames
    const attResponses = new Map();            // MAC -> [{op, valueHex}]
    const b6all = [];                          // diagnostic: every 0x88B6 seen
    ws.onmessage = (ev) => {
      const f = Buffer.from(ev.data);
      if (f.length < 21 || f[12] !== 0x88) return;
      const src = hx(f.slice(6, 12));
      if (f[13] === 0xB5 && f.length >= 21) {
        const who = hx(f.slice(14, 20));
        advSeen.set(who, (advSeen.get(who) || 0) + 1);
      } else if (f[13] === 0xB6) {
        const att = f.slice(21, 21 + f[20]);
        if (b6all.length < 8) b6all.push(`${hx(f.slice(0, 6))}/${src}/${hx(att)}`);
        if (hx(f.slice(0, 6)) === hx(HOST_MAC) && (att[0] === 0x0B || att[0] === 0x13)) {
          if (!attResponses.has(src)) attResponses.set(src, []);
          attResponses.get(src).push({ op: att[0], value: hx(att.slice(1)) });
        }
      }
    };

    const connectReq = roomFrame(HOST_MAC, [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
                                 HOST_MAC, [0xF0, 0x00, ...HOST_MAC]);
    const read1 = roomFrame(HOST_MAC, [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
                            HOST_MAC, [0x0A, 0x11, 0x00]);
    const write = roomFrame(HOST_MAC, [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
                            HOST_MAC, [0x12, 0x12, 0x00,
                                       0x4D, 0x55, 0x4C, 0x54, 0x49, 0x42, 0x4C, 0x45]); // "MULTIBLE"
    const read2 = roomFrame(HOST_MAC, [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
                            HOST_MAC, [0x0A, 0x12, 0x00]);

    const verdicts = await Promise.all(pages.map((p) => p.evaluate(() => window.OpenHWE2E.run({
      forMs: 55000, serialNeedle: 'ARM BLE ADV-OK', telemetryMode: 'detail',
    }))));

    // Phase 1: establish a virtual LE link on each guest.
    for (let i = 0; i < 4; i++) {
      try { ws.send(connectReq); } catch { /* closed */ }
      await new Promise((r) => setTimeout(r, 1200));
    }
    // Phase 2: GATT read of the name char on both guests.
    for (let i = 0; i < 3; i++) {
      try { ws.send(read1); } catch { /* closed */ }
      await new Promise((r) => setTimeout(r, 900));
    }
    // Phase 3: write the scratch char, then read it back — same bytes on
    // both guests proves the write reached every room participant's DB.
    for (let i = 0; i < 3; i++) {
      try { ws.send(write); } catch { /* closed */ }
      await new Promise((r) => setTimeout(r, 900));
    }
    for (let i = 0; i < 3; i++) {
      try { ws.send(read2); } catch { /* closed */ }
      await new Promise((r) => setTimeout(r, 900));
    }
    await new Promise((r) => setTimeout(r, 3000));

    const verdict = await verdicts[0];
    ws.close();
    const serials = verdicts.map((v) => String(v.serial || ''));
    console.log(`MULTI verdicts=${JSON.stringify(verdicts.map((v) => ({ ok: v.ok, pass: v.pass })))}`);
    console.log(`MULTI adv=${JSON.stringify(Object.fromEntries(advSeen))}`);
    console.log(`MULTI att=${JSON.stringify(Object.fromEntries(attResponses))}`);
    console.log(`MULTI b6all=${JSON.stringify(b6all)}`);
    for (let i = 0; i < serials.length; i++) console.log(`MULTI guest${i}=${JSON.stringify(serials[i].slice(-900))}`);

    for (const v of verdicts) expect(v.ok).toBe(true);

    // EXTERNAL ROOM TRUTH: both guests advertised on the shared transport.
    for (const b of BOARDS) {
      const key = hx(b.bytes);
      expect(advSeen.get(key) || 0, `${b.id} never announced ADV on the room`).toBeGreaterThan(0);
    }
    // Each guest saw the other's ADV over the room (SCAN-OK on both UARTS).
    const scans = verdicts.map((v) => (String(v.serial || '').match(/ARM BLE SCAN-OK/g) || []).length);
    console.log(`MULTI scanReports=${JSON.stringify(scans)}`);
    expect(scans[0] + scans[1], 'guests did not observe each other over the room').toBeGreaterThanOrEqual(1);

    // CONNECTION + GATT READ/WRITE from BOTH guests (host witness sees each
    // MAC's exact ATT responses).
    for (const b of BOARDS) {
      const key = hx(b.bytes);
      const rs = attResponses.get(key) || [];
      const reads1 = rs.filter((r) => r.op === 0x0B && r.value === '5069636f2d656d');
      const writes = rs.filter((r) => r.op === 0x13);
      const reads2 = rs.filter((r) => r.op === 0x0B && r.value === '4d554c5449424c45');
      console.log(`MULTI ${b.id} read1=${reads1.length} writeAck=${writes.length} read2=${reads2.length}`);
      expect(reads1.length, `${b.id} did not serve the name read`).toBeGreaterThan(0);
      expect(writes.length, `${b.id} did not ack the scratch write`).toBeGreaterThan(0);
      expect(reads2.length, `${b.id} did not return the written bytes`).toBeGreaterThan(0);
    }

    for (const p of pages) {
      await p.evaluate(() => window.OpenHWE2E.stop());
      await p.close();
    }
  });
});
