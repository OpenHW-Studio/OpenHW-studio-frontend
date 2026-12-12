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
const S3_WASM_URL = '/wasm/esp32sim.wasm';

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
