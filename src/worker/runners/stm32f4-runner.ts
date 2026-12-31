/**
 * stm32f4-runner.ts — STM32F407 Discovery BoardRunner over stm32f4-emu@1.5.0.
 *
 * Engine: `STM32F4` facade via the package entry (`index.mjs`, which injects
 * SVD + WASM bindings — direct `site/stm32f4.js` import throws). One instance
 * per board runner (verified isolated).
 *
 * Firmware contract (boardHexMap carries `compiled.hex`):
 *   Arduino `.bin` → backend `bin` artifact = `<sketch>.ino.bin` (raw app
 *   image), raw base64 → fromBin. Verified live 2026-10-03 on ALL F4 boards
 *   (Disco F407VG + F401 + F429 serial needles green): uartAddr per board
 *   (Disco USART2 0x40004400, others USART1) + enable_irqs:true, matching
 *   the package's own site/test_arduino_boards.mjs harness.
 * `chip` option selects the F401/F411/F407/F407VE/F429 table (default
 *   stm32f407 Discovery; board TYPE implies the chip when the opt is absent).
 *   Per-chip LEDs follow the package BOARD_LED map (401/411→PC13,
 *   407→PD12, 407ve→PA6, 429→PG13); per-chip SVD is fetched from
 *   public/vendor (vendored this change).
 *
 * UART: TX capture is GLOBAL in the package (get_uart_output → usart1._emit
 * regardless of port — verified: usart2.onData never fires, usart1.onData
 * carries Disco USART2 bytes). RX inject targets the board's own port
 * (usart2.send on Disco F407, usart1.send elsewhere) via uart_addr.
 * GPIO: `gpio.pin()`.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import { GatewayLink, GATEWAY_DEFAULT_URL, resolveGatewayUrl } from '../net/gateway-link.ts';
import {
  collectI2CSlaveAddresses,
  createI2CBridge,
  createSPIBridge,
  levelPassiveNets,
  type I2CBridge,
  type SPIBridge,
} from '../bus-bridge.ts';
import type { ComponentContext, EngineAdapter, IComponent } from '@openhw/emulator';
import f4WasmUrl from 'stm32f4-emu/wasm?url';
import wb55SvdUrl from 'stm32f4-emu/svd/stm32wb55xx.svd?url';
import f103SvdUrl from 'stm32f4-emu/svd/stm32f103cb.svd?url';
import { Bq25896Logic } from '@openhw/emulator/src/components/openhw-bq25896/logic';
import bq25896Manifest from '@openhw/emulator/src/components/openhw-bq25896/manifest.json';

const FLIPPER_KEYPINS: Record<string, [string, number, boolean]> = {
    UP: ['B', 10, true],
    DOWN: ['C', 6, true],
    LEFT: ['B', 11, true],
    RIGHT: ['B', 12, true],
    OK: ['H', 3, false],
    BACK: ['C', 13, true],
};

function createFlipperExtDevices(bindings: any) {
    // BQ27220 stateful fuel gauge @0x55 runs in Rust engine (stm32-periph-wasm flipper_bq27220_*).
    // Note: flipper_bq27220_reset() is called AFTER STM32F4._create() initializes WASM.
    let gaugePtr = 0;
    let gaugeTxn: { bytes: number[] } | null = null;
    const gauge = {
        peripheral: 'I2C1',
        address: 0x55,
        handler(events: Iterable<number>, pushRx: (out: number[], addr: number) => void) {
            for (const ev of events) {
                if ((ev & 0x80000000) && (ev & 0x40000000)) { gaugeTxn = { bytes: [] }; continue; }
                if (ev & 0x80000000) {
                    if (gaugeTxn && gaugeTxn.bytes.length) {
                        gaugePtr = gaugeTxn.bytes[0] & 0x7f;
                        if (gaugeTxn.bytes.length > 1) {
                            bindings?.flipper_bq27220_write?.(gaugePtr, new Uint8Array(gaugeTxn.bytes.slice(1)));
                        }
                    }
                    gaugeTxn = null;
                    continue;
                }
                if (ev & 0x40000000) {
                    const out: Uint8Array | undefined = bindings?.flipper_bq27220_read?.(gaugePtr, 32);
                    pushRx(out ? Array.from(out) : [], 0x55);
                    continue;
                }
                if (gaugeTxn) gaugeTxn.bytes.push(ev & 0xff);
            }
        },
    };
    const chargerComp = new Bq25896Logic('flipper:bq25896', bq25896Manifest);
    const charger = {
        peripheral: 'I2C1',
        address: Bq25896Logic.DEFAULT_ADDRESS,
        handler(events: Iterable<number>, pushRx: (out: number[], addr: number) => void) {
            chargerComp.handleI2CEvents(events, pushRx);
        },
    };
    const ccInit = new Uint8Array(64);
    ccInit[0x30] = 0x00;
    ccInit[0x31] = 0x04;
    ccInit[0x35] = 0x01;
    // ST25R3916 NFC frontend on SPI1 (CS=PE4, framing=5 FRAMING_ST25R3916):
    // bit6=read, 0xFB Space B, 0xC0..0xFF direct cmds, IC_IDENTITY (0x3F) = 0x2A.
    const nfcInit = new Uint8Array(128);
    nfcInit[0x03] = 0x08;
    nfcInit[0x3f] = 0x2a;
    const nfcRo = new Uint8Array(128);
    nfcRo[0x3f] = 1; // IC_IDENTITY is read-only
    let gdoDriven = false;
    let spiPrevByte = -1;
    const spi1Tap = {
        peripheral: 'SPI1',
        handler(events: Iterable<number>) {
            for (const ev of events) {
                if (ev & 0x80000000) continue;
                const b = ev & 0xff;
                if (!gdoDriven && spiPrevByte === 0x02 && b === 0x6f) {
                    try { bindings?.gpio_set_input?.(0, 1, true); gdoDriven = true; } catch { /* ignore */ }
                }
                spiPrevByte = b;
            }
        },
    };
    return {
        i2cDevices: [gauge, charger],
        st756x: { spi: 'SPI2', cs: 'PC11', dc: 'PB1' },
        spiRegfiles: [
            { peripheral: 'SPI1', cs: 'PD0', size: 64, init: ccInit, status: 0x00, framing: 0 },
            { peripheral: 'SPI1', cs: 'PE4', size: 128, init: nfcInit, status: 0x00, framing: 5, ro: nfcRo },
        ],
        spiDevices: [spi1Tap],
    };
}

// F4 UART map (package docs/boards/*.md + site/test_arduino_boards.mjs):
// Arduino `Serial` follows the core variant files per board —
//   BlackPill F401/F411 + Black F407VE/ZE + F429-Disco → USART1 (PA9/PA10)
//   Nucleo F401RE/F411RE + Disco F407VG                 → USART2 (PA2/PA3)
// TX capture is GLOBAL (get_uart_output → usart1._emit, package model
// limit), so the monitor hook stays usart1.onData on ALL boards; RX inject
// must target the board's own USART base (usart2.send on Disco, else
// usart1.send). USART bases are SVD-verified in the package.
const F4_UART_TX = ['PA9', 'A9', 'TX', 'TX0', 'TX1'];
const F4_UART_RX = ['PA10', 'A10', 'RX', 'RX0', 'RX1'];
const F4_UART2_TX = ['PA2', 'A2', 'TX2'];
const F4_UART2_RX = ['PA3', 'A3', 'RX2'];

// Board LED map (package site/boards.js BOARD_LED — matches emulator shells):
//   stm32f401/stm32f411 → PC13, stm32f407 → PD12, stm32f407ve → PA6,
//   stm32f429 → PG13.
function f4SerialUsart(chip: string): 1 | 2 {
    // Only the plain-Discovery F407 build uses USART2; every other F4
    // board (F401/F411/F407VE/F429) uses USART1.
    return String(chip || '').toLowerCase() === 'stm32f407' ? 2 : 1;
}

function f4LedFor(chip: string): { bank: string; pin: number } {
    const c = String(chip || '').toLowerCase();
    if (c.includes('maple')) return { bank: 'B', pin: 1 };
    if (c.includes('nucleo') && c.includes('103')) return { bank: 'A', pin: 5 };
    if (c.includes('103')) return { bank: 'C', pin: 13 };
    if (c.includes('wb55')) return { bank: 'B', pin: 5 };
    if (c.includes('429')) return { bank: 'G', pin: 13 };
    if (c.includes('407ve') || c.includes('407ze')) return { bank: 'A', pin: 6 };
    if (c.includes('401') || c.includes('411')) return { bank: 'C', pin: 13 };
    return { bank: 'D', pin: 12 };
}

// Board type → package chip key (explicit `chip` opt/attr always wins).
// Matches the unified stm32-periph-wasm board records (F1 + F4 + WB55).
function f4ChipForType(boardType: string): string {
    const t = String(boardType || '').toLowerCase();
    if (t.includes('maple')) return 'maple_mini';
    if (t.includes('nucleo') && t.includes('103')) return 'nucleo_f103rb';
    if (t.includes('gd32')) {
        if (t.includes('rb')) return 'gd32f103rb';
        if (t.includes('cb')) return 'gd32f103cb';
        return 'gd32f103c8';
    }
    if (t.includes('f103rc') || t.includes('103rc')) return 'stm32f103rc';
    if (t.includes('f103cb') || t.includes('103cb')) return 'stm32f103cb';
    if (t.includes('stm32f1') || t.includes('bluepill') || t.includes('blue-pill') || t.includes('103')) return 'stm32f103c8';
    if (t.includes('wb55') || t.includes('flipper')) return 'stm32wb55';
    if (t.includes('429')) return 'stm32f429';
    if (t.includes('407ve') || t.includes('407ze') || t.includes('f407ve')) return 'stm32f407ve';
    if (t.includes('401')) return 'stm32f401';
    if (t.includes('411')) return 'stm32f411';
    if (t.includes('407')) return 'stm32f407';
    return 'stm32f407';
}

// Package SVD asset per chip (vendored under public/vendor + public root).
function f4SvdFor(chip: string): string {
    const c = String(chip || '').toLowerCase();
    if (c.includes('103') || c.includes('maple') || c.includes('gd32')) return 'stm32f103cb.svd';
    if (c.includes('wb55')) return 'stm32wb55xx.svd';
    if (c.includes('401')) return 'stm32f401.svd';
    if (c.includes('411')) return 'stm32f411.svd';
    if (c.includes('429')) return 'stm32f429.svd';
    return 'stm32f407.svd'; // f407 + f407ve share the F407 SVD
}

// DCMI cell pattern: 4x4 grayscale bytes 0x10..0x1F (all nonzero so
// every pixel lights the sink; sum 0x178 is the guest-side needle).
function f4DcmiPattern(): Uint8Array {
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = 0x10 + i;
    return out;
}

// QSPI cell image: 32x16 RGB565 gradient, R5=x, G6=y*4, B5=x+y.
// Regenerated identically for bind + verify + sink push.
function f4QspiImage(): Uint8Array {
    const W = 32, H = 16;
    const out = new Uint8Array(W * H * 2);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const v = (((x & 0x1f) << 11) | (((y * 4) & 0x3f) << 5) | ((x + y) & 0x1f)) & 0xffff;
            out[(y * W + x) * 2] = v & 0xff;
            out[(y * W + x) * 2 + 1] = (v >> 8) & 0xff;
        }
    }
    return out;
}

function f4Rgb565ToPacked(lo: number, hi: number): number {
    const v = ((lo & 0xff) | ((hi & 0xff) << 8)) & 0xffff;
    const r5 = (v >> 11) & 0x1f, g6 = (v >> 5) & 0x3f, b5 = v & 0x1f;
    return ((((r5 << 3) | (r5 >> 2)) << 16) | (((g6 << 2) | (g6 >> 4)) << 8) | ((b5 << 3) | (b5 >> 2))) >>> 0;
}

function b64ToU8(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

// ── Phase 2 EngineAdapter (frozen v1 types, @openhw/emulator core) ──
// Typed wrapper over the handle installation ArmRunnerBase performs in
// instantiateComponents (arm-runner-base.ts, Phase 2 parallel work):
// _driveBoardPin → drivePin, _boardCyclesNow → nowCycles, _boardCyclesPerUs
// hides behind nowUs, _scheduleBoardCycles → schedule (adapter arg order
// normalized to (delayCycles, cb) per the frozen contract). Those legacy
// handles are @deprecated: ArmRunnerBase installs them from its own
// adapter; this runner adapter delegates to the SAME underlying
// ops (engine.setGpioInput hook, base sched queue, simCycleCount domain),
// so behavior is identical either way. No component consumes ctx yet
// (Phase 3 init(ctx)); rng/setSeed are wired here for that seam — setSeed
// additionally pushes mulberry-derived words into the engine RNG pool when
// the facade exposes rngSeedEntropy (inert until called; the boot-time OS
// entropy path f4SeedRng is unchanged). stepQuantum(cycles) is exposed
// like the base adapter's (lockstep pacing conversion) but
// 'quantum-sync' is NOT claimed: F4 is single-core.
interface Stm32f4AdapterHost {
    drivePin(boardPin: string, high: boolean): void;
    pinLevel(boardPin: string): boolean | undefined;
    nowCycles(): number;
    cyclesPerUs(): number;
    schedule(delayCycles: number, cb: () => void): void;
    stepQuantumMs?(simMs: number): void;
    seedEngine?(nextWord: () => number, count: number): void;
    /** Canonical seeded-PRNG state lives on the base adapter (options.seed
     *  honored there); this adapter delegates so every ctx shares one state. */
    drawRng(): number;
    reseedRng(seed: number): void;
}

export class Stm32f4EngineAdapter implements EngineAdapter {
    constructor(private readonly host: Stm32f4AdapterHost) {}
    capabilities(): string[] {
        // Verified code paths in this runner: gpio (engine gpio hooks +
        // setGpioInput), uart (global TX capture + per-board RX port),
        // i2c (I2C1 taps + regfile in buildBusSpecs), spi (SPI1 taps with
        // per-CS specs), pwm (TIM3 buzzer tap + PWM listeners → onPWM),
        // 1wire (DHT fine stepping: dhtFineEngaged/stepDhtFine),
        // neopixel (neoPresent detection + 64-instr bitbang slicing in
        // the fine-step gate), sd (engine spi_sd model attached in
        // buildBusSpecs, seeded from sdImageBytes when present). NOT
        // claimed: quantum-sync (single-core), persistence (no fs() seam;
        // the SD image seed is a boot-time attach, not a backing store).
        return ['gpio', 'uart', 'i2c', 'spi', 'pwm', '1wire', 'neopixel', 'sd'];
    }
    drivePin(boardPin: string, high: boolean): void {
        try { this.host.drivePin(String(boardPin), !!high); } catch { /* drive never breaks tick */ }
    }
    readPin(boardPin: string): number | null {
        // No analog read path on this facade (readAnalog returns NaN), so
        // the digital published level is the honest sample; null = unknown pin.
        try {
            const lvl = this.host.pinLevel(String(boardPin));
            if (lvl === undefined) return null;
            return lvl ? 3.3 : 0;
        } catch { return null; }
    }
    nowCycles(): number { try { return Math.floor(Number(this.host.nowCycles()) || 0); } catch { return 0; } }
    nowUs(): number {
        try {
            const perUs = Number(this.host.cyclesPerUs()) || 0;
            return perUs > 0 ? Math.floor(this.host.nowCycles() / perUs) : 0;
        } catch { return 0; }
    }
    schedule(delayCycles: number, cb: () => void): void {
        try { this.host.schedule(delayCycles, cb); } catch { /* schedule never breaks tick */ }
    }
    /** Advance by a cycle quantum via the inherited lockstep
     *  stepQuantum(simMs) (ArmRunnerBase Phase-A API); ms derived in the
     *  simCycleCount domain (cycles ÷ cyclesPerUs), the same scale nowUs
     *  uses. Lockstep pacing only — not claimed as 'quantum-sync'. */
    stepQuantum(cycles: number): void {
        try {
            const c = Math.floor(Number(cycles) || 0);
            if (c <= 0 || typeof this.host.stepQuantumMs !== 'function') return;
            const perUs = Number(this.host.cyclesPerUs()) || 0;
            if (!(perUs > 0)) return;
            this.host.stepQuantumMs(c / (perUs * 1000));
        } catch { /* quantum never breaks stepping */ }
    }
    /** Seeded PRNG [0,1) (mulberry32 on the base adapter) — the ctx.rng()
     *  source (catalog §9.7). Fixed default seed until setSeed/options.seed. */
    rng(): number {
        try { return this.host.drawRng(); } catch { return 0; }
    }
    /** Reseed the canonical (base adapter) PRNG, and pin the engine RNG
     *  pool to the same seed via mulberry-derived words when the facade
     *  exposes rngSeedEntropy (older bundles: adapter-only seeding). Pool
     *  words draw from the freshly seeded sequence (deterministic). */
    setSeed(seed: number): void {
        try { this.host.reseedRng(Math.floor(Number(seed) || 0)); } catch { /* seed never breaks sim */ }
        try { this.host.seedEngine?.(() => Math.floor(this.rng() * 4294967296) >>> 0, 16); } catch { /* seed never breaks boot */ }
    }
}

export class Stm32f4Runner extends ArmRunnerBase {
    // UART pin candidates depend on the board's Serial USART: Disco F407
    // wires PA2/PA3 (USART2) as the monitor pair, all other F4 boards use
    // PA9/PA10 (USART1). Set per instance in the constructor below.
    protected uartTxPins: string[] = F4_UART_TX;
    protected uartRxPins: string[] = F4_UART_RX;
    protected engine = this.makeEngine();

    /** Phase 2 EngineAdapter over the base-installed legacy handles (same
     *  underlying ops; see Stm32f4EngineAdapter). Declared after `engine` so
     *  host closures defer to it at call time. */
    readonly engineAdapter = new Stm32f4EngineAdapter({
        drivePin: (boardPin, high) => { try { this.engine.setGpioInput?.(boardPin, high); } catch { /* ignore */ } },
        pinLevel: (boardPin) => { try { return (this.pinStates as any)?.[boardPin]; } catch { return undefined; } },
        nowCycles: () => this.simCycleCount + this.schedCursor,
        cyclesPerUs: () => this.cyclesPerMicrosecond(),
        schedule: (delayCycles, cb) => {
            // Identical target math + queue as the base _scheduleBoardCycles
            // install (schedQueue is private to ArmRunnerBase).
            try {
                const d = Math.max(0, Math.floor(Number(delayCycles) || 0));
                const q = (this as any).schedQueue;
                if (Array.isArray(q)) q.push({ target: this.simCycleCount + this.schedCursor + d, cb });
            } catch { /* ignore */ }
        },
        stepQuantumMs: (simMs) => { try { this.stepQuantum(simMs); } catch { /* ignore */ } },
        drawRng: () => { try { return this.getEngineAdapter().rng(); } catch { return 0; } },
        reseedRng: (seed) => { try { this.getEngineAdapter().setSeed(seed); } catch { /* ignore */ } },
        seedEngine: (nextWord, count) => {
            // Deterministic counterpart of f4SeedRng (boot OS entropy,
            // unchanged): words come from the caller's seeded PRNG.
            try {
                const mcu = (this as any).mcu;
                if (!mcu || typeof mcu.rngSeedEntropy !== 'function') return;
                const n = Math.max(1, Math.min(64, Math.floor(count) || 0));
                const words: number[] = [];
                for (let i = 0; i < n; i++) words.push(nextWord() >>> 0);
                mcu.rngSeedEntropy(words);
            } catch { /* seed never breaks stepping */ }
        },
    });
    private mcu: any = null;
    private chip = 'stm32f407';
    // Unified-gateway Ethernet state (F407/F429): TX frames tapped at
    // create-time onTx queue here; RX frames from the link queue for
    // per-drain ethInject. Teardown rides close().
    private netSessionId = '';
    private netGatewayUrl = '';
    public onBleHciTx: ((buf: ArrayBuffer) => void) | null = null;
    public bleHciRx(bytes: Uint8Array): boolean {
        try {
            return Boolean((this as any).wb55Ble?.injectGatewayH4?.(bytes));
        } catch {
            return false;
        }
    }
    private netLink: GatewayLink | null = null;
    private netTx: Uint8Array[] = [];
    private netRx: Uint8Array[] = [];
    private netIp = '';
    private netUp = false;
    private netLastPublished = '';
    private compAttrById: Map<string, any> = new Map();

    /** Generic slave address of one instance (same chain as the collector). */
    private busAddrOf(inst: any): number {
        try {
            const id = String(inst?.id || '');
            const attrs = this.compAttrById.get(id) || {};
            const cands = [
                inst?.i2cAddr,
                typeof inst?.getI2CAddress === 'function' ? inst.getI2CAddress() : NaN,
                attrs?.address, attrs?.i2cAddress, attrs?.addr,
            ];
            for (const c of cands) {
                const v = Number(c);
                if (Number.isFinite(v)) return v & 0x7f;
            }
        } catch { /* ignore */ }
        return -1;
    }

    /** Snapshot component attrs for generic bus address resolution. */
    private snapshotCompAttrs(componentsDef: any[]): void {        try {
            const defs = Array.isArray(componentsDef) ? componentsDef : [];
            this.compAttrById = new Map();
            for (const c of defs) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), c.attrs || {});
            }
        } catch { /* snapshot never breaks construction */ }
    }

    /** Build F4 I2C/SPI device specs into withAssets (called pre-create). */
    private buildBusSpecs(withAssets: any): void {
        const bridgeCtx = {
            boardId: this.boardId,
            onStateUpdate: (msg: any) => { try { this.onStateUpdate(msg); } catch { /* ignore */ } },
            getSimTimeMs: () => { try { return this.getSimulatedTimeMs(); } catch { return 0; } },
            instances: this.instances,
            compAttrById: this.compAttrById,
            pinToNet: this.pinToNet,
            boardPinLevel: (pin: string) => {
                try {
                    const v = (this.pinStates as any)?.[pin];
                    return typeof v === 'boolean' ? v : null;
                } catch { return null; }
            },
        };
        const addrs = collectI2CSlaveAddresses(bridgeCtx);
        if (addrs.length > 0) {
            const br = createI2CBridge(bridgeCtx);
            // RTC-type instances ride the engine-native regfile (attached
            // as a sink below) with NO tap-slave spec: the tap-slave
            // registration shadows the regfile, so guest reads would come
            // from the RX queue — which the engine fills one transfer late
            // (observed: DS1307 reads 165:165:85 on all match-healthy
            // chips while writes flow fine; the regfile stays all-zeros
            // behind the shadow). The native regfile stores guest writes
            // and serves reads with pointer persistence — exact DS1307
            // register semantics — while the drain mirrors the regs into
            // the JS model for live telemetry (see drainRtc). Narrowly
            // scoped to RTC types: every other address keeps the observer
            // spec (status quo ante, zero regression surface).
            let rtcAddrs: Set<number> = new Set();
            try {
                for (const inst of this.instances.values()) {
                    const t = String((inst as any)?.type || '').toLowerCase();
                    if ((t === 'openhw-ds1307-rtc' || t === 'wokwi-ds1307-rtc')
                        && typeof (inst as any)?.onI2CStart === 'function') {
                        const v = this.busAddrOf(inst);
                        if (v >= 0) rtcAddrs.add(v & 0x7f);
                    }
                }
            } catch { /* never breaks boot */ }
            // Owner guard: facade parseI2c runs EVERY spec handler on the
            // same event stream, and all specs share ONE bridge. Without
            // an owner check, sibling specs' onWrite re-delivers every
            // byte to the claimed slave (N specs = N deliveries: ADXL345
            // POWER_CTL arrived as [0x2D,0x2D,0x08]). Only the owning
            // spec (its address matched the START) forwards writes/stop.
            let curOwner = -1;
            withAssets.i2c = addrs.slice(0, 8).filter((a) => !rtcAddrs.has(a & 0x7f)).map((a) => ({
                peripheral: 'I2C1',
                address: a,
                // Claim read-mode on EVERY start: the facade fires onStart
                // for write and repeated-start-read alike (parseI2c passes
                // false always), and I2CProtocol only drains the pointer
                // write + fills its read queue when claimed with read=true.
                // Claiming false starved every bridge-served read (queue
                // never filled -> 0xFF; F4 sweep i2c1: BMP_ID:FF, ADXL:0).
                // On a plain write START the pending buffer is empty and
                // the stop-commit path is unchanged.
                // Facade now passes the matched address: only the owning
                // spec claims (other specs' starts would clobber the
                // bridge's active slave with the wrong model). Claim
                // mode by pending state: a repeated START with pointer
                // bytes buffered is a read (drain+fill); a fresh START
                // is a write (pointer bytes must land as register-select
                // for custom models like ADXL345 whose expectingRegister
                // resets on read-claims). Marker re-claims read-mode.
                onStart: (addr: number) => { if (addr && addr !== a) return; curOwner = a; try { (this as any).f4I2cBusy = true; } catch { /* ignore */ } try { br.start(a, br.pendingBytes() > 0); } catch { /* ignore */ } },
                onWrite: (b: number) => { if (curOwner !== a) return; try { br.write(Number(b) & 0xff); } catch { /* ignore */ } },
                // One marker per read transaction (facade push_rx FIFO):
                // return the model's whole queued chunk, not one byte.
                // Non-owning specs stay silent (marker addr demux).
                onRead: (addr: number) => { if (addr && addr !== a) return []; try { br.start(a, true); } catch { /* ignore */ } try { return br.readChunk(32); } catch { return [0xff]; } },
                onStop: () => { if (curOwner !== a) return; curOwner = -1; try { (this as any).f4I2cBusy = false; } catch { /* ignore */ } try { br.stop(); } catch { /* ignore */ } },
            }));
            // Fine stepping while tap-served I2C devices exist: the facade
            // drains bus events (fills) once per execute() call, so with
            // SysTick-sized coarse slices a whole read transaction completes
            // inside one slice and the guest consumes the PREVIOUS fill
            // (shift-by-one-transaction: BMP ID read FF, UT read the ID
            // bytes — facade doc prescribes small budgets around reads).
            // stepCoarseChunked caps its slice at 4096 while this is set.
            try { (this as any).f4I2cFine = withAssets.i2c.length > 0; } catch { /* ignore */ }
            // Virtual slaves (bus progress): the core stalls transactions
            // with no device attached, so attach the package's own devices
            // at the owned addresses — OLED pairs get oled, everything else
            // a regfile ACK-sink (RTC types: the regfile IS the read path —
            // no tap-slave spec shadows it; see above). Observer specs above
            // feed the real component models (AVR-adapter pattern, zero
            // patches).
            try {
                const oled = addrs.filter((a) => {
                    for (const inst of this.instances.values()) {
                        const t = String((inst as any)?.type || '').toLowerCase();
                        if ((t.includes('ssd1306') || t.includes('oled')) && this.busAddrOf(inst) === a) return true;
                    }
                    return false;
                });
                const sinks = addrs.filter((a) => !oled.includes(a));
                const ext = (withAssets.ext_devices && typeof withAssets.ext_devices === 'object')
                    ? withAssets.ext_devices : {};
                if (oled.length > 0) {
                    ext.oled = { i2c: 'I2C1', addr: oled[0] };
                }
                if (sinks.length > 0) {
                    // All tap addresses (was slice(0,4)): addresses past the
                    // cap had no attached device and the core NACKed the
                    // address outright (F4 sweep: BH1750/SHT31/ADS1115
                    // endTransmission=3 at 0x23/0x44/0x48).
                    ext.regfile = sinks.slice(0, 8).map((address) => ({
                        peripheral: 'I2C1', address, size: 256, init: [],
                    }));
                }
                withAssets.ext_devices = ext;
            } catch { /* devices never break boot */ }
        }
        let hasSpi = false;
        try {
            for (const [id, inst] of this.instances) {
                if (id === this.boardId) continue;
                if (typeof (inst as any)?.onSPIByte === 'function'
                    || typeof (inst as any)?.onSPIByteExchange === 'function') { hasSpi = true; break; }
            }
        } catch { /* ignore */ }
        // SD card in SPI mode: the engine answers synchronously via its
        // model-side device (ext_devices.spi_sd — the JS tap round-trip is
        // structurally one transfer late for CMD17 block reads). Attach the
        // model here (taps snapshot at init) and suppress the JS-side MISO
        // reply below (the bridge still feeds the component model so its
        // telemetry stays live; its bytes never reach the wire).
        // 16384 blocks = 8MB so CSD capacity decodes valid for SdFat init.
        try {
            for (const inst of this.instances.values()) {
                const t = String((inst as any)?.type || '').toLowerCase();
                if (t !== 'openhw-sd-card' && !t.includes('sd_card') && !t.includes('-sd')) continue;
                // CS net → board pin label (same discovery as the SPI
                // bridge below; the model gates on it like real silicon).
                let sdCs: string | null = null;
                try {
                    const pins: string[] = [];
                    try {
                        const p = (inst as any)?.pins;
                        if (p && typeof p === 'object') pins.push(...Object.keys(p));
                    } catch { /* ignore */ }
                    const cands = pins.filter((p) => /^(CS|CSN|NSS|SS|STE)$/i.test(String(p || '').trim()));
                    for (const cp of [...cands, 'CS']) {
                        try {
                            const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:${cp}`);
                            if (net === undefined) continue;
                            for (const [node, netId] of (this as any).pinToNet) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                sdCs = node.slice(sep + 1).toUpperCase();
                                break;
                            }
                        } catch { /* ignore */ }
                        if (sdCs) break;
                    }
                } catch { /* discovery never breaks boot */ }
                const ext = (withAssets.ext_devices && typeof withAssets.ext_devices === 'object')
                    ? withAssets.ext_devices : {};
                // cs:null (engine device always selected, as in the owner
                // test_spi_sd_arduino harness): with cs:<pin> the engine
                // device never answered SdFat's init sequence in-browser
                // (SD.begin hang after FS_READY, F4 sweep) even though the
                // same sketch passes engine-side. The JS bridge still
                // CS-gates model telemetry; the wire-level device ignores
                // CS edges it already tolerated in the owner harness.
                if (!ext.spi_sd) ext.spi_sd = [{ peripheral: 'SPI1', blocks: 8192, cs: null }];
                // FS image seed (prebuilt FAT16, HELLO.TXT): turns the
                // block device into a mountable volume for FS-level cells.
                try {
                    const img = (this as any).sdImageBytes;
                    if (img && img.length > 0 && (ext.spi_sd as any[])[0]) {
                        (ext.spi_sd as any[])[0].data = img;
                    }
                } catch { /* seed never breaks boot */ }
                withAssets.ext_devices = ext;
                // Wanted (not yet confirmed): loadFirmware confirms the
                // export exists and flips sdModelLive; onByte skips the
                // JS reply only then. Unconfirmed (old bytes) keeps the
                // legacy JS path — degraded reads, never a silent hang.
                (this as any).sdModelWanted = true;
                break;
            }
        } catch { /* sd attach never breaks boot */ }
        // TIM3 buzzer tap for PWM observe (PA6 = TIM3_CH1; the engine's
        // buzzer device reads freq/duty from the modeled timer regs —
        // CCR1, so channel-1 pins). Polled in drainUartOut into onPWM.
        // Read-only (no model writes); inert when firmware never enables
        // the timer.
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onPWM !== 'function') continue;
                if (typeof (inst as any)?.getPWMPinNames === 'function') continue;
                const ext = (withAssets.ext_devices && typeof withAssets.ext_devices === 'object')
                    ? withAssets.ext_devices : {};
                if (!ext.buzzer) ext.buzzer = { tim: 'TIM3' };
                withAssets.ext_devices = ext;
                break;
            }
        } catch { /* buzzer never breaks boot */ }
        if (hasSpi) {
            const br = createSPIBridge(bridgeCtx);
            let lastMs = -1e9;
            // CS discovery (generic): the engine only frames transfers
            // between CS edges (parseSpi needs the assert to enter the
            // transfer; without cs the byte stream is dropped). Trace each
            // SPI peripheral model's CS pin net to its board pin label.
            // One tap spec PER DISTINCT CS pin (shared bridge below gates
            // per-instance by its own CS level): the previous singleton
            // spec framed only the first device's window, starving every
            // other SPI device on the bus (F4 sweep spi1/spi2 batches:
            // Nokia/ILI/ST7735/ePaper received ~nothing).
            const csPins: string[] = [];
            try {
                for (const inst of this.instances.values()) {
                    if (typeof (inst as any)?.onSPIByte !== 'function'
                        && typeof (inst as any)?.onSPIByteExchange !== 'function') continue;
                    const pins: string[] = [];
                    try {
                        const p = (inst as any)?.pins;
                        if (p && typeof p === 'object') pins.push(...Object.keys(p));
                    } catch { /* ignore */ }
                    const cands = pins.filter((p) => /^(CS|CSN|NSS|SS|STE|SCE)$/i.test(String(p || '').trim()));
                    let found: string | null = null;
                    for (const cp of [...cands, 'CS', 'CSN', 'SCE']) {
                        try {
                            const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:${cp}`);
                            if (net === undefined) continue;
                            for (const [node, netId] of (this as any).pinToNet) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                found = node.slice(sep + 1).toUpperCase();
                                break;
                            }
                        } catch { /* ignore */ }
                        if (found) break;
                    }
                    if (found && !csPins.includes(found)) csPins.push(found);
                }
            } catch { /* discovery never breaks boot */ }
            const spiHandlers = {
                onTransfer: (_ch: string, _tx: number[], _rx: number[]) => {
                    // Frame close only: bytes already flowed per-byte
                    // through onByte below (single feed, no doubling).
                    void _ch; void _tx; void _rx;
                    try {
                        const nowMs = this.getSimulatedTimeMs();
                        if (nowMs - lastMs > 2.0) { try { br.frame(true); } catch { /* ignore */ } }
                        lastMs = nowMs;
                    } catch { /* transfer never breaks the tick */ }
                },
                onByte: (ch: string, byte: number, respond: (b: number) => void) => {
                    void ch;
                    // Full-duplex per byte: bridge feeds the model and the
                    // model's MISO response clocks back to the master.
                    // Also arms small-quanta stepping (see stepBudget) so
                    // drains interleave mid-transaction for MISO timing.
                    // Model-owned SD bypass: the engine's spi_sd answers
                    // synchronously in-transfer; a JS respond() would land
                    // one transfer late and poison the next transaction,
                    // so the bridge feeds telemetry only (no reply).
                    // Gated on confirmed attach (sdModelLive) — unconfirmed
                    // keeps the legacy JS path (degraded, never a hang).
                    try { (this as any).f4SpiHot = 4; } catch { /* ignore */ }
                    try {
                        const r = br.exchange(Number(byte) & 0xff, 0);
                        const live = (this as any).sdModelLive === true
                            && (this as any).sdModelWanted === true;
                        if (!live) { try { respond(r & 0xff); } catch { /* ignore */ } }
                    } catch { /* byte never breaks the tick */ }
                },
            };
            try { (this as any).f4SpiFine = true; } catch { /* ignore */ }
            withAssets.spi = (csPins.length ? csPins.slice(0, 8) : [null]).map((csPin) => ({
                peripheral: 'SPI1',
                ...(csPin ? { cs: csPin } : {}),
                onTransfer: spiHandlers.onTransfer,
                onByte: spiHandlers.onByte,
            }));
        }
        // Legacy composite Flipper SPI1 spec is skipped for real Flipper Zero firmware,
        // which drives ST756x on SPI2 (CS=PC11, DC=PB1) via ext_devices.st756x.
        if (this.chip !== 'stm32wb55') {
            try {
                const fzInst = this.instances.get(this.boardId) as any;
                if (fzInst && typeof fzInst.setDisplayDC === 'function' && typeof fzInst.onSPIByte === 'function') {
                    try { (this as any).f4SpiFine = true; } catch { /* ignore */ }
                    const fzSpiSpec = {
                        peripheral: 'SPI1',
                        cs: 'PA4',
                        onByte: (_ch: string, byte: number, respond: (b: number) => void) => {
                            try {
                                let isData = Boolean((this.pinStates as any)?.PB0);
                                try {
                                    const pb0 = (this.mcu as any)?.gpio?.pin?.('B', 0);
                                    if (pb0 && typeof pb0.read === 'function') isData = Boolean(pb0.read());
                                } catch { /* fallback to pinStates.PB0 */ }
                                fzInst.setDisplayDC(isData);
                                fzInst.onSPIByte(Number(byte) & 0xff);
                            } catch { /* ignore */ }
                            try { respond(0xff); } catch { /* ignore */ }
                        },
                    };
                    withAssets.spi = Array.isArray(withAssets.spi) ? [...withAssets.spi, fzSpiSpec] : [fzSpiSpec];
                }
            } catch { /* flipper spi spec never breaks boot */ }
        }
    }

    /** FSMC BANK1 8080-device handler (create-time tap): decodes RS
     *  from offset bit 17, collects post-RAMWR pixels (cap 64), answers
     *  RDDID reads with 0x9341. Read answers are pushed in event order. */
    private fsmcHandler(events: any, push: any): void {
        try {
            const st: any = ((this as any).f4Fsmc = (this as any).f4Fsmc || { lastCmd: -1, pixels: [] as number[], pushed: false });
            // Events arrive as a flat [hdr, value] word stream — a plain
            // Array or a Uint32Array from the wasm bindgen edge.
            let ev: number[];
            try {
                ev = Array.isArray(events) ? (events as number[]) : Array.from((events || []) as ArrayLike<number>);
            } catch { ev = []; }
            const answers: number[] = [];
            for (let i = 0; i + 1 < ev.length; i += 2) {
                const hdr = Number(ev[i]) >>> 0;
                const val = Number(ev[i + 1]) & 0xffff;
                const write = ((hdr >>> 31) & 1) === 1;
                const off = hdr & 0x3fffffff;
                if (write) {
                    if (off & (1 << 17)) {
                        if (st.lastCmd === 0x2c && st.pixels.length < 64) st.pixels.push(val);
                    } else {
                        st.lastCmd = val;
                    }
                } else {
                    answers.push(st.lastCmd === 0x04 ? 0x9341 : 0x0000);
                }
            }
            if (answers.length && typeof push === 'function') {
                try { push(answers); } catch { /* ignore */ }
            }
        } catch { /* handler never breaks stepping */ }
    }

    // ---- F4 one-wire (DHT22/DS18B20) fine stepping (P4 port) ----
    // Port of the F1 dhtFineEngaged/stepDhtFine/dhtPollInput design
    // (stm32f1-runner.ts 1068-1180 + 1246-1310), adapted: F4 GPIOA base
    // is 0x40020000 (+port*0x400), direction from MODER @+0x00 (2
    // bits/pin; output iff field != 00); periphRead exists on the F4
    // facade; accounting mirrors the SPI-hot 512-instr slices. Additive;
    // idle cost is one instance scan per tick when no DHT is present.
    /** Board steps per microsecond: F4 core clock per chip. */
    protected override cyclesPerMicrosecond(): number {
        try {
            const c = String((this as any).chip || '').toLowerCase();
            if (c.includes('gd32')) return 108;
            if (c.includes('103') || c.includes('maple')) return 72;
            if (c.includes('wb55')) return 64;
            if (c.includes('429')) return 180;
            if (c.includes('401')) return 84;
            if (c.includes('411')) return 100;
            return 168;
        } catch { return 168; }
    }

    /** True while any DHT-22 component has an active transaction
     * (WAKE negotiation, ACK, or bit send). The model exposes
     * isTransactionActive(); anything else never engages. */
    private dhtFineEngaged(): boolean {
        try {
            // Per-boot presence cache (f4DhtPresent): no one-wire model on
            // the board means no transaction can ever be active — skip the
            // instance scan (this gate also runs per SPI-hot slice).
            if ((this as any).f4DhtPresent === false) return false;
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.isTransactionActive === 'function'
                        && (inst as any).isTransactionActive()) return true;
                } catch { /* keep scanning */ }
            }
        } catch { /* gate never breaks stepping */ }
        return false;
    }

    /** Unified fine-stepping gate: while timing-sensitive models are on
     *  the board (I2C/SPI taps, PWMProtocol, OneWire, NeoPixel, USB host),
     *  coarse SysTick-sized slices quantize everything the facade drains
     *  per execute() call — I2C/SPI read fills land a transaction late
     *  (shift-by-one reads), DC/CS samples alias, sub-ms pulses (TM1637
     *  half-bits, HC-SR04 echo, DS18B20 slots, servo pulses) vanish.
     *  Presence is cached per boot (f4FinePresent, computed in
     *  loadFirmware's sink scan + tap-spec flags); the execute wrapper
     *  then slices at 512 instr (64 for NeoPixel bitbang) via
     *  stepDhtFine. Measured cost: ~3x wall on affected circuits only. */
    private f4FineEngaged(): boolean {
        try { return (this as any).f4FinePresent === true; } catch { return false; }
    }

    /** True while any one-wire model is on the board (even idle).
     * Gates coarse chunking for mid-tick WAKE detection; the fine gate
     * above decides slicing. */
    private dhtPresent(): boolean {
        try {
            const cached = (this as any).f4DhtPresent;
            if (cached === true) return true;
            if (cached === false) return false;
        } catch { /* fall through to the live scan */ }
        try {
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.isTransactionActive === 'function') return true;
                } catch { /* keep scanning */ }
            }
        } catch { /* gate never breaks stepping */ }
        return false;
    }

    /** Fine stepping for DHT transactions: 512-instr slices with
     * per-slice scheduler drain + GPIO poll, so release detection and
     * the model's ACK schedule meet the firmware's bit reads in the
     * same slot instead of quantizing to whole-tick batches.
     * Discipline mirrors F1 (retiredDelta): the facade reports the
     * CUMULATIVE instCount (verified in the vendored engine —
     * emulator.js accumulates `instCount += c`, zeroed only on reset),
     * so derive per-slice deltas via f4Delta; advance simCycleCount
     * per slice so the scheduler domain matches firmware timing 1:1,
     * then return ~0 so the base runLoop adds only its +1 floor
     * instead of double-counting the budget. */
    private stepDhtFine(budget: number, slice?: number): number {
        const effSlice = slice ?? 512;
        const mcu = (this as any).mcu;
        if (!mcu) return 0;
        let remaining = Math.max(1, Math.floor(budget));
        let guard = 0;
        const maxSlices = 4096;
        while (remaining > 0 && guard++ < maxSlices) {
            let s = Math.min(effSlice, remaining);
            try {
                const nt = this.nextScheduledTarget();
                if (nt !== null && nt > (this as any).simCycleCount) {
                    const toTarget = Math.floor(nt - (this as any).simCycleCount);
                    if (toTarget >= 32 && toTarget < s) s = toTarget;
                }
            } catch { /* targeting never breaks stepping */ }
            let r: any = null;
            try { r = mcu.execute(s); } catch { break; }
            // Delta discipline (see f4Delta): instCount is cumulative —
            // adding it raw per slice would inflate simCycleCount
            // quadratically and break every step-domain delay.
            const d = this.f4Delta(Number(r?.instCount), s);
            // F1 DHT22 active transaction: SysTick->VAL advances in CPU
            // cycles (~1.5x–2.0x per instruction on Cortex-M3), while
            // f4Delta returns retired instructions. Using instructions
            // alone makes delayMicroseconds(55) finish in ~28us of
            // simCycleCount — ~1.6us BEFORE DHT22's 30us ACK LOW —
            // causing DHT::read() to treat ACK LOW/HIGH as a leading '0'
            // bit (right-shifting 24.00/50.00 -> 12.00/25.00, cksum 0xE5->0x72).
            let stepCycles = d;
            if (this.isF1Chip() && typeof mcu.periphRead === 'function') {
                try {
                    if (this.dhtFineEngaged()) {
                        const csr = mcu.periphRead(0xE000E010, 4) >>> 0;
                        const load = mcu.periphRead(0xE000E014, 4) >>> 0;
                        const val = mcu.periphRead(0xE000E018, 4) >>> 0;
                        const prevVal = (this as any)._f1DhtSysTickVal;
                        if ((csr & 1) && load > 0) {
                            if (typeof prevVal === 'number' && prevVal <= load) {
                                const tickDelta = prevVal >= val
                                    ? (prevVal - val)
                                    : (load + 1 + prevVal - val);
                                if (tickDelta >= d && tickDelta <= d * 4) {
                                    stepCycles = tickDelta;
                                }
                            }
                            (this as any)._f1DhtSysTickVal = val;
                        } else {
                            (this as any)._f1DhtSysTickVal = undefined;
                        }
                    } else {
                        (this as any)._f1DhtSysTickVal = undefined;
                    }
                } catch { /* fall back to instruction delta */ }
            }
            try { (this as any).simCycleCount += stepCycles; } catch { /* ignore */ }
            try { (this as any).drainDueCallbacks(); } catch { /* scheduler never breaks the tick */ }
            try { (this as any).pollGpioBidirectional(); } catch { /* poll never breaks the tick */ }
            remaining -= s;
            if (r?.stopped) break;
        }
        if (remaining > 0 && guard >= maxSlices) {
            // Unreachable in practice (budgets cap at 1M < 4096 slices);
            // still difference through f4Delta so the rebase cursor stays
            // continuous (F1 fallback parity — no simCycleCount add there).
            try {
                const r3 = mcu.execute(remaining);
                this.f4Delta(Number(r3?.instCount), remaining);
            } catch { /* ignore */ }
        }
        return 0;
    }

    /** SysTick-paced coarse chunking (pace breakthrough 2026-10-10).
     *  The model delivers at most ONE SysTick ISR per execute() call
     *  (nvic maybe_set_systick_intr_pending sets a single pending bit per
     *  system tick; INSTRUCTION_COUNT only decides *whether* it fires).
     *  One ~1M-instr call per 8ms tick capped guest time at ~49 ISRs/s
     *  wall no matter how fast the core ran (measured: 45 guest-ms/s at
     *  81 MIPS in-execute) — and the LOAD divider could never help (one
     *  pending bit per call either way: proven inert). Splitting the same
     *  budget into ~LOAD-sized slices gives each slice its own SysTick:
     *  identical instructions retired, N× the guest-ms rate, ~10µs of
     *  facade overhead per extra slice. Slice tracks the live LOAD
     *  (+64 margin; the strict `delta > period` needs it) so guest
     *  reconfiguration and the tickMHz rewrite stay correct; clamped to
     *  keep call counts sane. Returns the summed delta (base adds it once,
     *  exactly like the old single-call path). */
    private stepCoarseChunked(total: number): number {
        const mcu = (this as any).mcu;
        if (!mcu) return 0;
        let slice = 524288;
        try {
            const emu = (this as any).mcu;
            if (emu && typeof emu.periphRead === 'function') {
                const csr = emu.periphRead(0xE000E010, 4) >>> 0;
                const load = emu.periphRead(0xE000E014, 4) >>> 0;
                if ((csr & 1) && (load & 0xffffff) > 0) {
                    // +64 covers the strict `delta > period` with room for
                    // short slices; a short slice (WFI/fault) only shifts
                    // phase — the deficit accumulates and fires next slice.
                    // min() with total/7 keeps the call count at ~7 even
                    // when the guest runs a slow SysTick (fewer fires then,
                    // correctly — the guest asked for them). One period per
                    // slice is load-bearing: two-period slices lost SysTick
                    // time whenever execution fell back to the interpreter
                    // (measured: guest millis halved with tb=off).
                    const want = (load & 0xffffff) + 64;
                    const even = Math.ceil(total / 7);
                    slice = Math.min(524288, Math.max(8192, Math.min(want, even)));
                }
            }
        } catch { /* default slice stands */ }
        // I2C tap reads need small budgets (see buildBusSpecs): fills land
        // per execute() call, so coarse slices shift every read by one
        // transaction. 4096 keeps SysTick delivery (engine accumulates
        // instCount across calls) at ~40% facade overhead worst-case,
        // paid only on boots with tap-served I2C devices.
        try { if ((this as any).f4I2cFine && !(this as any).f4I2cBusy) slice = Math.min(slice, 32768); else if ((this as any).f4I2cFine) slice = Math.min(slice, this.isF1Chip() ? 16384 : 4096); } catch { /* ignore */ }
        let done = 0;
        let remaining = Math.max(1, Math.floor(total));
        let guard = 0;
        // 256 slices × 8192 min-slice = 2M ≥ any capped budget: fast-
        // SysTick guests (tiny LOAD → tiny slices) never truncate.
        while (remaining > 0 && guard++ < 256) {
            const c = Math.min(slice, remaining);
            let r: any = null;
            try { r = mcu.execute(c); } catch { break; }
            done += this.f4Delta(Number(r?.instCount), c);
            remaining -= c;
            if (r?.stopped) break;
        }
        return done;
    }

    /**
     * Base poll + release detection for bidirectional one-wire nets.
     * The engine's gpio change hooks fire on OUTPUT writes only, so a
     * firmware release to INPUT (DHT wake release → pull-up HIGH)
     * never publishes — the model would wait in WAKE_WAIT forever.
     * dhtPollInput() detects the release via the MODER bits and
     * emulates the pull-up the engine omits. Runs every tick via the
     * base runLoop and every slice via stepDhtFine; same-level dedup
     * keeps it a no-op when nothing moved.
     */
    protected override pollGpioBidirectional(): void {
        try { super.pollGpioBidirectional(); } catch { /* never break the tick */ }
        try { this.dhtPollInput(); } catch { /* poll never breaks the tick */ }
    }

    private isF1Chip(): boolean {
        const c = String((this as any).chip || '').toLowerCase();
        return c.includes('103') || c.includes('maple') || c.includes('gd32');
    }

    /** GPIO output-mode check supporting both F1 (CRL/CRH @0x40010800) and F4/WB55 (MODER @0x40020000). */
    private gpioPinIsOutput(pinId: string): boolean | null {
        try {
            const raw = String(pinId || '').toUpperCase();
            const m = raw.match(/^P?([A-K])(\d{1,2})$/);
            if (!m) return null;
            const port = m[1], n = Number(m[2]);
            const emu = (this as any).mcu;
            if (!emu || typeof emu.periphRead !== 'function') return null;
            if (this.isF1Chip()) {
                const base = 0x40010800 + (port.charCodeAt(0) - 65) * 0x400;
                const cr = emu.periphRead(base + (n >= 8 ? 0x04 : 0x00), 4) >>> 0;
                return ((cr >>> ((n & 7) * 4)) & 0x3) !== 0;
            }
            const base = 0x40020000 + (port.charCodeAt(0) - 65) * 0x400;
            const moder = emu.periphRead(base + 0x00, 4) >>> 0;
            return ((moder >>> (n * 2)) & 0x3) !== 0;
        } catch { return null; }
    }

    /** Sample one-wire model drive on board pins netted to it and
     * publish edges the output-only change hooks miss (see above).
     * MODE-aware bus policy: while the firmware holds the pin as
     * OUTPUT, ODR-drive polling feeds the model (hooks are one-shot); once
     * firmware releases to INPUT, the runner IS the pull-up: push HIGH
     * while the model idles, or the model's driven level while it
     * drives (_drivingBus), and publish changes so the model sees
     * release + ACK edges. */
    private dhtPollInput(): void {
        if (!(this as any).mcu) return;
        // No one-wire model on this boot: the scan below would find
        // nothing — return on the cached flag (one property read).
        if ((this as any).f4DhtPresent === false) return;
        for (const [id, inst] of (this as any).instances) {
            let bidi = false;
            try { bidi = typeof (inst as any)?.isTransactionActive === 'function' || typeof (inst as any)?.onOneWireReset === 'function'; } catch { bidi = false; }
            if (!bidi) continue;
            let modelDriving = false;
            let modelHigh = true;
            try {
                modelDriving = !!(inst as any)?._drivingBus;
                const lv = Number((inst as any)?._lastDrivenVoltage);
                if (Number.isFinite(lv)) modelHigh = lv > 1.8;
            } catch { /* fall through to pull-up */ }
            for (const cPin of ['DATA', 'SDA', 'DQ']) {
                const net = (this as any).pinToNet.get(`${id}:${cPin}`);
                if (net === undefined) continue;
                for (const [node, netId] of (this as any).pinToNet) {
                    if (netId !== net) continue;
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    if (node.slice(0, sep) !== (this as any).boardId) continue;
                    const bPin = node.slice(sep + 1);
                    const raw = String(bPin || '').toUpperCase();
                    const mm = raw.match(/^P?([A-K])(\d{1,2})$/);
                    if (!mm) continue;
                    // Input mode → firmware released the bus (supports F1 CRL/CRH & F4 MODER).
                    const isOut = this.gpioPinIsOutput(bPin);
                    if (isOut === null) continue;
                    const inputMode = !isOut;
                    if (!inputMode) {
                        // OUTPUT: firmware drives the bus (e.g. the DHT
                        // WAKE LOW). The engine gpio hooks are one-shot
                        // (fire once per pin, then die), so poll ODR and
                        // feed the model directly — otherwise WAKE never
                        // arrives and reads stay NaN. Change-fed only.
                        try {
                            const emu = (this as any).mcu;
                            if (emu && typeof emu.periphRead === 'function') {
                                const isF1 = this.isF1Chip();
                                const base = (isF1 ? 0x40010800 : 0x40020000) + (mm[1].charCodeAt(0) - 65) * 0x400;
                                const odr = emu.periphRead(base + (isF1 ? 0x0c : 0x14), 4) >>> 0;
                                const low = ((odr >>> Number(mm[2])) & 1) === 0;
                                const key = `dht:${id}:${cPin}`;
                                const cache = ((this as any).f4DhtDrive = (this as any).f4DhtDrive || {});
                                if (cache[key] !== low) {
                                    cache[key] = low;
                                    try { (inst as any).setPinVoltage?.(cPin, low ? 0 : 3.3); } catch { /* ignore */ }
                                    try { (inst as any).onPinStateChange?.(cPin, !low, Math.floor((this as any).simCycleCount || 0)); } catch { /* ignore */ }
                                    try { (this as any).engine.setGpioInput?.(bPin, !low); } catch { /* ignore */ }
                                    // Sync the published level: the direct
                                    // feed above bypasses publishGpio, so
                                    // pinStates kept the stale HIGH and the
                                    // INPUT-branch release publish below
                                    // (deduped on pinStates) never reached
                                    // the model — DHT stuck in WAKE_WAIT,
                                    // release HIGH never logged (proven by
                                    // DHT_LOG trace, 2026-12-10).
                                    (this as any).pinStates[bPin] = !low;
                                }
                            }
                        } catch { /* drive poll never breaks the tick */ }
                        continue;
                    }
                    const high = modelDriving ? modelHigh : true; // idle pull-up
                    try { (this as any).engine.setGpioInput?.(bPin, high); } catch { /* ignore */ }
                    if ((this as any).pinStates[bPin] !== !!high) {
                        try { (this as any).publishGpio(bPin, !!high); } catch { /* ignore */ }
                    }
                    // Release resets the OUTPUT-drive cache: without this
                    // the next WAKE LOW looks unchanged (cache still
                    // low=true from the previous transaction, whose
                    // release went through this INPUT branch) and is
                    // never fed — every read after the first stayed NaN
                    // (proven 2026-12-10: first DHT_READ 24.00/50.01,
                    // all later reads nan).
                    try {
                        const cache = ((this as any).f4DhtDrive = (this as any).f4DhtDrive || {});
                        cache[`dht:${id}:${cPin}`] = false;
                    } catch { /* cache reset never breaks the tick */ }
                }
            }
        }
    }

    /** F4 delta contract: the facade reports CUMULATIVE instCount (zeroed
     *  only on reset), so every execute() return must be differenced before
     *  it reaches the base simCycleCount — otherwise the pace pill climbs
     *  without bound. Same discipline as F1 retiredDelta. */
    private f4LastAbs = -1;
    private f4Delta(abs: number, fallback: number): number {
        const a = Math.floor(Number(abs));
        const fb = Math.max(1, Math.floor(Number(fallback)) || 1);
        if (Number.isFinite(a) && a >= 0 && this.f4LastAbs >= 0 && a >= this.f4LastAbs) {
            const d = a - this.f4LastAbs;
            this.f4LastAbs = a;
            return Math.max(1, d);
        }
        if (Number.isFinite(a) && a >= 0) this.f4LastAbs = a;
        return fb;
    }

    /** Per-boot cached component ref (built in loadFirmware next to the
     *  ADC cache): drains must not scan the instance map every 8ms.
     *  Falls back to a live scan when the cache is absent (pre-boot),
     *  so the resolved sink is identical either way. */
    private f4Sink(kind: 'ltdc' | 'usb'): any {
        try {
            const s = (this as any).f4Sinks;
            if (s && s[kind] !== undefined) return s[kind] || null;
        } catch { /* fall through to the live scan */ }
        try {
            for (const inst of this.instances.values()) {
                try {
                    const t = String((inst as any)?.type || '').toLowerCase();
                    if (kind === 'ltdc' && t === 'openhw-ltdc-display') return inst;
                    if (kind === 'usb' && t === 'openhw-usb-device') return inst;
                } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
        return null;
    }

    /** Native→JS RTC mirror (see buildBusSpecs served-partition):
     *  model-served read addresses have no tap-slave spec (it would shadow
     *  the native regfile), so the JS RTC model never sees guest writes.
     *  Poll the native regfile and rebase the JS clock on change; the JS
     *  clock then ticks live from the guest-set time. Idle cost is one
     *  property read when no RTC mirror is cached. */
    private drainRtc(): void {
        try {
            const inst = (this as any).f4RtcMirror;
            if (!inst || typeof inst.onI2CWriteRegister !== 'function') return;
            const mcu = (this as any).mcu;
            const rg = mcu?.regfileGet;
            if (!mcu || typeof rg !== 'function') return;
            const regs: number[] = [];
            for (let o = 0; o < 7; o++) {
                try { regs.push(Number(rg.call(mcu, 'I2C1', o)) & 0xff); } catch { return; }
            }
            const key = regs.join(',');
            if ((this as any).f4RtcKey === key) return;
            (this as any).f4RtcKey = key;
            try { inst.onI2CWriteRegister(0, regs); } catch { /* ignore */ }
        } catch { /* mirror never breaks the drain */ }
    }

    /** Push OS entropy words into the engine RNG pool (see boot seed).
     *  No-op when the facade lacks the binding (older bundles). */
    private f4SeedRng(n: number): void {
        try {
            const mcu = (this as any).mcu;
            if (!mcu || typeof mcu.rngSeedEntropy !== 'function') return;
            const count = Math.max(1, Math.min(64, Math.floor(n) || 0));
            let words: number[] = [];
            try {
                const arr = new Uint32Array(count);
                (globalThis as any)?.crypto?.getRandomValues?.(arr);
                words = Array.from(arr);
                if (words.every((w) => w === 0)) throw new Error('no crypto entropy');
            } catch {
                words = [];
                for (let i = 0; i < count; i++) {
                    words.push(Math.floor(Math.random() * 0x100000000) >>> 0);
                }
            }
            mcu.rngSeedEntropy(words);
        } catch { /* seed never breaks stepping */ }
    }

    /** Per-boot cached PWM listener list (same predicates as the former
     *  per-drain scan): instances are static per boot, so the drain only
     *  walks the listeners instead of every instance. */
    private f4PwmListeners(): any[] {
        try {
            const cached = (this as any).f4PwmInsts;
            if (Array.isArray(cached)) return cached;
        } catch { /* fall through to the live scan */ }
        const out: any[] = [];
        try {
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.onPWM !== 'function') continue;
                    if (typeof (inst as any)?.getPWMPinNames === 'function') continue;
                    out.push(inst);
                } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
        return out;
    }

    /** Per-boot ADC net cache: nets never change mid-run, so resolve the
     *  board-pin nets + off-board drivers + rail targets + 3V3 nets once
     *  instead of scanning pinToNet (O(N²) string slicing) on every 8ms
     *  drain. Rebuilt every loadFirmware; the drain below only walks it. */
    private buildAdcCache(): void {
        try {
            const pins = ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7',
                'PB0', 'PB1', 'PC0', 'PC1', 'PC2', 'PC3', 'PC4', 'PC5'];
            const chFor: Record<string, number> = {
                PA0: 0, PA1: 1, PA2: 2, PA3: 3, PA4: 4, PA5: 5, PA6: 6, PA7: 7,
                PB0: 8, PB1: 9, PC0: 10, PC1: 11, PC2: 12, PC3: 13, PC4: 14, PC5: 15,
            };
            const boardNetOf = new Map<string, number | undefined>();
            const boardPinsOnNet = new Map<number, Set<string>>();
            const driversOnNet = new Map<number, Array<{ inst: any; pin: string }>>();
            const netsWith3V3 = new Set<number>();
            for (const pin of pins) boardNetOf.set(pin, undefined);
            for (const [node, netId] of (this.pinToNet as Map<string, number>)) {
                try {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    const id = node.slice(0, sep);
                    const pn = node.slice(sep + 1);
                    const up = pn.toUpperCase();
                    if (id === this.boardId) {
                        if (boardNetOf.has(up)) boardNetOf.set(up, netId);
                        let set = boardPinsOnNet.get(netId);
                        if (!set) { set = new Set(); boardPinsOnNet.set(netId, set); }
                        set.add(up);
                        if (/3V3/i.test(pn)) netsWith3V3.add(netId);
                    } else {
                        const inst = this.instances.get(id);
                        if (!inst) continue;
                        let arr = driversOnNet.get(netId);
                        if (!arr) { arr = []; driversOnNet.set(netId, arr); }
                        arr.push({ inst, pin: pn });
                    }
                } catch { /* one node never breaks the cache */ }
            }
            const pinRecs = pins.map((pin) => ({ pin, ch: chFor[pin], netId: boardNetOf.get(pin) }));
            const rails: Array<{ inst: any; nm: string; netId: number | undefined }> = [];
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.getPinVoltage !== 'function') continue;
                    for (const nm of ['VCC', '1']) {
                        try {
                            const key = `${(inst as any)?.id}:${nm}`;
                            rails.push({ inst, nm, netId: (this.pinToNet as Map<string, number>).get(key) });
                        } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
            (this as any).f4AdcCache = { pins: pinRecs, driversOnNet, boardPinsOnNet, netsWith3V3, rails };
        } catch { try { (this as any).f4AdcCache = null; } catch { /* ignore */ } }
    }

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { chip?: string; sessionId?: string; gatewayUrl?: string } = {},
    ) {
        super(hexData, componentsDef, wiresDef, onStateUpdate, options);
        // Chip map: F401/F411/F407/F407VE/F429 package table (default
        // stm32f407 Discovery). Attr / option wins; board TYPE implies the
        // chip when absent (openhw-stm32f429 → stm32f429, …).
        const optChip = String((options as any)?.chip || '');
        const typeStr = String((options as any)?.boardType || '');
        this.chip = (/^[a-z0-9_+-]+$/i.test(optChip) && optChip ? optChip : f4ChipForType(typeStr)).toLowerCase();
        if (f4SerialUsart(this.chip) === 2) {
            this.uartTxPins = [...F4_UART2_TX, ...F4_UART_TX];
            this.uartRxPins = [...F4_UART2_RX, ...F4_UART_RX];
        }
        try { this.snapshotCompAttrs(componentsDef); } catch { /* never breaks construction */ }
        // Unified-gateway Ethernet (F407/F429 only — F401/F411 have no
        // ETH silicon): TX tap rides create-time onTx, RX via ethInject,
        // link driven up at boot. Room = run sessionId (same-run LAN) or
        // boardId fallback (isolated).
        try { this.netSessionId = String((options as any)?.sessionId || '').trim(); } catch { this.netSessionId = ''; }
        try { this.netGatewayUrl = String((options as any)?.gatewayUrl || '').trim(); } catch { this.netGatewayUrl = ''; }
        void this.boot('openhw-stm32f4');
    }

    /** Phase 2 glue: ComponentContext over this runner's EngineAdapter.
     *  Not handed to components yet (Phase 3 init(ctx)); legacy handles
     *  remain base-installed meanwhile. peers() casts the live instance
     *  map (BaseComponent becomes the IComponent reference impl in Phase 3). */
    public componentContextFor(compId: string): ComponentContext {
        const adapter = this.engineAdapter;
        const id = String(compId || '');
        try {
            // Glue (netOf/peers/rng/setSeed) from the base adapter's factory —
            // identical semantics to every other ARM runner — with this
            // runner's adapter swapped in as the engine surface.
            const baseCtx = this.getEngineAdapter().contextFor(id);
            return {
                engine: adapter,
                netOf: baseCtx.netOf,
                peers: baseCtx.peers,
                rng: baseCtx.rng,
                setSeed: (seed: number) => adapter.setSeed(seed),
            };
        } catch {
            return {
                engine: adapter,
                netOf: (pinId: string): string | null => {
                    try { return this.boardPinForComponentPin(id, String(pinId)); } catch { return null; }
                },
                peers: () => Array.from(this.instances.values()) as unknown as IComponent[],
                rng: () => adapter.rng(),
                setSeed: (seed: number) => adapter.setSeed(seed),
            };
        }
    }

    /** Phase 2 determinism seam: reseed this runner's adapter PRNG (and the
     *  engine RNG pool, when exposed) — catalog §9.7. */
    public setSeed(seed: number): void { this.engineAdapter.setSeed(seed); }
    /** Next seeded-PRNG draw in [0,1) from this runner's adapter. */
    public rng(): number { return this.engineAdapter.rng(); }

    /** True when this chip has Ethernet silicon (F407 family + F429). */
    private get f4EthCapable(): boolean {
        const c = String(this.chip || '').toLowerCase();
        return c.includes('407') || c.includes('429');
    }

    private makeEngine() {
        const self = this;
        const txQueue: number[] = [];
        const gpioUnsubs: Array<() => void> = [];
        return {
            async loadFirmware(firmware: string, _boardType: string) {
                // Browser-safe: vendored facade under public/vendor (the
                // package entry uses node:fs; the worker can't bundle it).
                // importEngine resolves the STM32F1-style subpath when the
                // bundler allows it, else the /vendor URL at runtime.
                const engineMod: any = await importEngine(
                    'stm32f4-emu/site/stm32f4.js',
                    '/vendor/board-engines/stm32f4-emu/site/stm32f4.js',
                );
                const bindingsMod: any = await importEngine(
                    'stm32f4-emu/site/vendor/stm32_periph_wasm.js',
                    '/vendor/board-engines/stm32f4-emu/site/vendor/stm32_periph_wasm.js',
                );
                const { STM32F4 } = engineMod ?? {};
                // Bindings: the wasm-bindgen glue is a NAMESPACE import
                // (`import * as bindings`, like cli.mjs/index.mjs) — NOT
                // .default (that's just the __wbg_init fn; init_svd lives on
                // the namespace and only materializes after init).
                const bindings = bindingsMod;
                // Model-side SD handshake: confirm the export exists on the
                // served bundle before onByte suppresses JS replies (old
                // bytes without it would hang the core on RXNE forever).
                try { (self as any).sdModelWanted = false;
                    (self as any).sdModelLive =
                        typeof (bindingsMod as any)?.add_spi_sd_card === 'function';
                } catch { try { (self as any).sdModelLive = false; } catch { /* ignore */ } }
                if (!STM32F4) {
                    console.warn('[Stm32f4Runner] engine unavailable (test env?) — idle.');
                    return;
                }
                // Fetch SVD + wasm bytes from public/ so the facade never
                // touches the filesystem. SVD is per-chip (vendored 401/407/
                // 411/429; 407ve shares the 407 SVD); the root copy is the
                // F407 fallback when the per-chip asset is missing.
                let svdXml: string | undefined;
                let wasmBytes: Uint8Array | undefined;
                const svdName = f4SvdFor(self.chip);
                const svdUrl = svdName === 'stm32wb55xx.svd' && wb55SvdUrl
                    ? wb55SvdUrl
                    : (svdName === 'stm32f103cb.svd' && f103SvdUrl
                        ? f103SvdUrl
                        : `/vendor/board-engines/stm32f4-emu/site/vendor/${svdName}`);
                try {
                    const [svdRes, wasmRes] = await Promise.all([
                        fetch(svdUrl).catch(() => null),
                        fetch(f4WasmUrl || '/wasm/stm32_periph_wasm_bg.wasm').catch(() => null),
                    ]);
                    let res = svdRes && svdRes.ok ? svdRes : null;
                    if (!res) {
                        try { const fb = await fetch(`/vendor/${svdName}`).catch(() => null); if (fb && fb.ok) res = fb; } catch { /* ignore */ }
                    }
                    if (!res) {
                        try { const fb = await fetch('/vendor/stm32f407.svd').catch(() => null); if (fb && fb.ok) res = fb; } catch { /* ignore */ }
                    }
                    if (res) svdXml = await res.text();
                    if (wasmRes && wasmRes.ok) wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
                } catch { /* facade falls back to bundled resolution */ }
                // STM32F4._create(opts): opts.bindings defaults null (fine —
                // the emulator inits wasm via bindings.default(wasmInit)),
                // opts.svdXml wins over the node:fs fallback.
                // uartAddr (package site/emulator.js opt, default USART1
                // 0x40011000): Arduino Serial on Disco F407VG is USART2
                // (0x40004400, package site/app.js + test_arduino_boards.mjs).
                // Passing it makes uart_rx_byte injection (sendUart /
                // Serial RX in the monitor) hit the firmware's own port;
                // TX capture stays global (get_uart_output → usart1.onData).
                // enable_irqs (package opt, default false): REQUIRED for
                // Arduino Serial TX to reach the shared buffer at all —
                // probed live in the source repo: without it gotLen=0 even
                // with the right uartAddr; with it HELLO_F4A flows (matches
                // the package's own test_arduino_boards.mjs which passes
                // enable_irqs:true for every Arduino board row).
                const fzInstPre = self.instances.get(self.boardId) as any;
                const isFlipper = self.chip === 'stm32wb55' && (
                    String(fzInstPre?.type || '').toLowerCase().includes('flipper')
                    || typeof fzInstPre?.getDisplay === 'function'
                );
                const withAssets: any = {
                    chip: self.chip, bindings,
                    uart_addr: isFlipper ? 0x48008000 : (f4SerialUsart(self.chip) === 2 ? 0x40004400 : 0x40011000),
                    enable_irqs: true,
                };
                // Translated-block execution: the owner build's general
                // speed win (loop regions run as compiled WASM instead of
                // interpreted; page MIPS ~95 -> ~170 with the 600 gate).
                // Default ON; Flipper Zero requires tb=false per flipper.js:616
                // (TB corrupts/stalls FreeRTOS run phase).
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const tbAttr = String((battrs as any)?.tb ?? '').toLowerCase();
                    const tbOff = isFlipper || tbAttr === 'off' || tbAttr === '0' || tbAttr === 'false';
                    if (!tbOff) {
                        withAssets.tb = true;
                        withAssets.tbMinRun = 600;
                    } else if (isFlipper) {
                        withAssets.tb = false;
                    }
                } catch { /* tb flag never breaks boot */ }
                // SDIO card bind (native SDIO cell): board attr sdio=true
                // (or block count) binds an erased card image AFTER init
                // (silicon boots slot-empty by default — never bind
                // unconditionally). Mirrors the facade sdioBlocks sugar.
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const sd = (battrs as any)?.sdio;
                    const n = sd === true ? 16 : Math.floor(Number(sd) || 0);
                    if (n > 0) withAssets.sdioBlocks = Math.min(1024, n);
                } catch { /* card bind never breaks boot */ }
                if (svdXml) withAssets.svdXml = svdXml;
                if (wasmBytes) withAssets.wasmInit = wasmBytes;
                // SD FAT image: fetch the prebuilt FAT16 image when an SD
                // card is on the bus (buildBusSpecs attaches spi_sd with
                // cfg.data). Read-only FS cell asserts the preset file.
                try {
                    let wantSd = false;
                    try {
                        for (const inst of self.instances.values()) {
                            const t = String((inst as any)?.type || '').toLowerCase();
                            if (t === 'openhw-sd-card' || t.includes('sd_card') || t.includes('-sd')) { wantSd = true; break; }
                        }
                    } catch { /* ignore */ }
                    if (wantSd) {
                        const r = await fetch('/firmware/sd/fat16.img').catch(() => null);
                        if (r && r.ok) {
                            (self as any).sdImageBytes = new Uint8Array(await r.arrayBuffer());
                        }
                    }
                } catch { /* sd image never breaks boot */ }
                // I2C/SPI device specs (runner-owned bridges via
                // bus-bridge.ts, AVR-adapter pattern). One spec per owned
                // slave address on the default bus (Wire=I2C1,
                // SPI displays typically SPI1); the core routes each
                // transaction to its address-matched spec queue.
                try {
                    self.buildBusSpecs(withAssets);
                } catch { /* bridges never break boot */ }
                // ETH IRQ delivery (create-time): IRQ-driven guests
                // (eth_dhcp/eth_test: ETH_IRQHandler owns its flags) need
                // irq_eth so RX raises IRQ61; polling firmware (eth_http)
                // needs it off. Opt in via board attr ethIrq=on (default
                // off so all existing cells are unaffected).
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const ethIrqAttr = String((battrs as any)?.ethIrq ?? '').toLowerCase();
                    const wantIrq = (ethIrqAttr === 'on' || ethIrqAttr === '1' || ethIrqAttr === 'true');
                    if (wantIrq && /407|429/.test(String(self.chip || ''))) {
                        (withAssets as any).irq_eth = true;
                    }
                } catch { /* irq flag never breaks boot */ }
                // Ethernet TX tap (create-time only — the facade passes
                // onTx through to createEmulator; there is no post-create
                // hook). Frames queue for the per-drain gateway pump.
                // Queued only while the link exists (set at boot below).
                try {
                    (withAssets as any).onTx = (frame: any) => {
                        try {
                            if (!self.netLink || !frame) return;
                            const u8 = frame instanceof Uint8Array ? frame.slice() : new Uint8Array(frame);
                            if (u8.length < 14 || u8.length > 1600) return;
                            self.netTx.push(u8);
                            if (self.netTx.length > 256) self.netTx.shift();
                        } catch { /* tap never breaks the sim */ }
                    };
                } catch { /* tap never breaks boot */ }
                // Display-cell observation binds (DCMI/QSPI/FSMC): an
                // openhw-ltdc-display sink with a `cell` attr selects which
                // engine source feeds it. All three binds are create-time
                // (same rule as the package SPI/FSMC taps + the
                // qspiImage/cameraFrame sugars) and idle when no sink asks.
                // Per-boot cell state resets here (drains only run post-boot).
                try {
                    delete (self as any).f4Dcmi; delete (self as any).f4Qspi;
                    delete (self as any).f4Fsmc; delete (self as any).f4SaiDone; delete (self as any).f4SaiAcc;
                    delete (self as any).f4TickDiv; delete (self as any).f4TickRaw; delete (self as any).f4TickApplied;
                    delete (self as any).f4LastAbs;
                    delete (self as any).f4Sinks; delete (self as any).f4PwmInsts; delete (self as any).f4DhtPresent;
                    delete (self as any).f4FinePresent; delete (self as any).f4NeoPresent;
                    delete (self as any).f4SpiFine; delete (self as any).f4I2cFine; delete (self as any).f4I2cBusy;
                    delete (self as any).f4RtcMirror; delete (self as any).f4RtcKey; delete (self as any).f4DhtDrive;
                    delete (self as any)._f1DhtSysTickVal;
                    delete (self as any).f4SaiTick;
                    delete (self as any).f4NeedsLevel; delete (self as any).f4AdcLast; delete (self as any).f4DrainCount;
                    let cell = '';
                    for (const inst of self.instances.values()) {
                        try {
                            if (String((inst as any)?.type || '').toLowerCase() === 'openhw-ltdc-display') {
                                cell = String((self.compAttrById?.get?.((inst as any)?.id) as any)?.cell || '').toLowerCase();
                                break;
                            }
                        } catch { /* ignore */ }
                    }
                    (self as any).f4Cell = cell;
                    if (cell === 'dcmi') {
                        withAssets.cameraFrame = { width: 4, height: 4, pixels: f4DcmiPattern() };
                    } else if (cell === 'qspi') {
                        withAssets.qspiImage = f4QspiImage();
                    } else if (cell === 'fsmc') {
                        const ed: any = (withAssets.ext_devices = withAssets.ext_devices || {});
                        const devs: any[] = (ed.fsmcDevices = ed.fsmcDevices || []);
                        devs.push({
                            bank: 0,
                            handler: (events: any, push: any) => {
                                try { self.fsmcHandler(events, push); } catch { /* ignore */ }
                            },
                        });
                    }
                    // SAI speaker ring: observation plumbing only (no silicon
                    // state), always on — the drain side only looks when the
                    // capture FIFO is non-empty, so idle cost is one status
                    // read per drain.
                    try {
                        const ed2: any = (withAssets.ext_devices = withAssets.ext_devices || {});
                        if (ed2.speaker === undefined) ed2.speaker = true;
                    } catch { /* ignore */ }
                    // Sink refs: instances are static per boot — resolve once
                    // so drains never scan the instance map (LTDC + USB +
                    // cell sinks, PWM listeners, one-wire presence).
                    try {
                        let ltdcSink: any = null, usbSink: any = null, rtcMirror: any = null;
                        const pwmInsts: any[] = [];
                        let dhtPresent = false;
                        // Unified fine-stepping presence (see f4FineEngaged):
                        // any timing-sensitive model class on the board.
                        let finePresent = false;
                        let neoPresent = false;
                        const boardWiredComps = new Set<string>();
                        try {
                            const p2n = (self as any).pinToNet as Map<string, number> | undefined;
                            const bid = String((self as any).boardId || '');
                            if (p2n && bid) {
                                const boardNets = new Set<number>();
                                for (const [node, netId] of p2n) {
                                    const sep = node.indexOf(':');
                                    if (sep >= 0 && node.slice(0, sep) === bid) boardNets.add(netId);
                                }
                                if (boardNets.size > 0) {
                                    for (const [node, netId] of p2n) {
                                        if (!boardNets.has(netId)) continue;
                                        const sep = node.indexOf(':');
                                        if (sep < 0) continue;
                                        const owner = node.slice(0, sep);
                                        if (owner && owner !== bid) boardWiredComps.add(owner);
                                    }
                                }
                            }
                        } catch { /* fallback: keep set empty */ }
                        for (const [instId, inst] of self.instances.entries()) {
                            try {
                                const t = String((inst as any)?.type || '').toLowerCase();
                                const cid = String(instId || (inst as any)?.id || '');
                                const compWired = cid ? boardWiredComps.has(cid) : false;
                                if (t === 'openhw-ltdc-display' && !ltdcSink) ltdcSink = inst;
                                else if (t === 'openhw-usb-device' && !usbSink) usbSink = inst;
                                else if ((t === 'openhw-ds1307-rtc' || t === 'wokwi-ds1307-rtc') && !rtcMirror
                                    && typeof (inst as any)?.onI2CWriteRegister === 'function') rtcMirror = inst;
                                try {
                                    if (typeof (inst as any)?.onPWM === 'function'
                                        && typeof (inst as any)?.getPWMPinNames !== 'function') pwmInsts.push(inst);
                                } catch { /* ignore */ }
                                const isNeo = typeof (inst as any)?.onNeoPixelFrame === 'function';
                                let neoWired = false;
                                if (isNeo) {
                                    try {
                                        const pinName = String((typeof (inst as any)?.getNeoPixelPinName === 'function'
                                            ? (inst as any).getNeoPixelPinName()
                                            : 'DIN') || 'DIN');
                                        const p2n = (self as any).pinToNet as Map<string, number> | undefined;
                                        if (cid && p2n) {
                                            const net = p2n.get(`${cid}:${pinName}`);
                                            if (net !== undefined) {
                                                for (const [node, netId] of p2n) {
                                                    if (netId !== net) continue;
                                                    const sep = node.indexOf(':');
                                                    if (sep >= 0 && node.slice(0, sep) === (self as any).boardId) {
                                                        neoWired = true;
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                    } catch { neoWired = false; }
                                }
                                try {
                                    if (compWired && (!isNeo || neoWired) && typeof (inst as any)?.isTransactionActive === 'function') dhtPresent = true;
                                } catch { /* ignore */ }
                                try {
                                    const anyFn = (...ns: string[]) => ns.some((n) => typeof (inst as any)?.[n] === 'function');
                                    if (compWired && anyFn('getPWMPinNames', 'onOneWireReset', 'onI2CStart', 'onSPIByte', 'onSPIByteExchange')) finePresent = true;
                                    if (neoWired) {
                                        finePresent = true;
                                        neoPresent = true;
                                    }
                                    if (compWired && t.includes('usb-device')) finePresent = true;
                                    // Pin-timing parts with no protocol hooks:
                                    // HC-SR04 echo widths, TM1637 half-bits and
                                    // the HP4067 mux SIG path all alias away
                                    // at coarse slice granularity.
                                    if (compWired && (t.includes('hc-sr04') || t.includes('tm1637') || t.includes('hp4067'))) finePresent = true;
                                } catch { /* ignore */ }
                            } catch { /* ignore */ }
                        }
                        (self as any).f4Sinks = { ltdc: ltdcSink, usb: usbSink };
                        (self as any).f4RtcMirror = rtcMirror || null;
                        try { delete (self as any).f4RtcKey; } catch { /* ignore */ }
                        (self as any).f4PwmInsts = pwmInsts;
                        (self as any).f4DhtPresent = dhtPresent;
                        // Tap-spec presence counts too (buildBusSpecs ran
                        // earlier in loadFirmware and set these flags).
                        try {
                            if ((self as any).f4I2cFine || (self as any).f4SpiFine) finePresent = true;
                        } catch { /* ignore */ }
                        // DHT-22 keeps its tuned coarse-handoff + fine-on-
                        // transaction path: always-fine broke its WAKE
                        // negotiation (measured NaN x3 on F407 with
                        // DS18B20-triggered always-fine; passes on the
                        // tuned path). Tap/neopixel presence still wins.
                        try {
                            if (dhtPresent && !neoPresent && !(self as any).f4SpiFine && !(self as any).f4I2cFine) finePresent = false;
                        } catch { /* ignore */ }
                        (self as any).f4FinePresent = finePresent;
                        (self as any).f4NeoPresent = neoPresent;
                    } catch { /* ignore */ }
                    // ADC net cache: nets are static per boot — resolve once
                    // here so the 8ms drain never scans pinToNet.
                    try { self.buildAdcCache(); } catch { /* cache never breaks boot */ }
                    // Leveling gate: levelPassiveNets is a proven no-op when
                    // no component-only net has a voltage-capable member
                    // (every actionable net touches the board, where the
                    // engine owns the levels). Nets + members are static per
                    // boot, so resolve once and skip the per-drain
                    // O(pinToNet) regroup when there is nothing to level.
                    // Fail-open (true) — the gate only ever SKIPS a no-op.
                    try {
                        let need = false;
                        const seen = new Map<number, { board: boolean; cap: boolean }>();
                        for (const [node, netId] of ((self as any).pinToNet as Map<string, number>)) {
                            let e = seen.get(netId);
                            if (!e) { e = { board: false, cap: false }; seen.set(netId, e); }
                            const sep = node.indexOf(':');
                            if (sep < 0) continue;
                            if (node.slice(0, sep) === (self as any).boardId) { e.board = true; continue; }
                            try {
                                const inst = (self as any).instances.get(node.slice(0, sep));
                                if (inst && typeof (inst as any)?.getPinVoltage === 'function'
                                    && typeof (inst as any)?.setPinVoltage === 'function') e.cap = true;
                            } catch { /* one node never breaks the gate */ }
                        }
                        for (const e of seen.values()) {
                            if (!e.board && e.cap) { need = true; break; }
                        }
                        (self as any).f4NeedsLevel = need;
                    } catch { try { (self as any).f4NeedsLevel = true; } catch { /* ignore */ } }
                } catch { /* display binds never break boot */ }
                const s = String(firmware || '').trim();
                const decode = (): { kind: 'elf' | 'hex' | 'bin'; data: Uint8Array | string } | null => {
                    if (!s) return null;
                    if (s.startsWith('ELFBASE64:')) return { kind: 'elf', data: b64ToU8(s.slice('ELFBASE64:'.length)) };
                    if (s.startsWith('UF2BASE64:')) return null;
                    if (s.startsWith(':')) return { kind: 'hex', data: s };
                    try {
                        const raw = b64ToU8(s);
                        if (raw.length > 4 && raw[0] === 0x7f && raw[1] === 0x45 && raw[2] === 0x4c && raw[3] === 0x46) {
                            return { kind: 'elf', data: raw };
                        }
                        return { kind: 'bin', data: raw };
                    } catch { return null; }
                };
                const fw0 = decode();
                // FIXEDBIN: sentinel (board `firmware` attr URL, e.g. the
                // USB CDC image): fetch the curated image and boot it as a
                // raw app image. Same first-firmware-wins rule as the
                // micro:bit path; Arduino compile is bypassed main-thread.
                let fw = fw0;
                if (!fw && s.startsWith('FIXEDBIN:')) {
                    try {
                        const url = s.slice('FIXEDBIN:'.length).trim();
                        const r = await fetch(url).catch(() => null);
                        if (r && r.ok) {
                            const raw = new Uint8Array(await r.arrayBuffer());
                            const isElf = raw.length > 4 && raw[0] === 0x7f && raw[1] === 0x45 && raw[2] === 0x4c && raw[3] === 0x46;
                            fw = { kind: isElf ? 'elf' : 'bin', data: raw };
                        }
                    } catch { /* falls through to empty boot */ }
                }
                let flipperSdMounted = false;
                if (isFlipper) {
                    const flipperExt: any = createFlipperExtDevices(bindings);
                    try {
                        const sdId = s.toLowerCase().includes('flipper-momentum') ? 'flipper-momentum-sd' : 'flipper-sd';
                        const sdCache: Record<string, Uint8Array> = ((self as any).flipperSdCacheMap ||= {});
                        let sdBytes: Uint8Array | null = sdCache[sdId] || null;
                        if (!sdBytes) {
                            const sdResp = await fetch(`/api/firmware/${sdId}`);
                            if (sdResp && sdResp.ok) {
                                const rawSd = new Uint8Array(await sdResp.arrayBuffer());
                                if (rawSd.length >= 512) {
                                    sdBytes = rawSd;
                                    sdCache[sdId] = rawSd;
                                }
                            }
                        }
                        if (sdBytes) {
                            flipperExt.spi_sd = [{
                                peripheral: 'SPI2',
                                blocks: sdBytes.length >>> 9,
                                cs: 'PC12',
                                data: sdBytes,
                            }];
                            flipperSdMounted = true;
                        }
                    } catch { /* SD image optional */ }
                    withAssets.ext_devices = { ...(withAssets.ext_devices || {}), ...flipperExt };
                }
                if (!fw) {
                    self.mcu = await STM32F4._create(withAssets);
                } else if (fw.kind === 'elf') {
                    // STM32F4.fromELF passes raw ELF bytes as `firmware` instead
                    // of calling parseElf; create first and load via loadELF(),
                    // expanding WB55 flash window to 1MB when needed (Flipper f7).
                    self.mcu = await STM32F4._create(withAssets);
                    if (self.mcu?.chip && String(self.chip).includes('wb55') && Number(self.mcu.chip.flash_size) < 0x100000) {
                        self.mcu.chip.flash_size = 0x100000;
                    }
                    if (typeof self.mcu?.loadELF === 'function') {
                        self.mcu.loadELF(fw.data as Uint8Array);
                    } else {
                        self.mcu = await STM32F4.fromELF(fw.data as Uint8Array, withAssets);
                    }
                } else if (fw.kind === 'hex') {
                    self.mcu = await STM32F4.fromHex(fw.data as string, withAssets);
                } else {
                    if (String(self.chip).includes('wb55') && (fw.data as Uint8Array).length > 0x80000) {
                        self.mcu = await STM32F4._create(withAssets);
                        if (self.mcu?.chip && Number(self.mcu.chip.flash_size) < 0x100000) {
                            self.mcu.chip.flash_size = 0x100000;
                        }
                        if (isFlipper && fw.data instanceof Uint8Array) {
                            try {
                                const copy = fw.data.slice();
                                if (bindings?.flipper_patch_crypto_verify?.(copy)) fw.data = copy;
                            } catch { /* ignore */ }
                        }
                        if (typeof self.mcu?.loadBin === 'function') {
                            self.mcu.loadBin(fw.data as Uint8Array);
                        } else {
                            self.mcu = await STM32F4.fromBin(fw.data as Uint8Array, withAssets);
                        }
                    } else {
                        self.mcu = await STM32F4.fromBin(fw.data as Uint8Array, withAssets);
                    }
                }
                if (isFlipper) {
                    try { bindings?.flipper_bq27220_reset?.(); } catch { /* ignore */ }
                }
                try {
                    self.mcu.usart1.onData = (b: number) => {
                        const byte = b & 0xff;
                        txQueue.push(byte);
                        const fs = (self as any).flipperState;
                        if (fs) {
                            fs.uartTail = ((fs.uartTail || '') + String.fromCharCode(byte)).slice(-512);
                            if (!fs.startupSeen && fs.uartTail.includes('Startup complete')) fs.startupSeen = true;
                        }
                    };
                } catch { /* ignore */ }
                // Ethernet link (post-create, pre-step): F407/F429 only.
                // Harness drives the PHY link up (BMSR/PHYSTS follow, like
                // silicon); gateway WS carries TX out / RX in. Owner parity
                // (stm32-periph-wasm/pkg/cli.mjs): inject RX before each
                // step batch, send TX after.
                try { self.startF4NetLink(); } catch { /* net never breaks boot */ }
                // Disco F407 Serial = USART2: the package TX tap is global
                // (feeds usart1._emit regardless of port), so usart1.onData
                // already carries Disco bytes too. Hook usart2 as well for
                // forward-compat; RX inject below targets the board's port.
                try { self.mcu.usart2.onData = (b: number) => { txQueue.push(b & 0xff); }; } catch { /* usart1-only */ }
                // RNG host entropy: the model consumes one pooled word per
                // regen (FIFO; empty pool = deterministic LCG fallback, so
                // an unseeded guest reads at most one live word). Seed OS
                // entropy at boot; the drain tops up while RNG stays
                // enabled. Same host-machine class as ADC inject.
                try { self.f4SeedRng(16); } catch { /* seed never breaks boot */ }
                self.hookGpio(gpioUnsubs);
                if (isFlipper) {
                    try { bindings?.gpio_set_input?.(0, 1, false); } catch { /* ignore */ }
                    // PC10 SD card detect: LOW when SD card image is mounted
                    try { bindings?.gpio_set_input?.(2, 10, !flipperSdMounted); } catch { /* ignore */ }
                    const keyPins: Record<string, any> = {};
                    const rawEmu = (self.mcu as any)?._emu;
                    for (const [btn, [port, num, idleLevel]] of Object.entries(FLIPPER_KEYPINS)) {
                        try {
                            const p = rawEmu?.pin?.(port, num);
                            if (p) {
                                p.write(idleLevel);
                                keyPins[btn] = p;
                            }
                        } catch { /* ignore */ }
                    }
                    // Store dynamically on runner so re-runs / firmware switches never hit stale pin closures
                    (self as any).flipperKeyPins = keyPins;
                    const releaseAt: Record<string, number> = {};
                    const pressedAt: Record<string, number> = {};
                    (self as any).flipperBtnReleaseAt = releaseAt;
                    const fzInst = self.instances.get(self.boardId) as any;
                    if (fzInst) {
                        if (!fzInst.__flipperOrigOnEvent) {
                            fzInst.__flipperOrigOnEvent = typeof fzInst.onEvent === 'function' ? fzInst.onEvent.bind(fzInst) : null;
                        }
                        fzInst.onEvent = (event: any) => {
                            if (fzInst.__flipperOrigOnEvent) fzInst.__flipperOrigOnEvent(event);
                            if (event && event.type === 'button' && event.button) {
                                const btn = String(event.button).toUpperCase();
                                const spec = FLIPPER_KEYPINS[btn];
                                const pinObj = (self as any).flipperKeyPins?.[btn];
                                if (!spec || !pinObj) return;
                                const portIdx = spec[0].charCodeAt(0) - 65;
                                const pinNum = spec[1];
                                const now = Date.now();
                                const fState = (self as any).flipperState;
                                if (fState) fState.lastBtnEventMs = now;
                                const pressed = Boolean(event.pressed ?? true);
                                if (pressed) {
                                    pressedAt[btn] = now;
                                    delete releaseAt[btn];
                                    try { pinObj.write(!spec[2]); } catch { /* ignore */ }
                                    try { bindings?.gpio_set_input?.(portIdx, pinNum, !spec[2]); } catch { /* ignore */ }
                                } else {
                                    // Ensure at least 80ms hold (clears FreeRTOS 20ms debounce, stays below 300ms InputTypeLong)
                                    const heldMs = now - (pressedAt[btn] || 0);
                                    if (heldMs >= 80) {
                                        delete releaseAt[btn];
                                        try { pinObj.write(spec[2]); } catch { /* ignore */ }
                                        try { bindings?.gpio_set_input?.(portIdx, pinNum, spec[2]); } catch { /* ignore */ }
                                    } else {
                                        releaseAt[btn] = (pressedAt[btn] || now) + 80;
                                    }
                                }
                            }
                        };
                    }
                    const seedFlipperRng = (words: number) => {
                        try {
                            if (typeof bindings?.rng_seed_entropy !== 'function') return;
                            const buf = new Uint32Array(words);
                            let x = ((self as any).flipperRngX ?? 0x2545f491) >>> 0;
                            for (let i = 0; i < words; i++) {
                                x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
                                buf[i] = x;
                            }
                            (self as any).flipperRngX = x;
                            bindings.rng_seed_entropy(buf);
                        } catch { /* ignore */ }
                    };
                    seedFlipperRng(200000);
                    let vramSab: SharedArrayBuffer | null = null;
                    let sabBytes: Uint8Array | null = null;
                    let sabCtrl: Int32Array | null = null;
                    try {
                        if (typeof SharedArrayBuffer !== 'undefined' && (self as any).crossOriginIsolated !== false) {
                            vramSab = new SharedArrayBuffer(1032);
                            sabBytes = new Uint8Array(vramSab, 0, 1024);
                            sabCtrl = new Int32Array(vramSab, 1024, 2);
                            Atomics.store(sabCtrl, 0, 0);
                            Atomics.store(sabCtrl, 1, 1 | 8); // displayOn | backlight
                            const fzInst = self.instances.get(self.boardId) as any;
                            if (fzInst?.state) {
                                fzInst.state = { ...fzInst.state, vramSab, displayOn: true };
                                fzInst.stateChanged = true;
                            }
                        }
                    } catch { vramSab = null; sabBytes = null; sabCtrl = null; }
                    // Attach virtual STM32WB55 BLE/SHCI coprocessor over IPCC + SRAM2A mailbox,
                    // bridging raw H4 HCI/ACL frames to openhw-unified-gateway (/api/ble-gateway).
                    try { (self as any).wb55Ble?.close?.(); } catch { /* ignore */ }
                    let wb55Ble: {
                        connectGateway?: () => void;
                        poll: () => void;
                        injectGatewayH4: (bytes: Uint8Array) => boolean;
                        close: () => void;
                    } | null = null;
                    try {
                        const bAttrs = self.compAttrById?.get?.(self.boardId) || {};
                        const bleMode = String((bAttrs as any)?.bleMode || (bAttrs as any)?.ble || 'room').trim().toLowerCase();
                        const customGw = String((bAttrs as any)?.bleGatewayUrl || '').trim();
                        const sessionId = String((bAttrs as any)?.bleSessionId || 'stm32wb55-ble').trim();
                        const baseGw = customGw || String((self as any).netGatewayUrl || 'ws://127.0.0.1:5030/api/network-gateway')
                            .replace(/\/api\/network-gateway(?:\?.*)?$/, '/api/ble-gateway');
                        // Real / Bumble TCP (:9544) mode connects without ?sessionId=.
                        // Virtual BLE room mode uses ?sessionId=<room>.
                        // 'off' or pure 'virtual' (in-browser ble-air) skips gateway WS unless customGw is set.
                        let gatewayUrl = '';
                        if (bleMode === 'hci' || bleMode === 'bumble' || bleMode === 'real') {
                            gatewayUrl = baseGw.split('?')[0];
                        } else if (bleMode === 'virtual' || bleMode === 'virtual-worker' || bleMode === 'ble-air') {
                            gatewayUrl = customGw || '';
                        } else if (bleMode !== 'off') {
                            gatewayUrl = baseGw.includes('?') ? baseGw : `${baseGw}?sessionId=${encodeURIComponent(sessionId)}`;
                        }

                        const pushBleStatus = (st: {
                            alive: boolean;
                            bleInitDone: boolean;
                            advertising: boolean;
                            scanning: boolean;
                            gatewayUp: boolean;
                            bdAddr: string;
                            connectedPeers: number;
                            lastPeerAddr: string;
                        }) => {
                            const fzInst = self.instances.get(self.boardId) as any;
                            if (fzInst?.state) {
                                fzInst.state = {
                                    ...fzInst.state,
                                    bleAlive: st.alive,
                                    bleInitDone: st.bleInitDone,
                                    bleAdvertising: st.advertising,
                                    bleScanning: st.scanning,
                                    bleGatewayUp: st.gatewayUp,
                                    bleBdAddr: st.bdAddr,
                                    bleConnectedPeers: st.connectedPeers,
                                    bleLastPeerAddr: st.lastPeerAddr,
                                };
                                fzInst.stateChanged = true;
                            }
                        };

                        if (
                            bleMode !== 'off' &&
                            typeof rawEmu?.wb55BleEnable === 'function' &&
                            typeof rawEmu?.wb55BleStep === 'function' &&
                            typeof rawEmu?.wb55BleTakeH4Tx === 'function' &&
                            typeof rawEmu?.wb55BlePushH4Rx === 'function'
                        ) {
                            // Preferred path: native Rust Core2 BLE coprocessor inside stm32-periph-wasm.
                            // Frontend only relays raw H4 bytes to ble-air / openhw-unified-gateway.
                            rawEmu.wb55BleEnable(true);
                            let ws: WebSocket | null = null;
                            let gatewayUp = false;
                            let closed = false;
                            let lastKey = '';
                            let lastPeerAddr = '';
                            const emitStatus = (word: number) => {
                                const alive = Boolean(word & (1 << 1));
                                const bleInitDone = Boolean(word & (1 << 2));
                                const advertising = Boolean(word & (1 << 3));
                                const scanning = Boolean(word & (1 << 4));
                                const connectedPeers = (word >>> 8) & 0xff;
                                const key = `${alive}:${bleInitDone}:${advertising}:${scanning}:${gatewayUp}:${connectedPeers}:${lastPeerAddr}`;
                                if (key === lastKey) return;
                                lastKey = key;
                                pushBleStatus({
                                    alive,
                                    bleInitDone,
                                    advertising,
                                    scanning,
                                    gatewayUp,
                                    bdAddr: '80:E1:42:3F:7A:21',
                                    connectedPeers,
                                    lastPeerAddr,
                                });
                            };
                            const recordPeerFromH4 = (bytes: Uint8Array) => {
                                // Best-effort extract peer BD_ADDR from LE Advertising Report (0x04 0x3E ... 0x02)
                                if (bytes.length >= 13 && bytes[0] === 0x04 && bytes[1] === 0x3e && bytes[3] === 0x02) {
                                    const a = bytes.subarray(7, 13);
                                    lastPeerAddr = Array.from(a).reverse().map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':');
                                }
                            };
                            wb55Ble = {
                                connectGateway: () => {
                                    if (closed || !gatewayUrl || ws) return;
                                    try {
                                        const sock = new WebSocket(gatewayUrl);
                                        sock.binaryType = 'arraybuffer';
                                        ws = sock;
                                        sock.onopen = () => {
                                            gatewayUp = true;
                                            emitStatus(rawEmu.wb55BleStatus?.() >>> 0);
                                        };
                                        sock.onmessage = (ev) => {
                                            try {
                                                if (ev.data instanceof ArrayBuffer) {
                                                    const bytes = new Uint8Array(ev.data);
                                                    recordPeerFromH4(bytes);
                                                    rawEmu.wb55BlePushH4Rx(bytes);
                                                    emitStatus(rawEmu.wb55BleStatus?.() >>> 0);
                                                }
                                            } catch { /* ignore */ }
                                        };
                                        sock.onclose = () => {
                                            gatewayUp = false;
                                            ws = null;
                                            emitStatus(rawEmu.wb55BleStatus?.() >>> 0);
                                        };
                                        sock.onerror = () => {
                                            gatewayUp = false;
                                            emitStatus(rawEmu.wb55BleStatus?.() >>> 0);
                                        };
                                    } catch { /* ignore */ }
                                },
                                poll: () => {
                                    if (closed) return;
                                    const word = rawEmu.wb55BleStep() >>> 0;
                                    for (let i = 0; i < 16; i++) {
                                        const h4: Uint8Array = rawEmu.wb55BleTakeH4Tx();
                                        if (!h4 || h4.length === 0) break;
                                        try {
                                            if (ws && ws.readyState === WebSocket.OPEN) {
                                                ws.send(h4);
                                            }
                                        } catch { /* ignore */ }
                                        try {
                                            if (self.onBleHciTx) {
                                                const copy = new Uint8Array(h4);
                                                self.onBleHciTx(copy.buffer);
                                            }
                                        } catch { /* ignore */ }
                                    }
                                    emitStatus(word);
                                },
                                injectGatewayH4: (bytes: Uint8Array) => {
                                    if (closed) return false;
                                    recordPeerFromH4(bytes);
                                    const ok = Boolean(rawEmu.wb55BlePushH4Rx(bytes));
                                    emitStatus(rawEmu.wb55BleStatus?.() >>> 0);
                                    return ok;
                                },
                                close: () => {
                                    closed = true;
                                    try { ws?.close(); } catch { /* ignore */ }
                                    ws = null;
                                    gatewayUp = false;
                                    try { rawEmu.wb55BleEnable(false); } catch { /* ignore */ }
                                },
                            };
                            if (gatewayUrl) wb55Ble.connectGateway?.();
                            (self as any).wb55Ble = wb55Ble;
                        }
                    } catch { wb55Ble = null; }
                    (self as any).flipperState = {
                        phase: 'boot' as 'boot' | 'fine' | 'run',
                        startupSeen: false,
                        fineDone: 0,
                        lcdFrame: -1,
                        lastLcdSyncMs: 0,
                        lastTelemetrySyncMs: 0,
                        vramSab,
                        sabBytes,
                        sabCtrl,
                        wb55Ble,
                        uartTail: '',
                        bindings,
                        seedFlipperRng,
                    };
                } else {
                    try { (self as any).wb55Ble?.close?.(); } catch { /* ignore */ }
                    (self as any).wb55Ble = null;
                    (self as any).flipperState = null;
                }
            },
            stepBudget(budget: number): number {
                if (!self.mcu) return 0;
                const fs = (self as any).flipperState;
                if (fs) {
                    const total = Math.max(1, Math.floor(budget));
                    const emu = (self.mcu as any)._emu;
                    let done = 0;
                    if (fs.phase === 'boot') {
                        while (done < total && !fs.startupSeen) {
                            const chunk = Math.min(200000, total - done);
                            let r: any = null;
                            try { r = self.mcu.execute(chunk); } catch { break; }
                            done += self.f4Delta(Number(r?.instCount), chunk);
                            try { fs.wb55Ble?.poll?.(); } catch { /* ignore */ }
                            if (r?.stopped) break;
                        }
                        if (fs.startupSeen) fs.phase = 'fine';
                        return done || 0;
                    }
                    if (fs.phase === 'fine') {
                        const FINE_TOTAL = 400000;
                        const targetFine = Math.min(total, 40000, FINE_TOTAL - fs.fineDone);
                        for (let i = 0; i < targetFine; i++) {
                            try {
                                const r = emu ? emu.step(1) : self.mcu.execute(1);
                                if (r?.stopped) break;
                            } catch { break; }
                            fs.fineDone++;
                            done++;
                        }
                        if (fs.fineDone >= FINE_TOTAL) {
                            fs.phase = 'run';
                            try { (self.mcu as any)._drainUartToUsart1?.(); } catch { /* ignore */ }
                        }
                        return done || 0;
                    }
                    // Flush deferred rapid-click button releases once minimum hold time elapses
                    const releaseAt = (self as any).flipperBtnReleaseAt;
                    if (releaseAt) {
                        for (const btn in releaseAt) {
                            if (Date.now() >= releaseAt[btn]) {
                                delete releaseAt[btn];
                                const spec = FLIPPER_KEYPINS[btn];
                                const pinObj = (self as any).flipperKeyPins?.[btn];
                                if (spec && pinObj) {
                                    const portIdx = spec[0].charCodeAt(0) - 65;
                                    try { pinObj.write(spec[2]); } catch { /* ignore */ }
                                    try { fs.bindings?.gpio_set_input?.(portIdx, spec[1], spec[2]); } catch { /* ignore */ }
                                }
                            }
                        }
                    }
                    // phase === 'run': adaptive chunk & wall budget for 1x, 2x CPU throttle, and mobile.
                    // Crisp 20K/14ms near button activity; 50K/28ms when catching up so low-end CPUs hold ~100%.
                    const btnActive = (Date.now() - (fs.lastBtnEventMs || 0)) < 350;
                    const chunkSize = btnActive ? 20000 : 50000;
                    const wallCapMs = btnActive ? 14 : (total > 1_200_000 ? 28 : 18);
                    const runCap = Math.min(total, btnActive ? 1_600_000 : 2_400_000);
                    const wallStart = performance.now();
                    let wb55Polled = false;
                    while (done < runCap) {
                        const chunk = Math.min(chunkSize, runCap - done);
                        let r: any = null;
                        try { r = emu ? emu.step(chunk) : self.mcu.execute(chunk); } catch { break; }
                        done += self.f4Delta(Number(r?.instCount), chunk);
                        if (fs.wb55Ble && ((fs.bindings?.ipcc_status?.() ?? 0) & 0x3f)) {
                            try { fs.wb55Ble.poll(); wb55Polled = true; } catch { /* ignore */ }
                        }
                        if (r?.stopped) break;
                        if (performance.now() - wallStart >= wallCapMs) break;
                    }
                    fs.uartTick = ((fs.uartTick || 0) + 1) & 3;
                    if (fs.uartTick === 0) {
                        try { (self.mcu as any)._drainUartToUsart1?.(); } catch { /* ignore */ }
                    }
                    if (btnActive || (fs.uartTick & 1) === 0) {
                        try { (self.mcu as any)._pollEvents?.(); } catch { /* ignore */ }
                    }
                    if (!wb55Polled) {
                        try { fs.wb55Ble?.poll?.(); } catch { /* ignore */ }
                    }
                    return done || 0;
                }
                try {
                    // Adaptive quanta for SPI MISO timing: the engine pops
                    // the MISO queue DURING the transfer but our model
                    // responses only land via post-drain onByte pushes. One
                    // coarse execute() per tick starves every read (whole
                    // transactions complete before the first push). While
                    // SPI traffic flows, step in small slices so drains
                    // interleave mid-transaction (few-bytes lag, inside the
                    // SD R1/R7 scan windows); otherwise full budget.
                    const total = Math.max(1, Math.floor(budget));
                    // DHT bit-slot gate (P4): while a DHT-22 transaction
                    // is active, coarse batches quantize the 28/70us data
                    // slots — slice + drain mid-tick (see stepDhtFine).
                    try {
                        if ((self as any).dhtFineEngaged?.()) return (self as any).stepDhtFine(total);
                    } catch { /* gate never breaks stepping */ }
                    // I2C-busy gate: between tap START and STOP, slice at
                    // 64 instr so facade fills land between the guest's
                    // ADDR phase and DR reads (512 still loses that race:
                    // BMP_ID stayed FF cold-first-byte at 512).
                    try {
                        if ((self as any).f4I2cBusy) return (self as any).stepDhtFine(total, 256);
                    } catch { /* gate never breaks stepping */ }
                    // Unified fine gate (see f4FineEngaged): NeoPixel bitbang
                    // slices at 16, active DHT/OneWire at 128 (F1) / 512 (F4),
                    // and idle I2C/SPI tap-only boards at 32768 (F1) / 16384 (F4)
                    // (active I2C START..STOP is already sliced at 256 above).
                    try {
                        if ((self as any).f4FineEngaged?.()) {
                            const sl = (self as any).f4NeoPresent
                                ? 16
                                : ((self as any).dhtFineEngaged?.()
                                    ? (self.isF1Chip() ? 128 : 512)
                                    : (self.isF1Chip() ? 32768 : 16384));
                            return (self as any).stepDhtFine(total, sl);
                        }
                    } catch { /* gate never breaks stepping */ }
                    if (!((self as any).f4SpiHot > 0) || total <= 512) {
                        // Coarse path with mid-tick WAKE handoff when a
                        // one-wire model is on the board: a single coarse
                        // execute would collapse the WAKE LOW duration
                        // (both edges land in one tick with one stamp).
                        // Chunk into 20K native batches and flip to fine
                        // slicing the moment the model engages. Fast path
                        // (no DHT on board) stays a single execute.
                        let hasDht = false;
                        try { hasDht = !!(self as any).dhtPresent?.(); } catch { hasDht = false; }
                        if (!hasDht) {
                            return (self as any).stepCoarseChunked(total);
                        }
                        let remaining = total;
                        while (remaining > 0) {
                            const c = Math.min(20000, remaining);
                            let r: any = null;
                            try { r = self.mcu.execute(c); } catch { break; }
                            const d = self.f4Delta(Number(r?.instCount), c);
                            // Advance simCycleCount BEFORE polling so WAKE LOW
                            // and RELEASE HIGH receive distinct cycle stamps.
                            try { (self as any).simCycleCount += d; } catch { /* ignore */ }
                            remaining -= c;
                            if (r?.stopped) break;
                            try { (self as any).pollGpioBidirectional(); } catch { /* poll never breaks stepping */ }
                            try {
                                if (remaining > 0 && (self as any).dhtFineEngaged?.()) {
                                    try { (self as any).stepDhtFine(remaining); } catch { /* ignore */ }
                                    remaining = 0;
                                    break;
                                }
                            } catch { /* gate never breaks stepping */ }
                        }
                        return 0;
                    }
                    (self as any).f4SpiHot--;
                    let done = 0;
                    let guarded = 0;
                    while (done < total && guarded < 2048) {
                        guarded++;
                        const chunk = Math.min(512, total - done);
                        let stepped = 0;
                        try {
                            const r = self.mcu.execute(chunk);
                            stepped = self.f4Delta(Number(r?.instCount), chunk);
                        } catch { break; }
                        done += Math.max(1, stepped);
                        // Mid-tick WAKE: a DHT edge landed in this slice —
                        // hand the remainder to fine slicing now instead of
                        // waiting for the next tick.
                        try {
                            if ((done < total) && (self as any).dhtFineEngaged?.()) {
                                try { (self as any).stepDhtFine(total - done); } catch { /* ignore */ }
                                break;
                            }
                        } catch { /* gate never breaks stepping */ }
                    }
                    return done || 0;
                } catch { return 0; }
            },
            drainUartOut(): number[] {
                // Ethernet pump (F407/F429): TX queue → gateway WS, queued
                // RX → ethInject (head-only FS+LS delivery at next poll).
                // Capped per drain; never breaks the drain.
                try { self.pumpF4NetLink(); } catch { /* pump never breaks drain */ }
                // Net leveling: model-driven pins fan out across
                // component-only nets (engine owns board nets). Per-boot
                // gate (f4NeedsLevel, resolved in loadFirmware): a boot with
                // no actionable net skips the per-drain O(pinToNet) regroup —
                // the call is a proven no-op there. Fail-open while undefined.
                try {
                    if ((self as any).f4NeedsLevel !== false) {
                        levelPassiveNets(self.boardId, (self as any).pinToNet, self.instances as any);
                    }
                } catch { /* never breaks drain */ }
                // Drain counter for rare-event poll cadences below (pwrMode:
                // F1 f1PwrTick parity — every 8th drain, ~64ms wall).
                try { (self as any).f4DrainCount = (Number((self as any).f4DrainCount) || 0) + 1; } catch { /* ignore */ }
                // Native→JS RTC mirror (served-partition read addresses):
                // keeps the JS RTC clock tracking the guest-set time.
                try { (self as any).drainRtc(); } catch { /* mirror never breaks the drain */ }
                // RNG entropy top-up: while the guest holds RNGEN, keep
                // ≥8 words pooled (one word per regen; the boot seed covers
                // short reads, sustained polling drains it). Gated on RNGEN
                // so non-RNG boots cost two FFI reads, nothing more.
                try {
                    const emu = (self as any).mcu;
                    if (emu && typeof emu.periphRead === 'function'
                        && typeof emu.rngEntropyAvail === 'function'
                        && ((emu.periphRead(0x50060800, 4) >>> 0) & 0x4)) {
                        if ((Number(emu.rngEntropyAvail()) || 0) < 8) (self as any).f4SeedRng(8);
                    }
                } catch { /* top-up never breaks the drain */ }
                // Flipper Zero: RNG top-up + ST756x LCD framebuffer sync -> FlipperZeroLogic
                const fs = (self as any).flipperState;
                if (fs) {
                    try {
                        if (typeof fs.bindings?.rng_entropy_avail === 'function' && fs.bindings.rng_entropy_avail() < 2000) {
                            fs.seedFlipperRng(50000);
                        }
                    } catch { /* ignore */ }
                    try {
                        const st756x = (self.mcu as any)?._emu?.st756x;
                        const frame = st756x && typeof st756x.frame === 'function' ? Number(st756x.frame()) : -1;
                        if (st756x?.fb && frame >= 0 && frame !== fs.lcdFrame) {
                            const nowMs = Date.now();
                            if (fs.sabBytes && fs.sabCtrl) {
                                // Zero-copy SharedArrayBuffer fast path: no Array.from(), no postMessage per frame
                                fs.lcdFrame = frame;
                                fs.sabBytes.set(st756x.fb.subarray(0, 1024));
                                Atomics.store(fs.sabCtrl, 1, 1 | 8); // displayOn | backlight
                                Atomics.add(fs.sabCtrl, 0, 1);
                                // Low-frequency telemetry sync (500ms) for vramFillPercent & displayOn (ZERO Array.from(vram) copy!)
                                if ((nowMs - (fs.lastTelemetrySyncMs || 0)) >= 500) {
                                    fs.lastTelemetrySyncMs = nowMs;
                                    const fzInst = self.instances.get(self.boardId) as any;
                                    if (fzInst?.state) {
                                        let setBits = 0;
                                        const fb = st756x.fb;
                                        for (let i = 0; i < 1024; i++) {
                                            let b = fb[i] & 0xff;
                                            b = b - ((b >> 1) & 0x55);
                                            b = (b & 0x33) + ((b >> 2) & 0x33);
                                            setBits += ((b + (b >> 4)) & 0x0f);
                                        }
                                        const vramFillPercent = Math.round((setBits * 10000) / 8192) / 100;
                                        const disp = fzInst.getDisplay?.();
                                        if (disp) {
                                            disp.displayOn = true;
                                            if (disp.vram && disp.vram.length >= 1024) disp.vram.set(fb.subarray(0, 1024));
                                            if (disp.state) disp.state.vramFillPercent = vramFillPercent;
                                        }
                                        fzInst.state = { ...fzInst.state, displayOn: true, vramFillPercent, vramSab: fs.vramSab };
                                        fzInst.stateChanged = true;
                                    }
                                }
                            } else if ((nowMs - (fs.lastLcdSyncMs || 0)) >= 33) {
                                // Fallback when SharedArrayBuffer is unavailable (throttled ~30Hz)
                                fs.lcdFrame = frame;
                                fs.lastLcdSyncMs = nowMs;
                                const fzInst = self.instances.get(self.boardId) as any;
                                const disp = fzInst?.getDisplay?.();
                                if (disp && disp.vram && disp.vram.length >= st756x.fb.length) {
                                    disp.vram.set(st756x.fb);
                                    disp.displayOn = true;
                                    disp.syncDisplayState?.();
                                    fzInst.syncCompositeState?.();
                                }
                            }
                        }
                    } catch { /* flipper lcd sync never breaks drain */ }
                }
                // Clock preset (virtual time compression): board attr tickMHz
                // (e.g. 24/42/84 on a 168MHz chip) divides the guest SysTick
                // reload so virtual milliseconds cost fewer host instructions.
                // LOAD rewrite alone is not enough — the model latches the
                // period on CSR writes — so the guest CSR value is rewritten
                // verbatim to re-latch. Re-applies when the guest reconfigures
                // (LOAD returns to a full-clock value); the divided value is
                // remembered (f4TickApplied) so our own write is never
                // re-divided on the next drain. Guest baud/timer
                // prescalers are untouched (untimed in our models); PWM freq
                // telemetry is rescaled below. Default off (div=1).
                // Presets per chip (virtual-MHz ask → divider): 429@180 →
                // 90/60/45/36/30 (div 2/3/4/5/6); 407@168 → 84/56/42/28/24/21
                // (div 2/3/4/6/7/8); 401@84 → 42/28/21/14 (div 2/3/4/6);
                // 411@100 → 50/25/20 (div 2/4/5). Any want in (0, chipMHz)
                // works (div = round(chipMHz/want)); div clamps at 32 — past
                // that the SysTick storm costs more ISR-entry host time than
                // the compression saves. Default off (div=1).
                // NOTE: DWT/micros() busy-loops still assume the full clock —
                // do not combine tickMHz with microsecond-critical firmware.
                try {
                    let div = Number((self as any).f4TickDiv) || 0;
                    if (!div) {
                        const chipMHz = /429/.test(self.chip) ? 180 : (/401/.test(self.chip) ? 84 : (/411/.test(self.chip) ? 100 : 168));
                        const battrs = self.compAttrById?.get?.(self.boardId) || {};
                        const want = Math.floor(Number((battrs as any)?.tickMHz) || 0);
                        div = (want > 0 && want < chipMHz) ? Math.min(32, Math.max(1, Math.round(chipMHz / want))) : 1;
                        (self as any).f4TickDiv = div;
                    }
                    if (div > 1) {
                        const emu = (self.mcu as any);
                        if (emu && typeof emu.periphRead === 'function' && typeof emu.periphWrite === 'function') {
                            let csr = 0, load = 0;
                            try { csr = emu.periphRead(0xE000E010, 4) >>> 0; load = emu.periphRead(0xE000E014, 4) >>> 0; } catch { csr = 0; load = 0; }
                            const lastRaw = Number((self as any).f4TickRaw) || 0;
                            const lastApplied = Number((self as any).f4TickApplied) || 0;
                            // lastApplied is the value this divider wrote: without
                            // it the next drain would read back its own divided
                            // LOAD (read-your-writes regs) and divide AGAIN —
                            // runaway until LOAD <= div. A genuinely new guest
                            // LOAD differs from both cursors, so reconfig still
                            // re-applies exactly once.
                            if ((csr & 1) && load > div && load !== lastRaw && load !== lastApplied) {
                                const divided = Math.max(1, Math.floor(load / div));
                                (self as any).f4TickRaw = load;
                                (self as any).f4TickApplied = divided;
                                try {
                                    emu.periphWrite(0xE000E014, 4, divided);
                                    emu.periphWrite(0xE000E010, 4, csr >>> 0);
                                    const tag = `F4CLK:div=${div} `;
                                    // Source 'uart0', NOT a private 'f4clk'
                                    // source: the marker is a synthetic byte
                                    // injected INTO this board's serial
                                    // console, so it must share the console's
                                    // ingress stream. The page's serial
                                    // ingress arbitrates ONE source per board
                                    // per 240ms (useSerialIngress: a chunk
                                    // whose source differs from the last
                                    // accepted one is DROPPED inside that
                                    // window). With a private source the
                                    // marker flipped the arbitration state
                                    // and the board's OWN first output was
                                    // silently dropped — the F4 clock cell
                                    // lost its 'F4CLK_DRAWN' line on a loaded
                                    // box and failed intermittently.
                                    for (let i = 0; i < tag.length; i++) {
                                        try { (self as any).emitTxByte(tag.charCodeAt(i), 'uart0'); } catch { break; }
                                    }
                                } catch { /* ignore */ }
                            }
                        }
                    }
                } catch { /* clock preset never breaks the drain */ }
                // PWM observe via the TIM3 buzzer tap (freq Hz + duty
                // fraction, read from modeled timer regs). Drives LED
                // models speaking onPWM (capability detection, no
                // per-type code).
                try {
                    const buzz = (self.mcu as any)?.buzzer;
                    let duty = Number(buzz?.duty) || 0;
                    let freq = Number(buzz?.freq) || 0;
                    // On F1/GD32F1, also scan TIM1-TIM4 registers directly
                    // (e.g. analogWrite(PA8, 192) uses TIM1_CH1, not the TIM3 buzzer tap),
                    // only when at least one PWM listener is attached to the board.
                    if (!(duty > 0 && freq > 0) && self.isF1Chip() && self.f4PwmListeners().length > 0) {
                        const emu = typeof (self.mcu as any)?.periphRead === 'function' ? (self.mcu as any) : (self.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function') {
                            const clk = self.cyclesPerMicrosecond() * 1_000_000;
                            const timBases = [0x40012c00, 0x40000000, 0x40000400, 0x40000800];
                            for (const base of timBases) {
                                const cr1 = emu.periphRead(base + 0x00, 4) >>> 0;
                                if ((cr1 & 1) === 0) continue;
                                const psc = (emu.periphRead(base + 0x28, 4) >>> 0) & 0xffff;
                                const arr = (emu.periphRead(base + 0x2c, 4) >>> 0) & 0xffff;
                                if (arr === 0) continue;
                                for (let ch = 0; ch < 4; ch++) {
                                    const ccr = (emu.periphRead(base + 0x34 + ch * 4, 4) >>> 0) & 0xffff;
                                    if (ccr > 0 && ccr <= arr + 1) {
                                        const d = Math.min(1, ccr / (arr + 1));
                                        if (d > duty) {
                                            duty = d;
                                            freq = clk / ((psc + 1) * (arr + 1));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    // Clock preset rescales wall-true frequencies: the timer
                    // regs still describe full-clock ticks.
                    const tdiv = Number((self as any).f4TickDiv) || 1;
                    const freqTrue = tdiv > 1 ? freq / tdiv : freq;
                    if (duty > 0 && freqTrue > 0) {
                        // Listeners resolved once per boot (f4PwmInsts) —
                        // same capability filter, no per-drain map scan.
                        for (const inst of self.f4PwmListeners()) {
                            try {
                                if (typeof (inst as any)?.onPWM !== 'function') continue;
                                if (typeof (inst as any)?.getPWMPinNames === 'function') continue;
                                for (const pn of ['A', 'ANODE', '+']) {
                                    try { (inst as any).onPWM(pn, { dutyCycle: Math.max(0, Math.min(1, duty)), frequencyHz: freqTrue }); } catch { /* ignore */ }
                                }
                            } catch { /* one instance never breaks pwm */ }
                        }
                        // PWMProtocol-class consumers on TIM3_CH1 (PA6) get
                        // the same tap as settled meta (pulseUs derived).
                        try { (self as any).f4FeedTapPwm?.(Math.max(0, Math.min(1, duty)), freqTrue); } catch { /* ignore */ }
                    }
                } catch { /* PWM observe never breaks the drain */ }
                // Per-tick ADC inject (facade setAdcChannel, raw 12-bit):
                // Disco PA0-7/PB0-1/PC0-5 map to ADC123 channels 0-15.
                // Nets are resolved once per boot (buildAdcCache) — the drain
                // only walks the cache, no pinToNet scans in the hot loop.
                try {
                    const mcu = self.mcu as any;
                    const cache = (self as any).f4AdcCache as any;
                    if (mcu && typeof mcu.setAdcChannel === 'function' && cache) {
                        for (const rt of cache.rails as Array<{ inst: any; nm: string; netId: number | undefined }>) {
                            try {
                                let v = 0;
                                try { v = Number(rt.inst?.getPinVoltage?.(rt.nm)) || 0; } catch { continue; }
                                if (v > 0.2) continue;
                                if (rt.netId === undefined) continue;
                                if ((cache.netsWith3V3 as Set<number>).has(rt.netId)) {
                                    try { rt.inst?.setPinVoltage?.(rt.nm, 3.3); } catch { /* ignore */ }
                                }
                            } catch { /* one rail never breaks the drain */ }
                        }
                        for (const rec of cache.pins as Array<{ pin: string; ch: number; netId: number | undefined }>) {
                            try {
                                let volts: number | null = null;
                                if (rec.netId !== undefined) {
                                    const dr = (cache.driversOnNet as Map<number, Array<{ inst: any; pin: string }>>).get(rec.netId);
                                    if (dr) {
                                        for (const d of dr) {
                                            try {
                                                const v = Number(d.inst?.getPinVoltage?.(d.pin));
                                                if (Number.isFinite(v)) { volts = v; break; }
                                            } catch { /* ignore */ }
                                        }
                                    }
                                    // DAC loopback: no component drives this net,
                                    // but it touches a DAC output (PA4=ch1,
                                    // PA5=ch2) whose channel is ENABLED — poll
                                    // DOR directly (change events lag and miss
                                    // reset-zero writes). Untouched DACs (EN
                                    // clear) never drive the net.
                                    if (volts === null) {
                                        const bp = (cache.boardPinsOnNet as Map<number, Set<string>>).get(rec.netId);
                                        if (bp && (bp.has('PA4') || bp.has('PA5'))) {
                                            try {
                                                const emu = (self.mcu as any);
                                                let cr = 0, d1 = 0, d2 = 0, ok = false;
                                                try {
                                                    if (emu && typeof emu.periphRead === 'function') {
                                                        cr = emu.periphRead(0x40007400, 4) >>> 0;
                                                        d1 = emu.periphRead(0x4000742c, 4) >>> 0;
                                                        d2 = emu.periphRead(0x40007430, 4) >>> 0;
                                                        ok = true;
                                                    }
                                                } catch { ok = false; }
                                                if (ok) {
                                                    if (bp.has('PA4') && (cr & 0x1)) volts = (d1 & 0xfff) / 4095 * 3.3;
                                                    else if (bp.has('PA5') && (cr & 0x10000)) volts = (d2 & 0xfff) / 4095 * 3.3;
                                                }
                                            } catch { /* DAC bridge never breaks ADC */ }
                                        }
                                    }
                                }
                                if (volts !== null) {
                                    // Change-dedup: the override table is a pure
                                    // value latch (engine lib.rs
                                    // adc_set_channel_value → adc_set_override,
                                    // no side effects), so rewriting an identical
                                    // quantized value only burns a string-crossing
                                    // FFI. Guest reads see the same value either
                                    // way; idle pots cost zero crossings.
                                    try {
                                        const q = Math.max(0, Math.min(4095, Math.round(volts / 3.3 * 4095)));
                                        const last = (self as any).f4AdcLast as Record<number, number> | undefined;
                                        if (!last || last[rec.ch] !== q) {
                                            mcu.setAdcChannel('ADC1', rec.ch, q);
                                            try {
                                                const m = (last || ((self as any).f4AdcLast = {})) as Record<number, number>;
                                                m[rec.ch] = q;
                                            } catch { /* cache never breaks adc */ }
                                        }
                                    } catch { /* ignore */ }
                                }
                            } catch { /* one pin never breaks the drain */ }
                        }
                    }
                } catch { /* ADC inject never breaks the drain */ }
                // LTDC scanout push (F429 TFT cell): when an
                // openhw-ltdc-display sink is on the board, snapshot
                // Display.ltdc() (geometry + guest-RAM pixels), convert to
                // packed 0xRRGGBB, push on change (~5fps throttle; hash
                // first so idle frames cost one snapshot, not a convert).
                try {
                    // Sink ref resolved once per boot (f4Sinks) — no
                    // per-drain instance scan; identical object either way.
                    const sink: any = self.f4Sink('ltdc');
                    const disp = (self.mcu as any)?.display;
                    if (sink && disp && typeof disp.ltdc === 'function') {
                        const now = Date.now();
                        if (now - Number((self as any).f4LtdcLast || 0) > 200) {
                            (self as any).f4LtdcLast = now;
                            let fr: any = null;
                            try { fr = disp.ltdc(); } catch { fr = null; }
                            if (fr && Number(fr.w) > 0 && Number(fr.h) > 0 && fr.fb) {
                                const W = Math.floor(Number(fr.w));
                                const H = Math.floor(Number(fr.h));
                                if (W > 0 && H > 0 && W * H <= 64 * 1024) {
                                    const raw = fr.fb as Uint8Array;
                                    let hsh = (W * 31 + H) | 0;
                                    const step = 64;
                                    for (let i = 0; i < raw.length; i += step) hsh = ((hsh * 33) ^ raw[i]) | 0;
                                    if (hsh !== Number((self as any).f4LtdcHash)) {
                                        (self as any).f4LtdcHash = hsh;
                                        const n = W * H;
                                        const px = new Array(n);
                                        if (String(fr.pf || '').toUpperCase().startsWith('RGB565')) {
                                            for (let i = 0; i < n; i++) {
                                                const v = (raw[i * 2] | (raw[i * 2 + 1] << 8)) & 0xffff;
                                                const r5 = (v >> 11) & 0x1f, g6 = (v >> 5) & 0x3f, b5 = v & 0x1f;
                                                px[i] = ((((r5 << 3) | (r5 >> 2)) << 16) | (((g6 << 2) | (g6 >> 4)) << 8) | ((b5 << 3) | (b5 >> 2))) >>> 0;
                                            }
                                        } else {
                                            for (let i = 0; i < n; i++) {
                                                px[i] = ((raw[i * 4 + 2] << 16) | (raw[i * 4 + 1] << 8) | raw[i * 4]) >>> 0;
                                            }
                                        }
                                        try { (sink as any).onRgbFrame?.(W, H, px); } catch { /* frame never breaks drain */ }
                                    }
                                }
                            }
                        }
                    }
                } catch { /* LTDC push never breaks the drain */ }
                // USB OTG_FS host (CDC cell): when an openhw-usb-device
                // sink is on the board, play host against the guest device
                // stack — bus reset, enumeration, CDC line coding, bulk
                // echo (the engine-side test_usb.mjs sequence, driven
                // incrementally: one inject or status poll per drain; the
                // guest runs between drains). Reports link state + echo
                // bytes to the sink and emits USB_ markers into the serial
                // stream. Idle cost when idle: one instanceof scan.
                try {
                    // Same per-boot sink ref as the LTDC push above.
                    const usink: any = self.f4Sink('usb');
                    const mcu: any = self.mcu;
                    if (usink && mcu && typeof mcu.usbInjectSetup === 'function') {
                        const st: any = ((self as any).f4Usb = (self as any).f4Usb || { phase: 'init', waits: 0, rx: 0, echo: '', link: '' });
                        try {
                            let chunk = '';
                            const qlen = Math.min(txQueue.length, 1024);
                            for (let i = 0; i < qlen; i++) chunk += String.fromCharCode(txQueue[i] & 0xff);
                            if (chunk) st.uart = (String(st.uart || '') + chunk).slice(-8000);
                        } catch { /* markers are best-effort */ }
                        const uart: string = String(st.uart || '');
                        const say = (line: string) => {
                            try {
                                const tag = line + '\n';
                                for (let i = 0; i < tag.length; i++) {
                                    try { (self as any).emitTxByte(tag.charCodeAt(i), 'usbhost'); } catch { break; }
                                }
                            } catch { /* ignore */ }
                        };
                        const report = (link: string) => {
                            try {
                                if (st.link !== link || st.repRx !== st.rx || st.repEcho !== st.echo) {
                                    st.link = link; st.repRx = st.rx; st.repEcho = st.echo;
                                    (usink as any).onUsbState?.(link, st.rx, st.echo);
                                }
                            } catch { /* ignore */ }
                        };
                        const fail = (msg: string) => { st.phase = 'dead'; try { say('USB_HOST:FAIL ' + msg); } catch { /* ignore */ } };
                        const takeIn = (ep: number): number[] | string | null => {
                            try {
                                const status = Number(mcu.usbInStatus(ep)) || 0;
                                if (status === 2) return 'STALL';
                                if (status === 1) return Array.from(mcu.usbTakeIn(ep) || []) as number[];
                            } catch { /* ignore */ }
                            return null;
                        };
                        const outZlp = (ep: number) => { try { mcu.usbInjectOut(ep, []); } catch { /* ignore */ } };
                        const eq = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
                        const HELLO = [72, 101, 108, 108, 111, 85, 83, 66];
                        const WORLD = [87, 111, 114, 108, 100, 33, 33, 33];
                        const bump = () => { st.waits = Number(st.waits || 0) + 1; return Number(st.waits) > 3000; };
                        // Post-enumeration latch watch: sample GINTSTS on
                        // the next drains to catch ENUMDNE being cleared
                        // after landing (bisecting in-app enum timeout).
                        if (st.phase !== 'init' && st.phase !== 'waitRst' && Number(st.rdbackN || 0) < 25) {
                            st.rdbackN = Number(st.rdbackN || 0) + 1;
                            try { console.log(`[USBDBG] rdback#${st.rdbackN} phase=${st.phase} GINTSTS=0x${(Number(mcu.read32?.(0x50000014)) >>> 0).toString(16)}`); } catch { /* ignore */ }
                        }
                        const dbg = (m: string) => { try { console.log(`[USBDBG] phase=${st.phase} waits=${st.waits} ${m}`); } catch { /* ignore */ } };
                        report(uart.includes('USB enum done') ? 'enumerated' : (st.phase === 'init' || st.phase === 'waitRst' ? 'init' : 'reset'));
                        switch (st.phase) {
                            case 'init':
                                if (uart.includes('USB init done')) {
                                    try { mcu.usbReset(); } catch { /* ignore */ }
                                    dbg('init marker seen -> usbReset called');
                                    say('USB_HOST:reset');
                                    st.phase = 'waitRst'; st.waits = 0;
                                } else if (bump()) fail('no init marker');
                                break;
                            case 'waitRst':
                                if (uart.includes('USBRST')) {
                                    try { mcu.usbEnumerated(); } catch { /* ignore */ }
                                    try { dbg(`USBRST marker seen -> usbEnumerated called; GINTSTSNow=0x${(Number(mcu.read32?.(0x50000014)) >>> 0).toString(16)}`); } catch { dbg('USBRST marker seen -> usbEnumerated called'); }
                                    st.phase = 'setupDev'; st.waits = 0;
                                } else if (bump()) fail('no USBRST');
                                break;
                            case 'setupDev':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 0x40, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeDev'; st.waits = 0;
                                break;
                            case 'takeDev': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on device desc');
                                else if (Array.isArray(r)) {
                                    if (r[1] !== 1 || r.length < 18) fail('bad device desc');
                                    else { outZlp(0); st.phase = 'setupCfg'; st.waits = 0; }
                                } else if (bump()) fail('device desc timeout');
                                break;
                            }
                            case 'setupCfg':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeCfg'; st.waits = 0;
                                break;
                            case 'takeCfg': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on config desc');
                                else if (Array.isArray(r)) {
                                    const total = (r[2] | (r[3] << 8)) >>> 0;
                                    if (r[1] !== 2 || total !== 67 || r.length !== 67 || r[4] !== 2) fail('bad config desc');
                                    else { outZlp(0); st.phase = 'setupLang'; st.waits = 0; }
                                } else if (bump()) fail('config desc timeout');
                                break;
                            }
                            case 'setupLang':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x00, 0x03, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeLang'; st.waits = 0;
                                break;
                            case 'takeLang': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on lang string');
                                else if (Array.isArray(r)) {
                                    if (!eq(r.slice(0, 4), [4, 3, 9, 4])) fail('bad lang string');
                                    else { outZlp(0); st.phase = 'setupStall'; st.waits = 0; }
                                } else if (bump()) fail('lang string timeout');
                                break;
                            }
                            case 'setupStall':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x09, 0x03, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'waitStall'; st.waits = 0;
                                break;
                            case 'waitStall': {
                                let s0 = 0;
                                try { s0 = Number(mcu.usbInStatus(0)) || 0; } catch { s0 = 0; }
                                if (s0 === 2) { st.phase = 'waitStallClear'; st.waits = 0; }
                                else if (bump()) fail('no STALL on missing string');
                                break;
                            }
                            case 'waitStallClear': {
                                let si = 0, so = 0;
                                try { si = Number(mcu.usbInStatus(0)) || 0; so = Number(mcu.usbOutStatus(0)) || 0; } catch { /* ignore */ }
                                if (uart.includes('USB stall clear') && si !== 2 && so !== 2) { st.phase = 'setupAddr'; st.waits = 0; }
                                else if (bump()) fail('STALL stuck');
                                break;
                            }
                            case 'setupAddr':
                                try { mcu.usbInjectSetup([0x00, 0x05, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeAddr'; st.waits = 0;
                                break;
                            case 'takeAddr': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_ADDRESS should ZLP');
                                    else { st.phase = 'setupCfg1'; st.waits = 0; }
                                } else if (bump()) fail('SET_ADDRESS timeout');
                                break;
                            }
                            case 'setupCfg1':
                                try { mcu.usbInjectSetup([0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeCfg1'; st.waits = 0;
                                break;
                            case 'takeCfg1': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_CONFIGURATION should ZLP');
                                    else { st.phase = 'setupLine'; st.waits = 0; }
                                } else if (bump()) fail('SET_CONFIGURATION timeout');
                                break;
                            }
                            case 'setupLine':
                                try { mcu.usbInjectSetup([0x21, 0x22, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeLine'; st.waits = 0;
                                break;
                            case 'takeLine': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_LINE_STATE should ZLP');
                                    else {
                                        try {
                                            mcu.usbInjectSetup([0x21, 0x20, 0, 0, 7, 0, 0, 0]);
                                            mcu.usbInjectOut(0, [0x00, 0xC2, 0x01, 0x00, 0x00, 0x00, 0x08]);
                                        } catch { fail('line coding inject'); break; }
                                        st.phase = 'takeLineData'; st.waits = 0;
                                    }
                                } else if (bump()) fail('SET_LINE_STATE timeout');
                                break;
                            }
                            case 'takeLineData': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_LINE_CODING status should ZLP');
                                    else { st.phase = 'echo1'; st.waits = 0; }
                                } else if (bump()) fail('SET_LINE_CODING timeout');
                                break;
                            }
                            case 'echo1':
                                try { mcu.usbInjectOut(1, HELLO); } catch { fail('bulk inject'); break; }
                                st.phase = 'takeEcho1'; st.waits = 0;
                                break;
                            case 'takeEcho1': {
                                const r = takeIn(1);
                                if (r === 'STALL') fail('STALL on EP1');
                                else if (Array.isArray(r)) {
                                    if (!eq(r, HELLO)) fail('echo1 mismatch');
                                    else { st.rx = Number(st.rx || 0) + 8; st.echo = 'HelloUSB'; st.phase = 'echo2'; st.waits = 0; }
                                } else if (bump()) fail('echo1 timeout');
                                break;
                            }
                            case 'echo2':
                                try { mcu.usbInjectOut(1, WORLD); } catch { fail('bulk inject'); break; }
                                st.phase = 'takeEcho2'; st.waits = 0;
                                break;
                            case 'takeEcho2': {
                                const r = takeIn(1);
                                if (r === 'STALL') fail('STALL on EP1');
                                else if (Array.isArray(r)) {
                                    if (!eq(r, WORLD)) fail('echo2 mismatch');
                                    else {
                                        st.rx = Number(st.rx || 0) + 8; st.echo = 'HelloUSB World!!!';
                                        say('USB_ECHO:PASS HelloUSB World!!!');
                                        st.phase = 'waitDone'; st.waits = 0;
                                    }
                                } else if (bump()) fail('echo2 timeout');
                                break;
                            }
                            case 'waitDone':
                                if (uart.includes('USB done')) { say('USB_HOST:PASS'); st.phase = 'done'; }
                                else if (bump()) fail('no USB done');
                                break;
                            default:
                                break; // done / dead: silent
                        }
                        report(uart.includes('USB enum done') ? 'enumerated' : (st.phase === 'init' || st.phase === 'waitRst' ? 'init' : 'reset'));
                    }
                } catch { /* USB host never breaks the drain */ }
                // Display-cell drains (DCMI/QSPI/FSMC/SAI): host-side proof
                // for the cell bound at load. Each fires once per boot.
                try {
                    const cell = String((self as any).f4Cell || '');
                    // Display sink for the bound cell (per-boot ref).
                    const sink: any = (cell === 'dcmi' || cell === 'qspi' || cell === 'fsmc')
                        ? self.f4Sink('ltdc') : null;
                    const say = (line: string) => {
                        try {
                            const tag = line + '\n';
                            for (let i = 0; i < tag.length; i++) {
                                try { (self as any).emitTxByte(tag.charCodeAt(i), 'f4cell'); } catch { break; }
                            }
                        } catch { /* ignore */ }
                    };
                    // DCMI: the fed sensor pattern (known at bind) as
                    // grayscale RGB. The guest proves the capture path
                    // (sensor -> FIFO -> DR) via its serial sum; the sink
                    // proves the same bytes reach human eyes.
                    if (sink && cell === 'dcmi' && !(self as any).f4Dcmi) {
                        (self as any).f4Dcmi = true;
                        const pat = f4DcmiPattern();
                        const px = new Array(16);
                        for (let i = 0; i < 16; i++) {
                            const g = pat[i] & 0xff;
                            px[i] = ((g << 16) | (g << 8) | g) >>> 0;
                        }
                        try { (sink as any).onRgbFrame?.(4, 4, px); } catch { /* ignore */ }
                        say('DCMI_SRC:PASS 4x4');
                    }
                    // QSPI: verify the full bound image through the AHB mmap
                    // window, then show it. The guest proves the indirect +
                    // mmap paths via its serial compare; the runner proves
                    // every word independently of guest serial.
                    if (sink && cell === 'qspi' && !(self as any).f4Qspi) {
                        let live = false;
                        try { live = !!(self.mcu as any)?.qspiMmapLive?.(); } catch { live = false; }
                        if (live) {
                            const img = f4QspiImage();
                            let ok = true;
                            const px = new Array(32 * 16);
                            for (let w = 0; w < 256; w++) {
                                let got = 0;
                                try { got = Number((self.mcu as any).qspiMmapRead(w * 4)) >>> 0; } catch { ok = false; break; }
                                const exp = (img[w * 4] | (img[w * 4 + 1] << 8) | (img[w * 4 + 2] << 16) | (img[w * 4 + 3] << 24)) >>> 0;
                                if (got !== exp) { ok = false; break; }
                                px[w * 2] = f4Rgb565ToPacked(img[w * 4], img[w * 4 + 1]);
                                px[w * 2 + 1] = f4Rgb565ToPacked(img[w * 4 + 2], img[w * 4 + 3]);
                            }
                            if (ok) {
                                (self as any).f4Qspi = true;
                                try { (sink as any).onRgbFrame?.(32, 16, px); } catch { /* ignore */ }
                                say('QSPI_MMAP:PASS 256');
                            } else {
                                say('QSPI_MMAP:FAIL');
                                (self as any).f4Qspi = true;
                            }
                        }
                    }
                    // FSMC: the 8080 handler collected post-RAMWR pixels;
                    // show the 8x8 burst once 64 words land.
                    if (sink && cell === 'fsmc') {
                        const fst: any = (self as any).f4Fsmc;
                        if (fst && fst.pixels && fst.pixels.length >= 64 && !fst.pushed) {
                            fst.pushed = true;
                            const px = new Array(64);
                            for (let i = 0; i < 64; i++) {
                                const v = Number(fst.pixels[i]) & 0xffff;
                                px[i] = f4Rgb565ToPacked(v & 0xff, (v >> 8) & 0xff);
                            }
                            try { (sink as any).onRgbFrame?.(8, 8, px); } catch { /* ignore */ }
                            say('FSMC_PX:64');
                        }
                    }
                    // SAI audio-bus loopback (narrow claim: guest SAI_A_DR
                    // writes land in the shared capture FIFO — no SAI
                    // frame/slot/clock behavior exists in the model). The
                    // model FIFO drains into the speaker ring per step, so
                    // accumulate ring samples across drains (gating on the
                    // model FIFO level races the per-step drain and never
                    // fires). The FIFO cannot be faked by guest serial, so
                    // matching samples are independent proof.
                    if (!(self as any).f4SaiDone) {
                        const acc: number[] = ((self as any).f4SaiAcc = (self as any).f4SaiAcc || []);
                        if (acc.length < 16) {
                            // Cadence: takeSpeakerSamples is a wasm→JS copy
                            // every drain, but the capture FIFO persists in
                            // the model — polling every 4th drain (~32ms)
                            // accumulates the same samples in the same order
                            // (guest writes 16 per ~3s; no ring pressure).
                            const saiTick = (Number((self as any).f4SaiTick) || 0) + 1;
                            (self as any).f4SaiTick = saiTick;
                            if (saiTick % 4 === 1) {
                                try {
                                    const samples: ArrayLike<number> = (self.mcu as any)?.takeSpeakerSamples?.() || [];
                                    for (let i = 0; i < samples.length && acc.length < 16; i++) {
                                        acc.push(Math.round(Number((samples as any)[i]) * 32768));
                                    }
                                } catch { /* ignore */ }
                            }
                        }
                        if (acc.length >= 16) {
                            (self as any).f4SaiDone = true;
                            let sum = 0;
                            for (let i = 0; i < 16; i++) sum += acc[i];
                            say('SAI_CAP:16:' + sum);
                        }
                    }
                } catch { /* display drains never break the drain */ }
                // System-cell markers (sys specs): arm host-observed
                // event callbacks once + poll power-mode on change.
                // Additive; silent when unused.
                try {
                    const mcuS: any = self.mcu as any;
                    const say = (line: string) => {
                        try {
                            const tag = line + '\n';
                            for (let i = 0; i < tag.length; i++) {
                                // Source 'uart0', NOT a private 'f4sys' source:
                                // the page's serial ingress arbitrates ONE
                                // source per board per 240ms (useSerialIngress
                                // drops a chunk whose source differs from the
                                // last accepted one inside that window). With a
                                // private source the marker flipped the
                                // arbitration state and the BOARD'S OWN output
                                // was silently dropped — the PWR cell lost
                                // every guest line to the F4PWR_MODE marker
                                // and the Debug cell lost the ITM bytes.
                                // Same fix as the F4CLK divider marker above.
                                try { (self as any).emitTxByte(tag.charCodeAt(i), 'uart0'); } catch { break; }
                            }
                        } catch { /* ignore */ }
                    };
                    try {
                        if (mcuS && !((self as any).f4SysWired)) {
                            (self as any).f4SysWired = true;
                            try { mcuS.onDmaTc = (c: number, s: number) => { try { say('F4DMA_TC:' + c + ':' + s); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            try { mcuS.onWdogReset = (w: number) => { try { say('F4WDOG_RST:' + w); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            try { mcuS.onRtcAlarm = (a: number) => { try { say('F4RTC_ALARM:' + a); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            try { mcuS.onExtiEdge = (l: number) => { try { say('F4EXTI_EDGE:' + l); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            // ITM stimulus bytes: 'uart0' for the same ingress
                            // reason as the markers above — a private source
                            // made the page drop the ITM stream.
                            try { mcuS.onItmByte = (p: number, b: number) => { try { (self as any).emitTxByte(Number(b) & 0xff, 'uart0'); } catch { /* ignore */ } }; } catch { /* ignore */ }
                        }
                    } catch { /* wiring never breaks the drain */ }
                    // Rare-event cadence (F1 f1PwrTick parity): PWR_CR is
                    // firmware-static for whole runs — one MMIO FFI every 8th
                    // drain (~64ms wall) reports the same transitions with
                    // 1/8th the crossings. First drain always samples so the
                    // initial mode marker never waits. Marker sequence
                    // otherwise unchanged.
                    try {
                        const dc = (Number((self as any).f4DrainCount) || 0);
                        if (dc === 1 || dc % 8 === 0) {
                            const pm = (mcuS && typeof mcuS.pwrMode === 'function') ? Number(mcuS.pwrMode()) : -1;
                            if (pm >= 0 && pm !== Number((self as any).f4PwrLast ?? 0)) { (self as any).f4PwrLast = pm; say('F4PWR_MODE:' + pm); }
                        }
                    } catch { /* ignore */ }
                } catch { /* f4sys markers never break the drain */ }
                if (!txQueue.length) return [];
                return txQueue.splice(0, Math.min(txQueue.length, 1024));
            },
            injectUartByte(value: number) {
                // RX goes to the board's own Serial port: usart2 on plain
                // Disco F407, usart1 everywhere else (mirrors uart_addr).
                const ch = String.fromCharCode(value & 0xff);
                try {
                    if (f4SerialUsart(self.chip) === 2) self.mcu?.usart2?.send?.(ch);
                    else self.mcu?.usart1?.send?.(ch);
                } catch { /* ignore */ }
            },
            getPc(): number {
                try { return Number(self.mcu?.getPc?.()) || 0; } catch { return 0; }
            },
            // Input injection for the base bidirectional poll. Package API:
            // gpio.pin(bank, n).setInput(bool) (index.d.ts).
            setGpioInput(pinId: string, high: boolean): void {
                try {
                    const raw = String(pinId || '').toUpperCase();
                    const m = raw.match(/^P?([A-K])(\d{1,2})$/);
                    if (!m) return;
                    self.mcu?.gpio?.pin?.(m[1], Number(m[2]))?.setInput?.(!!high);
                    // IDR is what digitalRead() samples. The engine only
                    // refreshes it on an observed edge, so a level static from
                    // reset reads 0 forever. Mirror it directly (GPIO base
                    // 0x40020000, IDR +0x10, 0x400 stride; F4 register map).
                    try {
                        const emu = (self.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function' && typeof emu.periphWrite === 'function') {
                            const gpioBase = self.isF1Chip()
                                ? 0x40010808
                                : (self.chip.includes('wb55') ? 0x48000010 : 0x40020010);
                            const idrAddr = gpioBase + (m[1].charCodeAt(0) - 65) * 0x400;
                            const n = Number(m[2]);
                            const cur = emu.periphRead(idrAddr, 4) >>> 0;
                            const mask = (1 << n) >>> 0;
                            const next = high ? ((cur | mask) >>> 0) : ((cur & ~mask) >>> 0);
                            if (next !== cur) emu.periphWrite(idrAddr, 4, next);
                        }
                    } catch { /* ignore */ }
                } catch { /* ignore */ }
            },
            readAnalog(_ref: string): number {
                return NaN; // no ADC read path on the facade.
            },
            close(): void {
                try { gpioUnsubs.forEach((u) => { try { u(); } catch { /* ignore */ } }); } catch { /* ignore */ }
                try { self.stopF4NetLink(); } catch { /* ignore */ }
                try { self.mcu?.close?.(); } catch { /* ignore */ }
                self.mcu = null;
            },
            resetEngine(): void {
                try { self.mcu?.reset?.(); } catch { /* ignore */ }
            },
        };
    }

    /** Start the unified-gateway Ethernet link (post-create, pre-step).
     * Requires the facade ethInject + an ETH-capable chip. Link up is
     * driven so BMSR/PHYSTS report carrier (silicon: external PHY). */
    private startF4NetLink(): void {
        if (this.netLink || !this.mcu) return;
        try {
            if (!this.f4EthCapable) return;
            if (typeof (this.mcu as any)?.ethInject !== 'function') return;
            try {
                if (typeof (this.mcu as any)?.ethSetLink === 'function') (this.mcu as any).ethSetLink(true);
            } catch { /* link never breaks boot */ }
            const room = this.netSessionId || String(this.boardId || 'f4');
            const battrs: any = this.compAttrById?.get?.(this.boardId) || {};
            const isPrivate = String(battrs?.privateGateway || '') === 'true';
            const gwUrl = resolveGatewayUrl(battrs?.gatewayUrl || battrs?.netGatewayUrl, isPrivate, this.netGatewayUrl || GATEWAY_DEFAULT_URL);
            const link = new GatewayLink(gwUrl, room, {
                onFrame: (frame: Uint8Array) => {
                    try {
                        const cpy = frame.slice();
                        this.netRx.push(cpy);
                        if (this.netRx.length > 256) this.netRx.shift();
                    } catch { /* ingress never breaks the sim */ }
                },
                onStatus: (s) => {
                    try {
                        this.netUp = !!s.up;
                        if (s.ip) this.netIp = s.ip;
                        const txBytes = s.txBytes || 0;
                        const rxBytes = s.rxBytes || 0;
                        const portForward = s.portForward || '';
                        const key = `${this.netUp ? '1' : '0'}|${this.netIp}|${portForward}|${txBytes}|${rxBytes}`;
                        if (key === this.netLastPublished) return;
                        this.netLastPublished = key;
                        const inst = this.instances.get(this.boardId);
                        try { (inst as any)?.setState?.({ netUp: this.netUp, netIp: this.netIp, portForward, txBytes, rxBytes }); } catch { /* ignore */ }
                        try {
                            (self as any).postMessage?.({
                                type: 'NET_STATUS',
                                boardId: this.boardId,
                                status: {
                                    up: this.netUp,
                                    ip: this.netIp,
                                    room: s.room || '',
                                    portForward,
                                    txBytes,
                                    rxBytes,
                                    txPackets: s.txPackets || 0,
                                    rxPackets: s.rxPackets || 0,
                                },
                            });
                        } catch { /* ignore */ }
                    } catch { /* status never breaks the sim */ }
                },
            });
            this.netLink = link;
            link.open();
        } catch { /* link never breaks boot */ }
    }

    private publishNetStatus(): void {
        try {
            const st = this.netLink?.getStats();
            const txBytes = st?.txBytes || 0;
            const rxBytes = st?.rxBytes || 0;
            const key = `${this.netUp ? '1' : '0'}|${this.netIp}|${txBytes}|${rxBytes}`;
            if (key === this.netLastPublished) return;
            this.netLastPublished = key;
            const inst = this.instances.get(this.boardId);
            try { (inst as any)?.setState?.({ netUp: this.netUp, netIp: this.netIp, txBytes, rxBytes }); } catch { /* ignore */ }
            try {
                (self as any).postMessage?.({
                    type: 'NET_STATUS',
                    boardId: this.boardId,
                    status: {
                        up: this.netUp,
                        ip: this.netIp,
                        room: st?.room || '',
                        txBytes,
                        rxBytes,
                        txPackets: st?.txPackets || 0,
                        rxPackets: st?.rxPackets || 0,
                    },
                });
            } catch { /* ignore */ }
        } catch { /* status never breaks the sim */ }
    }

    exportPcap(): Uint8Array | null {
        return this.netLink ? this.netLink.exportPcap() : null;
    }

    /** Per-drain pump: TX queue → gateway, queued RX → ethInject (≤8). */
    private pumpF4NetLink(): void {
        const link = this.netLink;
        const mcu = this.mcu as any;
        if (!link || !mcu) return;
        try {
            if (link.isOpen && this.netTx.length > 0) {
                const batch = this.netTx.splice(0, this.netTx.length);
                for (const f of batch) { try { link.send(f); } catch { /* ignore */ } }
            }
            if (this.netRx.length > 0 && typeof mcu?.ethInject === 'function') {
                const batch = this.netRx.splice(0, Math.min(8, this.netRx.length));
                for (const f of batch) { try { mcu.ethInject(f); } catch { /* ignore */ } }
            }
            this.publishNetStatus();
        } catch { /* pump never breaks the drain */ }
    }

    /** Tear down the Ethernet link (close). */
    private stopF4NetLink(): void {
        try { this.netLink?.close(); } catch { /* ignore */ }
        this.netLink = null;
        this.netTx = [];
        this.netRx = [];
        try {
            if (typeof (this.mcu as any)?.ethSetLink === 'function') (this.mcu as any).ethSetLink(false);
        } catch { /* ignore */ }
    }

    private hookGpio(unsubs: Array<() => void>): void {
        if (!this.mcu?.gpio) return;
        // F407 exposes banks A–K; F401/F411 A–F; F429 A–K. Watch the
        // header-relevant subset; per-chip LED (BOARD_LED map) drives state.
        const banks = ['A', 'B', 'C', 'D', 'E'];
        const led = f4LedFor(this.chip);
        for (const bank of banks) {
            for (let pin = 0; pin < 16; pin++) {
                try {
                    const h = this.mcu.gpio.pin(bank, pin);
                    const u = h.on('change', (high: boolean) => {
                        this.publishGpio(`P${bank}${pin}`, !!high);
                        if (bank === led.bank && pin === led.pin) {
                            try { (this.instances.get(this.boardId) as any)?.setState?.({ builtInLed: !!high }); } catch { /* ignore */ }
                        }
                        if (bank === 'B' && (pin === 0 || pin === 1)) {
                            try {
                                const bInst = this.instances.get(this.boardId) as any;
                                if (pin === 0 && typeof bInst?.setDisplayDC === 'function') {
                                    bInst.setDisplayDC(!!high, Math.floor((this as any).simCycleCount || 0));
                                } else if (pin === 1 && typeof bInst?.getDisplay === 'function') {
                                    bInst.getDisplay()?.onPinStateChange?.('RST', !!high, Math.floor((this as any).simCycleCount || 0));
                                }
                            } catch { /* ignore */ }
                        }
                    });
                    if (typeof u === 'function') unsubs.push(u);
                    // Seed the initial level: hooks are change-only, so a
                    // pin resting at its reset level (e.g. PB13 driven LOW
                    // == reset LOW) never publishes — pinStates stays
                    // empty and the DC solver treats the net as floating
                    // (KS2E COIL2 solved to 5.0V through the coil instead
                    // of the driven 0V, relay never energized).
                    try { this.publishGpio(`P${bank}${pin}`, !!h.read()); } catch { /* ignore */ }
                } catch { /* skip missing pin */ }
            }
        }
        // F429 PG13 lives outside the A–E subset — watch it explicitly.
        if (led.bank === 'G') {
            try {
                const h = this.mcu.gpio.pin('G', 13);
                const u = h.on('change', (high: boolean) => {
                    this.publishGpio('PG13', !!high);
                    try { (this.instances.get(this.boardId) as any)?.setState?.({ builtInLed: !!high }); } catch { /* ignore */ }
                });
                if (typeof u === 'function') unsubs.push(u);
            } catch { /* skip missing pin */ }
        }
    }

    // PWM edge measurement for PWMProtocol-class consumers (servo, buzzer,
    // speaker, tb6612): the base dispatchOptionalProtocols funnel calls
    // onPWM(pin, {boardPin, isHigh}) with NO freq/duty/pulseUs, which
    // PWMProtocol can never settle on (proven live: servo/buzzer/speaker
    // pinToggles advance while pwmFrequencyHz/pulseUs stay 0). Measure
    // real edges here instead: hook stamps are simCycleCount-domain, and
    // slice quantization is absorbed by averaging the last 8 periods
    // before feeding settled meta (the protocol's own 4-sample stability
    // window then sees <5% jitter on a steady signal). Timer-AF outputs
    // (analogWrite) produce no GPIO change hooks at all — those pins are
    // served by the TIM3 tap extension (f4FeedTapPwm) when they land on
    // TIM3_CH1 (PA6), the one timer the engine tap reports.
    private f4PwmEdges = new Map<string, { level: boolean; lastRise: number; lastFall: number; pulses: number[]; periods: number[] }>();

    protected override publishGpio(pinId: string, isHigh: boolean, analogV?: number, stampOverride?: number): void {
        try { this.f4MeasurePwmEdge(pinId, !!isHigh, Number.isFinite(stampOverride as number) ? Math.floor(stampOverride as number) : Math.floor(Number((this as any).simCycleCount) || 0)); } catch { /* measurement never breaks publishing */ }
        super.publishGpio(pinId, isHigh, analogV, stampOverride);
    }

    private f4MeasurePwmEdge(pinId: string, isHigh: boolean, stamp: number): void {
        if (!Number.isFinite(stamp)) return;
        let e = this.f4PwmEdges.get(pinId);
        if (!e) { e = { level: isHigh, lastRise: -1, lastFall: -1, pulses: [], periods: [] }; this.f4PwmEdges.set(pinId, e); return; }
        if (e.level === isHigh) return; // same-level re-delivery (publishGpio dedups identically)
        e.level = isHigh;
        if (isHigh) {
            if (e.lastRise >= 0) {
                const period = stamp - e.lastRise;
                if (period > 0) { e.periods.push(period); if (e.periods.length > 8) e.periods.shift(); }
                if (e.lastFall > e.lastRise) {
                    const pulse = e.lastFall - e.lastRise;
                    if (pulse > 0) { e.pulses.push(pulse); if (e.pulses.length > 8) e.pulses.shift(); }
                }
            }
            e.lastRise = stamp;
        } else {
            if (e.lastRise >= 0 && stamp > e.lastRise) {
                e.pulses.push(stamp - e.lastRise);
                if (e.pulses.length > 8) e.pulses.shift();
            }
            e.lastFall = stamp;
        }
        if (e.pulses.length < 2 || e.periods.length < 2) return;
        const perUs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 168);
        const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
        const periodUs = avg(e.periods) / perUs;
        const pulseUs = avg(e.pulses) / perUs;
        if (!(periodUs > 1) || !(pulseUs >= 1) || pulseUs >= periodUs) return;
        const frequencyHz = 1e6 / periodUs;
        if (!(frequencyHz > 0) || frequencyHz > 1e6) return;
        const dutyCycle = pulseUs / periodUs;
        for (const ep of this.getProtocolEndpointsForPin(pinId)) {
            try {
                const inst: any = ep.inst as any;
                if (typeof inst?.onPWM !== 'function' || typeof inst?.getPWMPinNames !== 'function') continue;
                const names = (inst.getPWMPinNames() as any[]).map((n) => String(n).toUpperCase());
                if (!names.includes(String(ep.pinId).toUpperCase())) continue;
                inst.onPWM(ep.pinId, { frequencyHz, dutyCycle, pulseUs, periodUs, widthExact: true, cycles: stamp });
            } catch { /* one instance never breaks pwm measurement */ }
        }
    }

    /** TIM3-tap extension: feed PWMProtocol-class endpoints wired to a
     *  TIM3_CH1 board pin (PA6) from the engine buzzer tap's freq/duty
     *  (pulseUs derived duty×period — the tap reports the modeled timer
     *  regs, so this is measured, not synthesized). */
    private f4FeedTapPwm(duty: number, freqTrue: number): void {
        try {
            if (!(duty > 0) || !(freqTrue > 0)) return;
            const periodUs = 1e6 / freqTrue;
            const pulseUs = duty * periodUs;
            if (!(pulseUs >= 1)) return;
            for (const pinId of ['PA6']) {
                for (const ep of this.getProtocolEndpointsForPin(pinId)) {
                    try {
                        const inst: any = ep.inst as any;
                        if (typeof inst?.onPWM !== 'function' || typeof inst?.getPWMPinNames !== 'function') continue;
                        const names = (inst.getPWMPinNames() as any[]).map((n) => String(n).toUpperCase());
                        if (!names.includes(String(ep.pinId).toUpperCase())) continue;
                        inst.onPWM(ep.pinId, { frequencyHz: freqTrue, dutyCycle: duty, pulseUs, periodUs, widthExact: true });
                    } catch { /* ignore */ }
                }
            }
        } catch { /* tap feed never breaks the drain */ }
    }

    // Closed-loop pace state (runner-local; the shared base governor in
    // arm-runner-base.ts only brakes when virtual time LEADS wall by >120ms,
    // it never adds budget when the engine falls behind). Anchors are
    // rebased on boot/compile stalls exactly like the base governor.
    private paceWallAnchor = 0;
    private paceSimAnchor = 0;

    protected budgetForDelta(deltaMs: number): number {
        const now = performance.now();
        const sim = Number(this.getSimulatedTimeMs()) || 0;
        const instrPerGuestMs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 168) * 1000;
        const speed = Math.max(0.05, Number(this.speed) || 1);
        if (!this.paceWallAnchor) {
            this.paceWallAnchor = now;
            this.paceSimAnchor = sim;
        }
        const wallMs = Math.max(0, now - this.paceWallAnchor);
        let errMs = wallMs * speed - Math.max(0, sim - this.paceSimAnchor);
        // Page load / compile / stopped simulation can leave minutes of
        // wall with zero guest time; rebase instead of trying to catch up.
        if (errMs > 5000) {
            this.paceWallAnchor = now;
            this.paceSimAnchor = sim;
            errMs = 0;
        }
        // Steady 500K/ms retains the measured headroom; the error term
        // catches up after a CPU stall and brakes when the guest leads.
        // F4 gain is deliberately low (0.1): at 0.5 the correction zeroed
        // the budget by ~60ms of lead, so short loop windows finished
        // paused at/below 1.0x; at 0.1 the base governor's 300ms lead cap
        // (paceLeadCapMs) is the brake that matters and sustained pace
        // still converges to speed×wall. Keep the proven 500K/ms steady
        // headroom (1x guest time needs only ~168K/72K instr/ms; a 3x
        // request lets the engine recover from short CPU stalls), then
        // modulate with the pace error.
        // Scale steady headroom proportionally to the chip's clock (3× real-time
        // headroom on F1/72 MHz as well as F4/168 MHz) so F1 never spirals into
        // 60M-instruction mega-ticks blocking the drain/pace loop.
        const steady = Math.max(0, deltaMs) * Math.min(500000, instrPerGuestMs * 3) * speed;
        const correction = errMs * instrPerGuestMs * 0.1;
        return Math.floor(Math.max(0, steady + correction));
    }

    protected override tickIntervalMs(): number {
        // 2ms (not the 8ms base): the 8ms sleep was ~40% of every tick
        // wall with zero guest-time value (guest time advances only via
        // execute calls). The runner lives in a worker thread; 2ms keeps
        // message/UI breath while returning the wall to the engine.
        return 2;
    }

    protected override paceLeadCapMs(): number {
        // The F4 engine bursts well ahead of wall on loop workloads
        // (translated blocks); a 120ms lead cap spends much of a short
        // bench window paused. 300ms keeps sustained pace at speed×wall
        // (the cap still brakes) while letting bursts finish.
        return 300;
    }

    protected maxBudgetPerTick(): number {
        // Flipper Zero (STM32WB55 @ 64 MHz, tb:false interpreter) stays responsive
        // with bounded per-tick bursts; F1 (72 MHz) caps at 2M (~28ms guest)
        // to avoid 256-slice runaway blocks; other F4/H7 TB guests use 60M.
        const fs = (this as any).flipperState;
        if (fs) return fs.phase === 'boot' ? 8_000_000 : 2_000_000;
        if (this.isF1Chip()) return 2_000_000;
        return 60_000_000;
    }
}
