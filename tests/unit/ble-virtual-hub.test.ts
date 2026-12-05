import { describe, it, expect } from 'vitest';
import { BleVirtualHub, computeDistanceRssi, wrapAclL2cap } from '../../src/worker/net/ble-virtual-hub';

describe('BleVirtualHub (ACL / ATT GATT / SMP / PCAP / RSSI)', () => {
  it('routes LE advertising, LE connect, ATT discovery/read/write/notify, SMP, and PCAP 201', async () => {
    const hub = new BleVirtualHub();
    const rx1: Uint8Array[] = [];
    const rx2: Uint8Array[] = [];

    hub.registerBoard('b1', {
      boardType: 'openhw-esp32sc',
      mode: 'virtual',
      macAddress: 'AA:BB:CC:DD:EE:01',
      gattDb: [{ handle: 0x0015, uuid: 0x2a6e, props: 0x0a, valueHex: '48656C6C6F' }],
      nearbyDevices: [{ id: 'v1', name: 'Temp-1', mac: '11:22:33:44:55:66', rssi: -55 }],
      onH4Rx: (p) => rx1.push(p),
      onSmpPublicKey: async () => new Uint8Array(64).fill(0x55),
    });

    hub.registerBoard('b2', {
      boardType: 'openhw-pico-w',
      mode: 'virtual',
      macAddress: 'AA:BB:CC:DD:EE:02',
      onH4Rx: (p) => rx2.push(p),
    });

    // Enable scan on b2 -> receives virtual nearby? No, b1 has nearby; enable scan on b1 -> receives nearby
    hub.ingestH4Tx('b1', new Uint8Array([0x01, 0x0c, 0x20, 0x02, 0x01, 0x00]));
    expect(rx1.some((p) => p[0] === 0x04 && p[1] === 0x3e && p[3] === 0x02)).toBe(true);

    // b1 creates LE connection to nearby device 11:22:33:44:55:66
    const connCmd = new Uint8Array([
      0x01, 0x0d, 0x20, 25,
      0x60, 0x00, 0x30, 0x00, 0x00, 0x00,
      0x66, 0x55, 0x44, 0x33, 0x22, 0x11, // peer MAC LE
      0x00, 0x18, 0x00, 0x28, 0x00, 0x00, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    hub.ingestH4Tx('b1', connCmd);
    const connEvt = rx1.find((p) => p[0] === 0x04 && p[1] === 0x3e && p[3] === 0x01);
    expect(connEvt).toBeDefined();
    const handle = connEvt![5] | (connEvt![6] << 8);
    expect(handle).toBe(0x0040);

    // ATT Read handle 0x0015 -> "Hello" (48656C6C6F)
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x0a, 0x15, 0x00])));
    const readRsp = rx1.find((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x0b);
    expect(readRsp).toBeDefined();
    expect(Buffer.from(readRsp!.subarray(10)).toString('utf8')).toBe('Hello');

    // ATT Write handle 0x0015 <- "OK" (4F4B)
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x12, 0x15, 0x00, 0x4f, 0x4b])));
    const writeRsp = rx1.find((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x13);
    expect(writeRsp).toBeDefined();

    // Read back updated value -> "OK"
    rx1.length = 0;
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x0a, 0x15, 0x00])));
    const readBack = rx1.find((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x0b);
    expect(Buffer.from(readBack!.subarray(10)).toString('utf8')).toBe('OK');

    // SMP Pairing Request + Public Key
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0006, new Uint8Array([0x01, 0x03, 0x00, 0x09, 16, 0x01, 0x01])));
    expect(rx1.some((p) => p[0] === 0x02 && p[7] === 0x06 && p[9] === 0x02)).toBe(true);
    const pubReq = new Uint8Array(65);
    pubReq[0] = 0x0c;
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0006, pubReq));
    await new Promise((r) => setTimeout(r, 20));
    const pubRsp = rx1.find((p) => p[0] === 0x02 && p[7] === 0x06 && p[9] === 0x0c);
    expect(pubRsp).toBeDefined();
    expect(pubRsp![10]).toBe(0x55);

    // ATT Primary Service Discovery (0x10) & Find Information (0x04 -> CCCD 0x2902)
    rx1.length = 0;
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x10, 0x01, 0x00, 0xff, 0xff, 0x00, 0x28])));
    expect(rx1.some((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x11)).toBe(true);
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x04, 0x16, 0x00, 0x16, 0x00])));
    expect(rx1.some((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x05)).toBe(true);

    // Subscribe via CCCD write (handle 0x0016 = 0x0015 + 1) & trigger 0x1B Notification
    hub.ingestH4Tx('b1', wrapAclL2cap(handle, 0x0004, new Uint8Array([0x12, 0x16, 0x00, 0x01, 0x00])));
    expect(hub.notifyCharacteristic('b1', 0x0015, '4E5446')).toBe(true);
    expect(rx1.some((p) => p[0] === 0x02 && p[7] === 0x04 && p[9] === 0x1b)).toBe(true);

    // BLE HCI PCAP export (LINKTYPE_BLUETOOTH_HCI_H4_WITH_PHDR = 201)
    const pcap = hub.exportPcap();
    expect(pcap.byteLength).toBeGreaterThan(24);
    const dv = new DataView(pcap.buffer, pcap.byteOffset, pcap.byteLength);
    expect(dv.getUint32(0, true)).toBe(0xa1b2c3d4);
    expect(dv.getUint32(20, true)).toBe(201);

    // Distance-based RSSI drops as distance increases
    expect(computeDistanceRssi(0, 0, 80, 0, -50)).toBeGreaterThan(computeDistanceRssi(0, 0, 800, 0, -50));
  });
});

