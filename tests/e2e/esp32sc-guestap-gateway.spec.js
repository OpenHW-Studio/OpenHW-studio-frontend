import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Dedicated guest-AP cell: DHPC-off-the-firmware's-own-AP proof for the
// esp32sc (esp32sim classic ESP32) `wifiSta` runner path.
//
// Firmware (tests/fixtures/esp32sc-guestap/guestap.ino, compiled in-browser
// through the normal pipeline) runs WiFi.softAP() + an HTTP server: the
// guest IS the access point (own DHCP server, 192.168.4.1). The board gets
// NO `ssid` attr, so the runner does NOT put up the built-in virtual AP;
// board attr `wifiSta='ssid=...,psk=...,mac=...'` instead puts the engine's
// virtual station on the guest AP (esp32sim_wifi_sta) and enables the
// Ethernet relay (esp32sim_ethernet_relay): relayed Ethernet frames are
// station-MAC sourced and pumped by GatewayLink to the unified gateway
// room at ws://127.0.0.1:5030/api/network-gateway (GUESTAP_GATEWAY_URL
// overrides the endpoint; the room name overrides with GUESTAP_ROOM).
//
// In relay mode the virtual station does no DHCP/ARP of its own (engine
// contract, sperte/esp32sim/docs/wasm.md "Reaching the firmware's own
// access point"): the host side of the relay is the DHCP client. The
// gateway binary itself never originates a DISCOVER — its hub intercepts
// UDP/67 and answers as DHCP *server* (dhcp.go handleDHCP) — so this cell's
// host peer (a second WS client in the same gateway room) performs the
// host-side half of that contract explicitly, as a phone joining the
// SoftAP would: DHCP DISCOVER/REQUEST as the station MAC, ARP answers for
// the lease, then a raw-TCP HTTP GET to the guest server. Every frame is
// logged (GUESTAP_PEER) so the lease source is provable from evidence:
// the OFFER/ACK Ethernet source + option-54 server id show WHO served
// DHCP (gateway MAC 5a:94:ef:e4:0c:dd vs the guest AP's MAC), independent
// of the IP. The guest-side join/serve evidence is in guest serial
// (GUESTAP-JOINED / GUESTAP-HTTP), which no host-side shortcut can fake.
//
// Run serially against a PROD PREVIEW (never dev HMR):
//   npm run build && npx vite preview --port 4183 --host 127.0.0.1
//   SC_BASE_URL=http://127.0.0.1:4183 npx playwright test \
//     --config tests/e2e/esp32sc-playwright.config.js \
//     tests/e2e/esp32sc-guestap-gateway.spec.js --workers=1

const CODE = readFileSync(new URL('../fixtures/esp32sc-guestap/guestap.ino', import.meta.url), 'utf8');
const GW_URL = process.env.GUESTAP_GATEWAY_URL || 'ws://127.0.0.1:5030/api/network-gateway';
const ROOM = process.env.GUESTAP_ROOM || 'guestap-e2e-1';
const STA_MAC = '02:53:54:41:00:01'; // engine virtual-station default; also in the wifiSta spec
const STA_SPEC = `ssid=OPENHW-GUESTAP,psk=guestap-pass,mac=${STA_MAC}`;
const MARKER = 'guestap-marker-7f3a';

// ---------- raw Ethernet/IPv4/UDP/TCP helpers (host peer only) ----------
const macBytes = (s) => Uint8Array.from(String(s).split(':').map((x) => parseInt(x, 16)));
const macStr = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(':');
const ipBytes = (s) => Uint8Array.from(String(s).split('.').map(Number));
const ipStr = (b) => Array.from(b).join('.');
const BROADCAST_MAC = macBytes('ff:ff:ff:ff:ff:ff');
const STA_MAC_B = macBytes(STA_MAC);

function checksum16(data, init = 0) {
  let sum = init;
  for (let i = 0; i + 1 < data.length; i += 2) sum += (data[i] << 8) | data[i + 1];
  if (data.length % 2) sum += data[data.length - 1] << 8;
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return (~sum) & 0xffff;
}
function tcpChecksum(srcIpB, dstIpB, tcp) {
  const pseudo = new Uint8Array(12 + tcp.length);
  pseudo.set(srcIpB, 0); pseudo.set(dstIpB, 4);
  pseudo[8] = 0; pseudo[9] = 6;
  pseudo[10] = (tcp.length >> 8) & 0xff; pseudo[11] = tcp.length & 0xff;
  pseudo.set(tcp, 12);
  return checksum16(pseudo);
}
function ethFrame(dstB, srcB, type, payload) {
  const f = new Uint8Array(14 + payload.length);
  f.set(dstB, 0); f.set(srcB, 6);
  f[12] = (type >> 8) & 0xff; f[13] = type & 0xff;
  f.set(payload, 14);
  return f;
}
function ipv4Packet(srcB, dstB, proto, payload, id = 0x4242) {
  const p = new Uint8Array(20 + payload.length);
  p[0] = 0x45; p[2] = (p.length >> 8) & 0xff; p[3] = p.length & 0xff;
  p[4] = (id >> 8) & 0xff; p[5] = id & 0xff;
  p[8] = 64; p[9] = proto;
  p.set(srcB, 12); p.set(dstB, 16);
  const sum = checksum16(p.subarray(0, 20));
  p[10] = (sum >> 8) & 0xff; p[11] = sum & 0xff;
  p.set(payload, 20);
  return p;
}
function udpDatagram(srcPort, dstPort, payload) {
  const u = new Uint8Array(8 + payload.length);
  u[0] = (srcPort >> 8) & 0xff; u[1] = srcPort & 0xff;
  u[2] = (dstPort >> 8) & 0xff; u[3] = dstPort & 0xff;
  u[4] = (u.length >> 8) & 0xff; u[5] = u.length & 0xff;
  // checksum left 0: legal for IPv4 UDP, accepted by gopacket/lwIP peers here.
  u.set(payload, 8);
  return u;
}
function tcpSegment(srcB, dstB, sport, dport, seq, ack, flags, payload, withMss = false) {
  const hdrLen = withMss ? 24 : 20;
  const t = new Uint8Array(hdrLen + payload.length);
  t[0] = (sport >> 8) & 0xff; t[1] = sport & 0xff;
  t[2] = (dport >> 8) & 0xff; t[3] = dport & 0xff;
  t[4] = (seq >>> 24) & 0xff; t[5] = (seq >>> 16) & 0xff; t[6] = (seq >>> 8) & 0xff; t[7] = seq & 0xff;
  t[8] = (ack >>> 24) & 0xff; t[9] = (ack >>> 16) & 0xff; t[10] = (ack >>> 8) & 0xff; t[11] = ack & 0xff;
  t[12] = ((hdrLen / 4) << 4);
  t[13] = flags;
  t[14] = 0xfa; t[15] = 0xF0; // window 64240
  if (withMss) { t[20] = 2; t[21] = 4; t[22] = 0x05; t[23] = 0xb4; } // MSS 1460
  t.set(payload, hdrLen);
  const sum = tcpChecksum(srcB, dstB, t);
  t[16] = (sum >> 8) & 0xff; t[17] = sum & 0xff;
  return t;
}
function parseArp(p) {
  if (p.length < 28) return null;
  return {
    op: (p[6] << 8) | p[7],
    sha: macStr(p.subarray(8, 14)), spa: ipStr(p.subarray(14, 18)),
    tha: macStr(p.subarray(18, 24)), tpa: ipStr(p.subarray(24, 28)),
  };
}
function parseDhcp(p) {
  if (p.length < 240 || p[236] !== 0x63 || p[237] !== 0x82 || p[238] !== 0x53 || p[239] !== 0x63) return null;
  const opts = {};
  for (let i = 240; i + 1 < p.length;) {
    const code = p[i++];
    if (code === 255) break;
    if (code === 0) continue;
    const len = p[i++];
    const val = p.subarray(i, i + len);
    if (code === 53) opts[53] = val[0];
    else if (code === 54) opts[54] = ipStr(val.subarray(0, 4));
    else if (code === 3) opts[3] = ipStr(val.subarray(0, 4));
    else if (code === 1) opts[1] = ipStr(val.subarray(0, 4));
    else if (code === 51) opts[51] = ((val[0] << 24) | (val[1] << 16) | (val[2] << 8) | val[3]) >>> 0;
    else if (code === 50) opts[50] = ipStr(val.subarray(0, 4));
    i += len;
  }
  return {
    op: p[0], xid: ((p[4] << 24) | (p[5] << 16) | (p[6] << 8) | p[7]) >>> 0,
    yiaddr: ipStr(p.subarray(16, 20)), chaddr: macStr(p.subarray(28, 34)), opts,
  };
}
function dhcpMessage(xid, msgType, { requestedIp = null, serverId = null, ciaddr = '0.0.0.0' } = {}) {
  const m = new Uint8Array(240 + 80);
  m[0] = 1; m[1] = 1; m[2] = 6;
  m[4] = (xid >>> 24) & 0xff; m[5] = (xid >>> 16) & 0xff; m[6] = (xid >>> 8) & 0xff; m[7] = xid & 0xff;
  m[11] = 0x80; // broadcast flag (flags field is bytes 10-11)
  m.set(ipBytes(ciaddr), 12);
  m.set(STA_MAC_B, 28);
  m[236] = 0x63; m[237] = 0x82; m[238] = 0x53; m[239] = 0x63;
  let o = 240;
  const put = (code, val) => { m[o++] = code; m[o++] = val.length; m.set(val, o); o += val.length; };
  put(53, Uint8Array.of(msgType));
  if (requestedIp) put(50, ipBytes(requestedIp));
  if (serverId) put(54, ipBytes(serverId));
  put(55, Uint8Array.of(1, 3, 6, 51));
  m[o++] = 255;
  return m.subarray(0, o);
}

// Host peer: second WS client in the gateway room acting as the relayed
// station's host (DHCP client + ARP responder + raw TCP HTTP client).
class GuestApPeer {
  constructor(url, room) {
    this.url = `${url}${url.includes('?') ? '&' : '?'}sessionId=${encodeURIComponent(room)}`;
    this.ws = null;
    this.leaseIp = null;
    this.serverIp = null;      // from DHCP option 54 (fall back: option 3 / ACK src)
    this.serverMac = null;     // Ethernet source of OFFER/ACK
    this.apMac = null;         // learned from guest-AP frames (ARP replies, SYN-ACK src)
    this.xidSeq = 0x47534150;  // 'GSAP'
    this.pendingXid = 0;
    this.offeredIp = null;
    this.tcp = null;           // {sport, isn, nextSeq, ackNext, state, body, startedAt, synAck, rst}
    this.evidence = {
      offers: [], acks: [], arpFromAp: 0, framesTx: 0, framesRx: 0,
      synAckSeen: false, rstSeen: 0, httpAttempts: 0, done: false, httpBody: '', httpStatus: '',
      gatewayTexts: [],
    };
    this._timers = [];
  }
  async open() {
    const ws = new WebSocket(this.url);
    try { ws.binaryType = 'arraybuffer'; } catch { /* default blob handled below */ }
    this.ws = ws;
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error(`peer ws open timeout ${this.url}`)), 15000);
      ws.onopen = () => { clearTimeout(to); res(); };
      ws.onerror = (e) => { clearTimeout(to); rej(new Error(`peer ws error ${String(e?.message || 'error')}`)); };
    });
    ws.onmessage = async (ev) => {
      try {
        let buf = ev.data;
        if (buf instanceof Blob) buf = new Uint8Array(await buf.arrayBuffer());
        else if (buf instanceof ArrayBuffer) buf = new Uint8Array(buf);
        else if (typeof buf === 'string') { this.onText(buf); return; }
        if (buf instanceof Uint8Array) this.onFrame(buf);
      } catch (e) { console.log('GUESTAP_PEER handler-error:', String(e?.message || e)); }
    };
    console.log('GUESTAP_PEER open:', this.url);
    // DHCP retry loop + TCP attempt watchdog.
    this._timers.push(setInterval(() => this.tick(), 2000));
    this.sendDiscover();
  }
  close() {
    for (const t of this._timers) clearInterval(t);
    this._timers = [];
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
  onText(t) {
    this.evidence.gatewayTexts.push(t);
    console.log('GUESTAP_PEER gw-text:', t.slice(0, 160));
  }
  sendRaw(frame) {
    if (!this.ws || this.ws.readyState !== 1) return;
    try { this.ws.send(frame); this.evidence.framesTx++; }
    catch (e) { console.log('GUESTAP_PEER send-error:', String(e?.message || e)); }
  }
  sendDiscover() {
    this.pendingXid = (this.xidSeq += 0x111) >>> 0;
    const dhcp = dhcpMessage(this.pendingXid, 1);
    const ip = ipv4Packet(ipBytes('0.0.0.0'), ipBytes('255.255.255.255'), 17, udpDatagram(68, 67, dhcp));
    this.sendRaw(ethFrame(BROADCAST_MAC, STA_MAC_B, 0x0800, ip));
    console.log(`GUESTAP_PEER dhcp-discover xid=0x${this.pendingXid.toString(16)} from=${STA_MAC}`);
  }
  sendRequestThen(leaseIp, serverIp) {
    const dhcp = dhcpMessage(this.pendingXid, 3, { requestedIp: leaseIp, serverId: serverIp });
    const ip = ipv4Packet(ipBytes('0.0.0.0'), ipBytes('255.255.255.255'), 17, udpDatagram(68, 67, dhcp));
    this.sendRaw(ethFrame(BROADCAST_MAC, STA_MAC_B, 0x0800, ip));
    console.log(`GUESTAP_PEER dhcp-request xid=0x${this.pendingXid.toString(16)} ip=${leaseIp} server=${serverIp}`);
  }
  sendArpReply(reqSha, reqSpa, ethDstB) {
    const a = new Uint8Array(28);
    a[0] = 0; a[1] = 1; a[2] = 0x08; a[3] = 0x00; a[4] = 6; a[5] = 4;
    a[6] = 0; a[7] = 2; // reply
    a.set(STA_MAC_B, 8); a.set(ipBytes(this.leaseIp), 14);
    a.set(macBytes(reqSha), 18); a.set(ipBytes(reqSpa), 24);
    this.sendRaw(ethFrame(ethDstB, STA_MAC_B, 0x0806, a));
    console.log(`GUESTAP_PEER arp-reply ${this.leaseIp} is-at ${STA_MAC} -> ${reqSha}@${reqSpa}`);
  }
  tick() {
    if (!this.leaseIp) { this.sendDiscover(); return; }
    if (this.evidence.done) return;
    if (!this.tcp) { this.startTcp(); return; }
    // Relay latency (runner tick-pacing both ways, browser under load) can
    // exceed 6 s, so do NOT rotate attempts on a timer: retransmit the SAME
    // SYN/GET (same sport/isn/seq) until the guest answers. Rotating sports
    // made every in-flight guest response arrive for an abandoned attempt.
    const now = Date.now();
    if (this.tcp.state === 'syn' && now - this.tcp.lastSynAt > 8000) {
      this.tcp.lastSynAt = now;
      console.log(`GUESTAP_PEER tcp-syn-retransmit sport=${this.tcp.sport}`);
      this.sendTcp(0x02, new Uint8Array(0), true);
    } else if (this.tcp.state === 'established' && this.tcp.sentGet && !this.tcp.gotData
      && now - this.tcp.lastGetAt > 8000) {
      this.tcp.lastGetAt = now;
      const savedSeq = this.tcp.seq;
      this.tcp.seq = this.tcp.getSeq;
      console.log(`GUESTAP_PEER tcp-get-retransmit sport=${this.tcp.sport}`);
      this.sendTcp(0x18, this.tcp.getPayload);
      this.tcp.seq = savedSeq;
    }
  }
  startTcp() {
    if (!this.leaseIp) return;
    const attempt = ++this.evidence.httpAttempts;
    const sport = 40550 + attempt;
    const isn = (0x10000000 + attempt * 0x10000) >>> 0;
    this.tcp = {
      sport, isn, seq: isn, ackNext: 0, state: 'syn',
      startedAt: Date.now(), lastSynAt: Date.now(), lastGetAt: 0,
      body: [], peerIsn: null, sentGet: false, gotData: false,
      getPayload: null, getSeq: 0,
    };
    this.sendTcp(0x02, new Uint8Array(0), true); // SYN
    console.log(`GUESTAP_PEER tcp-syn attempt=${attempt} ${this.leaseIp}:${sport} -> ${this.serverIp}:80 dstMac=${this.apMac}`);
  }
  peerDstMac() {
    if (this.apMac) return macBytes(this.apMac);
    return BROADCAST_MAC;
  }
  sendTcp(flags, payload, syn = false) {
    const t = this.tcp;
    if (!t || !this.leaseIp || !this.serverIp) return;
    const seg = tcpSegment(ipBytes(this.leaseIp), ipBytes(this.serverIp), t.sport, 80,
      t.seq, t.ackNext, flags, payload, !!syn);
    const ip = ipv4Packet(ipBytes(this.leaseIp), ipBytes(this.serverIp), 6, seg, 0x4300 + ((t.sport) & 0xff));
    // Broadcast Ethernet dst: the guest AP's lwIP accepts broadcast-dst IP
    // frames (same as DHCP DISCOVER), and this avoids depending on which
    // MAC the DHCP answer happened to carry (gateway vs guest AP source).
    // Guest replies come back unicast to the station MAC regardless.
    this.sendRaw(ethFrame(BROADCAST_MAC, STA_MAC_B, 0x0800, ip));
    console.log(`GUESTAP_PEER tcp-send flags=0x${flags.toString(16)} seq=${t.seq} ack=${t.ackNext} len=${payload.length}`);
  }
  onFrame(f) {
    this.evidence.framesRx++;
    if (f.length < 14) return;
    const dstMac = macStr(f.subarray(0, 6));
    const srcMac = macStr(f.subarray(6, 12));
    const type = (f[12] << 8) | f[13];
    const payload = f.subarray(14);
    // Learn the AP MAC from any frame sourced by the DHCP server / AP IP.
    if (type === 0x0800 && payload.length >= 20 && payload[9] !== 17) { /* fallthrough below */ }
    if (type === 0x0806) {
      const arp = parseArp(payload);
      if (!arp) return;
      if (arp.sha !== '5a:94:ef:e4:0c:dd') {
        console.log(`GUESTAP_PEER arp op=${arp.op} ${arp.sha}@${arp.spa} -> ${arp.tha}@${arp.tpa} (eth src ${srcMac})`);
      }
      if (arp.op === 1 && arp.spa === this.serverIp) this.apMac = arp.sha;
      if (arp.op === 2 && arp.spa === this.serverIp) this.apMac = arp.sha;
      if (arp.op === 1 && this.serverIp && arp.spa === this.serverIp) this.evidence.arpFromAp++;
      if (arp.op === 1 && this.leaseIp && arp.tpa === this.leaseIp) {
        this.sendArpReply(arp.sha, arp.spa, macBytes(srcMac));
      }
      return;
    }
    if (type !== 0x0800 || payload.length < 20 || (payload[0] >> 4) !== 4) return;
    const ihl = (payload[0] & 0x0f) * 4;
    const srcIp = ipStr(payload.subarray(12, 16));
    const dstIp = ipStr(payload.subarray(16, 20));
    const proto = payload[9];
    const body = payload.subarray(ihl);
    if (proto === 17 && body.length >= 8) {
      const sport = (body[0] << 8) | body[1];
      const dport = (body[2] << 8) | body[3];
      const dhcp = parseDhcp(body.subarray(8));
      if (dhcp && sport === 67 && dport === 68 && dhcp.chaddr === STA_MAC) {
        const kind = dhcp.opts[53] === 2 ? 'offer' : dhcp.opts[53] === 5 ? 'ack' : `type${dhcp.opts[53]}`;
        console.log(`GUESTAP_PEER dhcp-${kind} yiaddr=${dhcp.yiaddr} server=${dhcp.opts[54] || '-'} router=${dhcp.opts[3] || '-'} ethSrc=${srcMac} ipSrc=${srcIp} xid=0x${dhcp.xid.toString(16)}`);
        if (kind === 'offer') {
          this.evidence.offers.push({ fromMac: srcMac, ipSrc: srcIp, yiaddr: dhcp.yiaddr, serverId: dhcp.opts[54] || null });
          this.offeredIp = dhcp.yiaddr;
          this.serverIp = dhcp.opts[54] || dhcp.opts[3] || srcIp;
          this.serverMac = srcMac;
          this.apMac = this.apMac || srcMac;
          if (dhcp.xid === this.pendingXid && !this.leaseIp) {
            this.sendRequestThen(dhcp.yiaddr, this.serverIp);
          }
        } else if (kind === 'ack') {
          this.evidence.acks.push({ fromMac: srcMac, ipSrc: srcIp, yiaddr: dhcp.yiaddr, serverId: dhcp.opts[54] || null });
          if (dhcp.xid === this.pendingXid || !this.leaseIp) {
            this.leaseIp = dhcp.yiaddr;
            this.serverIp = dhcp.opts[54] || this.serverIp || srcIp;
            this.serverMac = srcMac;
            if (srcMac !== '5a:94:ef:e4:0c:dd') this.apMac = srcMac; // gateway MAC is not the AP
            console.log(`GUESTAP_PEER dhcp-lease ip=${this.leaseIp} server=${this.serverIp} serverMac=${this.serverMac} apMac=${this.apMac}`);
          }
        }
      }
      return;
    }
    if (proto === 6 && body.length >= 20) {
      this.onTcp(srcIp, dstIp, srcMac, body);
    }
  }
  onTcp(srcIp, dstIp, srcMac, t) {
    const tcp = this.tcp;
    const sport = (t[0] << 8) | t[1];
    const dport = (t[2] << 8) | t[3];
    const seq = (((t[4] << 24) | (t[5] << 16) | (t[6] << 8) | t[7]) >>> 0);
    const ack = (((t[8] << 24) | (t[9] << 16) | (t[10] << 8) | t[11]) >>> 0);
    const hdrLen = ((t[12] >> 4) & 0xf) * 4;
    const flags = t[13];
    const data = t.subarray(hdrLen);
    if (!tcp || this.evidence.done) return;
    if (sport !== 80 || dport !== tcp.sport) return;
    console.log(`GUESTAP_PEER tcp-rx ${srcIp}:${sport}->${dstIp}:${dport} flags=0x${flags.toString(16)} seq=${seq} ack=${ack} len=${data.length} ethSrc=${srcMac}`);
    if (srcIp === this.serverIp && srcMac !== '5a:94:ef:e4:0c:dd') this.apMac = srcMac;
    if (flags & 0x04) { // RST
      // The gateway VN also owns 192.168.4.1 and RSTs every SYN fed to it
      // (eth src = gateway MAC 5a:94:ef:e4:0c:dd); those RSTs are NOT the
      // guest's and must not abandon the attempt. Only a guest RST counts.
      if (srcMac === '5a:94:ef:e4:0c:dd') {
        console.log('GUESTAP_PEER tcp-rst-ignored (gVisor VN, not guest)');
        return;
      }
      this.evidence.rstSeen++;
      console.log(`GUESTAP_PEER tcp-rst-from-guest attempt abandoned (rstSeen=${this.evidence.rstSeen})`);
      this.tcp = null;
      return;
    }
    if (tcp.state === 'syn' && (flags & 0x12) === 0x12 && ack === ((tcp.isn + 1) >>> 0)) {
      this.evidence.synAckSeen = true;
      tcp.peerIsn = seq;
      tcp.ackNext = (seq + 1) >>> 0;
      tcp.state = 'established';
      tcp.seq = (tcp.isn + 1) >>> 0;
      const get = new TextEncoder().encode('GET / HTTP/1.0\r\nHost: 192.168.4.1\r\n\r\n');
      tcp.getPayload = get;
      tcp.getSeq = tcp.seq;
      this.sendTcp(0x18, get); // ACK+PSH with the request
      tcp.seq = (tcp.seq + get.length) >>> 0;
      tcp.sentGet = true;
      tcp.lastGetAt = Date.now();
      tcp.startedAt = Date.now();
      if (data.length) this.onTcpData(seq, data, flags);
      return;
    }
    if (tcp.state === 'established') this.onTcpData(seq, data, flags);
  }
  onTcpData(seq, data, flags) {
    const tcp = this.tcp;
    if (!tcp || tcp.state !== 'established') return;
    const expected = tcp.ackNext;
    if (data.length && seq === expected) {
      tcp.gotData = true;
      tcp.body.push(new TextDecoder().decode(data));
      tcp.ackNext = (tcp.ackNext + data.length) >>> 0;
      this.sendTcp(0x10, new Uint8Array(0)); // ACK
    } else if (data.length) {
      this.sendTcp(0x10, new Uint8Array(0)); // duplicate ACK for the expected seq
    }
    if (flags & 0x01) { // FIN
      this.sendTcp(0x11, new Uint8Array(0)); // FIN+ACK
      const all = tcp.body.join('');
      const splitAt = all.indexOf('\r\n\r\n');
      this.evidence.httpStatus = splitAt >= 0 ? all.slice(0, all.indexOf('\r\n')) : '';
      this.evidence.httpBody = splitAt >= 0 ? all.slice(splitAt + 4) : all;
      this.evidence.done = this.evidence.httpBody.includes(MARKER);
      console.log(`GUESTAP_PEER http-finish status="${this.evidence.httpStatus}" body="${this.evidence.httpBody.trim().slice(0, 120)}" done=${this.evidence.done}`);
      this.tcp = null;
    }
  }
}

test.describe('esp32sc guest-AP (wifiSta) through the unified gateway', () => {
  test.setTimeout(600000);
  const workerStatus = [];

  test.beforeEach(async ({ page }) => {
    workerStatus.length = 0;
    page.on('console', (m) => {
      const t = m.text();
      if (t.includes('[Esp32ScRunner] gateway') || t.includes('GUESTAP')) {
        workerStatus.push(t);
        console.log('GUESTAP_WORKER:', t.slice(0, 240));
      }
    });
    page.on('pageerror', (e) => console.log('GUESTAP PAGEERROR:', String(e.message || e).slice(0, 240)));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('guest SoftAP + virtual-sta join + host DHCP/HTTP marker over the relay', async ({ page }) => {
    const peer = new GuestApPeer(GW_URL, ROOM);
    const t0 = Date.now();
    await peer.open();

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'board1', type: 'openhw-esp32sc', x: 100, y: 100,
        attrs: {
          gateway: 1,
          gatewayUrl: args.gwUrl,
          room: args.room,
          wifiSta: args.staSpec,
          macAddress: '24:6F:28:00:0A:01',
          // NOTE: deliberately no `ssid` attr — the built-in AP path stays off.
        },
      }],
      wires: [],
      code: args.code,
    }), { gwUrl: GW_URL, room: ROOM, staSpec: STA_SPEC, code: CODE });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, serialNeedle: 'GUESTAP-READY', telemetryMode: 'detail',
    }));
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot() || {});
    const board = (snap.telemetry || []).find((t) => String(t.id) === 'board1');
    const serial = String(verdict.serial || '');
    console.log('GUESTAP verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('GUESTAP serial:', JSON.stringify(serial.slice(0, 1200)));
    console.log('GUESTAP board telemetry:', JSON.stringify(board || null).slice(0, 400));
    console.log('GUESTAP peer evidence:', JSON.stringify({
      leaseIp: peer.leaseIp, serverIp: peer.serverIp, serverMac: peer.serverMac, apMac: peer.apMac,
      offers: peer.evidence.offers, acks: peer.evidence.acks,
      synAckSeen: peer.evidence.synAckSeen, rstSeen: peer.evidence.rstSeen,
      httpAttempts: peer.evidence.httpAttempts, framesTx: peer.evidence.framesTx, framesRx: peer.evidence.framesRx,
      httpStatus: peer.evidence.httpStatus, httpBody: peer.evidence.httpBody.trim().slice(0, 120),
      gatewayTexts: peer.evidence.gatewayTexts.slice(0, 6),
    }));
    console.log('GUESTAP wallMs:', Date.now() - t0);

    // Firmware-side truth: AP up, virtual station joined it, HTTP served.
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('GUESTAP-START');
    expect(serial).toMatch(/AP-IP=192\.168\.4\.1/);
    expect(serial).toContain('GUESTAP-READY');
    expect(serial).toContain('GUESTAP-JOINED');
    expect(serial).toContain('GUESTAP-HTTP');

    // Runner/gateway-link truth: room configured, frames both directions.
    expect(workerStatus.join('\n')).toContain(ROOM);
    expect(workerStatus.join('\n')).toMatch(/"up":true|"in":[1-9]/);

    // Host-side truth over the relay: a real DHCP lease (source MAC logged
    // above distinguishes gateway-served from guest-AP-served leases) and
    // an HTTP 200 marker from the guest server itself.
    expect(peer.leaseIp).toMatch(/^192\.168\.4\.\d+$/);
    expect(peer.evidence.synAckSeen).toBe(true);
    expect(peer.evidence.httpStatus).toContain('200');
    expect(peer.evidence.httpBody).toContain(MARKER);
    expect(peer.evidence.done).toBe(true);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1200);
    peer.close();
  });
});
