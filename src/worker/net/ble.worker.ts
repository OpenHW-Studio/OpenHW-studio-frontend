/**
 * ble.worker.ts — Dedicated Web Worker thread for Advanced In-Browser BLE.
 *
 * Spawned lazily by `simulation.worker.ts` ONLY when a board selects
 * `ble: 'virtual-worker'`, and terminated on STOP so it adds zero overhead
 * when unused.
 */
import { BleVirtualHub, type BleGattEntry, type VirtualBleDeviceConfig } from './ble-virtual-hub';

export type BleWorkerEngine = 'hub' | 'smp-ecdh';

const hub = new BleVirtualHub();
const boardPorts = new Map<string, MessagePort>();
let activeEngine: BleWorkerEngine = 'hub';
let smpKeyPairPromise: Promise<CryptoKeyPair> | null = null;
let streamTimer: ReturnType<typeof setInterval> | null = null;
const smpBonds = new Map<string, { ltkHex: string; macKeyHex: string }>();

async function ensureSmpEcdhKeyPair(): Promise<CryptoKeyPair | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  if (!smpKeyPairPromise) {
    smpKeyPairPromise = crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
  }
  return smpKeyPairPromise;
}

/** AES-CMAC (RFC 4493) using WebCrypto AES-CBC with zero IV on 16-byte blocks. */
async function aesCmac(keyBytes: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes as unknown as BufferSource, { name: 'AES-CBC' }, false, ['encrypt']);
  const iv = new Uint8Array(16);
  const enc0 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, new Uint8Array(16)));
  const L = enc0.subarray(0, 16);
  const shiftLeft = (b: Uint8Array) => {
    const out = new Uint8Array(16);
    let carry = 0;
    for (let i = 15; i >= 0; i--) {
      out[i] = ((b[i] << 1) | carry) & 0xff;
      carry = (b[i] & 0x80) ? 1 : 0;
    }
    if (b[0] & 0x80) out[15] ^= 0x87;
    return out;
  };
  const k1 = shiftLeft(L);
  const k2 = shiftLeft(k1);
  const nBlocks = Math.max(1, Math.ceil(msg.length / 16));
  const padded = new Uint8Array(nBlocks * 16);
  padded.set(msg);
  if (msg.length === 0 || msg.length % 16 !== 0) {
    padded[msg.length] = 0x80;
    for (let i = 0; i < 16; i++) padded[(nBlocks - 1) * 16 + i] ^= k2[i];
  } else {
    for (let i = 0; i < 16; i++) padded[(nBlocks - 1) * 16 + i] ^= k1[i];
  }
  const macOut = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, padded));
  return macOut.slice((nBlocks - 1) * 16, nBlocks * 16);
}

/** BLE SMP f5 key derivation -> { macKey, ltk } from 32-byte ECDH shared secret. */
async function deriveSmpF5(dhKey: Uint8Array): Promise<{ macKeyHex: string; ltkHex: string }> {
  const salt = new Uint8Array([0x6c, 0x88, 0x83, 0x91, 0xaa, 0xf5, 0xa5, 0x38, 0x60, 0x37, 0x0b, 0xdb, 0x5a, 0x60, 0x83, 0xbe]);
  const T = await aesCmac(salt, dhKey);
  const label = new TextEncoder().encode('btle');
  const makePart = async (counter: number) => {
    const m = new Uint8Array(1 + label.length + 2);
    m[0] = counter;
    m.set(label, 1);
    m[1 + label.length] = 0x01;
    m[2 + label.length] = 0x00;
    return aesCmac(T, m);
  };
  const macKey = await makePart(0);
  const ltk = await makePart(1);
  const toHex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  return { macKeyHex: toHex(macKey), ltkHex: toHex(ltk) };
}

function sendRx(boardId: string, pkt: Uint8Array): void {
  const copy = pkt.slice();
  const port = boardPorts.get(boardId);
  if (port) {
    try {
      port.postMessage({ type: 'BLE_H4_RX', boardId, data: copy.buffer }, [copy.buffer]);
      return;
    } catch { /* fall back to coordinator postMessage */ }
  }
  (self as any).postMessage({ type: 'BLE_H4_RX', boardId, data: copy.buffer }, [copy.buffer]);
}

function ensureStreamTimer(): void {
  if (!streamTimer) {
    streamTimer = setInterval(() => {
      hub.tickStreamingPeripherals();
    }, 1000);
  }
}

self.onmessage = (ev: MessageEvent) => {
  const data = ev.data || {};
  switch (data.type) {
    case 'REGISTER_BOARD': {
      const boardId = String(data.boardId || 'default');
      const engine = (data.bleWorkerEngine === 'smp-ecdh' ? 'smp-ecdh' : 'hub') as BleWorkerEngine;
      activeEngine = engine;
      if (engine === 'smp-ecdh') void ensureSmpEcdhKeyPair();
      ensureStreamTimer();
      hub.registerBoard(boardId, {
        boardType: String(data.boardType || ''),
        mode: 'virtual',
        deviceName: data.deviceName,
        macAddress: data.macAddress,
        x: data.x,
        y: data.y,
        gattDb: (data.gattDb || []) as BleGattEntry[],
        nearbyDevices: (data.nearbyDevices || []) as VirtualBleDeviceConfig[],
        onH4Rx: (pkt) => sendRx(boardId, pkt),
        onSmpPublicKey: async (_handle, peerPubKeyXY) => {
          const kp = await ensureSmpEcdhKeyPair();
          if (!kp) return null;
          try {
            if (peerPubKeyXY.length === 64) {
              const uncompressed = new Uint8Array(65);
              uncompressed[0] = 0x04;
              uncompressed.set(peerPubKeyXY, 1);
              const peerKey = await crypto.subtle.importKey(
                'raw',
                uncompressed,
                { name: 'ECDH', namedCurve: 'P-256' },
                false,
                [],
              );
              const dhBits = await crypto.subtle.deriveBits(
                { name: 'ECDH', public: peerKey },
                kp.privateKey,
                256,
              );
              const bond = await deriveSmpF5(new Uint8Array(dhBits));
              smpBonds.set(boardId, bond);
            }
            const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
            return raw.length === 65 ? raw.slice(1, 65) : null;
          } catch {
            return null;
          }
        },
      });
      break;
    }
    case 'ATTACH_PORT': {
      const boardId = String(data.boardId || 'default');
      const port = data.port as MessagePort | undefined;
      if (!port) break;
      try { boardPorts.get(boardId)?.close(); } catch { /* ignore */ }
      boardPorts.set(boardId, port);
      port.onmessage = (pev: MessageEvent) => {
        const msg = pev.data || {};
        if (msg.type === 'H4_TX' && msg.data) {
          const bytes = msg.data instanceof Uint8Array ? msg.data : new Uint8Array(msg.data);
          hub.ingestH4Tx(boardId, bytes);
        }
      };
      break;
    }
    case 'H4_TX': {
      const boardId = String(data.boardId || 'default');
      if (data.data) {
        const bytes = data.data instanceof Uint8Array ? data.data : new Uint8Array(data.data);
        hub.ingestH4Tx(boardId, bytes);
      }
      break;
    }
    case 'UPDATE_NEARBY_DEVICES': {
      hub.updateNearbyDevices(Array.isArray(data.devices) ? data.devices : []);
      break;
    }
    case 'BLE_GATT_OP': {
      const res = hub.virtualPhoneGattOp(String(data.boardId || 'default'), data.op, data.args || {});
      (self as any).postMessage({ type: 'BLE_GATT_OP_RESULT', reqId: data.reqId, boardId: data.boardId, ...res });
      break;
    }
    case 'DOWNLOAD_BLE_PCAP': {
      const payload = hub.exportPcap();
      (self as any).postMessage(
        { type: 'BLE_PCAP_DATA', boardId: data.boardId, data: payload },
        payload.byteLength ? [payload.buffer] : [],
      );
      break;
    }
    case 'GET_BLE_STATUS': {
      (self as any).postMessage({
        type: 'BLE_HUB_STATUS',
        engine: activeEngine,
        directPorts: boardPorts.size,
        bonds: Object.fromEntries(smpBonds.entries()),
        boards: hub.getSnapshot(),
      });
      break;
    }
    case 'RESET': {
      if (streamTimer) { clearInterval(streamTimer); streamTimer = null; }
      hub.reset();
      smpBonds.clear();
      smpKeyPairPromise = null;
      for (const p of boardPorts.values()) {
        try { p.close(); } catch { /* ignore */ }
      }
      boardPorts.clear();
      break;
    }
  }
};
