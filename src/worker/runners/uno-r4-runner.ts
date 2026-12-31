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
import type { ComponentContext, EngineAdapter } from '@openhw/emulator';

const VENDOR = '/vendor/board-engines/uno-r4/';
const S3_WASM_URL = '/wasm/esp32sim.wasm';

/**
 * Browser gateway for WiFi cells: browsers have no raw TCP, so
 * connect/send are mapped onto fetch() against the target host:port
 * (first send fetches the request path; response body becomes the
 * recv stream). Sufficient for HTTP-GET-style sketches; raw-socket
 * fidelity needs the platform gateway (esp32sc-style virtual station)
 * — tracked as remaining work. UDP has no browser equivalent and
 * reports failure (modem answers ERROR to the guest).
 */
class FetchGateway {
    private socks = new Map<number, { host: string; port: number; rx: Uint8Array; off: number; fetched: boolean; tls?: boolean }>();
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
        if (st.fetched) return;
        st.fetched = true;
        const firstLine = new TextDecoder().decode(bytes).split('\r\n')[0] || '';
        const path = (firstLine.split(' ')[1] || '/');
        const res = await fetch(`${st.tls ? 'https' : 'http'}://${st.host}:${st.port}${path}`);
        st.rx = new Uint8Array(await res.arrayBuffer());
    }
    async available(sock: number) {
        const st = this.socks.get(sock);
        return st ? st.rx.length - st.off : 0;
    }
    async recv(sock: number, max: number) {
        const st = this.socks.get(sock);
        if (!st) return new Uint8Array(0);
        const out = st.rx.subarray(st.off, st.off + max);
        st.off += out.length;
        return out;
    }
    async close(sock: number) { this.socks.delete(sock); }
    async tlsConnect(sock: number, host: string, port: number) {
        // HTTPS fetch on first send (same deferred-fetch shape as TCP).
        this.socks.set(sock, { host, port, rx: new Uint8Array(0), off: 0, fetched: false, tls: true });
        return true;
    }
    async serverListen() { return false; /* browsers cannot listen; NodeGateway only */ }
    async serverAccept() { return false; }
    async serverEnd() { /* no-op */ }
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

/**
 * UnoR4EngineAdapter — Phase 2 EngineAdapter (UNIFIED-API-PLAN §5) for the
 * dual-engine UNO R4 (RA4M1 + optional ESP32-S3 coprocessor). Wraps the
 * ArmRunnerBase bus services; the runner re-installs the legacy handles
 * FROM this adapter with identical behavior (same engine hook, same
 * step-counted queue, same clocks).
 *
 * stepQuantum is FIRST-CLASS here: it posts the same absolute-target
 * `runUntil` quanta UnoR4BoardSession._tick posts to both workers (RA
 * instruction target; S3 cycle target at its own clock for the same
 * virtual second — rpc.js RA_HZ 48e6 / S3_HZ 240e6), honoring the
 * session's in-flight guards so a quantum never queues behind a busy
 * worker (the session pace loop re-targets on its next tick regardless).
 */
export class UnoR4EngineAdapter implements EngineAdapter {
    private rngState = 0x9e3779b9;
    private legacySchedule: ((cb: () => void, delayCycles: number) => void) | null = null;

    constructor(private readonly owner: UnoR4Runner) {}

    capabilities(): string[] {
        // Minima: RA4M1 worker only. WiFi: + S3 quantum sync + the S3
        // flash model (esp32sim flashMb — in-engine memory backing).
        const caps = ['gpio', 'uart'];
        if ((this.owner as any).variant === 'wifi') caps.push('quantum-sync', 'persistence');
        return caps;
    }

    drivePin(boardPin: string, high: boolean): void {
        try { (this.owner as any).engine.setGpioInput?.(String(boardPin), !!high); } catch { /* ignore */ }
    }

    readPin(boardPin: string): number | null {
        try {
            const s = (this.owner as any).engine.sampleGpioOut?.(String(boardPin));
            if (!s || !s.driving) return null;
            const rail = Number((this.owner as any).gpioRailV?.()) || 3.3;
            return (s.level ? 1 : 0) * rail;
        } catch { return null; }
    }

    nowCycles(): number {
        const o: any = this.owner as any;
        return (Number(o.simCycleCount) || 0) + (Number(o.schedCursor) || 0);
    }

    /** Extra (non-contract): cycles/µs scale, hidden behind nowUs(). */
    cyclesPerUs(): number {
        try { return Number((this.owner as any).cyclesPerMicrosecond()) || 16; } catch { return 16; }
    }

    nowUs(): number { return Math.floor(this.nowCycles() / this.cyclesPerUs()); }

    /** Extra (non-contract): backs legacy _boardTimeMs exactly. */
    nowMs(): number {
        try { return Number((this.owner as any).getSimulatedTimeMs()) || 0; } catch { return 0; }
    }

    schedule(delayCycles: number, cb: () => void): void {
        try {
            if (typeof cb !== 'function') return;
            const d = Math.max(0, Math.floor(Number(delayCycles) || 0));
            if (this.legacySchedule) { this.legacySchedule(cb, d); return; }
            const o: any = this.owner as any;
            o.schedQueue.push({ target: (Number(o.simCycleCount) || 0) + (Number(o.schedCursor) || 0) + d, cb });
        } catch { /* ignore */ }
    }

    stepQuantum(cycles: number): void {
        try {
            const s: any = (this.owner as any).session;
            if (!s) return;
            const n = Math.max(0, Math.floor(Number(cycles) || 0));
            if (!n) return;
            const target = (Number(s.instr) || 0) + n;
            if (!s._raInFlight && s.ra) s.ra.postMessage({ type: 'runUntil', target });
            if (s.hasS3 && !s._s3InFlight && s.s3) {
                s.s3.postMessage({ type: 'runUntil', targetCycles: Math.floor((target / 48e6) * 240e6) });
            }
        } catch { /* ignore */ }
    }

    /** Capture the base-installed scheduler once (step-counted queue owner). */
    attachLegacyScheduler(fn: unknown): void {
        if (!this.legacySchedule && typeof fn === 'function') {
            this.legacySchedule = fn as (cb: () => void, delayCycles: number) => void;
        }
    }

    // ── Determinism (plan §6F): seeded PRNG, fixed default ──
    setSeed(seed: number): void {
        const s = Number(seed) >>> 0;
        this.rngState = s || 0x9e3779b9;
    }

    rng(): number {
        let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
}

export class UnoR4Runner extends ArmRunnerBase {
    protected engine = this.makeEngine();
    /** Phase 2 EngineAdapter (see UnoR4EngineAdapter). */
    protected readonly engineAdapter = new UnoR4EngineAdapter(this);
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
        this.installEngineAdapter();
        try { const s = Number((options as any)?.seed); if (Number.isFinite(s)) this.engineAdapter.setSeed(s); } catch { /* ignore */ }
        void this.boot(this.variant === 'wifi' ? 'openhw-uno-r4-wifi' : 'openhw-uno-r4-minima');
    }

    override setSpeed(speed: number): void {
        super.setSpeed(speed);
        try { this.session?.setSpeed(speed); } catch { /* session not ready yet */ }
    }

    /** Phase 2 determinism seam (plan §6F): seed the adapter PRNG. */
    setSeed(seed: number): void {
        try { this.engineAdapter.setSeed(seed); } catch { /* ignore */ }
    }

    /**
     * Phase 2: install the v1 ComponentContext and re-install the legacy
     * handles FROM the adapter (the base class installed equivalent
     * closures during super(); behaviors are identical by construction).
     * _boardNetOf/_boardPinOf/_boardPinFor stay base-installed — netOf
     * lives on the context in v1, not on the adapter.
     */
    private installEngineAdapter(): void {
        try {
            const adapter = this.engineAdapter;
            for (const inst of this.instances.values()) {
                const a: any = inst as any;
                adapter.attachLegacyScheduler(a._scheduleBoardCycles);
                /** @deprecated legacy handle — installed from the adapter. */
                a._driveBoardPin = (boardPin: string, isHigh: boolean) => adapter.drivePin(boardPin, isHigh);
                /** @deprecated legacy handle — installed from the adapter. */
                a._scheduleBoardCycles = (cb: () => void, delayCycles: number) => adapter.schedule(delayCycles, cb);
                /** @deprecated legacy handle — installed from the adapter. */
                a._boardCyclesNow = () => adapter.nowCycles();
                /** @deprecated legacy handle — installed from the adapter. */
                a._boardCyclesPerUs = () => adapter.cyclesPerUs();
                /** @deprecated legacy handle — installed from the adapter. */
                a._boardTimeMs = () => adapter.nowMs();
                const ctx: ComponentContext = {
                    engine: adapter,
                    netOf: (pinId: string) => {
                        try { return typeof a._boardPinOf === 'function' ? a._boardPinOf(pinId) : null; } catch { return null; }
                    },
                    peers: () => Array.from(this.instances.values()) as any,
                    rng: () => adapter.rng(),
                    setSeed: (seed: number) => adapter.setSeed(seed),
                };
                a._componentContext = ctx;
                a._engineAdapter = adapter;
            }
        } catch { /* adapter wiring never breaks boot */ }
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
                // Poll encoding: bit0 = PODR level, bit1 = PDR direction
                // (1 = output). Only outputs "drive" their net in the
                // solver; inputs are external-driven (button/sensor nets).
                return { level: pins[idx] & 1, driving: ((pins[idx] >> 1) & 1) === 1 };
            },
            setGpioInput(pinId: string, high: boolean): void {
                const idx = pinIndex(pinId);
                // TEMP-DEBUG (main-session DS/button diagnosis, remove after):
                if (pinId === 'D2' && ((self as any).__dbgN = ((self as any).__dbgN || 0) + 1) <= 25) {
                    console.warn('[uno-r4] setGpioInput D2 high=' + high + ' idx=' + idx + ' session=' + !!self.session + ' pollPinsD2=' + String(self.pollCache?.pins?.[2]));
                }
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
                    .then((p: any) => { if ((self as any).__pollDbg = ((self as any).__pollDbg || 0) + 1, (self as any).__pollDbg <= 3) console.warn('[uno-r4] tickEnd poll resolved=' + (p ? 'pins=' + String(p.pins?.length) + ' d2=' + String(p.pins?.[2]) : 'null-timeout')); if (p) self.pollCache = p; })
                    .catch(() => { /* keep stale cache */ })
                    .finally(() => { self.pollInFlight = false; });
            }
        };
    }
}
