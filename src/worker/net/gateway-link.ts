// gateway-link.ts — worker-side WebSocket link to openhw-unified-gateway.
//
// One link per board runner. Binary frames go both ways as raw Ethernet
// (dst[0:6] src[6:12] ethertype-BE[12:14]); text frames are gateway
// control (BOARD_IP:<ip> etc.). Engine-specific framing (uplink enable,
// TX pop / RX push) stays in the runner — this class only owns the
// socket, pre-open buffering, and status dispatch.
//
// Matches the owner CLI reference (rp2350/Pico-emu web/cli.js):
// uplink asserted before first step, ≤16 TX pops per pump, RX malloc +
// push, frames queued in the runner while the socket opens.

// Default gateway endpoint. Overridable at build time so a dev/CI lane
// can point the boards at a SECOND gateway instance (a patched build
// under test, or a per-lane gateway) without touching the shared one:
//   VITE_GATEWAY_URL      — canonical
//   VITE_NET_GATEWAY_URL  — accepted alias (same purpose)
// Unset => the historical default (:5030), unchanged. Board attrs /
// runner options still win over this default.
//
// Read defensively: this module is bundled into the board worker, where
// `import.meta.env` is injected by Vite (build) or served as a live
// object (dev). Both shapes are supported; anything unexpected falls
// back to the historical default.
//
// NOTE: the literal `import.meta.env` must appear in the source — Vite's
// dev transform only injects the env object into modules that mention
// it (an `import.meta?.env` spelling is NOT detected and silently
// yields undefined).
function gatewayUrlFromEnv(): string {
    try {
        const env = (import.meta.env || {}) as unknown as Record<string, string | undefined>;
        return String(env.VITE_GATEWAY_URL || env.VITE_NET_GATEWAY_URL || '').trim();
    } catch {
        return '';
    }
}

// Default port must match the unified gateway's listen port (5030, see
// openhw-unified-gateway main.go + docs). The previous 5099 default dialed
// a dead port: STM32F4 eth cells (F429/F407VE) never connected, so no TX
// reached the gateway and DHCP stalled — while the engine rig (5030) and
// the F407 cell (run against a 5099-era gateway) passed.
export const GATEWAY_DEFAULT_URL =
    gatewayUrlFromEnv() || 'ws://127.0.0.1:5030/api/network-gateway';

export const GATEWAY_PRIVATE_URL = 'ws://127.0.0.1:5030/api/network-gateway';

function isLoopbackGatewayUrl(url: string): boolean {
    return /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
}

export function resolveGatewayUrl(attrUrl?: string, isPrivate?: boolean, runnerUrl?: string): string {
    const cleanAttr = String(attrUrl || '').trim();
    if (isPrivate === true) return cleanAttr || GATEWAY_PRIVATE_URL;
    if (cleanAttr && !(isPrivate === false && isLoopbackGatewayUrl(cleanAttr))) return cleanAttr;
    try {
        const env = (import.meta.env || {}) as unknown as Record<string, string | undefined>;
        const pub = String(env.VITE_PUBLIC_GATEWAY_URL || '').trim();
        if (pub) return pub;
    } catch { /* ignore */ }
    try {
        const loc = typeof self !== 'undefined' ? (self as any).location : undefined;
        if (loc?.hostname && !/^(localhost|127\.0\.0\.1)$/i.test(String(loc.hostname))) {
            const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
            return `${proto}//${loc.host}/api/network-gateway`;
        }
    } catch { /* ignore */ }
    return String(runnerUrl || '').trim() || GATEWAY_DEFAULT_URL;
}

export interface GatewayLinkStatus {
    up: boolean;
    ip: string;
    room: string;
    portForward?: string;
    txBytes?: number;
    rxBytes?: number;
    txPackets?: number;
    rxPackets?: number;
}

export interface PcapPacketRecord {
    timeUs: number;
    data: Uint8Array;
}

/** Serialize Ethernet frames into a standard libpcap (LINKTYPE_ETHERNET=1) buffer. */
export function buildPcapBytes(frames: ReadonlyArray<PcapPacketRecord>): Uint8Array {
    let totalBytes = 24;
    for (const f of frames) {
        if (f?.data?.byteLength) totalBytes += 16 + f.data.byteLength;
    }
    const out = new Uint8Array(totalBytes);
    const view = new DataView(out.buffer);
    // Global header (little-endian magic 0xa1b2c3d4, v2.4, snaplen 65535, Ethernet=1)
    view.setUint32(0, 0xa1b2c3d4, true);
    view.setUint16(4, 2, true);
    view.setUint16(6, 4, true);
    view.setInt32(8, 0, true);
    view.setUint32(12, 0, true);
    view.setUint32(16, 65535, true);
    view.setUint32(20, 1, true);
    let off = 24;
    for (const f of frames) {
        const len = f?.data?.byteLength || 0;
        if (!len) continue;
        const us = Math.max(0, Math.floor(f.timeUs || 0));
        const tsSec = Math.floor(us / 1_000_000);
        const tsUsec = us % 1_000_000;
        view.setUint32(off, tsSec >>> 0, true);
        view.setUint32(off + 4, tsUsec >>> 0, true);
        view.setUint32(off + 8, len >>> 0, true);
        view.setUint32(off + 12, len >>> 0, true);
        out.set(f.data, off + 16);
        off += 16 + len;
    }
    return out;
}

export interface GatewayLinkCallbacks {
    onFrame: (frame: Uint8Array) => void;
    onStatus: (s: GatewayLinkStatus) => void;
}

/** Pre-open TX backlog cap (frames); oldest dropped past it. */
const TX_BACKLOG_CAP = 256;
/** Bounded PCAP ring buffer cap (frames). */
const PCAP_RING_CAP = 4096;

export class GatewayLink {
    readonly room: string;
    readonly url: string;
    ip = '';
    txBytes = 0;
    rxBytes = 0;
    txPackets = 0;
    rxPackets = 0;
    portForward = '';
    private ws: WebSocket | null = null;
    // Ordered pre-open backlog: binary Ethernet frames and text control
    // frames share one queue so their relative send order is preserved.
    private queue: Array<Uint8Array | string> = [];
    private pcap: PcapPacketRecord[] = [];
    private closed = false;
    private cb: GatewayLinkCallbacks;

    constructor(baseUrl: string, room: string, cb: GatewayLinkCallbacks) {
        this.room = (room || '').trim() || 'default';
        const base = (baseUrl || '').trim() || GATEWAY_DEFAULT_URL;
        this.url = base + '?sessionId=' + encodeURIComponent(this.room);
        this.cb = cb;
    }

    get isOpen(): boolean {
        try { return !!this.ws && this.ws.readyState === 1; } catch { return false; }
    }

    open(): void {
        if (this.ws || this.closed) return;
        let ws: WebSocket;
        try {
            ws = new WebSocket(this.url);
        } catch {
            this.emit({ up: false, ip: this.ip, room: this.room });
            return;
        }
        this.ws = ws;
        try { ws.binaryType = 'arraybuffer'; } catch { /* ignore */ }
        ws.onopen = () => {
            try {
                while (this.queue.length > 0 && this.isOpen) {
                    const f = this.queue.shift();
                    if (typeof f === 'string') {
                        (this.ws as WebSocket).send(f);
                    } else if (f) {
                        (this.ws as WebSocket).send(f as any);
                        this.recordPacket('tx', f);
                    }
                }
            } catch { /* flush never breaks the link */ }
            this.emit({ up: true, ip: this.ip, room: this.room });
        };
        ws.onmessage = (ev: MessageEvent) => {
            try {
                const data = (ev as any).data;
                if (data instanceof ArrayBuffer) {
                    const frame = new Uint8Array(data);
                    // Owner parity (cli.js): 14..1522 byte Ethernet frames.
                    if (frame.length < 14 || frame.length > 1522) return;
                    this.recordPacket('rx', frame);
                    this.cb.onFrame(frame);
                } else if (typeof data === 'string') {
                    if (data.startsWith('BOARD_IP:')) {
                        this.ip = data.substring(9).trim();
                        this.emit({ up: true, ip: this.ip, room: this.room, portForward: this.portForward });
                    } else if (data.startsWith('PORT_FORWARD:')) {
                        this.portForward = data.substring(13).trim();
                        this.emit({ up: true, ip: this.ip, room: this.room, portForward: this.portForward });
                    } else if (data.startsWith('SET_ROOM:')) {
                        const nextRoom = data.substring(9).trim();
                        if (nextRoom && nextRoom !== this.room) {
                            this.room = nextRoom;
                            this.emit({ up: true, ip: this.ip, room: this.room, portForward: this.portForward });
                            try { ws.close(); } catch { /* ignore */ }
                            this.ws = null;
                            this.start();
                        }
                    }
                }
            } catch { /* ingress never breaks the link */ }
        };
        const down = () => this.emit({ up: false, ip: this.ip, room: this.room });
        ws.onerror = down;
        ws.onclose = () => { if (this.ws === ws) this.ws = null; down(); };
    }

    send(frame: Uint8Array): void {
        if (this.closed || !frame || frame.length === 0) return;
        try {
            if (this.isOpen && this.ws) {
                try {
                    this.ws.send(frame as any);
                    this.recordPacket('tx', frame);
                    return;
                }
                catch { /* fall through to backlog */ }
            }
            this.queue.push(frame);
            while (this.queue.length > TX_BACKLOG_CAP) this.queue.shift();
        } catch { /* send never breaks the sim */ }
    }

    /** Send one text control frame (gateway text channel, e.g. `RESET` /
     *  `AP_OWNER`). Same pre-open queue discipline as `send`: queued in
     *  order while the socket is CONNECTING, dropped past the backlog cap,
     *  never recorded as a packet. An empty text is a no-op. */
    sendText(text: string): void {
        if (this.closed || !text) return;
        try {
            if (this.isOpen && this.ws) {
                try {
                    this.ws.send(text);
                    return;
                }
                catch { /* fall through to backlog */ }
            }
            this.queue.push(text);
            while (this.queue.length > TX_BACKLOG_CAP) this.queue.shift();
        } catch { /* send never breaks the sim */ }
    }

    getStats(): GatewayLinkStatus {
        return {
            up: this.isOpen,
            ip: this.ip,
            room: this.room,
            portForward: this.portForward,
            txBytes: this.txBytes,
            rxBytes: this.rxBytes,
            txPackets: this.txPackets,
            rxPackets: this.rxPackets,
        };
    }

    exportPcap(): Uint8Array {
        return buildPcapBytes(this.pcap);
    }

    close(): void {
        this.closed = true;
        this.queue = [];
        try { this.ws?.close(); } catch { /* ignore */ }
        this.ws = null;
    }

    private recordPacket(dir: 'tx' | 'rx', frame: Uint8Array): void {
        if (dir === 'tx') {
            this.txBytes += frame.byteLength;
            this.txPackets += 1;
        } else {
            this.rxBytes += frame.byteLength;
            this.rxPackets += 1;
        }
        if (this.pcap.length >= PCAP_RING_CAP) this.pcap.shift();
        this.pcap.push({ timeUs: Date.now() * 1000, data: frame.slice() });
    }

    private emit(s: GatewayLinkStatus): void {
        try {
            this.cb.onStatus({
                ...s,
                txBytes: this.txBytes,
                rxBytes: this.rxBytes,
                txPackets: this.txPackets,
                rxPackets: this.rxPackets,
            });
        } catch { /* status never breaks the sim */ }
    }
}
