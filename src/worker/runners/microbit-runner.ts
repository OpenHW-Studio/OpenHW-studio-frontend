/* microbit-runner.ts — BBC micro:bit v2.2 (nRF52833) BoardRunner over the
 * owner first-party engine (nrf52833-periph-wasm, frozen v1 JS API).
 *
 * Engine: Rust/WASM Cortex-M4F + nRF52833 peripherals. Synchronous
 * model — no callbacks into JS. Lifecycle per demo/API.md: reset_state()
 * → taps (BEFORE init!) → init() → WasmCpu → load_firmware → step loop
 * with the EASYDMA pump every frame.
 *
 * Firmware: fixed .bin images (backend has no micro:bit core) via the
 * generic `firmware` board attr (execute.ts → options.fixedFirmware),
 * same pattern as PicoRV32. Images live in public/firmware/microbit/.
 *
 * I2C: TWIM0 serves the edge (P19/P20). DMA-level taps (take/complete +
 * guest-RAM mem_write, per the master-read recipe) — NOT pin level.
 * Discovered slave addresses register via i2c_register_slave (single
 * bus; TWIM1 internal sensors are a documented gap).
 * SPI: SPIM2/3 DMA pump (mem loopback like the demo); no JS slave
 * models (no SPI fixture needs one).
 * GPIO: edge pins P0..P20 publish via publishGpio; gpio_set_input
 * injects. Matrix rows/cols feed the board telemetry (matrixLit).
 * UART: UARTE0 polled TXD drain → serial; RX is a paced single-slot
 * drip (injectUartByte → queue → uart_rx_byte once RXDRDY clears),
 * mirroring each byte into the RXD EasyDMA ring like the owner bench.
 * PWM: PWM0..3 readback (pwm_observe_seq_word + pwm_get_duty/freq_hz)
 * drives LED brightness models via onPWM.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { createI2CBridge, createSPIBridge, collectI2CSlaveAddresses } from '../bus-bridge.ts';
import type { ComponentContext, EngineAdapter } from '@openhw/emulator';
// Owner's TWIM1 parts model (LSM303 + KL27) — host-side device models, not
// engine bytes. MicroPython's CODAL boot probes these before the REPL comes
// up; with no answers the guest spins forever (measured, 2026-11-28).
import { LSM303 } from '../../engines/microbit/lsm303.ts';

/** MicroPython v1.18 micro:bit v2.1.2 image (owner bench build). Intel HEX,
 * parsed at boot: 512 KiB flash + UICR words. The runner does not execute a
 * `.uf2`; this is the real nRF52833 firmware image. */
const MICROPYTHON_HEX_URL = '/firmware/microbit/micropython-microbit-v2.1.2.hex';
/** CircuitPython 10.3.2 micro:bit V2 combined hex (MBR+S113+app at
 * 0x27000), Adafruit CDN sha256 8608d187… (pinned, see FEATURES.md). */
const CIRCUITPYTHON_HEX_URL = '/firmware/microbit/circuitpython-microbit_v2-10.3.2.combined.hex';
/** MBR → application handoff (owner run_mpy_repl.mjs recipe). */
const MP_APP_SP = 0x20020000;
const MP_APP_PC = 0x20000001;
const MP_RESET_PC = 0x29c51;
/** One CPU slice per tick, same as the owner bench pump. */
const MP_STEP_SLICE = 20000;

/** Edge label → [port, pin] (nRF52833 P0/P1). From the engine pins.js. */
const MB_EDGE: Record<string, [number, number]> = {
    P0: [0, 2], P1: [0, 3], P2: [0, 4], P3: [0, 31], P4: [0, 28],
    P5: [0, 14], P6: [1, 5], P7: [0, 11], P8: [0, 10], P9: [0, 9],
    P10: [0, 30], P11: [0, 23], P12: [0, 12], P13: [0, 17],
    P14: [0, 1], P15: [0, 13], P16: [1, 2], P19: [0, 26], P20: [1, 0],
};

/** PWM instance bases (nRF52833): PWM0 0x4001C000, PWM1 0x40021000,
 * PWM2 0x40022000, PWM3 0x4002D000 (engine pwm_nrf::pwm_base). */
const MB_PWM_BASE = [0x4001c000, 0x40021000, 0x40022000, 0x4002d000];
/** PWM register offsets used by the readback pump. */
const MB_PWM_SEQ0_PTR = 0x520;   // SEQ[0].PTR
const MB_PWM_SEQ0_CNT = 0x524;   // SEQ[0].CNT (16-bit words)
const MB_PWM_PSEL_OUT0 = 0x560;  // PSEL.OUT[0] (nRF pin number)

/** UARTE0 (console UART) register map — nRF52833 product spec. */
const MB_UART0_BASE = 0x40002000;
const MB_UART0_EVENTS_RXD = 0x40002108;   // EVENTS_RXDRDY (own register)
const MB_UART0_RXD_PTR = 0x40002534;      // RXD.PTR
const MB_UART0_RXD_MAXCNT = 0x40002538;   // RXD.MAXCNT
const MB_UART0_RXD_AMOUNT = 0x4000253c;   // RXD.AMOUNT

/** SAADC input the sample firmware programs: AIN0 = P0.02 = edge pin P0. */
const MB_AIN_EDGE = 'P0';
/** SAADC full scale: internal 0.6 V reference with gain 1/6 -> 3.6 V,
 * 12-bit resolution -> 0..4095 counts (nRF52833 product spec). */
function mvToSaadcCounts(mv: number): number {
    const v = Math.max(0, Math.min(3600, Number(mv) || 0));
    return Math.max(0, Math.min(4095, Math.round((v * 4096) / 3600)));
}

function b64ToU8(s: string): Uint8Array {
    const bin = atob(s.replace(/\s/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
    return out;
}

/** Intel HEX → 512 KiB flash image + UICR words (owner parseHex recipe).
 * The MP image is not flat: its vectors live at 0x0 but the reset handler
 * lives at 0x1C000, and two UICR words at 0x10001014/18 pin the boot
 * regions. Dropping either half means the CPU never reaches the REPL. */
function parseMicroPythonHex(text: string): { img: Uint8Array; uicr: Array<[number, number]> } {
    const img = new Uint8Array(512 * 1024).fill(0xff);
    const bytes = new Map<number, number>();
    let base = 0;
    for (const line of String(text).split(/\r?\n/)) {
        if (!line.startsWith(':')) continue;
        const n = parseInt(line.slice(1, 3), 16);
        const addr = parseInt(line.slice(3, 7), 16);
        const type = parseInt(line.slice(7, 9), 16);
        if (type === 4) { base = parseInt(line.slice(9, 13), 16) << 16; continue; }
        if (type === 2) { base = parseInt(line.slice(9, 13), 16) << 4; continue; }
        if (type !== 0) continue;
        for (let i = 0; i < n; i++) {
            const a = base + addr + i;
            const b = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
            if (a >= 0x10001000 && a < 0x10002000) bytes.set(a, b);
            else if (a < img.length) img[a] = b;
        }
    }
    // Fold UICR bytes into aligned 32-bit words (periph_write is word-only).
    const words = new Map<number, number>();
    for (const [a, b] of bytes) {
        const w = a & ~3;
        const shift = 8 * (a & 3);
        words.set(w, ((words.get(w) ?? 0xffffffff) & ~(0xff << shift)) | ((b & 0xff) << shift));
    }
    return { img, uicr: [...words.entries()] };
}

/** Split a Python script into exec()-ready chunks (same shape as the Pico
 * MicroPython runner): cut only between zero-indent lines so try/while
 * blocks are never split, and keep every REPL line under the input buffer. */
function chunkExecLines(script: string, maxChars: number): string[] {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
    const lines = String(script || '').split('\n');
    // Group each top-level statement WITH its indented body — cutting after
    // `def ...:` / `for ...:` would produce a SyntaxError in the REPL.
    const blocks: string[][] = [];
    let cur: string[] = [];
    for (const ln of lines) {
        if (ln.trim() === '') continue;
        if (!/^\s/.test(ln) && cur.length) { blocks.push(cur); cur = []; }
        cur.push(ln);
    }
    if (cur.length) blocks.push(cur);
    const out: string[] = [];
    let buf: string[] = [];
    const flush = () => { if (buf.length) { out.push(esc(buf.join('\n'))); buf = []; } };
    for (const block of blocks) {
        const joined = [...buf, ...block].join('\n').length;
        if (buf.length && joined > maxChars) flush();
        buf.push(...block);
    }
    flush();
    return out.filter((s) => s.length > 0);
}

/**
 * MicrobitEngineAdapter — Phase 2 EngineAdapter (UNIFIED-API-PLAN §5) over
 * the ArmRunnerBase bus services; legacy handles are re-installed FROM
 * this adapter with identical behavior.
 *
 * No stepQuantum / 'quantum-sync': checked — this engine is a single-core
 * synchronous step(slice) model with no second core to sync. Its slice
 * quantum (MP_STEP_SLICE pumps, BLE 512-instr quanta) is internal to
 * stepBudget and already driven by the base tick / lockstep
 * stepQuantum(simMs); exposing it again here would advance the guest
 * without the simCycleCount bookkeeping. readPin is likewise omitted:
 * the engine exposes no sampleGpioOut hook (outputs publish via pollGpio
 * straight from the WASM latch, with no direction readback).
 *
 * Persistence backing = memory: the MP/CP QSPI flash tap (64 KiB,
 * registered erased at boot) and the NVMC guest-flash image both live in
 * engine memory — guest writes persist for the run, not across boots.
 */
export class MicrobitEngineAdapter implements EngineAdapter {
    private rngState = 0x9e3779b9;
    private legacySchedule: ((cb: () => void, delayCycles: number) => void) | null = null;

    constructor(private readonly owner: MicrobitRunner) {}

    capabilities(): string[] {
        return ['gpio', 'i2c', 'spi', 'uart', 'pwm', 'persistence'];
    }

    drivePin(boardPin: string, high: boolean): void {
        try { (this.owner as any).engine.setGpioInput?.(String(boardPin), !!high); } catch { /* ignore */ }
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

export class MicrobitRunner extends ArmRunnerBase {
    protected engine: any = null;
    /** Phase 2 EngineAdapter (see MicrobitEngineAdapter). */
    protected readonly engineAdapter = new MicrobitEngineAdapter(this);
    private mod: any = null;
    private cpu: any = null;
    private mcu: any = null;
    private fixedFirmwareUrl = '';
    private lastGpioOut: Record<string, boolean> = {};
    private lastMatrixLit = -1;
    /** Union of the 5x5 scan (the engine reports one row at a time, so an
     * instantaneous sample undercounts a displayed image — headless owner
     * bench accumulates a sticky mask for the same reason). */
    private matrixSticky = 0;
    private lastMatrixUnion = -1;
    private i2cBridge: any = null;
    /** Host SPI bridge: engine SPIM2 byte events -> component models. */
    private spiBridge: any = null;
    /** Component attrs by component id. Board attrs drive the host-side
     * injection points (tempC, adcMv, nfcField) — without this map every
     * board-attr path in this runner was dead code (same shape as the
     * Pico/ESP32 runners). */
    private compAttrById: Map<string, any> = new Map();
    /** Bytes the host handed us for UARTE0 RX, waiting for a free slot. */
    private rxQueue: number[] = [];
    /** Last PWM readback (duty in basis points, freq in Hz). */
    private lastPwmDutyBp = 0;
    private lastPwmFreqHz = 0;
    /** MicroPython path: user `main.py` (PYSCRIPT sentinel from the worker),
     * the TWIM1 board parts model the CODAL boot probes, and REPL state. */
    private pyScript = '';
    private isMicroPython = false;
    private isCircuitPython = false;
    private mpLsm: any = null;
    private mpFlash: Uint8Array | null = null;
    private mpReady = false;
    private mpInjectStarted = false;
    private mpUartTail = '';
    private mpDiagTick = 0;
    private mpFed = 0;
    private mpRxFail = 0;
    /** Owner bench driver handshakes for the fixed I2S/NFC proof images:
     * I2S needs patterned RX + a RAM mailbox release; NFC needs a peer TX
     * completion and a `RESP` frame. Without them the guests spin forever. */
    private i2sDriverDone = false;
    private nfcDriverStage = 0;
    private nfcFieldPresent = false;

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: any = {},
    ) {
        super(hexData, componentsDef, wiresDef, onStateUpdate, options);
        this.fixedFirmwareUrl = String((options as any)?.fixedFirmware || '').trim();
        this.pyScript = String((options as any)?.pyScript || '');
        this.installEngineAdapter();
        try { const s = Number((options as any)?.seed); if (Number.isFinite(s)) this.engineAdapter.setSeed(s); } catch { /* ignore */ }
        try { this.snapshotCompAttrs(componentsDef); } catch { /* ignore */ }
        // Component attrs (board attrs drive tempC / adcMv / nfcField).
        try {
            const defs = Array.isArray(componentsDef) ? componentsDef : [];
            for (const c of defs) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), (c as any).attrs || {});
            }
        } catch { /* attrs are optional */ }
        try { this.engine = this.makeEngine(); } catch { /* ignore */ }
        void this.boot('openhw-microbit-v2');
    }

    /** Phase 2 determinism seam (plan §6F): seed the adapter PRNG. */
    setSeed(seed: number): void {
        try { this.engineAdapter.setSeed(seed); } catch { /* ignore */ }
    }

    /**
     * Phase 2: install the v1 ComponentContext and re-install the legacy
     * handles FROM the adapter (identical behavior; netOf lives on the
     * context in v1 — _boardNetOf/_boardPinOf/_boardPinFor stay base-installed).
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

    // ── Pace (engine gate, standalone Node harness run_pace.mjs) ──
    // The nRF52833 core runs at 64 MHz and the engine's virtual clock is
    // instruction-counted at exactly that rate (guestTickVsVt error
    // 0.002–0.006% over 60 s). The base budget assumes 1 MHz, which made
    // the simulator run at ~1/64× wall pace (MP path partially masked by
    // its 20k-slice minimum). Budget by the real clock; the base pace
    // governor still bounds sustained guest time to speed×wall.
    protected override budgetForDelta(deltaMs: number): number {
        return Math.floor(Math.max(0, deltaMs) * 64000 * this.speed);
    }

    protected override cyclesPerMicrosecond(): number {
        return 64;
    }

    protected override maxBudgetPerTick(): number {
        // Speed-aware cap (same shape as pico-runner): a flat bound would
        // silently cap pace at high speed factors.
        const tickBudget = this.budgetForDelta(this.tickIntervalMs());
        return Math.max(2_500_000, Math.min(12_000_000, Math.floor(tickBudget * 1.25)));
    }

    private makeEngine() {
        const self = this;
        return {
            async loadFirmware(firmware: string, _boardType: string) {
                // Attr fallback (same lesson as PicoRV32): options may not
                // carry board attrs — read them directly.
                try {
                    const battrs = (self as any).compAttrById?.get?.(self.boardId) || {};
                    if (!self.fixedFirmwareUrl && (battrs as any).firmware) {
                        self.fixedFirmwareUrl = String((battrs as any).firmware);
                    }
                } catch { /* ignore */ }
                const engineMod: any = await importEngine(
                    '../engines/microbit/nrf52833_periph_wasm.js',
                    '/vendor/board-engines/microbit/nrf52833_periph_wasm.js',
                );
                const wasm = engineMod;
                if (!wasm?.reset_state || !wasm?.WasmCpu) {
                    console.warn('[MicrobitRunner] engine unavailable — idle.');
                    return;
                }
                // WASM bytes explicitly (glue-URL-relative default breaks
                // under vite worker bundling — same class as pico/8086).
                // Candidates: the canonical public/wasm copy and the
                // deploy mirror that sits next to the vendor glue. All
                // three copies in the repo are the SAME owner build
                // (unit test tests/unit/worker/microbit-engine-pair.test.mjs
                // pins the md5) — glue+wasm must never be mixed.
                try {
                    const urls = [
                        '/wasm/nrf52833_periph_wasm_bg.wasm',
                        '/vendor/board-engines/microbit/nrf52833_periph_wasm_bg.wasm',
                    ];
                    for (const url of urls) {
                        try {
                            const r = await fetch(url);
                            if (!r.ok) continue;
                            const buf = await r.arrayBuffer();
                            if (wasm.initSync) { wasm.initSync({ module: buf }); break; }
                        } catch { /* try the next candidate */ }
                    }
                } catch { /* fall through to default init */ }
                try { wasm.reset_state(); } catch { /* ignore */ }
                try {
                    const attrs0: any = (self as any).compAttrById?.get?.(self.boardId) || {};
                    if (Number.isFinite(Number(attrs0.blePathLossDb))) {
                        wasm.ble_set_air_path_loss_db?.(Number(attrs0.blePathLossDb) & 0xff);
                    } else {
                        // No explicit dB override: use the deterministic
                        // two-ray/channel model driven by distance/channel.
                        wasm.ble_clear_air_path_loss_db?.();
                        if (Number.isFinite(Number(attrs0.bleDistanceM))) {
                            wasm.ble_set_air_distance_m?.(Number(attrs0.bleDistanceM) & 0xffff);
                        }
                        if (Number.isFinite(Number(attrs0.bleChannel))) {
                            wasm.ble_set_air_channel?.(Number(attrs0.bleChannel) & 0xff);
                        }
                    }
                } catch { /* BLE path-loss attr never breaks boot */ }
                self.mod = wasm;
                // I2C slave registration BEFORE init (controllers snapshot
                // at construction). TWIM0 serves the edge bus.
                try {
                    const seen = new Set<number>();
                    try {
                        const ctx: any = { boardId: self.boardId, instances: self.instances };
                        for (const a of collectI2CSlaveAddresses(ctx)) seen.add(a & 0x7f);
                    } catch { /* ignore */ }
                    if (seen.size === 0) seen.add(0x3c);
                    for (const a of seen) {
                        try { wasm.i2c_register_slave('TWIM0', a); } catch { /* ignore */ }
                    }
                } catch { /* taps never break boot */ }
                // MicroPython-only taps (BEFORE init, like all controller
                // snapshots): external QSPI flash (the image boots from it)
                // and the TWIM1 board parts (LSM303 + KL27 UIPM/USB-FLASH)
                // that CODAL probes during boot. Without these the guest
                // spins in its sensor/power loops and never prints a REPL
                // prompt — measured headless with this exact engine pair.
                const boardEnv = String(((self as any).compAttrById?.get?.(self.boardId) || {}).env || '').toLowerCase();
                self.isCircuitPython = boardEnv.includes('circuitpython');
                self.isMicroPython = !self.isCircuitPython && !!self.pyScript.trim()
                    && !String(firmware || '').startsWith('FIXEDBIN:');
                if (self.isMicroPython || self.isCircuitPython) {
                    // High-level microbit.spi.write() uses SPIM2 (codal
                    // NRF52SPI on NRF_SPIM2). Register the bus tap BEFORE
                    // init, like the I2C slaves, so guest bytes land in
                    // the SPI event queue for the host bridge.
                    try { wasm.spi_tap?.('SPIM2', null, null); } catch { /* ignore */ }
                    try { wasm.qspi_register_flash?.('QSPI', new Uint8Array(65536).fill(0xff)); } catch { /* ignore */ }
                    try {
                        self.mpLsm = new LSM303(wasm, 'TWIM1');
                        self.mpLsm.register();
                        // Deterministic pose (no float regex in guest output).
                        self.mpLsm.setAccel({ x: 0, y: 0, z: 1000 });
                        self.mpLsm.setMag({ x: 200, y: 0, z: 400 });
                    } catch (e) { console.warn('[MicrobitRunner] TWIM1 parts unavailable:', e); }
                }
                try { wasm.init(); } catch (e) {
                    console.warn('[MicrobitRunner] init failed:', e);
                    return;
                }
                // Shared I2C bridge (model truth for TWIM0 OLED traffic).
                try {
                    const bridgeCtx: any = {
                        boardId: self.boardId,
                        onStateUpdate: (msg: any) => { try { self.onStateUpdate(msg); } catch { /* ignore */ } },
                        getSimTimeMs: () => { try { return self.getSimulatedTimeMs(); } catch { return 0; } },
                        instances: self.instances,
                        compAttrById: (self as any).compAttrById,
                        pinToNet: (self as any).pinToNet,
                        boardPinLevel: () => null,
                    };
                    self.i2cBridge = createI2CBridge(bridgeCtx);
                    self.spiBridge = createSPIBridge(bridgeCtx);
                } catch { /* bridge never breaks boot */ }
                if (self.isCircuitPython) {
                    // CircuitPython boot (direct-app, as validated in the
                    // engine harness probe_cp2): parse the combined hex,
                    // MBR params point at SD 0x1000 + app 0x27000, reset to
                    // the app vector table. NOTE (honest state): the guest
                    // currently SYSRESET-loops before USBD enable (DFU-entry
                    // sequence at boot; GPREGRET cleared on host resets to
                    // emulate the missing DFU bootloader) and its REPL is
                    // USB-CDC, not UART — script injection is therefore not
                    // wired; telemetry exposes cpBoot state instead of
                    // pretending the script ran.
                    try {
                        const res = await fetch(CIRCUITPYTHON_HEX_URL);
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        const { img, uicr } = parseMicroPythonHex(await res.text());
                        self.mpFlash = img;
                        const sp = (img[0x27000] | (img[0x27001] << 8) | (img[0x27002] << 16) | (img[0x27003] << 24)) >>> 0;
                        const pc = (img[0x27004] | (img[0x27005] << 8) | (img[0x27006] << 16) | (img[0x27007] << 24)) >>> 0;
                        self.cpu = new wasm.WasmCpu(sp, pc & ~1, 512 * 1024, 128 * 1024);
                        self.cpu.load_firmware(img, 0);
                        self.cpu.set_deliver_irqs?.(true);
                        for (const [addr, val] of uicr) wasm.periph_write(addr, 4, val >>> 0);
                        const w32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
                        self.cpu.mem_write(0x20000000, w32(0x1000));
                        self.cpu.mem_write(0x20000004, w32(0x27000));
                        self.cpu.reset_cpu(sp, pc);
                        try { (self.instances.get(self.boardId) as any)?.setState?.({ cpBoot: 'booting-usb-enumeration-pending' }); } catch { /* ignore */ }
                    } catch (e) {
                        console.warn('[MicrobitRunner] CircuitPython image failed:', e);
                        self.isCircuitPython = false;
                        return;
                    }
                } else if (self.isMicroPython) {
                    // Real MicroPython firmware: parse the owner's Intel HEX
                    // and hand the MBR its vectors, then fire the documented
                    // MBR→app reset (0x1C000). The user script is NOT baked
                    // into the image — it is typed into the live REPL once
                    // the banner/prompt appears (see startPythonInject).
                    try {
                        const res = await fetch(MICROPYTHON_HEX_URL);
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        const { img, uicr } = parseMicroPythonHex(await res.text());
                        self.mpFlash = img;
                        self.cpu = new wasm.WasmCpu(MP_APP_SP, MP_APP_PC, 512 * 1024, 128 * 1024);
                        self.cpu.load_firmware(img, 0);
                        self.cpu.set_deliver_irqs?.(true);
                        for (const [addr, val] of uicr) wasm.periph_write(addr, 4, val >>> 0);
                        const w32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
                        self.cpu.mem_write(0x20000000, w32(0x1000));
                        self.cpu.mem_write(0x20000004, w32(0x1c000));
                        self.cpu.reset_cpu(MP_APP_SP, MP_RESET_PC);
                    } catch (e) {
                        console.warn('[MicrobitRunner] MicroPython image failed:', e);
                        self.isMicroPython = false;
                        return;
                    }
                } else {
                    // Firmware: fixed image (no backend core for nRF52833).
                    // URL arrives via the board `firmware` attr (options) or
                    // the FIXEDBIN: sentinel (compile bypass payload).
                    let bytes: Uint8Array | null = null;
                    let fwUrl = self.fixedFirmwareUrl;
                    if (!fwUrl && String(firmware || '').startsWith('FIXEDBIN:')) {
                        fwUrl = String(firmware).slice('FIXEDBIN:'.length).trim();
                    }
                    if (fwUrl) {
                        try {
                            const res = await fetch(fwUrl);
                            if (res.ok) bytes = new Uint8Array(await res.arrayBuffer());
                            else console.warn('[MicrobitRunner] fixed firmware HTTP', res.status);
                        } catch (e) { console.warn('[MicrobitRunner] fixed firmware failed:', e); }
                    } else if (firmware && firmware.trim()) {
                        try { bytes = b64ToU8(firmware.trim()); } catch { bytes = null; }
                    }
                    if (!bytes || bytes.length < 8) {
                        console.warn('[MicrobitRunner] no firmware — idle.');
                        return;
                    }
                    self.bleFineStep = /ble/i.test(String(fwUrl || ''));
                    // Owner additive raw-SMP guest image: drives SVC 0xC0..C3
                    // against the bridge's real Bumble pairing (both sides
                    // derive the LTK). Never changes any other BLE cell.
                    self.bleSmpGuest = /ble_smp_guest/i.test(String(fwUrl || ''));
                    self.nvsProbe = /nvs/i.test(String(fwUrl || self.fixedFirmwareUrl || ''));
                    // Vector table: [SP, Reset+1] (raw .bin at base 0x0).
                    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                    const sp = dv.getUint32(0, true) >>> 0;
                    const pc = (dv.getUint32(4, true) >>> 0) & ~1;
                    try {
                        self.cpu = new wasm.WasmCpu(sp, pc, 512 * 1024, 128 * 1024);
                        // BLE fixed firmware calls SoftDevice SVCs; without
                        // delivery the SVC arm raises a synchronous fault.
                        self.cpu.set_deliver_irqs?.(true);
                        self.cpu.load_firmware(bytes, 0x0);
                        // OPT-IN real Bumble air bridge. Board attr
                        // `bleBridge` selects it; without it the built-in
                        // in-process virtual air peer stays the default.
                        try {
                            const attrs: any = (self as any).compAttrById?.get?.(self.boardId) || {};
                            const url = String(attrs.bleBridge || '').trim();
                            if (/^wss?:\/\//.test(url)) {
                                self.bleBridgeRequested = true;
                                const ws = new WebSocket(url);
                                ws.onmessage = (ev: any) => {
                                    try { self.bleReplies.push(JSON.parse(String(ev.data))); } catch { /* ignore */ }
                                };
                                ws.onclose = () => { if (self.bleWs === ws) self.bleWs = null; };
                                self.bleWs = ws;
                            }
                        } catch { /* bridge opt-in never breaks boot */ }
                    } catch (e) {
                        console.warn('[MicrobitRunner] cpu/firmware failed:', e);
                        return;
                    }
                }
                self.mcu = {
                    gpio: {
                        pin: (_port: any, _pin: any) => ({
                            read: () => false,
                            on: () => () => {},
                        }),
                    },
                    close: () => { try { self.cpu = null; } catch { /* ignore */ } },
                };
                // Button pull-ups + scripted Button-A press (board-level
                // input stimulus): P5/P11 idle HIGH like the hardware
                // pull-ups; A pulls LOW 3s after boot for 600ms so
                // button-reading firmware observes a real press edge.
                // Existing cells never sample P0.14/P0.23 — no-op for them.
                try {
                    self.mod?.gpio_set_input?.(0, 14, true);
                    self.mod?.gpio_set_input?.(0, 23, true);
                    const gen = ((self as any).btnGen = (((self as any).btnGen || 0) + 1));
                    setTimeout(() => {
                        try {
                            if ((self as any).btnGen !== gen || !self.mod) return;
                            self.mod.gpio_set_input(0, 14, false);
                        } catch { /* ignore */ }
                    }, 3000);
                    setTimeout(() => {
                        try {
                            if ((self as any).btnGen !== gen || !self.mod) return;
                            self.mod.gpio_set_input(0, 14, true);
                        } catch { /* ignore */ }
                    }, 3600);
                } catch { /* button stimulus never breaks boot */ }
            },
            stepBudget(budget: number): number {
                if (!self.cpu || !self.mod) return 0;
                // MicroPython path: owner-bench pump loop in 20k slices
                // (step + tick + watchdog/sleep fast-forward + TWIM1 parts
                // poll + DMA/UART/PWM/GPIO pumps per slice) until the
                // wall-paced budget is consumed. The previous single
                // step(budget) starved those per-slice pumps at the new
                // 64 MHz budget (512k instr/tick at 1×) and broke the
                // CODAL boot's I2C/DMA handshakes. Returns total virtual
                // instructions advanced (executed + tick_n fast-forward)
                // so simCycleCount/getSimulatedTimeMs stay honest.
                if (self.isMicroPython) {
                    let total = Math.max(MP_STEP_SLICE, Math.floor(budget));
                    let advanced = 0;
                    while (total > 0) {
                        const slice = Math.min(total, MP_STEP_SLICE);
                        let stepped = 0;
                        try { stepped = Number(self.cpu.step(slice)) || 0; } catch { stepped = 0; }
                        try { self.mod.tick_peripherals(); } catch { /* ignore */ }
                        advanced += stepped;
                        try {
                            if (self.mod.is_watchdog_reset_requested?.()) {
                                self.cpu.reset_cpu(MP_APP_SP, MP_RESET_PC);
                            }
                        } catch { /* ignore */ }
                        let sleeping = false;
                        try { sleeping = !!self.cpu.sleeping?.(); } catch { sleeping = false; }
                        if (sleeping) {
                            try {
                                self.mod.tick_n?.(slice);
                                advanced += slice;
                                if (self.mod.has_pending_interrupt?.()) self.cpu.wake?.();
                            } catch { /* ignore */ }
                        }
                        try { self.mpLsm?.poll?.(self.cpu); } catch { /* never breaks tick */ }
                        try { self.driveRails(); } catch { /* never breaks tick */ }
                        try { self.pumpDma(); } catch { /* never breaks tick */ }
                        try { self.pumpBle(); } catch { /* never breaks tick */ }
                        try { self.pumpUartRx(); } catch { /* never breaks tick */ }
                        try { self.pumpPwm(); } catch { /* never breaks tick */ }
                        try { self.pollGpio(); } catch { /* never breaks tick */ }
                        total -= slice;
                        if (stepped === 0 && !sleeping) break; // faulted/halted: don't spin
                    }
                    return advanced;
                }
                // Fixed-bin cells keep their original single-step budget
                // (now at the correct 64 MHz rate via budgetForDelta).
                const n = Math.max(1, Math.floor(budget));
                let stepped = 0;
                const slice = self.bleFineStep ? Math.min(n, 512) : n;
                try { stepped = Number(self.cpu.step(slice)) || 0; } catch { stepped = 0; }
                try { self.mod.tick_peripherals(); } catch { /* ignore */ }
                if (self.isCircuitPython) {
                    // SYSRESET loop: reboot to CP app vectors and clear the
                    // DFU GPREGRET magic (missing-bootloader emulation, see
                    // the CP boot branch note).
                    try {
                        if (self.mod.is_watchdog_reset_requested?.()) {
                            const img = self.mpFlash;
                            if (img) {
                                const sp = (img[0x27000] | (img[0x27001] << 8) | (img[0x27002] << 16) | (img[0x27003] << 24)) >>> 0;
                                const pc = (img[0x27004] | (img[0x27005] << 8) | (img[0x27006] << 16) | (img[0x27007] << 24)) >>> 0;
                                self.cpu.reset_cpu(sp, pc);
                                self.mod.periph_write(0x4000051C, 4, 0);
                                try { (self.instances.get(self.boardId) as any)?.setState?.({ cpBoot: 'sysreset-loop' }); } catch { /* ignore */ }
                            }
                        }
                    } catch { /* ignore */ }
                }
                if (self.isMicroPython) {
                    // Owner bench pump: AIRCR reboot, WFI sleep fast-forward
                    // and the TWIM1 parts poll all run AFTER tick_peripherals.
                    try {
                        if (self.mod.is_watchdog_reset_requested?.()) {
                            self.cpu.reset_cpu(MP_APP_SP, MP_RESET_PC);
                        }
                    } catch { /* ignore */ }
                    try {
                        if (self.cpu.sleeping?.()) {
                            self.mod.tick_n?.(n);
                            if (self.mod.has_pending_interrupt?.()) self.cpu.wake?.();
                        }
                    } catch { /* ignore */ }
                    try { self.mpLsm?.poll?.(self.cpu); } catch { /* never breaks tick */ }
                }
                try { self.driveRails(); } catch { /* never breaks tick */ }
                try { self.pumpDma(); } catch { /* never breaks tick */ }
                try { self.pumpBle(); } catch { /* never breaks tick */ }
                try { self.pumpUartRx(); } catch { /* never breaks tick */ }
                try { self.pumpPwm(); } catch { /* never breaks tick */ }
                try { self.pollGpio(); } catch { /* never breaks tick */ }
                return stepped > 0 ? stepped : n;
            },
            drainUartOut(): number[] {
                // TEMP cell: board attr `tempC` drives the engine die-temp
                // (temp_set_celsius, synchronous — no pump). Re-applied per
                // drain so fixed-firmware cells and late attr edits converge.
                try {
                    const battrs = (self as any).compAttrById?.get?.(self.boardId) || {};
                    const c = Number((battrs as any)?.tempC);
                    if (Number.isFinite(c) && self.mod?.temp_set_celsius) {
                        self.mod.temp_set_celsius(Math.max(-40, Math.min(85, c)));
                    }
                } catch { /* temp drive never breaks the drain */ }
                try {
                    const s = String(self.mod?.get_uart_output?.() || '');
                    if (!s) return [];
                    if (self.isMicroPython) {
                        // The REPL prompt is the only safe moment to type:
                        // bytes sent before it are swallowed by the boot
                        // console (same lesson as the Pico MP runner).
                        self.mpUartTail = (self.mpUartTail + s).slice(-24);
                        if (self.mpUartTail.includes('>>>')) self.mpReady = true;
                        if (self.mpReady && !self.mpInjectStarted && self.pyScript.trim()) {
                            self.startPythonInject();
                        }
                    }
                    const out: number[] = [];
                    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
                    return out;
                } catch { return []; }
            },
            setGpioInput(pinId: string, high: boolean): void {
                try {
                    const key = String(pinId || '').toUpperCase();
                    const pp = (MB_EDGE as any)[key];
                    if (!pp) return;
                    self.mod?.gpio_set_input?.(pp[0], pp[1], !!high);
                } catch { /* ignore */ }
            },
            /**
             * UART RX: the host (serial console / inter-board UART) hands
             * us bytes; the engine's UARTE0 RXD holds exactly ONE byte, so
             * a second arrival before the firmware reads RXD is a real
             * OVERRUN. Bytes therefore queue here and the pump drips one
             * per frame, paced on EVENTS_RXDRDY (see pumpUartRx).
             */
            injectUartByte(value: number, _source?: string): void {
                try {
                    self.rxQueue.push(Number(value) & 0xff);
                    // Keep the queue bounded: a firmware that never reads
                    // RXD would otherwise grow it forever. MicroPython's
                    // chunked main.py injection needs more than 256 bytes.
                    const cap = self.isMicroPython ? 4096 : 256;
                    if (self.rxQueue.length > cap) self.rxQueue.splice(0, self.rxQueue.length - cap);
                } catch { /* ignore */ }
            },
            close(): void {
                try { (self as any).btnGen = (((self as any).btnGen || 0) + 1); } catch { /* ignore */ }
                try { self.rxQueue.length = 0; } catch { /* ignore */ }
                try { self.bleWs?.close(); self.bleWs = null; self.bleReplies.length = 0; self.blePending = null; } catch { /* ignore */ }
                try {
                    self.mpReady = false;
                    self.mpInjectStarted = false;
                    self.mpUartTail = '';
                    self.mpLsm = null;
                } catch { /* ignore */ }
                try { self.cpu = null; } catch { /* ignore */ }
                try { self.mcu = null; } catch { /* ignore */ }
            },
        };
    }

    /** EASYDMA pump (every frame): UARTE TX loopback-complete, TWIM0
     * OLED via the I2C bridge + guest-RAM recipe, SPIM2/3 loopback,
     * SAADC 0x80 fill (keeps sampling firmware alive). */
    private pumpDma(): void {
        const wasm = this.mod;
        const cpu = this.cpu;
        if (!wasm || !cpu) return;
        // System extras (I2S/NFC drains only — taps verified in-file
        // i2s_take_tx/take_rx/complete_tx/complete_rx 1483-1540,
        // nfct_take_tx/take_rx/complete_tx/complete_rx + nfct_field_present
        // 1631-1700; WDT-reboot/sleep-wake/QSPI-slot are DRAFT, excluded).
        try { this.pumpSysExtras(); } catch { /* never breaks tick */ }
        // UARTE TX: complete with guest bytes (polled-TXD firmware like
        // hello_nrf never stages DMA — take is empty, zero cost).
        try {
            const t = wasm.uarte_take_txdma();
            if (t && t.length >= 2) {
                const bytes = cpu.mem_read(t[0], t[1]);
                try { wasm.uarte_complete_txdma(bytes); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
        // TWIM0 OLED (bridge-owned model truth).
        try { this.pumpTwim0(); } catch { /* ignore */ }
        // SPIM2 TX / SPIM3 RX (demo-parity loopback).
        try {
            for (const name of ['SPIM2', 'SPIM3']) {
                let t: any = null;
                try { t = wasm.twim_take_txdma(name); } catch { t = null; }
                if (t && t.length >= 3) {
                    try {
                        const bytes = cpu.mem_read(t[1], t[2]);
                        wasm.twim_complete_txdma(name, bytes);
                    } catch { /* ignore */ }
                }
                try { t = wasm.twim_take_rxdma(name); } catch { t = null; }
                if (t && t.length >= 3) {
                    try {
                        const fill = new Uint8Array(t[2]).fill(0xff);
                        cpu.mem_write(t[1], fill);
                        wasm.twim_complete_rxdma(name, t[2]);
                    } catch { /* ignore */ }
                }
                if (name === 'SPIM2' && this.spiBridge) this.pumpSpiEvents('SPIM2');
            }
        } catch { /* ignore */ }
        // NVS host truth: expose the programmed word so the cell can
        // assert engine flash persistence independent of the guest print.
        try {
            if (this.nvsProbe && cpu) {
                (this.instances.get(this.boardId) as any)?.setState?.({
                    nvsFlashWord: Array.from(cpu.mem_read(0x70000, 4)).map((b: any) => Number(b)),
                });
            }
        } catch { /* telemetry never breaks the tick */ }
        // SAADC: the host owns the analog world. Convert the voltage on
        // the sampled AIN pin into SAADC counts and write the sample into
        // RESULT RAM BEFORE completing the transfer (owner recipe:
        // take_result -> mem_write -> complete_result; the guest then
        // reads its own RAM).
        //
        // MicroPython's CODAL AnalogIn (pin.read_analog()) additionally
        // reads CH[n].RESULT (0x610+4n) directly, before the fixed-bin
        // DMA path is armed. Feed that per-channel latch from the same
        // host count so the MP path observes the injected value too.
        try {
            const mpCounts = this.saadcCounts();
            wasm.saadc_set_analog_count?.(0, mpCounts & 0xffff);
            wasm.saadc_set_analog_count?.(1, mpCounts & 0xffff);
        } catch { /* MP-only latch, never breaks the pump */ }
        try {
            const t = wasm.saadc_take_result();
            if (t && t.length >= 2) {
                const n = Number(t[1]) || 0;
                const counts = this.saadcCounts();
                const samples = new Uint8Array(Math.max(0, n) * 2);
                for (let i = 0; i < n; i++) {
                    samples[i * 2] = counts & 0xff;
                    samples[i * 2 + 1] = (counts >> 8) & 0xff;
                }
                cpu.mem_write(t[0], samples);
                wasm.saadc_complete_result(n);
            }
        } catch { /* ignore */ }
        // NVMC erase pump (NVS cell): guest page-erase is async in the
        // model — take returns the pending erase descriptor, complete
        // acknowledges it (same take/complete shape as the DMA taps above).
        // Word writes have no tap (synchronous in-model); the cell asserts
        // erase→write→readback so a silent write gap fails loudly.
        try {
            const e = (wasm as any).nvmc_take_erase?.();
            if (e && e.length > 0) {
                // MicroPython's filesystem setup erases flash; the engine's
                // erase tap is async and does NOT touch guest RAM, so the
                // host must supply the erased bytes (owner bench recipe).
                if (self.isMicroPython && self.mpFlash) {
                    try {
                        const addr = Number(e[0]) >>> 0;
                        // Flash programs are AND-only in the model now, so
                        // an erase must use the driver-side fill API rather
                        // than guest stores (which would be masked).
                        if (addr === 0xffffffff) cpu.flash_fill(0, 512 * 1024, 0xff);
                        else cpu.flash_fill(addr, 4096, 0xff);
                    } catch { /* ignore */ }
                }
                try { (wasm as any).nvmc_complete_erase?.(); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
    }

    /** SAADC sample the host injects (counts): the voltage a wired
     * component drives onto the sampled AIN pin when there is one, else
     * the board attr `adcMv` (default 1800 mV = mid-scale). The engine
     * has no analog handle, so the conversion is host-side by design
     * (owner recipe: "volts -> counts is host-side"). */
    private saadcCounts(): number {
        let mv: number | null = null;
        try {
            const volts = this.analogVoltsAt(MB_AIN_EDGE);
            // analogVoltsAt reports VOLTS; the SAADC scale is millivolts.
            if (volts !== null && Number.isFinite(volts)) mv = volts * 1000;
        } catch { mv = null; }
        if (mv === null) {
            let attrMv = 1800;
            try {
                const battrs = (this as any).compAttrById?.get?.(this.boardId) || {};
                const a = Number((battrs as any)?.adcMv);
                if (Number.isFinite(a)) attrMv = a;
            } catch { /* keep the default */ }
            mv = attrMv;
        }
        return mvToSaadcCounts(Number(mv));
    }

    /** Voltage (volts) a wired component drives onto one of this board's
     * pins. Null when nothing drives that net (no analog source wired). */
    private analogVoltsAt(pinLabel: string): number | null {
        try {
            const net = this.pinToNet.get(`${this.boardId}:${pinLabel}`);
            if (net === undefined) return null;
            for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const [cId, cPin] = node.split(':');
                if (!cId || !cPin || cId === this.boardId) continue;
                const inst = this.instances.get(cId);
                if (!inst || typeof (inst as any).getPinVoltage !== 'function') continue;
                const v = Number((inst as any).getPinVoltage(cPin));
                if (Number.isFinite(v)) return v;
            }
        } catch { /* no analog source on this net */ }
        return null;
    }

    /** Rail power: the board sources 3V3 on its 3V3 pin (and 0 V on GND).
     * A component wired to those rails (potentiometer ends, sensor VCC)
     * needs the rail LEVEL, otherwise its output voltage is 0 and every
     * analog reading collapses to zero (same shape as the ESP32 runner's
     * rail drive). */
    private driveRails(): void {
        try {
            for (const inst of this.instances.values()) {
                if (inst === this.instances.get(this.boardId)) continue;
                if (typeof (inst as any)?.getPinVoltage !== 'function') continue;
                for (const nm of ['VCC', '1', '3V3', '+', 'V+']) {
                    let v = 0;
                    try { v = Number((inst as any).getPinVoltage(nm)) || 0; } catch { continue; }
                    if (v > 0.2) continue;
                    const id = String((inst as any)?.id ?? '');
                    const net = this.pinToNet.get(`${id}:${nm}`);
                    if (net === undefined) continue;
                    for (const [node, netId] of this.pinToNet) {
                        if (netId !== net) continue;
                        const sep = node.indexOf(':');
                        if (sep < 0) continue;
                        if (node.slice(0, sep) !== this.boardId) continue;
                        if (!/3V3/i.test(node.slice(sep + 1))) continue;
                        try { (inst as any).setPinVoltage(nm, 3.3); } catch { /* ignore */ }
                        break;
                    }
                }
            }
        } catch { /* rails never break the tick */ }
    }

    /** UARTE0 RX drip (every frame, after the DMA taps).
     *
     * The engine's UARTE0 keeps ONE byte in RXD: injecting a second byte
     * before the firmware reads the first latches a real OVERRUN (bit 0 of
     * ERRORSRC) and loses the byte. So the drip is paced on the guest's
     * own consumption — EVENTS_RXDRDY (0x40002108, its own register on this
     * part) reads 0 only after the firmware cleared it, which is exactly
     * "the previous byte was consumed".
     *
     * The byte is ALSO mirrored into the RXD EasyDMA ring (RXD.PTR +
     * RXD.AMOUNT) so DMA-mode firmware receives it too — the owner bench
     * recipe (demo/index.html pump). Never early-complete a staged RX DMA
     * transfer: that fires ENDRX with no re-arm and the input stalls.
     */
    private pumpUartRx(): void {
        const wasm = this.mod;
        const cpu = this.cpu;
        if (!wasm || !cpu) return;
        if (this.isMicroPython && (this.mpDiagTick++ & 63) === 0) {
            try {
                (this.instances.get(this.boardId) as any)?.setState?.({
                    mpDiag: {
                        ready: this.mpReady, started: this.mpInjectStarted,
                        queued: this.rxQueue.length,
                        fed: this.mpFed, rxFail: this.mpRxFail,
                        rxdrdy: Number(wasm.periph_read(MB_UART0_EVENTS_RXD, 4)) >>> 0,
                        uarteEnable: Number(wasm.periph_read(MB_UART0_BASE + 0x500, 4)) >>> 0,
                        errsrc: Number(wasm.periph_read(MB_UART0_BASE + 0x480, 4)) >>> 0,
                    },
                });
            } catch { /* diag never breaks the drip */ }
        }
        if (!this.rxQueue.length) return;
        try {
            // EVENTS_RXDRDY is latched per byte; 0 = the slot is free.
            if (Number(wasm.periph_read(MB_UART0_EVENTS_RXD, 4)) !== 0) return;
            const byte = this.rxQueue.shift();
            if (byte === undefined) return;
            // Mirror into the DMA ring (only when the firmware armed a
            // RXD buffer — MAXCNT > 0 means DMA mode).
            try {
                const ptr = Number(wasm.periph_read(MB_UART0_RXD_PTR, 4)) >>> 0;
                const amt = Number(wasm.periph_read(MB_UART0_RXD_AMOUNT, 4)) >>> 0;
                const max = Number(wasm.periph_read(MB_UART0_RXD_MAXCNT, 4)) >>> 0;
                if (ptr >= 0x20000000 && ptr < 0x20040000 && max > 0 && amt < max && amt < 4096) {
                    cpu.mem_write(ptr + amt, new Uint8Array([byte & 0xff]));
                }
            } catch { /* polled RX needs no DMA mirror */ }
            const ok = wasm.uart_rx_byte(MB_UART0_BASE, byte & 0xff);
            if (this.isMicroPython) {
                if (ok) this.mpFed++;
                else this.mpRxFail++;
            }
        } catch { /* the drip never breaks the tick */ }
    }

    /** PWM readback (every frame): the engine keeps the waveform bytes
     * driver-side (no guest-RAM handle), so the runner feeds the SEQ
     * compare words it reads out of guest RAM and asks the engine for the
     * resulting duty/frequency. The duty drives the LED brightness models
     * wired to the PWM output pin (onPWM, same contract as the Pico/ESP32
     * runners).
     * Engine API (owner P164): pwm_observe_seq_word(n, compareWord),
     * pwm_get_duty(n) → basis points, pwm_get_freq_hz(n) → Hz. */
    private pumpPwm(): void {
        const wasm = this.mod;
        const cpu = this.cpu;
        if (!wasm || !cpu) return;
        let bestDutyBp = 0;
        let bestFreqHz = 0;
        let bestPin = -1;
        for (let inst = 0; inst < MB_PWM_BASE.length; inst++) {
            const base = MB_PWM_BASE[inst];
            try {
                const ptr = Number(wasm.periph_read(base + MB_PWM_SEQ0_PTR, 4)) >>> 0;
                const cnt = Number(wasm.periph_read(base + MB_PWM_SEQ0_CNT, 4)) >>> 0;
                if (ptr >= 0x20000000 && ptr < 0x20040000 && cnt > 0) {
                    const words = cpu.mem_read(ptr, Math.min(cnt, 16) * 2);
                    for (let i = 0; i + 1 < words.length; i += 2) {
                        const w = (words[i] | (words[i + 1] << 8)) >>> 0;
                        wasm.pwm_observe_seq_word(inst, w);
                    }
                }
            } catch { /* one instance never breaks the pump */ }
            try {
                const duty = Number(wasm.pwm_get_duty(inst)) || 0;
                const freq = Number(wasm.pwm_get_freq_hz(inst)) || 0;
                if (duty > bestDutyBp) {
                    bestDutyBp = duty;
                    bestFreqHz = freq;
                    try {
                        const psel = Number(wasm.periph_read(base + MB_PWM_PSEL_OUT0, 4)) >>> 0;
                        bestPin = psel < 0x1000 ? psel : -1;
                    } catch { bestPin = -1; }
                }
            } catch { /* readback never breaks the pump */ }
        }
        if (bestDutyBp !== this.lastPwmDutyBp || bestFreqHz !== this.lastPwmFreqHz) {
            this.lastPwmDutyBp = bestDutyBp;
            this.lastPwmFreqHz = bestFreqHz;
            try {
                (this.instances.get(this.boardId) as any)?.setState?.({
                    pwmDutyBp: bestDutyBp, pwmFreqHz: bestFreqHz,
                });
            } catch { /* ignore */ }
        }
        if (bestDutyBp <= 0) return;
        const duty01 = Math.max(0, Math.min(1, bestDutyBp / 10000));
        // Output pin: PSEL.OUT holds the nRF pin number; map it back to the
        // edge label so only the model wired to THAT pin gets the duty.
        const edgeLabel = this.edgeLabelForPin(bestPin);
        for (const inst of this.instances.values()) {
            try {
                if (typeof (inst as any)?.onPWM !== 'function') continue;
                // Components that know their own pin map drive themselves.
                if (typeof (inst as any)?.getPWMPinNames === 'function') continue;
                const id = String((inst as any)?.id ?? '');
                for (const pn of ['A', 'ANODE', '+']) {
                    if (edgeLabel && !this.sameNet(`${id}:${pn}`, `${this.boardId}:${edgeLabel}`)) continue;
                    try { (inst as any).onPWM(pn, { dutyCycle: duty01, frequencyHz: bestFreqHz }); } catch { /* ignore */ }
                }
            } catch { /* one instance never breaks the pump */ }
        }
    }

    /** nRF pin number (PSEL.OUT) → micro:bit edge label (P0..P20). */
    private edgeLabelForPin(pin: number): string {
        if (!Number.isFinite(pin) || pin < 0) return '';
        for (const [label, pp] of Object.entries(MB_EDGE)) {
            if (pp[0] === 0 && pp[1] === pin) return label;
        }
        return '';
    }

    /** True when two component pins share a net. */
    private sameNet(a: string, b: string): boolean {
        try {
            const na = this.pinToNet.get(a);
            const nb = this.pinToNet.get(b);
            return na !== undefined && na === nb;
        } catch { return false; }
    }

    /** BLE virtual-air peer pump (every frame).
     *
     * Owner BLE face (sd_ble.rs) stages one job at a time; the demo's
     * built-in loopback peer answers CONNECT with a real connection
     * handle and a GATTC READ with the host battery level. This is NOT
     * Linux/BlueZ/Bumble parity — it is the owner's documented virtual
     * air path. The pinned MicroPython image has BLE disabled, so this
     * pump is inert on MP boards and only drives fixed BLE firmware.
     */
    /** Fixed BLE firmware waits 500 evt_get iterations (~5k instr) for
     *  the driver to answer a staged GAP/GATT job. A 20k slice exhausts
     *  that loop before the pump runs, so BLE images step in 512-instr
     *  quanta. Fixed non-BLE firmware keeps its original budget. */
    private nvsProbe = false;
    private bleFineStep = false;
    /** Owner additive raw-SMP ABI guest (ble_smp_guest.bin). */
    private bleSmpGuest = false;
    private bleSmpPairSent = false;
    private bleOwnerGuestLtk: number[] = [];
    private bleOwnerBumbleLtk: number[] = [];
    private bleOwnerSmpPdusIn = 0;
    private bleOwnerSmpPdusOut = 0;
    /** Opt-in real Bumble air bridge (owner tools/ble_air_bridge.py). */
    private bleBridgeRequested = false;
    private bleWs: WebSocket | null = null;
    private bleReplies: any[] = [];
    private blePending: any = null;
    private bleOverAir = false;
    private bleGattValue: number[] = [];
    private bleWriteData: number[] = [];
    private bleWriteError = -1;
    private bleLastReply: any = null;
    private bleRssiDbm = 0;
    private bleSmpSource = 'none';
    private bleRealLtk: number[] = [];
    private bleBondHasKeys = false;
    private bleBondKeyBytes: number[] = [];
    private bleJobCount = 0;
    private bleLastConn = -1;
    /** Complete a JustWorks pairing locally and install deterministic
     *  bond keys so the host can prove the security state numerically. */
    /** Receive H4 packets from BleVirtualHub when virtual-hub mode is active. */
    public bleHciRx(data: ArrayBuffer | Uint8Array | number[]): number {
        const wasm = this.mod as any;
        if (!wasm) return 1;
        const pkt = data instanceof Uint8Array ? data : new Uint8Array(data);
        if (pkt[0] === 0x04 && pkt[1] === 0x3e && pkt[3] === 0x01 && pkt.length >= 15) {
            const addr = Array.from(pkt.slice(9, 15));
            const h = Number(wasm.ble_complete_gap_connect_ret?.(addr));
            this.bleLastConn = Number.isFinite(h) ? h : -1;
            this.bleOverAir = true;
            return 0;
        }
        if (pkt[0] === 0x02 && pkt.length >= 10 && pkt[7] === 0x04) {
            const handle = pkt[1] | ((pkt[2] & 0x0f) << 8);
            const op = pkt[9];
            if (op === 0x0b) {
                const vals = Array.from(pkt.subarray(10));
                wasm.ble_complete_gattc_read?.(handle, this.bleVirtualPendingHandle, 0, new Uint8Array(vals));
                this.bleGattValue = vals;
                this.bleOverAir = true;
            } else if (op === 0x13) {
                wasm.ble_complete_gattc_write?.(handle, this.bleVirtualPendingHandle, 1, new Uint8Array(this.bleWriteData));
                this.bleWriteError = 0;
                this.bleOverAir = true;
            }
            return 0;
        }
        return 0;
    }

    private bleVirtualPendingHandle = 0x0015;

    private finishBlePairing(conn: number): void {
        const wasm = this.mod as any;
        try {
            wasm.ble_complete_pairing?.(conn, true);
            const peer = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66];
            const key = (seed: number) => Array.from({ length: 16 }, (_, i) => (seed + i) & 0xff);
            wasm.ble_store_bond?.(peer, key(0x10), key(0x40), key(0x80), new Array(10).fill(0xA5));
            this.bleBondHasKeys = !!wasm.ble_bond_has_keys?.(peer, new Array(10).fill(0xA5));
            this.bleBondKeyBytes = Array.from(wasm.ble_bond_read_keys?.(peer) || []).map((b: any) => Number(b));
        } catch { /* bond bookkeeping never breaks the tick */ }
    }

    private pumpBle(): void {
        const wasm = this.mod as any;
        if (!wasm?.ble_take_job) return;
        // If the page requested a real Bumble bridge, never fall back
        // to the in-process peer: wait until the socket is OPEN so every
        // staged job has exactly one owner and one reply.
        if (this.bleBridgeRequested && (!this.bleWs || this.bleWs.readyState !== 1)) return;
        const bridged = !!this.bleWs && this.bleWs.readyState === 1;
        let changed = false;
        // 0) Owner additive raw-SMP ABI (guest SVC 0xC0..0xC3). The guest
        // stack takes the bridge's real Bumble PublicKey/Random PDUs and
        // derives its own LTK; the bridge derives the other one. Shuttle
        // both directions over the same socket, then publish both keys so
        // the cell can prove they match. Inert on every other BLE image.
        if (bridged && this.bleSmpGuest) {
            // FIFO order matters: the guest expects PublicKey, Random,
            // Random, addresses in the order the bridge captured them.
            const take: any[] = [];
            this.bleReplies = this.bleReplies.filter((r: any) => {
                if (r?.t === 'smp_pdu' || r?.t === 'smp_keys') { take.push(r); return false; }
                return true;
            });
            for (const r of take) {
                if (r.t === 'smp_pdu') {
                    try { wasm.ble_owner_smp_pdu_inject?.(new Uint8Array(r.pdu || [])); } catch { /* never breaks tick */ }
                    this.bleOwnerSmpPdusIn++;
                } else {
                    this.bleOwnerBumbleLtk = Array.from(r.ltk || []).map((b: any) => Number(b) & 0xff);
                    this.bleSmpSource = String(r.smp || 'stub');
                }
                changed = true;
            }
            if (!this.bleSmpPairSent) {
                this.bleSmpPairSent = true;
                try { this.bleWs?.send(JSON.stringify({ t: 'smp_pair' })); }
                catch { this.bleSmpPairSent = false; }
            }
            // Guest-posted raw PDUs (SVC 0xC1) -> bridge: the guest is a
            // real PDU participant, not a passive receiver of bond keys.
            try {
                const posted: any = wasm.ble_owner_smp_take_post?.() || [];
                let off = 0;
                while (off < posted.length) {
                    const n = Number(posted[off]) | 0; off++;
                    if (n <= 0 || off + n > posted.length) break;
                    const pdu = Array.from(posted.slice(off, off + n)).map((b: any) => Number(b) & 0xff);
                    off += n;
                    this.bleOwnerSmpPdusOut++;
                    try { this.bleWs?.send(JSON.stringify({ t: 'smp_guest_pdu', data: pdu })); } catch { /* ignore */ }
                    changed = true;
                }
                this.bleOwnerGuestLtk = Array.from(wasm.ble_owner_smp_guest_ltk?.() || [])
                    .map((b: any) => Number(b) & 0xff);
            } catch { /* owner ABI telemetry never breaks the tick */ }
        }
        // 1a) Bumble emits SMP-derived bond keys as a follow-up message
        // after `paired`; it is not a reply to a staged wasm job.
        if (bridged) {
            const bi = this.bleReplies.findIndex((r: any) => r?.t === 'bond_keys');
            if (bi >= 0) {
                const k: any = this.bleReplies.splice(bi, 1)[0];
                try {
                    const wasmK = this.mod as any;
                    const peer = Array.from(k.peer || []).map((b: any) => Number(b) & 0xff);
                    const ltk = Array.from(k.ltk || []).map((b: any) => Number(b) & 0xff);
                    const irk = Array.from(k.irk || ltk).map((b: any) => Number(b) & 0xff);
                    const csrk = Array.from(k.csrk || ltk).map((b: any) => Number(b) & 0xff);
                    const mid = Array.from(k.master_id || []).map((b: any) => Number(b) & 0xff);
                    wasmK.ble_store_bond?.(peer, ltk, irk, csrk, mid);
                    this.bleBondHasKeys = !!wasmK.ble_bond_has_keys?.(peer, mid);
                    this.bleBondKeyBytes = Array.from(wasmK.ble_bond_read_keys?.(peer) || []).map((b: any) => Number(b));
                    this.bleRealLtk = ltk;
                    this.bleSmpSource = String(k.smp || 'stub');
                } catch { /* key install never breaks the tick */ }
                changed = true;
            }
        }
        // 1b) Apply replies from the real Bumble bridge (async, one per job).
        if (bridged && this.blePending) {
            // The bridge sends a `hello` greeting on connect; never let
            // it (or an unrelated reply) clear an in-flight job.
            this.bleReplies = this.bleReplies.filter((r: any) => r?.t !== 'hello');
            const want = this.blePending.tag === 1 ? 'connected'
                : this.blePending.tag === 0 ? 'gatt'
                : this.blePending.tag === 8 ? 'write_rsp'
                : this.blePending.tag === 11 ? 'paired'
                : this.blePending.tag === 3 ? 'rssi'
                : 'disconnected';
            const ri = this.bleReplies.findIndex((r: any) => r?.t === want || (want === 'write_rsp' && r?.t === 'cancel'));
            const r = ri >= 0 ? this.bleReplies.splice(ri, 1)[0] : null;
            if (r) {
                this.bleLastReply = { t: r.t, error: r.error ?? 0, data: r.data || [], len: r.len ?? 0, overAir: r.overAir };
                const p = this.blePending;
                if (r.t === 'connected' && p.tag === 1) {
                    const h = Number(wasm.ble_complete_gap_connect_ret?.(r.peer?.slice(0, 6) || p.addr));
                    this.bleLastConn = Number.isFinite(h) ? h : -1;
                    this.bleOverAir = r.overAir === true;
                } else if (r.t === 'gatt' && p.tag === 0) {
                    const vals = Array.from(r.value || []).map((b: any) => Number(b) & 0xff);
                    wasm.ble_complete_gattc_read?.(p.conn, p.handle, p.offset, new Uint8Array(vals));
                    this.bleGattValue = vals;
                    this.bleOverAir = r.overAir === true;
                } else if (r.t === 'rssi' && p.tag === 3) {
                    const dbm = Number(r.rssi ?? -50);
                    wasm.ble_complete_rssi?.(p.conn, dbm);
                    this.bleRssiDbm = dbm;
                    this.bleOverAir = r.overAir === true;
                } else if (r.t === 'paired' && p.tag === 11) {
                    // Real air: Bumble performed SMP; keys arrive separately
                    // as bond_keys. Do NOT install deterministic keys here.
                    wasm.ble_complete_pairing?.(p.conn, true);
                    this.bleSmpSource = String(r.smp || 'stub');
                    this.bleOverAir = r.overAir === true;
                } else if ((r.t === 'write_rsp' || r.t === 'cancel') && p.tag === 8) {
                    const vals = Array.from(r.data || []).map((b: any) => Number(b) & 0xff);
                    if (r.t === 'write_rsp') {
                        wasm.ble_complete_gattc_write?.(p.conn, p.handle, p.op, new Uint8Array(vals));
                        this.bleWriteData = vals;
                        this.bleWriteError = Number(r.error ?? 0);
                    }
                    this.bleOverAir = r.overAir === true;
                }
                this.blePending = null;
                changed = true;
            }
        }
        // 2) Drain one staged job per frame when no bridge reply is pending.
        if (!this.blePending) {
            for (let guard = 0; guard < 4; guard++) {
                const job: any = wasm.ble_take_job();
                if (!job || !job.length) break;
                this.bleJobCount++;
                changed = true;
                const tag = Number(job[0]);
                const conn = Number(job[1]) >>> 0;
                const handle = Number(job[2]) >>> 0;
                const offset = Number(job[3]) >>> 0;
                if (bridged) {
                    let msg: any = null;
                    if (tag === 1) msg = { t: 'ble_connect', addr: Array.from(job.slice(1, 7)).map((b: any) => Number(b) & 0xff) };
                    else if (tag === 0) msg = { t: 'ble_read', conn, handle, offset };
                    else if (tag === 8) {
                        // tag8 = [8, conn, op, handle, len] + staged bytes.
                        const wdata = Array.from(wasm.ble_take_data?.() || []).map((b: any) => Number(b) & 0xff);
                        msg = {
                            t: 'ble_write', conn,
                            op: Number(job[2]) >>> 0,
                            handle: Number(job[3]) >>> 0,
                            data: wdata,
                        };
                    } else if (tag === 11) msg = { t: 'ble_pair', conn };
                    else if (tag === 3) msg = { t: 'ble_rssi', conn };
                    else if (tag === 2) msg = { t: 'ble_disconnect', conn, reason: handle & 0xff };
                    if (!msg) break;
                    this.blePending = { tag, conn, handle, offset, op: Number(msg.op ?? 0), addr: msg.addr };
                    try { this.bleWs?.send(JSON.stringify(msg)); } catch { this.blePending = null; }
                    break; // one in-flight job over the air
                }
                // Built-in virtual air peer (default, in-process).
                if (tag === 1) {
                    const peer = Array.from(job.slice(1, 7)).map((b: any) => Number(b) & 0xff);
                    const h4Hook = (this.options as any)?.onBleHciTx;
                    const rawBle = String((this.compAttrById?.get?.(this.boardId) as any)?.ble || '').toLowerCase();
                    if (typeof h4Hook === 'function' && (rawBle === 'virtual' || rawBle === 'virtual-worker')) {
                        const cmd = new Uint8Array(29);
                        cmd[0] = 0x01; cmd[1] = 0x0d; cmd[2] = 0x20; cmd[3] = 25;
                        cmd.set(peer, 10);
                        h4Hook(cmd.buffer);
                    }
                    const h = Number(wasm.ble_complete_gap_connect_ret?.(peer));
                    this.bleLastConn = Number.isFinite(h) ? h : -1;
                    this.bleOverAir = false;
                } else if (tag === 0) {
                    const batt = Number(wasm.ble_batt_level?.()) || 87;
                    wasm.ble_complete_gattc_read?.(conn, handle, offset, new Uint8Array([batt & 0xff]));
                    this.bleLastConn = conn;
                    this.bleGattValue = [batt & 0xff];
                    this.bleOverAir = false;
                } else if (tag === 8) {
                    const data = Array.from(wasm.ble_take_data?.() || []).map((b: any) => Number(b) & 0xff);
                    wasm.ble_complete_gattc_write?.(conn, Number(job[2]) >>> 0, Number(job[3]) >>> 0, new Uint8Array(data));
                    this.bleWriteData = data;
                    this.bleWriteError = 0;
                    this.bleOverAir = false;
                } else if (tag === 2) {
                    wasm.ble_complete_gap_disconnect?.(conn, handle & 0xff);
                } else if (tag === 3) {
                    const rssi = Number(wasm.ble_complete_rssi_with_path_loss?.(conn) ?? -50);
                    this.bleRssiDbm = rssi;
                } else if (tag === 11) {
                    this.finishBlePairing(conn);
                    this.bleSmpSource = 'virtual-stub';
                } else {
                    break;
                }
            }
        }
        if (changed || (this.mpDiagTick & 63) === 0) {
            try {
                (this.instances.get(this.boardId) as any)?.setState?.({
                    bleEnabled: !!wasm.ble_enabled?.(),
                    bleConnHandles: Array.from(wasm.ble_conn_handles?.() || []).map((h: any) => Number(h)),
                    bleJobs: this.bleJobCount,
                    bleLastConn: this.bleLastConn,
                    bleBatt: Number(wasm.ble_batt_level?.()) || 0,
                    bleQueueLen: Number(wasm.ble_queue_len?.()) || 0,
                    bleBridge: bridged ? 'ws' : 'virtual',
                    bleOverAir: this.bleOverAir,
                    bleGattValue: this.bleGattValue,
                    bleWriteData: this.bleWriteData,
                    bleWriteError: this.bleWriteError,
                    bleRepliesLen: this.bleReplies.length,
                    blePendingTag: this.blePending?.tag ?? -1,
                    bleWsState: this.bleWs?.readyState ?? -1,
                    bleLastReply: this.bleLastReply,
                    bleQueuedTypes: this.bleReplies.map((r: any) => r?.t),
                    blePathLossDb: Number(wasm.ble_air_path_loss_db?.()) || 0,
                    bleAirModel: Array.from(wasm.ble_air_model?.() || []).map((b: any) => Number(b)),
                    bleRssiDbm: this.bleRssiDbm,
                    bleSmpSource: this.bleSmpSource,
                    bleRealLtk: this.bleRealLtk,
                    bleBondHasKeys: this.bleBondHasKeys,
                    bleBondKeyBytes: this.bleBondKeyBytes,
                    bleOwnerGuestLtk: this.bleOwnerGuestLtk,
                    bleOwnerBumbleLtk: this.bleOwnerBumbleLtk,
                    bleOwnerSmpPdusIn: this.bleOwnerSmpPdusIn,
                    bleOwnerSmpPdusOut: this.bleOwnerSmpPdusOut,
                });
            } catch { /* telemetry never breaks the tick */ }
        }
    }

    /** System-extras pump (every frame, after the DMA taps): drains
     * guest-initiated I2S/NFC takes into board-state counters (no air
     * peer staged — owner engine owns the air models; counts are future
     * cell oracles, never faked traffic). NFC field is attr-gated
     * (nfcField). WDT-reboot / sleep-wake / QSPI are NOT pumped here
     * (no WasmCpu reboot/wake API; QSPI slot name unverified — DRAFT).
     * Firmware .bins required for I2S/NFC cells (no backend nRF core). */
    private pumpSysExtras(): void {
        const wasm = this.mod as any;
        const cpu = this.cpu;
        if (!wasm || !cpu) return;
        const self = this as any;
        const mark = (key: string, val: any) => {
            try { (this.instances.get(this.boardId) as any)?.setState?.({ [key]: val }); } catch { /* ignore */ }
        };
        // First-tick wiring: NFC field only (attr-gated).
        try {
            if (!self.sysExtrasWired) {
                self.sysExtrasWired = true;
                let attrs: any = {};
                try { attrs = self.compAttrById?.get?.(self.boardId) || {}; } catch { attrs = {}; }
                try {
                    if ((attrs as any)?.nfcField && typeof wasm.nfct_field_present === 'function') {
                        wasm.nfct_field_present(true);
                        this.nfcFieldPresent = true;
                    }
                } catch { /* ignore */ }
            }
        } catch { /* wiring never breaks the pump */ }
        // I2S: owner `i2s_nrf.bin` streams 8 TX bytes, waits for patterned
        // RX (0x10..0x17) and a RAM mailbox at 0x20003000 before it STOPs
        // and prints I2S:OK. Replicate that driver handshake here; the
        // board counters still come from real engine takes, never faked.
        try {
            const tx = wasm.i2s_take_tx?.();
            if (tx && tx.length >= 2) {
                const ptr = Number(tx[0]) >>> 0;
                const len = Number(tx[1]) || 0;
                const bytes = len > 0 && len < 4096 ? cpu.mem_read(ptr, len) : new Uint8Array(0);
                self.i2sTxWords = (Number(self.i2sTxWords || 0) + bytes.length) | 0;
                mark('i2sTxWords', self.i2sTxWords);
                try { wasm.i2s_complete_tx(bytes); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
        try {
            const rx = wasm.i2s_take_rx?.();
            if (rx && rx.length >= 2) {
                const ptr = Number(rx[0]) >>> 0;
                const len = Number(rx[1]) || 0;
                if (len > 0 && len < 4096) {
                    const pat = new Uint8Array(len);
                    for (let k = 0; k < len; k++) pat[k] = (0x10 + k) & 0xff;
                    cpu.mem_write(ptr, pat);
                }
                self.i2sRxReqs = (Number(self.i2sRxReqs || 0) + 1) | 0;
                mark('i2sRxReqs', self.i2sRxReqs);
                try { wasm.i2s_complete_rx(); } catch { /* ignore */ }
                // Both directions are staged now: release the guest's
                // rendezvous exactly like the owner CPU test does.
                if (!this.i2sDriverDone) {
                    this.i2sDriverDone = true;
                    cpu.mem_write(0x20003000, new Uint8Array([1, 0, 0, 0]));
                }
            }
        } catch { /* ignore */ }
        // NFC: a presented field lets the owner `nfct_nrf.bin` finish its
        // SELECT/TX/RX state machine. Driver completes the staged TX frame
        // and answers the RX buffer with `RESP` (firmware checks 'R').
        try {
            const t = wasm.nfct_take_tx?.();
            if (t && t.length >= 2) {
                self.nfcTxFrames = (Number(self.nfcTxFrames || 0) + 1) | 0;
                mark('nfcTxFrames', self.nfcTxFrames);
                try { wasm.nfct_complete_tx(); } catch { /* ignore */ }
                if (this.nfcFieldPresent) this.nfcDriverStage = 1;
            }
        } catch { /* ignore */ }
        try {
            const r = wasm.nfct_take_rx?.();
            if (r && r.length >= 2) {
                self.nfcRxFrames = (Number(self.nfcRxFrames || 0) + 1) | 0;
                mark('nfcRxFrames', self.nfcRxFrames);
                if (this.nfcFieldPresent && this.nfcDriverStage === 1) {
                    const ptr = Number(r[0]) >>> 0;
                    const len = Number(r[1]) || 0;
                    if (ptr >= 0x20000000 && len > 0 && len < 4096) {
                        const answer = new Uint8Array([0x52, 0x45, 0x53, 0x50]).slice(0, len);
                        cpu.mem_write(ptr, answer);
                        this.nfcDriverStage = 2;
                        try { wasm.nfct_complete_rx(len); } catch { /* ignore */ }
                    }
                } else {
                    try { wasm.nfct_complete_rx(0); } catch { /* ignore */ }
                }
            }
        } catch { /* ignore */ }
    }

    /** Drain SPIM byte events into the shared component bridge. The
     * engine's complete_txdma pushes each MOSI byte (and CS edges) into
     * the spi_tap queue; the bridge fans them out to host parts (e.g.
     * MAX7219) and returns MISO bytes, which are pushed back before any
     * staged RX DMA is completed. */
    private pumpSpiEvents(peripheral: string): void {
        const wasm = this.mod as any;
        const br = this.spiBridge;
        if (!wasm?.spi_take_events || !br) return;
        try {
            const ev = wasm.spi_take_events(peripheral);
            if (!ev || !ev.length) return;
            const answers: number[] = [];
            let idx = 0;
            for (const raw of ev) {
                const w = Number(raw) >>> 0;
                if ((w & (1 << 31)) !== 0) {
                    // CS / boundary marker, not a data byte.
                    continue;
                }
                answers.push(br.exchange(w & 0xff, idx++) & 0xff);
            }
            if (answers.length) wasm.spi_push_miso?.(peripheral, new Uint8Array(answers));
            br.frame(true);
        } catch { /* one bus drain never breaks the tick */ }
    }

    /** TWIM0 master transactions (SSD1306 edge OLED): TX stream feeds the
     * shared I2C bridge (init commands land in the model); RX answers come
     * from the model via guest-RAM mem_write (DMA path never touches the
     * i2c_push_rx polling queue — frozen-v1 contract). */
    private pumpTwim0(): void {
        const wasm = this.mod;
        const cpu = this.cpu;
        if (!wasm || !cpu || !this.i2cBridge) return;
        const br = this.i2cBridge as any;
        let t: any = null;
        try { t = wasm.twim_take_txdma('TWIM0'); } catch { t = null; }
        if (t && t.length >= 3) {
            try {
                const addr = Number(t[0]) & 0x7f;
                const bytes = cpu.mem_read(t[1], t[2]);
                br.start(addr, false);
                for (const b of bytes) br.write(Number(b) & 0xff);
                br.stop();
                wasm.twim_complete_txdma('TWIM0', bytes);
            } catch { /* ignore */ }
        }
        try { t = wasm.twim_take_rxdma('TWIM0'); } catch { t = null; }
        if (t && t.length >= 3) {
            try {
                const n = Number(t[2]) || 0;
                // Model read at the bridge's current pointer: prime the
                // pointer from the last TX when the firmware uses
                // SHORTS LASTTX_STARTRX (pointer write + chained read).
                const out: number[] = [];
                for (let i = 0; i < n; i++) out.push(br.read() & 0xff);
                cpu.mem_write(t[1], new Uint8Array(out));
                wasm.twim_complete_rxdma('TWIM0', n);
            } catch { /* ignore */ }
        }
    }

    /** Type the user's main.py into the live MicroPython REPL. Chunked
     * exec() lines share __main__ globals (imports/pins persist), and the
     * first Ctrl-C aborts any stray partial line. Bytes ride the existing
     * paced UARTE0 RX drip, so no byte outruns the single-byte RXD slot. */
    private startPythonInject(): void {
        try {
            this.mpInjectStarted = true;
            const chunks = chunkExecLines(this.pyScript.replace(/\r\n/g, '\n'), 120);
            const payload = `\x03${chunks.map((c) => `exec('${c}')\r`).join('')}`;
            for (let i = 0; i < payload.length; i++) {
                // injectUartByte lives on the engine object (the runner
                // class has no such method) — same path as the host serial
                // console / inter-board UART bytes.
                this.engine?.injectUartByte?.(payload.charCodeAt(i) & 0xff);
            }
        } catch (e) { console.warn('[MicrobitRunner] script inject failed:', e); }
    }

    /** GPIO: publish edge-pin outputs; matrix rows/cols feed board
     * telemetry (matrixLit) for the blinky cell. */
    private pollGpio(): void {
        const wasm = this.mod;
        if (!wasm) return;
        try {
            for (const [label, pp] of Object.entries(MB_EDGE)) {
                let high = false;
                try { high = !!wasm.gpio_read_output(pp[0], pp[1]); } catch { continue; }
                if (this.lastGpioOut[label] !== high) {
                    this.lastGpioOut[label] = high;
                    try { (this as any).publishGpio?.(label, high); } catch { /* ignore */ }
                }
            }
        } catch { /* ignore */ }
        try {
            let lit = 0;
            try {
                const m = wasm.matrix_state();
                if (m && m.length) {
                    for (let j = 0; j < m.length && j < 25; j++) {
                        if (m[j]) { lit++; this.matrixSticky |= (1 << j); }
                    }
                }
            } catch { /* ignore */ }
            let union = 0;
            for (let v = this.matrixSticky; v; v &= v - 1) union++;
            if (lit !== this.lastMatrixLit || union !== this.lastMatrixUnion) {
                this.lastMatrixLit = lit;
                this.lastMatrixUnion = union;
                try {
                    (this.instances.get(this.boardId) as any)?.setState?.({
                        matrixLit: lit, matrixLitUnion: union,
                    });
                } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
    }
}
