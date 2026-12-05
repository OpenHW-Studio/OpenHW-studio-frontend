/**
 * ble-virtual-hub.ts — Lazy-loaded in-browser Virtual BLE Air, ATT/GATT,
 * Distance-Based RSSI, SMP, and HCI PCAP (LINKTYPE 201) Engine.
 *
 * Zero overhead when BLE is off: `simulation.worker.ts` only dynamically
 * imports this module when a board enables `ble !== 'off'`.
 */

export type BleMode = 'off' | 'virtual' | 'virtual-worker' | 'hci';

export interface VirtualBleDeviceConfig {
  id: string;
  name: string;
  mac: string;
  rssi: number;
  advHex?: string;
  x?: number;
  y?: number;
  streamPreset?: 'none' | 'heart-rate' | 'temp' | 'battery';
  gattDb?: BleGattEntry[];
}

export interface BleGattEntry {
  handle: number;
  uuid: number | string;
  props: number;
  valueHex?: string;
  value?: string;
  serviceUuid?: number | string;
}

export interface BleBoardState {
  boardId: string;
  boardType: string;
  mode: BleMode;
  deviceName: string;
  macAddress: string;
  x: number;
  y: number;
  advertising: boolean;
  scanning: boolean;
  advData: Uint8Array;
  txPackets: number;
  rxPackets: number;
  connectedPeers: number;
  gattDb: BleGattEntry[];
  nearbyDevices: VirtualBleDeviceConfig[];
  subscribedHandles: Set<number>;
  onH4Rx?: (pkt: Uint8Array) => void;
  onSmpPublicKey?: (handle: number, peerPubKeyXY: Uint8Array) => Promise<Uint8Array | null>;
}

export interface BlePcapRecord {
  timeUs: number;
  dir: 'tx' | 'rx';
  data: Uint8Array;
}

export const BLE_GATEWAY_DEFAULT_URL = 'ws://127.0.0.1:5099/api/ble-gateway';
const BLE_PCAP_MAX_PACKETS = 4096;
const BLE_MAX_RANGE_PX = 1400;

export function resolveBleGatewayUrl(attrs?: Record<string, any>): string {
  const custom = String(attrs?.bleGatewayUrl || attrs?.bleHciRelayUrl || '').trim();
  if (custom) return custom;
  const netGw = String(attrs?.gatewayUrl || '').trim();
  if (netGw) {
    return netGw.replace(/\/api\/network-gateway(?:\?.*)?$/, '/api/ble-gateway');
  }
  return BLE_GATEWAY_DEFAULT_URL;
}

export function parseMacBytes(mac: string): Uint8Array {
  const parts = String(mac || '').trim().split(/[:-]/).filter(Boolean);
  if (parts.length !== 6) return new Uint8Array([0x02, 0x00, 0x00, 0x00, 0x00, 0x01]);
  const out = new Uint8Array(6);
  for (let i = 0; i < 6; i++) {
    out[5 - i] = parseInt(parts[i], 16) & 0xff;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) & 0xff;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function buildNameAdvPayload(name: string): Uint8Array {
  const enc = new TextEncoder().encode(String(name || 'OpenHW-BLE').slice(0, 24));
  const out = new Uint8Array(3 + 2 + enc.length);
  out[0] = 2; out[1] = 0x01; out[2] = 0x06;
  out[3] = enc.length + 1; out[4] = 0x09;
  out.set(enc, 5);
  return out;
}

export function computeDistanceRssi(ax: number, ay: number, bx: number, by: number, baseRssi = -52): number {
  const dx = (Number(ax) || 0) - (Number(bx) || 0);
  const dy = (Number(ay) || 0) - (Number(by) || 0);
  const distPx = Math.hypot(dx, dy);
  if (distPx <= 1) return Math.max(-95, Math.min(-35, baseRssi));
  const meters = Math.max(0.25, distPx / 80);
  const rssi = Math.round(baseRssi - 20 * Math.log10(meters));
  return Math.max(-105, Math.min(-35, rssi));
}

export function buildLeAdvReportEvent(macLE: Uint8Array, advData: Uint8Array, rssi: number): Uint8Array {
  const dlen = Math.min(31, advData.length);
  const paramLen = 1 + 1 + 1 + 1 + 6 + 1 + dlen + 1;
  const pkt = new Uint8Array(3 + paramLen);
  pkt[0] = 0x04;
  pkt[1] = 0x3e;
  pkt[2] = paramLen;
  pkt[3] = 0x02;
  pkt[4] = 0x01;
  pkt[5] = 0x00;
  pkt[6] = 0x00;
  pkt.set(macLE.subarray(0, 6), 7);
  pkt[13] = dlen;
  pkt.set(advData.subarray(0, dlen), 14);
  pkt[14 + dlen] = (rssi | 0) & 0xff;
  return pkt;
}

export function wrapAclL2cap(handle: number, cid: number, payload: Uint8Array): Uint8Array {
  const l2capLen = payload.length;
  const aclLen = l2capLen + 4;
  const out = new Uint8Array(5 + aclLen);
  out[0] = 0x02;
  out[1] = handle & 0xff;
  out[2] = ((handle >> 8) & 0x0f) | 0x20;
  out[3] = aclLen & 0xff;
  out[4] = (aclLen >> 8) & 0xff;
  out[5] = l2capLen & 0xff;
  out[6] = (l2capLen >> 8) & 0xff;
  out[7] = cid & 0xff;
  out[8] = (cid >> 8) & 0xff;
  out.set(payload, 9);
  return out;
}

/** Serialize H4 packets into libpcap LINKTYPE_BLUETOOTH_HCI_H4_WITH_PHDR (201). */
export function buildBlePcapBytes(records: ReadonlyArray<BlePcapRecord>): Uint8Array {
  let total = 24;
  for (const r of records) {
    if (r?.data?.byteLength) total += 16 + 4 + r.data.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0xa1b2c3d4, true);
  view.setUint16(4, 2, true);
  view.setUint16(6, 4, true);
  view.setInt32(8, 0, true);
  view.setUint32(12, 0, true);
  view.setUint32(16, 65535, true);
  view.setUint32(20, 201, true); // LINKTYPE_BLUETOOTH_HCI_H4_WITH_PHDR

  let off = 24;
  for (const r of records) {
    const len = r?.data?.byteLength || 0;
    if (!len) continue;
    const us = Math.max(0, Math.floor(r.timeUs || 0));
    view.setUint32(off, Math.floor(us / 1_000_000) >>> 0, true);
    view.setUint32(off + 4, (us % 1_000_000) >>> 0, true);
    view.setUint32(off + 8, (4 + len) >>> 0, true);
    view.setUint32(off + 12, (4 + len) >>> 0, true);
    // 4-byte HCI H4 direction pseudo-header (big-endian): 0=sent, 1=recv
    view.setUint32(off + 16, r.dir === 'rx' ? 1 : 0, false);
    out.set(r.data, off + 20);
    off += 20 + len;
  }
  return out;
}

export class BleVirtualHub {
  private boards = new Map<string, BleBoardState>();
  private links = new Map<string, { handle: number; peerBoardId?: string; peerMacLE: Uint8Array }>();
  private pcap: BlePcapRecord[] = [];
  private nextHandle = 0x0040;
  private streamStep = 0;

  registerBoard(
    boardId: string,
    opts: {
      boardType: string;
      mode: BleMode;
      deviceName?: string;
      macAddress?: string;
      x?: number;
      y?: number;
      gattDb?: BleGattEntry[];
      nearbyDevices?: VirtualBleDeviceConfig[];
      onH4Rx?: (pkt: Uint8Array) => void;
      onSmpPublicKey?: (handle: number, peerPubKeyXY: Uint8Array) => Promise<Uint8Array | null>;
    },
  ): void {
    const prev = this.boards.get(boardId);
    const name = String(opts.deviceName || prev?.deviceName || boardId).trim();
    const mac = String(opts.macAddress || prev?.macAddress || '02:00:00:00:01:01').trim();
    this.boards.set(boardId, {
      boardId,
      boardType: opts.boardType,
      mode: opts.mode,
      deviceName: name,
      macAddress: mac,
      x: Number(opts.x ?? prev?.x ?? 120),
      y: Number(opts.y ?? prev?.y ?? 120),
      advertising: prev?.advertising ?? false,
      scanning: prev?.scanning ?? false,
      advData: prev?.advData ?? buildNameAdvPayload(name),
      txPackets: prev?.txPackets ?? 0,
      rxPackets: prev?.rxPackets ?? 0,
      connectedPeers: prev?.connectedPeers ?? 0,
      gattDb: Array.isArray(opts.gattDb) ? opts.gattDb : (prev?.gattDb ?? []),
      nearbyDevices: Array.isArray(opts.nearbyDevices) ? opts.nearbyDevices : (prev?.nearbyDevices ?? []),
      subscribedHandles: prev?.subscribedHandles ?? new Set<number>(),
      onH4Rx: opts.onH4Rx ?? prev?.onH4Rx,
      onSmpPublicKey: opts.onSmpPublicKey ?? prev?.onSmpPublicKey,
    });
  }

  unregisterBoard(boardId: string): void {
    this.boards.delete(boardId);
  }

  updateNearbyDevices(devices: VirtualBleDeviceConfig[]): void {
    const list = Array.isArray(devices) ? devices : [];
    for (const board of this.boards.values()) {
      board.nearbyDevices = list.map((d) => ({ ...d }));
      if (board.scanning) this.deliverNearbyTo(board);
    }
  }

  reset(): void {
    this.boards.clear();
    this.links.clear();
    this.pcap = [];
    this.nextHandle = 0x0040;
    this.streamStep = 0;
  }

  private recordPcap(dir: 'tx' | 'rx', pkt: Uint8Array): void {
    if (!pkt?.byteLength) return;
    if (this.pcap.length >= BLE_PCAP_MAX_PACKETS) this.pcap.shift();
    this.pcap.push({
      timeUs: Math.floor(performance.now() * 1000),
      dir,
      data: pkt.slice(),
    });
  }

  exportPcap(): Uint8Array {
    return buildBlePcapBytes(this.pcap);
  }

  private emitRx(board: BleBoardState, pkt: Uint8Array): void {
    this.recordPcap('rx', pkt);
    if (!board.onH4Rx) return;
    board.rxPackets++;
    board.onH4Rx(pkt);
  }

  /** Handle an outbound H4 packet from a simulated board in Virtual mode. */
  ingestH4Tx(boardId: string, pkt: Uint8Array): void {
    const src = this.boards.get(boardId);
    if (!src || (src.mode !== 'virtual' && src.mode !== 'virtual-worker') || pkt.length < 4) return;
    src.txPackets++;
    this.recordPcap('tx', pkt);

    if (pkt[0] === 0x01) {
      const opcode = pkt[1] | (pkt[2] << 8);
      const plen = pkt[3];
      const params = pkt.subarray(4, 4 + plen);

      if (opcode === 0x2008 && params.length >= 2) {
        const dlen = Math.min(31, params[0]);
        src.advData = params.slice(1, 1 + dlen);
      } else if (opcode === 0x200a && params.length >= 1) {
        src.advertising = params[0] !== 0;
        if (src.advertising) this.broadcastAdvFrom(src);
      } else if (opcode === 0x200c && params.length >= 1) {
        src.scanning = params[0] !== 0;
        if (src.scanning) this.deliverNearbyTo(src);
      } else if (opcode === 0x200d && params.length >= 13) {
        const peerMacLE = params.slice(6, 12);
        const handle = this.nextHandle++;
        let peerBoardId: string | undefined;
        for (const [oid, ob] of this.boards.entries()) {
          if (oid === boardId) continue;
          const om = parseMacBytes(ob.macAddress);
          if (om.every((v, i) => v === peerMacLE[i])) {
            peerBoardId = oid;
            ob.connectedPeers++;
            break;
          }
        }
        this.links.set(`${boardId}:${handle}`, { handle, peerBoardId, peerMacLE });
        src.connectedPeers++;
        this.emitRx(src, new Uint8Array([0x04, 0x0f, 0x04, 0x00, 0x01, pkt[1], pkt[2]]));
        const cc = new Uint8Array(22);
        cc[0] = 0x04; cc[1] = 0x3e; cc[2] = 19; cc[3] = 0x01; cc[4] = 0x00;
        cc[5] = handle & 0xff; cc[6] = (handle >> 8) & 0xff;
        cc[7] = 0x00; cc[8] = 0x00;
        cc.set(peerMacLE, 9);
        cc[15] = 0x18; cc[16] = 0x00;
        cc[19] = 0x2a; cc[20] = 0x00;
        this.emitRx(src, cc);
      } else if (opcode === 0x0406 && params.length >= 2) {
        const handle = params[0] | (params[1] << 8);
        const link = this.links.get(`${boardId}:${handle}`);
        if (link?.peerBoardId) {
          const peer = this.boards.get(link.peerBoardId);
          if (peer) peer.connectedPeers = Math.max(0, peer.connectedPeers - 1);
        }
        this.links.delete(`${boardId}:${handle}`);
        src.connectedPeers = Math.max(0, src.connectedPeers - 1);
        this.emitRx(src, new Uint8Array([0x04, 0x0f, 0x04, 0x00, 0x01, pkt[1], pkt[2]]));
        this.emitRx(src, new Uint8Array([0x04, 0x05, 0x04, 0x00, handle & 0xff, (handle >> 8) & 0xff, 0x16]));
      } else if (opcode === 0x2019 && params.length >= 2) {
        const handle = params[0] | (params[1] << 8);
        this.emitRx(src, new Uint8Array([0x04, 0x0f, 0x04, 0x00, 0x01, pkt[1], pkt[2]]));
        this.emitRx(src, new Uint8Array([0x04, 0x08, 0x04, 0x00, handle & 0xff, (handle >> 8) & 0xff, 0x01]));
      }
      return;
    }

    if (pkt[0] === 0x02 && pkt.length >= 9) {
      const handle = pkt[1] | ((pkt[2] & 0x0f) << 8);
      const cid = pkt[7] | (pkt[8] << 8);
      const pdu = pkt.subarray(9);
      const link = this.links.get(`${boardId}:${handle}`);
      if (link?.peerBoardId) {
        const peer = this.boards.get(link.peerBoardId);
        if (peer) {
          this.emitRx(peer, pkt.slice());
          return;
        }
      }
      if (cid === 0x0004) {
        this.handleAttPdu(src, handle, pdu);
      } else if (cid === 0x0006) {
        this.handleSmpPdu(src, handle, pdu);
      }
    }
  }

  private handleAttPdu(src: BleBoardState, handle: number, pdu: Uint8Array): void {
    if (!pdu.length) return;
    const op = pdu[0];
    const db = src.gattDb;

    // ATT_MTU_REQ (0x02) -> ATT_MTU_RSP (0x03)
    if (op === 0x02) {
      this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x03, 247, 0x00])));
      return;
    }
    // ATT_FIND_INFORMATION_REQ (0x04) -> ATT_FIND_INFORMATION_RSP (0x05, CCCD 0x2902)
    if (op === 0x04 && pdu.length >= 5) {
      const startH = pdu[1] | (pdu[2] << 8);
      const endH = pdu[3] | (pdu[4] << 8);
      const row = db.find((r) => Number(r.handle) + 1 >= startH && Number(r.handle) + 1 <= endH);
      if (!row) {
        this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, 0x04, pdu[1], pdu[2], 0x0a])));
        return;
      }
      const cccdH = Number(row.handle) + 1;
      const rsp = new Uint8Array([0x05, 0x01, cccdH & 0xff, (cccdH >> 8) & 0xff, 0x02, 0x29]);
      this.emitRx(src, wrapAclL2cap(handle, 0x0004, rsp));
      return;
    }
    // ATT_READ_BY_GROUP_TYPE_REQ (0x10, Primary Service 0x2800) -> 0x11
    if (op === 0x10 && pdu.length >= 7) {
      const startH = pdu[1] | (pdu[2] << 8);
      const endH = pdu[3] | (pdu[4] << 8);
      if (!db.length || startH > 0x0010) {
        this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, 0x10, pdu[1], pdu[2], 0x0a])));
        return;
      }
      const svcUuid = Number(db[0].serviceUuid || 0xffe0);
      const maxH = Math.min(endH, db.reduce((m, r) => Math.max(m, Number(r.handle) + 1), 0x0015));
      const rsp = new Uint8Array([
        0x11, 6,
        0x10, 0x00,
        maxH & 0xff, (maxH >> 8) & 0xff,
        svcUuid & 0xff, (svcUuid >> 8) & 0xff,
      ]);
      this.emitRx(src, wrapAclL2cap(handle, 0x0004, rsp));
      return;
    }
    // ATT_READ_BY_TYPE_REQ (0x08) -> 0x09
    if (op === 0x08 && pdu.length >= 7) {
      const startH = pdu[1] | (pdu[2] << 8);
      const endH = pdu[3] | (pdu[4] << 8);
      const matches = db.filter((r) => Number(r.handle) >= startH && Number(r.handle) <= endH);
      if (!matches.length) {
        this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, 0x08, pdu[1], pdu[2], 0x0a])));
        return;
      }
      const first = matches[0];
      const val = hexToBytes(first.valueHex || first.value || '');
      const rsp = new Uint8Array(4 + val.length);
      rsp[0] = 0x09;
      rsp[1] = 2 + val.length;
      rsp[2] = Number(first.handle) & 0xff;
      rsp[3] = (Number(first.handle) >> 8) & 0xff;
      rsp.set(val, 4);
      this.emitRx(src, wrapAclL2cap(handle, 0x0004, rsp));
      return;
    }
    // ATT_READ_REQ (0x0A) -> 0x0B
    if (op === 0x0a && pdu.length >= 3) {
      const attrHandle = pdu[1] | (pdu[2] << 8);
      const row = db.find((r) => Number(r.handle) === attrHandle);
      if (!row) {
        this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, 0x0a, pdu[1], pdu[2], 0x0a])));
        return;
      }
      const val = hexToBytes(row.valueHex || row.value || '');
      const rsp = new Uint8Array(1 + val.length);
      rsp[0] = 0x0b;
      rsp.set(val, 1);
      this.emitRx(src, wrapAclL2cap(handle, 0x0004, rsp));
      return;
    }
    // ATT_WRITE_REQ (0x12) / ATT_WRITE_CMD (0x52)
    if ((op === 0x12 || op === 0x52) && pdu.length >= 3) {
      const attrHandle = pdu[1] | (pdu[2] << 8);
      const row = db.find((r) => Number(r.handle) === attrHandle);
      const cccdRow = db.find((r) => Number(r.handle) + 1 === attrHandle);
      if (cccdRow) {
        const en = pdu.length >= 4 && pdu[3] !== 0;
        if (en) src.subscribedHandles.add(Number(cccdRow.handle));
        else src.subscribedHandles.delete(Number(cccdRow.handle));
        if (op === 0x12) this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x13])));
        return;
      }
      if (row) {
        const hex = bytesToHex(pdu.subarray(3));
        row.valueHex = hex;
        row.value = hex;
      }
      if (op === 0x12) {
        if (row) this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x13])));
        else this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, 0x12, pdu[1], pdu[2], 0x0a])));
      }
      return;
    }
    this.emitRx(src, wrapAclL2cap(handle, 0x0004, new Uint8Array([0x01, op, 0x01, 0x00, 0x06])));
  }

  /** Push an ATT Handle Value Notification (0x1B) for a subscribed handle. */
  notifyCharacteristic(boardId: string, attrHandle: number, valueHex: string): boolean {
    const src = this.boards.get(boardId);
    if (!src) return false;
    const row = src.gattDb.find((r) => Number(r.handle) === attrHandle);
    if (row) {
      row.valueHex = valueHex;
      row.value = valueHex;
    }
    if (!src.subscribedHandles.has(attrHandle)) return false;
    const val = hexToBytes(valueHex);
    const pdu = new Uint8Array(3 + val.length);
    pdu[0] = 0x1b; // ATT_HANDLE_VALUE_NTF
    pdu[1] = attrHandle & 0xff;
    pdu[2] = (attrHandle >> 8) & 0xff;
    pdu.set(val, 3);
    this.emitRx(src, wrapAclL2cap(0x0040, 0x0004, pdu));
    return true;
  }

  /** Interactive Virtual Phone GATT operation from the browser UI. */
  virtualPhoneGattOp(
    boardId: string,
    op: 'discover' | 'read' | 'write' | 'subscribe',
    args: { handle?: number; valueHex?: string; enabled?: boolean } = {},
  ): { ok: boolean; gattDb: BleGattEntry[]; valueHex?: string; subscribed?: boolean } {
    const b = this.boards.get(boardId);
    if (!b) return { ok: false, gattDb: [] };
    const h = Number(args.handle || 0);
    if (op === 'discover') {
      return { ok: true, gattDb: b.gattDb.map((r) => ({ ...r })) };
    }
    if (op === 'read') {
      const row = b.gattDb.find((r) => Number(r.handle) === h);
      return { ok: !!row, gattDb: b.gattDb, valueHex: row ? String(row.valueHex || row.value || '') : '' };
    }
    if (op === 'write') {
      const row = b.gattDb.find((r) => Number(r.handle) === h);
      if (!row) return { ok: false, gattDb: b.gattDb };
      const hex = String(args.valueHex || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      row.valueHex = hex;
      row.value = hex;
      this.notifyCharacteristic(boardId, h, hex);
      return { ok: true, gattDb: b.gattDb, valueHex: hex };
    }
    if (op === 'subscribe') {
      const en = args.enabled !== false;
      if (en) b.subscribedHandles.add(h);
      else b.subscribedHandles.delete(h);
      return { ok: true, gattDb: b.gattDb, subscribed: en };
    }
    return { ok: false, gattDb: b.gattDb };
  }

  /** Periodic tick for streaming virtual sensor presets. */
  tickStreamingPeripherals(): void {
    this.streamStep++;
    for (const b of this.boards.values()) {
      for (const row of b.gattDb) {
        if (!b.subscribedHandles.has(Number(row.handle))) continue;
        const uuid = Number(row.uuid);
        if (uuid === 0x2a37) {
          const bpm = 68 + (this.streamStep % 14);
          this.notifyCharacteristic(b.boardId, Number(row.handle), `00${bpm.toString(16).padStart(2, '0').toUpperCase()}`);
        } else if (uuid === 0x2a19) {
          const pct = Math.max(10, 100 - (this.streamStep % 90));
          this.notifyCharacteristic(b.boardId, Number(row.handle), pct.toString(16).padStart(2, '0').toUpperCase());
        }
      }
    }
  }

  private handleSmpPdu(src: BleBoardState, handle: number, pdu: Uint8Array): void {
    if (!pdu.length) return;
    const code = pdu[0];
    if (code === 0x01) {
      this.emitRx(src, wrapAclL2cap(handle, 0x0006, new Uint8Array([0x02, 0x03, 0x00, 0x09, 16, 0x01, 0x01])));
    } else if (code === 0x0c && pdu.length >= 65) {
      const peerXY = pdu.slice(1, 65);
      if (src.onSmpPublicKey) {
        void src.onSmpPublicKey(handle, peerXY).then((ourXY) => {
          const rsp = new Uint8Array(65);
          rsp[0] = 0x0c;
          if (ourXY && ourXY.length === 64) rsp.set(ourXY, 1);
          this.emitRx(src, wrapAclL2cap(handle, 0x0006, rsp));
        });
      } else {
        const rsp = new Uint8Array(65);
        rsp[0] = 0x0c;
        this.emitRx(src, wrapAclL2cap(handle, 0x0006, rsp));
      }
    } else if (code === 0x03 || code === 0x04) {
      this.emitRx(src, wrapAclL2cap(handle, 0x0006, pdu.slice()));
    }
  }

  private broadcastAdvFrom(src: BleBoardState): void {
    const macLE = parseMacBytes(src.macAddress);
    for (const [id, dst] of this.boards.entries()) {
      if (id === src.boardId || (dst.mode !== 'virtual' && dst.mode !== 'virtual-worker') || !dst.onH4Rx) continue;
      if (!dst.scanning) continue;
      const dx = Math.hypot(src.x - dst.x, src.y - dst.y);
      if (dx > BLE_MAX_RANGE_PX) continue;
      const rssi = computeDistanceRssi(src.x, src.y, dst.x, dst.y, -50);
      this.emitRx(dst, buildLeAdvReportEvent(macLE, src.advData, rssi));
    }
  }

  private deliverNearbyTo(dst: BleBoardState): void {
    if (!dst.onH4Rx) return;
    for (const [id, other] of this.boards.entries()) {
      if (id === dst.boardId || (other.mode !== 'virtual' && other.mode !== 'virtual-worker') || !other.advertising) continue;
      const dx = Math.hypot(other.x - dst.x, other.y - dst.y);
      if (dx > BLE_MAX_RANGE_PX) continue;
      const rssi = computeDistanceRssi(other.x, other.y, dst.x, dst.y, -50);
      this.emitRx(dst, buildLeAdvReportEvent(parseMacBytes(other.macAddress), other.advData, rssi));
    }
    for (const dev of dst.nearbyDevices) {
      const payload = dev.advHex ? hexToBytes(dev.advHex) : buildNameAdvPayload(dev.name);
      const rssi = (dev.x !== undefined && dev.y !== undefined)
        ? computeDistanceRssi(dev.x, dev.y, dst.x, dst.y, dev.rssi ?? -55)
        : (dev.rssi ?? -58);
      this.emitRx(dst, buildLeAdvReportEvent(parseMacBytes(dev.mac), payload, rssi));
    }
  }

  getSnapshot(): Array<{
    boardId: string;
    boardType: string;
    mode: BleMode;
    deviceName: string;
    macAddress: string;
    advertising: boolean;
    scanning: boolean;
    txPackets: number;
    rxPackets: number;
    connectedPeers: number;
    gattCount: number;
    nearbyCount: number;
    gattDb: BleGattEntry[];
    nearbyDevices: VirtualBleDeviceConfig[];
    subscribedHandles: number[];
  }> {
    return Array.from(this.boards.values()).map((b) => ({
      boardId: b.boardId,
      boardType: b.boardType,
      mode: b.mode,
      deviceName: b.deviceName,
      macAddress: b.macAddress,
      advertising: b.advertising,
      scanning: b.scanning,
      txPackets: b.txPackets,
      rxPackets: b.rxPackets,
      connectedPeers: b.connectedPeers,
      gattCount: b.gattDb.length,
      nearbyCount: b.nearbyDevices.length,
      gattDb: b.gattDb.map((r) => ({ ...r })),
      nearbyDevices: b.nearbyDevices.map((d) => ({ ...d })),
      subscribedHandles: Array.from(b.subscribedHandles),
    }));
  }
}
