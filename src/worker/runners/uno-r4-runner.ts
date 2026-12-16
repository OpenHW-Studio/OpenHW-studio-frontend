/**
 * uno-r4-runner.ts — Arduino UNO R4 (RA4M1) BoardRunner over the
 * @danish9661/uno-r4-emulator dual-engine package.
 *
 * Minima: RA4M1 worker only. WiFi: RA4M1 worker + ESP32-S3 coprocessor
 * worker (real esp32sim instance + WiFiS3 modem endpoint), quantum-
 * synced by the package's UnoR4BoardSession (uno-r4-rpc/1).
 *
 * Engine resolution: the package facade is imported via importEngine
 * ('uno-r4-emulator' alias → src/engines/uno-r4/js/index.js, vendor
 * fallback '/vendor/board-engines/uno-r4/js/index.js'). The session's
 * own workers + WASM glue/wasm are loaded from the vendor mirror
 * (public/vendor/board-engines/uno-r4/) so dev, build and deploy all
 * read the same committed bytes; mirrors are byte-identical to the
 * engine owner's build (see src/engines/uno-r4/README note in the
 * engine repo FEATURES.md for provenance + sha256).
 *
 * Firmware contract: backend Renesas compile artifact = raw app
 * `.ino.bin` (base64), loaded at APP_BASE 0x4000 by the session.
 *
 * UART: Minima user Serial = USB-CDC (session auto-enumerates the
 * virtual host); WiFi user Serial = SCI9. RX injects via
 * session.injectSerial (variant-appropriate channel).
 * GPIO: polled at ~5 Hz via session.poll() (cached; sampleGpioOut
 * reads the cache). Digital inputs via session.setPinInput (PIDR
 * drive); analog A0–A5 set the ADC override; A0/A1 read back DAC12
 * output volts when the guest enables the DAC.
 *
 * Known v1 limits: serial TX is text-decoded in the session, so
 * binary ≥0x80 bytes are lossy on the drain path (ASCII unaffected);
 * LED-matrix frames are exposed by the engine session but not yet
 * wired to a board-component display here.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';

const VENDOR = '/vendor/board-engines/uno-r4/';
// Our fork's bridge build (danish9661/esp32sim, sha 857960dc…): a
// superset of the upstream plain build (82a557c9…) — same core ABI
// plus esp32sim_ble_forward*/ble_hci_* exports the BLE tiers need.
const S3_WASM_URL = '/wasm/esp32sim-bridge.wasm';

/**
 * Browser gateway for WiFi cells: browsers have no raw TCP, so
 * connect/send are mapped onto fetch() against the target host:port
 * (first send fetches the request path; response body becomes the
 * recv stream). Sufficient for HTTP-GET-style sketches; raw-socket
 * fidelity needs the platform gateway (esp32sc-style virtual station)
 * — tracked as remaining work. UDP has no browser equivalent and
 * reports failure (modem answers ERROR to the guest).
 *
 * WiFiServer (listen) goes through the backend WebSocket relay
 * (/api/uno-r4-wifi-relay/ws, unoR4WifiRelayService.js in the backend):
 * the modem's BEGINSERVER -> serverListen(srv,port) opens one relay
 * WS (lazy, on first listen) and asks the relay to bind the port;
 * SERVERAVAILABLE -> serverAccept(srv,clientSock) pops a pending
 * relay accept (NodeGateway semantics: pending queue, modem-allocated
 * clientSock, boolean results); accepted-client +AVAILABLE/
 * +CLIENTRECEIVE read the relay buffer via available()/recv() and
 * SERVERWRITE writes via send(). Engine sock ids are mapped to relay
 * clientIds (relayBuffers keyed by clientId, socks entry holds the
 * shared buffer). The actual bound port (relay may fall back to
 * ephemeral when the requested port is busy) is logged as
 * `[uno-r4-relay] listening port=<actual> requested=<port>`.
 * WS URL mirrors buildLiveSimulationWsUrl (API_ORIGIN from
 * VITE_API_BASE_URL minus /api, else location.origin), with a
 * ?token= when a token is readable (workers have no localStorage;
 * the backend also accepts the `jwt` cookie sent on the handshake).
 * Reconnect is lazy — a dropped WS just fails that listen and
 * clears server state so a later serverListen retries.
 */
class FetchGateway {
    private socks = new Map<number, { host: string; port: number; rx: Uint8Array; off: number; fetched: boolean; tls?: boolean; kind?: string; relayClientId?: number | string; relayBuf?: { chunks: Uint8Array[]; len: number; closed: boolean } }>();
    private relayWs: WebSocket | null = null;
    private relayWsPromise: Promise<boolean> | null = null;
    private relayServers = new Map<number, { port: number; actualPort?: number }>();
    private relayPending: Array<number | string> = [];
    private relayBuffers = new Map<number | string, { chunks: Uint8Array[]; len: number; closed: boolean }>();
    private relayListenWaiter: { srv: number; port: number; resolve: (ok: boolean) => void } | null = null;
    async scan() {
        return [{ ssid: 'test-ssid', bssid: '11:22:33:44:55:66', rssi: -55, channel: 6, encryption: 'WPA2' }];
    }
    async dns(host: string) {
        return (host === '127.0.0.1' || host === 'localhost') ? '127.0.0.1' : null;
    }
    async connect(sock: number, host: string, port: number) {
        this.socks.set(sock, { host, port, rx: new Uint8Array(0), off: 0, fetched: false });
        return true;
    }
    async send(sock: number, bytes: Uint8Array) {
        const st = this.socks.get(sock);
        if (!st) throw new Error('no such socket');
        if (st.kind === 'relay') {
            // Accepted WiFiServer client (SERVERWRITE lands here via the
            // modem, which resolves the server's lastClient sock first).
            if (this.relayWs?.readyState !== 1 || st.relayClientId === undefined) throw new Error('no such socket');
            for (let off = 0; off < bytes.length; off += 16384) {
                const slice = bytes.subarray(off, off + 16384);
                this.relayWs.send(JSON.stringify({ op: 'send', clientId: st.relayClientId, dataB64: this.b64enc(slice) }));
            }
            return;
        }
        if (st.fetched) return;
        st.fetched = true;
        const firstLine = new TextDecoder().decode(bytes).split('\r\n')[0] || '';
        const path = (firstLine.split(' ')[1] || '/');
        const res = await fetch(`${st.tls ? 'https' : 'http'}://${st.host}:${st.port}${path}`);
        st.rx = new Uint8Array(await res.arrayBuffer());
    }
    async available(sock: number) {
        const st = this.socks.get(sock);
        if (!st) return 0;
        if (st.kind === 'relay') return st.relayBuf ? st.relayBuf.len : 0;
        return st.rx.length - st.off;
    }
    async recv(sock: number, max: number) {
        const st = this.socks.get(sock);
        if (!st) return new Uint8Array(0);
        if (st.kind === 'relay') {
            const buf = st.relayBuf;
            if (!buf || buf.len === 0) return new Uint8Array(0);
            const out = new Uint8Array(Math.min(max, buf.len));
            let o = 0;
            while (o < out.length) {
                const c = buf.chunks[0];
                const n = Math.min(c.length, out.length - o);
                out.set(c.subarray(0, n), o);
                o += n;
                if (n === c.length) buf.chunks.shift(); else buf.chunks[0] = c.subarray(n);
            }
            buf.len -= o;
            return out;
        }
        const out = st.rx.subarray(st.off, st.off + max);
        st.off += out.length;
        return out;
    }
    async close(sock: number) {
        const st = this.socks.get(sock);
        if (st?.kind === 'relay') {
            try {
                if (this.relayWs?.readyState === 1 && st.relayClientId !== undefined) {
                    this.relayWs.send(JSON.stringify({ op: 'close', clientId: st.relayClientId }));
                }
            } catch { /* WS already gone */ }
            if (st.relayClientId !== undefined) this.relayBuffers.delete(st.relayClientId);
            this.relayPending = this.relayPending.filter((id) => id !== st.relayClientId);
        }
        this.socks.delete(sock);
    }
    async tlsConnect(sock: number, host: string, port: number) {
        // HTTPS fetch on first send (same deferred-fetch shape as TCP).
        this.socks.set(sock, { host, port, rx: new Uint8Array(0), off: 0, fetched: false, tls: true });
        return true;
    }
    async serverListen(srv: number, port: number) {
        // Mirror NodeGateway: resolve true once bound, false on failure
        // (the modem answers +BEGINSERVER:<sock> or ERROR from that bool).
        if (this.relayServers.has(srv)) return true;
        if (this.relayServers.size > 0) return false; // one listen per relay WS
        if (!(await this.ensureRelay())) return false;
        if (!this.relayWs || this.relayWs.readyState !== 1) return false;
        return new Promise<boolean>((resolve) => {
            const waiter: { srv: number; port: number; resolve: (ok: boolean) => void } = { srv, port, resolve: () => {} };
            const done = (ok: boolean) => {
                clearTimeout(timer);
                if (this.relayListenWaiter === waiter) this.relayListenWaiter = null;
                resolve(ok);
            };
            const timer = setTimeout(() => done(false), 5000);
            waiter.resolve = done;
            this.relayListenWaiter = waiter;
            try {
                this.relayWs!.send(JSON.stringify({ op: 'listen', port }));
            } catch {
                done(false);
            }
        });
    }
    async serverAccept(srv: number, client: number) {
        // Mirror NodeGateway exactly: shift a pending client into the
        // sockets map under the modem-allocated clientSock, return bool.
        if (!this.relayServers.has(srv)) return false;
        if (!this.relayPending.length) return false;
        const clientId = this.relayPending.shift()!;
        let buf = this.relayBuffers.get(clientId);
        if (!buf) {
            buf = { chunks: [], len: 0, closed: false };
            this.relayBuffers.set(clientId, buf);
        }
        this.socks.set(client, {
            host: '', port: 0, rx: new Uint8Array(0), off: 0, fetched: true,
            kind: 'relay', relayClientId: clientId, relayBuf: buf,
        });
        return true;
    }
    async serverEnd(sock: number) {
        if (!this.relayServers.has(sock)) return;
        this.relayServers.delete(sock);
        this.relayPending.length = 0;
        try {
            if (this.relayWs?.readyState === 1) this.relayWs.send(JSON.stringify({ op: 'stopListen' }));
        } catch { /* WS already gone; relay cleans up on WS close */ }
    }
    async closeAll() {
        try {
            if (this.relayWs?.readyState === 1) this.relayWs.send(JSON.stringify({ op: 'stopListen' }));
        } catch { /* ignore */ }
        try { this.relayWs?.close(); } catch { /* ignore */ }
        this.relayWs = null;
        this.relayWsPromise = null;
        this.relayServers.clear();
        this.relayPending.length = 0;
        this.relayBuffers.clear();
        this.socks.clear();
    }
    private relayUrl(): string {
        const g: any = globalThis as any;
        if (typeof g.__UNO_R4_RELAY_WS_URL === 'string' && g.__UNO_R4_RELAY_WS_URL) return g.__UNO_R4_RELAY_WS_URL;
        // Mirror buildLiveSimulationWsUrl (simulatorService.js): API_ORIGIN
        // is VITE_API_BASE_URL with trailing /api stripped (empty when the
        // relative '/api' default is used), falling back to page origin.
        const apiBase = ((import.meta as any).env?.VITE_API_BASE_URL as string | undefined) || '';
        const apiOrigin = apiBase ? apiBase.replace(/\/api$/, '') : '';
        const resolvedOrigin = apiOrigin || g.location?.origin || 'http://localhost:5173';
        const wsOrigin = resolvedOrigin.replace(/^http/i, 'ws');
        const url = new URL('/api/uno-r4-wifi-relay/ws', `${wsOrigin}/`);
        let token: string | null = null;
        try { token = g.localStorage?.getItem('openhw_token') || null; } catch { token = null; }
        if (token && token !== 'null') url.searchParams.set('token', token);
        return url.toString();
    }
    private ensureRelay(): Promise<boolean> {
        if (this.relayWs?.readyState === 1) return Promise.resolve(true);
        if (this.relayWsPromise) return this.relayWsPromise;
        const url = this.relayUrl();
        this.relayWsPromise = new Promise<boolean>((resolve) => {
            let settled = false;
            const done = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
            let ws: WebSocket;
            try {
                ws = new WebSocket(url);
            } catch (e) {
                console.warn('[uno-r4-relay] WebSocket construct failed:', String(e));
                this.relayWsPromise = null;
                done(false);
                return;
            }
            this.relayWs = ws;
            ws.onmessage = (ev) => this.onRelayMessage(ev);
            ws.onopen = () => done(true);
            ws.onerror = () => { console.warn('[uno-r4-relay] WebSocket error'); done(false); };
            ws.onclose = () => {
                console.warn('[uno-r4-relay] WebSocket closed');
                if (this.relayListenWaiter) {
                    const w = this.relayListenWaiter;
                    w.resolve(false);
                }
                this.relayServers.clear();
                this.relayPending.length = 0;
                if (this.relayWs === ws) this.relayWs = null;
                this.relayWsPromise = null;
                done(false);
            };
        });
        return this.relayWsPromise;
    }
    private onRelayMessage(ev: MessageEvent) {
        let m: any;
        try { m = JSON.parse(String(ev.data)); } catch { return; }
        switch (m?.op) {
            case 'listening': {
                const w = this.relayListenWaiter;
                console.log(`[uno-r4-relay] listening port=${m.port}${w ? ` requested=${w.port}` : ''}`);
                if (w) {
                    this.relayServers.set(w.srv, { port: w.port, actualPort: m.port });
                    w.resolve(true);
                }
                break;
            }
            case 'error': {
                console.warn('[uno-r4-relay] error:', m.message);
                if (this.relayListenWaiter) this.relayListenWaiter.resolve(false);
                break;
            }
            case 'accept': {
                // NodeGateway caps pending at 16; the relay caps total
                // clients at 16, so this is belt-and-braces parity.
                if (this.relayPending.length < 16) this.relayPending.push(m.clientId);
                if (!this.relayBuffers.has(m.clientId)) {
                    this.relayBuffers.set(m.clientId, { chunks: [], len: 0, closed: false });
                }
                break;
            }
            case 'data': {
                const buf = this.relayBuffers.get(m.clientId);
                if (!buf) return; // unknown/closed client; accept precedes data on the WS
                const bytes = this.b64dec(String(m.dataB64 || ''));
                if (bytes.length) {
                    buf.chunks.push(bytes);
                    buf.len += bytes.length;
                }
                break;
            }
            case 'close': {
                const buf = this.relayBuffers.get(m.clientId);
                if (buf) buf.closed = true;
                this.relayPending = this.relayPending.filter((id) => id !== m.clientId);
                break;
            }
            default:
                break;
        }
    }
    private b64enc(bytes: Uint8Array): string {
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(s);
    }
    private b64dec(s: string): Uint8Array {
        const bin = atob(s);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    async udpBegin() { return false; }
    async udpPoll() { return null; }
    async udpSend() { return false; }
    async udpClose() { /* no-op */ }
}

function decodeFirmware(fw: any): Uint8Array {
    if (typeof fw !== 'string') return new Uint8Array(fw || []);
    const t = fw.trim();
    if (!t) return new Uint8Array(0);
    const bin = atob(t.replace(/\s/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function pinIndex(pinId: string): number {
    const p = String(pinId || '').toUpperCase();
    let m = /^D(\d{1,2})$/.exec(p);
    if (m) { const n = Number(m[1]); return n <= 13 ? n : -1; }
    m = /^A(\d)$/.exec(p);
    if (m) { const n = Number(m[1]); return n <= 5 ? 14 + n : -1; }
    if (/^\d{1,2}$/.test(p)) { const n = Number(p); return n <= 19 ? n : -1; }
    return -1;
}

export class UnoR4Runner extends ArmRunnerBase {
    protected engine = this.makeEngine();
    private session: any = null;
    private txQueue: number[] = [];
    private lastInstr = 0;
    private pollCache: any = null;
    private pollInFlight = false;
    private lastPollMs = 0;
    private variant: 'minima' | 'wifi';
    private firmwareBytes: Uint8Array = new Uint8Array(0);
    private enc = new TextEncoder();

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { variant?: string } = {},
    ) {
        super(hexData, componentsDef, wiresDef, onStateUpdate, options);
        const bt = String((options as any)?.boardType || (options as any)?.variant || '');
        this.variant = /wifi/i.test(bt) ? 'wifi' : 'minima';
        void this.boot(this.variant === 'wifi' ? 'openhw-uno-r4-wifi' : 'openhw-uno-r4-minima');
    }

    override setSpeed(speed: number): void {
        super.setSpeed(speed);
        try { this.session?.setSpeed(speed); } catch { /* session not ready yet */ }
    }

    private async startSession(): Promise<void> {
        const mod = await importEngine('uno-r4-emulator', VENDOR + 'js/index.js');
        if (!mod?.UnoR4BoardSession) throw new Error('uno-r4-emulator facade unavailable');
        let s3Wasm: ArrayBuffer | undefined;
        if (this.variant === 'wifi') {
            const res = await fetch(S3_WASM_URL);
            if (!res.ok) throw new Error(`esp32sim.wasm fetch failed: ${res.status}`);
            s3Wasm = await res.arrayBuffer();
        }
        this.txQueue = [];
        this.lastInstr = 0;
        this.pollCache = null;
        this.session = new mod.UnoR4BoardSession({
            // Fresh START must carry the UI speed (ArmRunnerBase opts.speed);
            // without it the session PaceController defaults to 1x and a
            // UI-set 2x silently runs at 1x (found 2026-12-12, pace audit).
            speed: this.speed,
            gateway: this.variant === 'wifi' ? new FetchGateway() : undefined,
            variant: this.variant,
            firmware: this.firmwareBytes,
            s3Wasm,
            glueUrl: VENDOR + 'pkg/uno_r4_minima_wasm.js',
            wasmUrl: VENDOR + 'pkg/uno_r4_minima_wasm_bg.wasm',
            raWorkerUrl: VENDOR + 'js/ra-worker.js',
            s3WorkerUrl: VENDOR + 'js/s3-worker.js',
            enumerateUsb: this.variant === 'minima',
            onSerial: (text: string) => {
                const bytes = this.enc.encode(text);
                for (const b of bytes) this.txQueue.push(b);
                if (this.txQueue.length > 65536) this.txQueue.splice(0, this.txQueue.length - 65536);
            },
            onLog: (t: string) => console.warn('[uno-r4]', t)
        });
        await this.session.ready;
        // Belt-and-braces: a SET_SPEED that raced construction (session
        // existed but pace not yet anchored) is re-applied at its target.
        if (this.session.speed !== this.speed) this.session.setSpeed(this.speed);
    }

    private makeEngine() {
        const self = this;
        return {
            async loadFirmware(firmware: string, _boardType: string): Promise<void> {
                self.firmwareBytes = decodeFirmware(firmware);
                await self.startSession();
            },
            stepBudget(_budget: number): number {
                const cur = self.session?.instr || 0;
                const d = Math.max(0, cur - self.lastInstr);
                self.lastInstr = cur;
                return d;
            },
            drainUartOut(): number[] {
                const out = self.txQueue;
                self.txQueue = [];
                return out;
            },
            injectUartByte(value: number): void {
                try { self.session?.injectSerial([value & 0xff]); } catch { /* not ready */ }
            },
            getPc(): number {
                return self.pollCache?.pc || 0;
            },
            close(): void {
                try { void self.session?.close(); } catch { /* ignore */ }
                self.session = null;
            },
            resetEngine(): void {
                const bytes = self.firmwareBytes;
                try { void self.session?.close(); } catch { /* ignore */ }
                self.session = null;
                void (async () => {
                    self.firmwareBytes = bytes;
                    await self.startSession();
                })();
            },
            sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
                const idx = pinIndex(pinId);
                const pins = self.pollCache?.pins;
                if (idx < 0 || !pins || pins[idx] < 0) return null;
                return { level: pins[idx] & 1, driving: true };
            },
            setGpioInput(pinId: string, high: boolean): void {
                const idx = pinIndex(pinId);
                if (idx < 0 || !self.session) return;
                try {
                    if (idx >= 14) self.session.setAnalog(idx - 14, high ? 16383 : 0);
                    else self.session.setPinInput(idx, high);
                } catch { /* ignore */ }
            },
            readAnalog(ref: string): number {
                const idx = pinIndex(ref);
                if (idx === 14 || idx === 15) {
                    const dac = self.pollCache?.dac?.[idx - 14];
                    if (dac && dac[1]) return (dac[0] / 4095) * 3.3;
                }
                return NaN;
            },
            tickEnd(): void {
                const now = performance.now();
                if (!self.session || self.pollInFlight || now - self.lastPollMs < 200) return;
                self.lastPollMs = now;
                self.pollInFlight = true;
                self.session.poll()
                    .then((p: any) => { if (p) self.pollCache = p; })
                    .catch(() => { /* keep stale cache */ })
                    .finally(() => { self.pollInFlight = false; });
            }
        };
    }
}
