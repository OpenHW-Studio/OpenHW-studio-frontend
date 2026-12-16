/**
 * stm32f1-runner.ts — STM32F103 Blue Pill BoardRunner over stm32f1-emu@3.3.0.
 *
 * Engine: `STM32F1` facade. One instance per board runner (verified
 * isolated).
 *
 * Firmware contract (boardHexMap carries `compiled.hex`):
 *   Arduino `.bin` → backend `bin` artifact = `<sketch>.ino.bin` (raw app
 *   image), raw base64 → fromBin. Verified: boots, Serial.println reaches
 *   usart1.onData. ELF magic `7F 45 4C 46` → fromELF, leading `:` → fromHex.
 *   `chip` option selects the stm32f1-emu builtin table (default
 *   stm32f103c8 Blue Pill; cb/rc/maple_mini/nucleo_f103rb/gd32_* pass
 *   through to createEmulator sizes + IDCODE; board TYPE implies the chip
 *   when the opt is absent).
 *   Per-variant LEDs (c8/cb/rc/gd32→PC13, maple→PB1, nucleo→PA5);
 *   USART2 (PA2/PA3, Nucleo ST-Link VCP) drains alongside USART1.
 *
 * UART: `usart1.onData` TX hook → emit; `usart1.send`/`uartRx` RX. GPIO:
 * `gpio.pin(port, n).on('change')` out → publish; `setInput/setAnalog` in.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import {
  collectI2CSlaveAddresses,
  createI2CBridge,
  createSPIBridge,
  levelPassiveNets,
  type I2CBridge,
  type SPIBridge,
} from '../bus-bridge.ts';
import type { ComponentContext, EngineAdapter, IComponent } from '@openhw/emulator';

// Blue Pill USART1: TX=PA9, RX=PA10.
// Board LED map (matches emulator shells + package chip table):
//   c8/cb/rc/gd32_* → PC13, maple_mini → PB1, nucleo_f103rb → PA5.
// USART map: usart1→PA9/PA10 on ALL variants; nucleo ALSO wires USART2
// (PA2/PA3, ST-Link VCP) — runner drains usart1+usart2 TX, RX injects both.
const F1_UART_TX = ['PA9', 'A9', 'TX', 'TX0', 'TX1'];
const F1_UART_RX = ['PA10', 'A10', 'RX', 'RX0', 'RX1'];
const F1_UART2_TX = ['PA2', 'A2', 'TX2'];
const F1_UART2_RX = ['PA3', 'A3', 'RX2'];

function f1LedFor(chip: string): { port: string; pin: number } {
    const c = String(chip || '').toLowerCase();
    if (c.includes('maple')) return { port: 'B', pin: 1 };
    if (c.includes('nucleo')) return { port: 'A', pin: 5 };
    return { port: 'C', pin: 13 };
}

// Board type → package chip key (explicit `chip` opt/attr always wins).
// Matches the 7 emulator shells + legacy bluepill types.
function f1ChipForType(boardType: string): string {
    const t = String(boardType || '').toLowerCase();
    if (t.includes('maple')) return 'maple_mini';
    if (t.includes('nucleo')) return 'nucleo_f103rb';
    if (t.includes('gd32')) {
        if (t.includes('rb')) return 'gd32f103rb';
        if (t.includes('cb')) return 'gd32f103cb';
        return 'gd32f103c8';
    }
    if (t.includes('f103cb') || t.includes('103cb') || (t.includes('cb') && t.includes('103'))) return 'stm32f103cb';
    if (t.includes('f103rc') || t.includes('103rc') || (t.includes('rc') && t.includes('103'))) return 'stm32f103rc';
    return 'stm32f103c8';
}

function b64ToU8(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** Board pin label → [PORT letter, pin number] (PA9/A9/9 → [A,9]). */
function portPinFor(pinId: string): [string, number] | [null, -1] {
    const raw = String(pinId || '').toUpperCase();
    let m = raw.match(/^P([A-G])(\d{1,2})$/);
    if (m) return [m[1], Number(m[2])];
    m = raw.match(/^([A-G])(\d{1,2})$/);
    if (m) return [m[1], Number(m[2])];
    return [null, -1];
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
// so behavior is identical either way. The one runner-local legacy handle
// (_boardEdgeCycle, exact engine edge stamps) IS installed from this
// adapter (edgeCycleFor below). No component consumes ctx yet (Phase 3
// init(ctx)); rng/setSeed delegate to the base adapter's seeded PRNG.
// stepQuantum(cycles) is exposed like the base adapter's (lockstep pacing
// conversion) but 'quantum-sync' is NOT claimed: F1 is single-core.
interface Stm32f1AdapterHost {
    drivePin(boardPin: string, high: boolean): void;
    pinLevel(boardPin: string): boolean | undefined;
    nowCycles(): number;
    cyclesPerUs(): number;
    schedule(delayCycles: number, cb: () => void): void;
    stepQuantumMs?(simMs: number): void;
    edgeCycle?(compId: string, pinId: string): number;
    /** Canonical seeded-PRNG state lives on the base adapter (options.seed
     *  honored there); this adapter delegates so every ctx shares one state. */
    drawRng(): number;
    reseedRng(seed: number): void;
}

export class Stm32f1EngineAdapter implements EngineAdapter {
    constructor(private readonly host: Stm32f1AdapterHost) {}
    capabilities(): string[] {
        // Verified code paths in this runner: gpio (engine gpio hooks +
        // setGpioInput), uart (usart1/usart2 onData + send), i2c (I2C1
        // bridge via wireBusBridges), spi (SPI1 bridge + injectMiso), pwm
        // (TIM endpoints → onPWMSignal), 1wire (DHT/OneWire fine stepping:
        // dhtFineEngaged/stepDhtFine + presence caches), neopixel (exact
        // _boardEdgeCycle edge stamps for µs pulse decode). NOT claimed:
        // quantum-sync (single-core), sd/persistence (no runner-attached
        // SD device or fs() seam in this runner; SD rides generic SPI
        // bridge models).
        return ['gpio', 'uart', 'i2c', 'spi', 'pwm', '1wire', 'neopixel'];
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
    /** Reseed the canonical (base adapter) PRNG shared by every ctx. */
    setSeed(seed: number): void {
        try { this.host.reseedRng(Math.floor(Number(seed) || 0)); } catch { /* seed never breaks sim */ }
    }
    /** @deprecated Backs the legacy `_boardEdgeCycle` handle (installed from
     *  this adapter in buildAdcCache): exact engine edge stamp for one
     *  component pin, or NaN when never stamped. */
    edgeCycleFor(compId: string, pinId: string): number {
        try { return this.host.edgeCycle?.(String(compId), String(pinId)) ?? NaN; } catch { return NaN; }
    }
}

export class Stm32f1Runner extends ArmRunnerBase {
    protected uartTxPins = [...F1_UART_TX, ...F1_UART2_TX];
    protected uartRxPins = [...F1_UART_RX, ...F1_UART2_RX];
    protected engine = this.makeEngine();

    /** Phase 2 EngineAdapter over the base-installed legacy handles (same
     *  underlying ops; see Stm32f1EngineAdapter). Declared after `engine` so
     *  host closures defer to it at call time. */
    readonly engineAdapter = new Stm32f1EngineAdapter({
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
        edgeCycle: (compId, pinId) => { try { return this.f1EdgeTcounts.get(`${compId}:${pinId}`) ?? NaN; } catch { return NaN; } },
        drawRng: () => { try { return this.getEngineAdapter().rng(); } catch { return 0; } },
        reseedRng: (seed) => { try { this.getEngineAdapter().setSeed(seed); } catch { /* ignore */ } },
    });
    private mcu: any = null;
    private chip: string;

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { chip?: string } = {},
    ) {
        super(hexData, componentsDef, wiresDef, onStateUpdate, options);
        // Chip map: stm32f1-emu builtin table (flash/RAM/IDCODE) —
        // stm32f103c8 (Blue Pill default), stm32f103cb/maple_mini,
        // stm32f103rc, nucleo_f103rb, gd32f103c8/cb/rb. Attr / option wins;
        // board TYPE implies the chip when no explicit chip is given
        // (openhw-stm32-maple-mini → maple_mini, etc.).
        const optChip = String((options as any)?.chip || '');
        const typeStr = String((options as any)?.boardType || '');
        this.chip = (/^[a-z0-9_+-]+$/i.test(optChip) && optChip ? optChip : f1ChipForType(typeStr)).toLowerCase();
        // Snapshot component attrs for generic bus address resolution (the
        // base doesn't retain componentsDef; bridges read this map).
        try {
            const defs = Array.isArray(componentsDef) ? componentsDef : [];
            this.compAttrById = new Map();
            for (const c of defs) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), c.attrs || {});
            }
        } catch { /* snapshot never breaks construction */ }
        void this.boot('openhw-stm32-bluepill');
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

    /** Phase 2 determinism seam: reseed this runner's adapter PRNG (§9.7). */
    public setSeed(seed: number): void { this.engineAdapter.setSeed(seed); }
    /** Next seeded-PRNG draw in [0,1) from this runner's adapter. */
    public rng(): number { return this.engineAdapter.rng(); }

    private compAttrById: Map<string, any> = new Map();
    private i2cBridge: I2CBridge | null = null;
    private spiBridge: SPIBridge | null = null;
    private spiLastMs = 0;

    // Per-drain throttle state (see drainUartOut): the USB-sink ref is
    // cached per boot (O(1) liveness pin per tick; full instance scans
    // only on first sight, plus every ~2s while sink-less so a
    // late-added device is still picked up), and the power-mode FFI is
    // sampled every 8th drain (~64ms wall — mode changes are
    // firmware-rare). Emitted marker sequences are unchanged; only the
    // sampling rate drops.
    private f1DrainCount = 0;
    private f1UsbSink: any = null;
    private f1UsbSinkValid = false;
    private f1UsbRescanAt = -1000;
    private f1PwrTick = 0;
    private f1PwrSupported: boolean | null = null;

    // Per-boot net caches (F4 buildAdcCache pattern — nets never change
    // mid-run): ADC board-pin nets + off-board drivers + rail targets +
    // rail nets, onPWM listeners, one-wire presence. Drains walk the
    // caches; no pinToNet/instance scans in the hot loop. Rebuilt every
    // loadFirmware. The tickMHz cursors reset per boot AND per
    // resetEngine: a recreated emulator serves fresh full-clock LOADs,
    // which would otherwise match the stale cursors and skip
    // re-division forever.
    private f1AdcCache: {
        pins: Array<{ pin: string; ch: number; netId: number | undefined }>;
        driversOnNet: Map<number, Array<{ inst: any; pin: string }>>;
        netsWith3V3: Set<number>;
        netsWith5V: Set<number>;
        rails: Array<{ inst: any; nm: string; netId: number | undefined; volts: number; hi5: boolean }>;
    } | null = null;
    private f1PwmInsts: any[] | null = null;
    // Per-pin TIM -> onPWMSignal endpoints (servo/RGB/buzzer/TB6612):
    // board pin (upper-case, e.g. 'PA8') -> wired component PWM pins.
    private f1PwmEndpoints: Map<string, Array<{ inst: any; pinId: string }>> | null = null;
    // Exact engine edge stamps (tcount) per component pin (comp:pin),
    // served to models via _boardEdgeCycle for µs pulse decoding
    // (NeoPixel WS2812 bits are far below tick-batch stamp resolution).
    private f1EdgeTcounts: Map<string, number> = new Map();
    private f1DhtPresent: boolean | null = null;
    private f1OneWirePresent = false;
    // HX711-class bit-bang (model-driven DT pin + SCK clocking): guest
    // samples DT ~5µs after each SCK rising edge, below the 512-instr
    // (~7µs) fine slice — needs 32-instr slices while engaged.
    private f1HxPresent = false;
    // OneWire activity window (simCycleCount domain): refreshed on
    // every DQ edge publish; while open, stepDhtFine's post-guard tail
    // keeps 512-cycle poll cadence instead of one coarse execute —
    // a guest release landing in a coarse tail otherwise publishes
    // ~276ms late (rest of the 20M tick budget), so presence/sample
    // windows are missed deterministically by batch phase.
    private f1OwWindowUntil = 0;
    private f1TickDiv = 0;
    private f1TickRaw = 0;
    private f1TickApplied = 0;
    private f1PwmTick = 0;
    private f1ChunkCount = 0;
    // Per-boot skip gates + hot-loop caches (nets/instances/pins are
    // constructor-fixed — buildNetlist runs once in the base constructor
    // and instantiateComponents never adds mid-run — so freezing these per
    // loadFirmware is predicate-identical to scanning live every tick):
    //  - f1NeedsLevel: false when no component-only net has a
    //    voltage-capable member (F4 f4NeedsLevel parity — the drain then
    //    skips a proven no-op levelPassiveNets; fail-open while null).
    //  - f1SpiCsPins: board pins sharing a net with an SPI slave CS pin
    //    (the onTransfer core-CS pre-publish set, frozen).
    //  - f1BoardPinsByNet: netId → board pin labels (publishGpio fan-out).
    private f1NeedsLevel: boolean | null = null;
    private f1SpiCsPins: string[] | null = null;
    private f1BoardPinsByNet: Map<number, string[]> | null = null;
    // SPI DC board pins (display D/C lines) + CS/DC edge timeline:
    // pin publishes drain per batch while transfers drain per DR
    // write, so without stamps the model sees end-of-batch DC for
    // every byte. Timeline entries carry exact edge stamps; the
    // transfer stamp (engine SpiTransfer) replays level-at-transfer.
    private f1SpiDcPins: string[] | null = null;
    private f1SpiPinTimeline: Array<{ pin: string; high: boolean; stamp: number }> = [];
    // Buffered CS/DC publishes: pin events drain per batch BEFORE that
    // batch's SPI transfers, so a CS deassert stamped AFTER the batch's
    // last transfer reached the model before those transfers (SD
    // write-state wiped mid-payload, proven). Queue edges here and
    // flush interleaved by stamp at onTransfer / tick end instead.
    private f1SpiPinBuffer: Array<{ pin: string; high: boolean; stamp: number }> = [];
    private f1FlushingSpiPins = false;

    // SoftSerial TX observer — PB7 @ 9600 baud (documented convention, shared
    // with tests/e2e/stm32-softserial.spec.js whose firmware bit-bangs
    // SoftwareSerial soft(PB6, PB7): RX=PB6, TX=PB7). Mirrors the AVRRunner
    // edge decoder (observeSoftSerialTx/processSoftSerialDecode/
    // emitSoftSerialByte/getSoftSerialBitCycles) with one adaptation: engine
    // GPIO change events are batch-quantized, so change events only ARM the
    // observer (with an exact-phase stamp when the engine provides pin-event
    // tcounts — see softSerialArm). All decode comes from sub-bit polling:
    // while armed, stepBudget slices the tick budget into ≤bit/8 instruction
    // steps and samples PB7 after each slice (time base = retired-instruction
    // counter, exact in the engine domain). Bit period self-calibrates from
    // consecutive validated frame starts (Δ/10 for back-to-back bytes), so
    // instruction-vs-cycle skew (CPI≠1) cancels out. Decoded bytes publish
    // on the 'softserial' serial source (same contract as AVR).
    // Timer-ISR latency gate (timFineEngaged/stepTimFine below): timer
    // per-bit ISRs (STM32duino SoftwareSerial = TIMER update IRQ per bit)
    // can only materialize ≤1 ISR per engine batch — a 20K batch stretches
    // each bit to ≥20K instr (proven: 12 edges where 97 belong). While any
    // general-purpose timer runs with its update IRQ armed, the whole tick
    // budget steps in ~2K slices so ISR latency stays ≤0.27 bit.
    private readonly softSerialTxPort = 'B';
    private readonly softSerialTxPinNum = 7;
    private readonly softSerialTxPinId = 'PB7';
    private readonly softSerialBaud = 9600;
    private softSerialClock = 0;
    private softSerialLastAbs = -1;
    private softSerialArmed = false;
    private softSerialLastActivity = 0;
    private softSerialReceiving = false;
    private softSerialStartAt = 0;
    private softSerialSampleAt = 0;
    private softSerialSampleIndex = 0;
    private softSerialCurrentByte = 0;
    private softSerialLastPollHigh = true;
    private softSerialCoarseHigh = true;
    private softSerialBitInstr = 7500;
    private softSerialLastStartAt: number | null = null;
    private softSerialTxHandle: any = null;
    /** Last step slice size (tracks which arm tier is safe; see arm). */
    private lastStepSlice = 20000;
    /** Deferred SoftSerial arm stamp (set in the pin callback, consumed
     * after the clock advance — see softSerialFlushPendingArm). NaN when
     * the engine build omits stamps (legacy tiers apply). */
    private softSerialPendingArm: number | null = null;

    /** Wire engine bus callbacks into the shared bridges (runner-owned, AVR-adapter pattern). */
    private wireBusBridges(): void {
        const mcu = this.mcu;
        if (!mcu) return;
        try {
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
            // I2C: one callback set per bus (addresses route inside the
            // adapter by first-ACK-wins). Default Wire = I2C1 on all F1
            // variants; Wire1/I2C2 later (documented gap).
            const addrs = collectI2CSlaveAddresses(bridgeCtx);
            if (addrs.length > 0 && mcu.i2c1) {
                this.i2cBridge = createI2CBridge(bridgeCtx);
                const br = this.i2cBridge;
                // Read-mode inference: the engine's start event carries the
                // 7-bit address only (direction stripped), but sensor reads
                // arrive as write-pointer + repeated START with no STOP
                // between. Track bus idle: a START on a non-idle bus is the
                // read phase (the I2cDevice repeated-start path drains the
                // pending pointer write and prefills the read queue).
                let busIdle = true;
                // Bounded early prefill (first-byte + BTF-tail fix):
                //  - write drain (pointer known): PEEK the model register
                //    image (pure onI2CReadRequest — no model stream
                //    disturbance) and arm the engine queue BEFORE the next
                //    batch executes. Adjacent-batch reads then consume model
                //    bytes instead of sink zeros (observed: prefilled 0x55
                //    never reached DR on the first read phase). NOTE: peeking
                //    via br.read() here would be WRONG — the model's stream
                //    only rebuilds at read-START, so write-phase reads serve
                //    stale leftovers (the UT=0x55FF shape).
                //  - read-START drain: clearRx + re-sync the same bounded
                //    burst from the rebuilt model stream (pointer may have
                //    moved within the flush; drain order is chronological).
                //  - STOP / write-START drain: clearRx — no stale leftovers
                //    to poison the next transfer's address-phase preload
                //    (observed: stale bytes wedge the following N=6 BTF
                //    tail into a timeout, n=0).
                //  - top-up while a read is active: keep ~BURST outstanding
                //    so the engine's BTF heuristic (arms when queue ≤3)
                //    tracks the HAL tail. A 32-deep burst over-prefills and
                //    the tail never arms (proven: 4/6 bytes then stall to
                //    timeout). Same-batch write+read stays unservable
                //    reactively (documented engine limitation); HAL
                //    flag-polling spans batches in practice.
                let readActive = false;
                let injected = 0;   // bytes injected since last clear
                let readEvents = 0; // I2cRead events drained since last clear
                let lastAddr = 0;
                let pointerBytes: number[] = [];
                // Persistent staging (take-ahead-of-staging fix): takes run
                // in the take batch against the PREVIOUS drain's queue, so
                // anything staged during transfer T lands post-takes (proven:
                // MPU6050 14B burst, 17 exact bytes staged, guest reads all
                // fallback). Known-long bursts (learned takes > 3) therefore
                // stage at T-1's STOP for the same-pointer next transfer.
                // Per-pointer learned take counts keep depth exact (queue ==
                // guest-remaining, so the BTF tail arms correctly). Short
                // reads (N<=2: chip-ID/UT) and bare (model-less) addresses
                // keep the exact legacy clear+topUp protocol untouched.
                let stagedKey = ''; // `addr:pointer` the queue currently holds
                let stagedPtrNum = 0; // model pointer staged for stagedKey
                let writeSeen = false; // a pointer byte arrived this transfer
                let evCount = 0;    // I2cRead events this transfer (takes-1)
                const learned: Record<string, number> = {}; // key -> takes
                // Deferred depth finalization: at a read STOP drain the
                // tail READ_EV(s) (bytes read after STOP, HAL BTF tail)
                // have not drained yet, so evCount undercounts takes by
                // the tail length. Record the key at STOP and finalize
                // (correct depth + re-stage) at the NEXT START, before
                // evCount resets. Write-only STOPs must not clobber a
                // read-learned depth with evCount==0 -> 1 (bare-read
                // loops alternate write-STOP/read-STOP on the same key).
                let pendingLearnKey = '';
                let pendingLearnAddr = 0;
                let pendingLearnPtr = 0;
                const COLD_STAGE = 4; // first-of-pointer depth (today's BURST)
                const BURST = 4;
                const hasClear = typeof mcu.i2c1.clearRx === 'function';
                // Pure model peek (no stream disturbance): first claimant in
                // bridge order (insertion order) offering onI2CReadRequest.
                const peekModel = (addr7: number, pointer: number, count: number): number[] => {
                    try {
                        for (const inst of this.instances.values()) {
                            if (typeof (inst as any)?.onI2CStart !== 'function') continue;
                            if (typeof (inst as any)?.onI2CReadRequest !== 'function') continue;
                            const id = String((inst as any)?.id || '');
                            const attrs = this.compAttrById?.get(id) || {};
                            const cands = [
                                (inst as any)?.i2cAddr,
                                typeof (inst as any)?.getI2CAddress === 'function' ? (inst as any).getI2CAddress() : NaN,
                                attrs?.address, attrs?.i2cAddress, attrs?.addr,
                            ];
                            let match = false;
                            for (const c of cands) {
                                const v = Number(c);
                                if (!Number.isFinite(v)) continue;
                                match = ((v & 0x7f) === (addr7 & 0x7f));
                                break;
                            }
                            if (!match) continue;
                            const data = (inst as any).onI2CReadRequest(pointer & 0xff, count) || [];
                            return (Array.isArray(data) ? data : []).slice(0, count).map((b) => Number(b) & 0xff);
                        }
                    } catch { /* peek never breaks the bus */ }
                    return [];
                };
                const safeClear = () => {
                    if (!hasClear) return;
                    try { mcu.i2c1.clearRx(); } catch { /* ignore */ }
                    injected = 0; readEvents = 0;
                };
                // Model-served? A claimant offering onI2CReadRequest for this
                // address means takes can be served positionally from the
                // model image (no stream disturbance — pure compute).
                const servedAt = (addr7: number): boolean => {
                    try { return peekModel(addr7, 0, 1).length > 0; } catch { return false; }
                };
                // Stage the model image head for `key` (`addr:pointer`):
                // clears first so positions stay exact (append-after-
                // leftovers would shift the head). Count defaults to the
                // learned take count (exact depth => BTF arms right).
                const stageImage = (addr7: number, pointer: number, key: string): void => {
                    try {
                        const n = Math.max(1, Math.min(64, learned[key] || COLD_STAGE));
                        const peek = peekModel(addr7, pointer, n);
                        if (peek.length === 0) { stagedKey = ''; return; }
                        safeClear();
                        try { mcu.i2c1.injectRx(peek); } catch { /* ignore */ }
                        injected = peek.length;
                        stagedKey = key;
                        stagedPtrNum = pointer & 0xff;
                    } catch { /* staging never breaks the bus */ }
                };
                const topUp = () => {
                    try {
                        // -1: the address-phase preload stages one byte
                        // silently (no I2cRead event for it).
                        let outstanding = injected - readEvents - 1;
                        if (outstanding < 0) outstanding = 0;
                        while (outstanding < BURST) {
                            const tb = br.read() & 0xff;
                            mcu.i2c1.injectRx([tb]);
                            injected++; outstanding++;
                        }
                    } catch { /* prefill never breaks the bus */ }
                };
                // Positional top-up for a cold (pointer-changed) model-
                // served transfer: takes-so-far = preload (1) + reloads
                // (evCount), so the next needed image position is
                // ptr0 + 1 + evCount. Exact positions keep the head
                // aligned while the transfer spans batches (waiters).
                const topUpPositional = (addr7: number, ptr0: number) => {
                    try {
                        let outstanding = injected - readEvents - 1;
                        if (outstanding < 0) outstanding = 0;
                        let pos = (ptr0 + 1 + evCount) & 0xff;
                        while (outstanding < BURST) {
                            const peek = peekModel(addr7, pos, 1);
                            if (peek.length === 0) break;
                            try { mcu.i2c1.injectRx([peek[0]]); } catch { break; }
                            injected++; outstanding++; pos = (pos + 1) & 0xff;
                        }
                    } catch { /* prefill never breaks the bus */ }
                };
                const armBurst = () => {
                    try {
                        safeClear();
                        topUp();
                    } catch { /* prefill never breaks the bus */ }
                };
                try { mcu.i2c1.onStart = (addr: number, readFlag?: boolean) => { try {
                    // Engine now carries the R/W bit on I2cStart events;
                    // bare reads after STOP (PCF8574/SHT31) must not be
                    // misclassified as write phases by bus-idle inference.
                    const readPhase = typeof readFlag === 'boolean' ? readFlag : !busIdle;
                    // Finalize deferred depth learning (see pendingLearn*):
                    // evCount now holds the finished read's TOTAL events
                    // (tail reads drained after its STOP). Correct the
                    // depth and re-stage at full depth before this
                    // START resets the counters.
                    if (pendingLearnKey) {
                        try {
                            const pk = pendingLearnKey;
                            learned[pk] = Math.max(1, Math.min(64, evCount + 1));
                            if (servedAt(pendingLearnAddr) && hasClear && learned[pk] > 3) {
                                stageImage(pendingLearnAddr, pendingLearnPtr, pk);
                            }
                        } catch { /* finalization never breaks starts */ }
                        pendingLearnKey = '';
                    }
                    br.start(Number(addr) & 0x7f, readPhase);
                    busIdle = false;
                    lastAddr = Number(addr) & 0x7f;
                    // Live-read flag (see stepBudget slices): a repeated
                    // START opens the RX phase; a write START or STOP
                    // closes it.
                    try { (this as any).f1I2cReadActive = readPhase; } catch { /* flag never breaks start */ }
                    if (!readPhase) {
                        // Write phase: a new transfer begins. Model-served
                        // addresses keep persistent staging (the takes run
                        // pre-drain — clearing here would empty the queue
                        // the take batch reads); bare addresses keep the
                        // legacy kill-leftovers behavior.
                        readActive = false;
                        pointerBytes = [];
                        writeSeen = false;
                        evCount = 0;
                        if (!servedAt(lastAddr)) safeClear();
                    } else if (hasClear) {
                        readActive = true;
                        evCount = 0;
                        const key = `${lastAddr}:${writeSeen ? (pointerBytes[0] & 0xff) : -1}`;
                        // Short transfers (learned depth <= 3: N<=2 reads
                        // like chip-ID/UT) keep the exact legacy protocol
                        // (clear + bridge prefill): their waiter timing is
                        // proven, and persistence would only reshuffle
                        // their N=2 POS tail. Persistence engages for
                        // known-long bursts only.
                        const depth = learned[key] || COLD_STAGE;
                        const served = servedAt(lastAddr);
                        if (served && depth > 3 && key === stagedKey) {
                            // Warm long: the STOP-staged image is already
                            // queued ahead of the take batch — consume it.
                        } else if (served && depth > 3) {
                            // Cold long: replace staging post-hoc (sets up
                            // the next same-pointer transfer; this one's
                            // takes already ran). Waiters spanning batches
                            // get positional top-ups below.
                            const ptr0 = writeSeen ? (pointerBytes[0] & 0xff) : 0;
                            stageImage(lastAddr, ptr0, writeSeen ? key : `${lastAddr}:-1`);
                        } else {
                            stagedKey = '';
                            armBurst();
                        }
                    } else {
                        // Legacy facade without clearRx: unbounded prefill
                        // (BTF-tail caveat applies).
                        readActive = true;
                        try {
                            const burst: number[] = [];
                            for (let i = 0; i < 32; i++) burst.push(br.read() & 0xff);
                            try { mcu.i2c1.injectRx(burst); } catch { /* ignore */ }
                        } catch { /* prefill never breaks start */ }
                    }
                } catch { /* ignore */ } }; } catch { /* ignore */ }
                try { mcu.i2c1.onWrite = (byte: number) => { try {
                    br.write(Number(byte) & 0xff);
                    // Pointer bookkeeping + early stage: the first write
                    // byte is the register pointer. Long bursts stage the
                    // learned image when it names a new image (waiters'
                    // takes run in later batches and see it); short reads
                    // keep the exact legacy peek-4 early-arm (proven: it
                    // carries BMP180's first bytes). Same-pointer writes
                    // leave persistent staging untouched.
                    // PEEK (pure compute) — never br.read() here, the model
                    // stream only rebuilds at read-START.
                    if (!readActive && !writeSeen) {
                        pointerBytes.push(Number(byte) & 0xff);
                        writeSeen = true;
                        try {
                            const ptr0 = pointerBytes[0] & 0xff;
                            const key = `${lastAddr}:${ptr0}`;
                            if (servedAt(lastAddr) && (learned[key] || COLD_STAGE) > 3) {
                                if (key !== stagedKey) stageImage(lastAddr, ptr0, key);
                            } else {
                                const peek = peekModel(lastAddr, ptr0, BURST);
                                if (peek.length > 0) {
                                    safeClear();
                                    try { mcu.i2c1.injectRx(peek); } catch { /* ignore */ }
                                    injected = peek.length;
                                }
                                stagedKey = '';
                            }
                        } catch { /* staging never breaks writes */ }
                    }
                } catch { /* ignore */ } }; } catch { /* ignore */ }
                try {
                    // NOTE: the engine's _read() calls onRead but IGNORES
                    // its return value — the MCU consumes the pre-queued
                    // injectRx FIFO. Count consumption and top the bounded
                    // burst back up (direct wasm call, lands before the next
                    // batch executes); the bridge serves the model register
                    // stream (pointer was set in the write phase).
                    mcu.i2c1.onRead = () => {
                        try {
                            readEvents++;
                            evCount++;
                            // Model-served staging (stagedKey set) gets the
                            // positional top-up (exact image positions even
                            // mid-transfer); bare addresses keep the legacy
                            // bridge top-up. Both only fire while the queue
                            // runs low, so exact staging is never disturbed.
                            if (readActive && hasClear) {
                                if (stagedKey !== '') topUpPositional(lastAddr, stagedPtrNum);
                                else topUp();
                            }
                            return 0xff;
                        } catch { return 0xff; }
                    };
                } catch { /* ignore */ }
                try { mcu.i2c1.onStop = () => { try {
                    const endedRead = readActive;
                    br.stop(); busIdle = true; readActive = false;
                    try { (this as any).f1I2cReadActive = false; } catch { /* ignore */ }
                    // Learn + pre-stage: takes this transfer = reload
                    // events (one I2cRead per take-with-reload) + the
                    // eventless address-phase preload. Known-long bursts
                    // stage the learned image now (ahead of the next
                    // same-pointer take batch — the take-ahead fix);
                    // short transfers keep the legacy clear.
                    try {
                        const kp = writeSeen ? (pointerBytes[0] & 0xff) : -1;
                        const key = `${lastAddr}:${kp}`;
                        // Write-only STOP (evCount==0, not a read): do not
                        // clobber a read-learned depth with 1 — bare-read
                        // loops STOP-separate write+read on the same key,
                        // and the write STOP would erase the read depth
                        // every iteration (long reads never stage).
                        if (endedRead || evCount > 0) {
                            learned[key] = Math.max(1, Math.min(64, evCount + 1));
                        }
                        if (endedRead) {
                            pendingLearnKey = writeSeen ? key : `${lastAddr}:-1`;
                            pendingLearnAddr = lastAddr;
                            pendingLearnPtr = writeSeen ? (pointerBytes[0] & 0xff) : 0;
                        }
                        const sKey = writeSeen ? key : `${lastAddr}:-1`;
                        if (servedAt(lastAddr) && hasClear && (learned[key] || 0) > 3 && stagedKey !== sKey) {
                            const ptr0 = writeSeen ? (pointerBytes[0] & 0xff) : 0;
                            stageImage(lastAddr, ptr0, sKey);
                        } else if (servedAt(lastAddr) && hasClear && (learned[key] || 0) > 3 && stagedKey === sKey) {
                            // Keep the already-staged image: re-peeking now
                            // can capture a not-ready/conversion-in-flight
                            // frame (SHT31: command bytes arrived at this
                            // write STOP -> ready=false -> all-0xFF peek
                            // would poison the staged queue). The next
                            // START's finalization re-stages at full depth.
                        } else {
                            stagedKey = '';
                            // Tail-pending read: HAL programs STOP before
                            // the DR read (N=1). If this STOP drains in a
                            // batch before the guest's tail read, clearing
                            // here wipes the queued byte 0 the tail is
                            // about to take (bare-read 0x00 — proven at
                            // register level). Keep the queue; the next
                            // START's arm/stage clears or replaces it.
                            // Harmless when the tail read already ran in
                            // this batch (engine consumed first).
                            if (!(endedRead && evCount === 0)) safeClear();
                        }
                    } catch { try { safeClear(); } catch { /* ignore */ } }
                } catch { /* ignore */ } }; } catch { /* ignore */ }
            }
            // SPI: per-DR-write transfers grouped by 2ms sim gaps (mirrors
            // AVR's framing); MISO responses queue immediately (timing
            // validated live by the MFRC522 discriminator cells).
            const hasSpi = (() => {
                try {
                    for (const inst of this.instances.values()) {
                        if (typeof (inst as any)?.onSPIByte === 'function'
                            || typeof (inst as any)?.onSPIByteExchange === 'function') return true;
                    }
                } catch { /* ignore */ }
                return false;
            })();
            if (hasSpi && mcu.spi1) {
                this.spiBridge = createSPIBridge(bridgeCtx);
                const br = this.spiBridge;
                const self = this;
                try {
                    mcu.spi1.onTransfer = (ch: number, tx: number[], _rx: number[], spiStamp?: number) => {
                        void ch; void _rx;
                        try {
                            // Flush buffered CS/DC edges up to this
                            // transfer's stamp (interleaved ordering).
                            try { if (typeof spiStamp === 'number' && Number.isFinite(spiStamp)) self.flushSpiPins(spiStamp); } catch { /* ignore */ }
                            // Transfer-time CS/DC replay: pin publishes
                            // drained per batch (end-of-batch levels) while
                            // this transfer fired at its stamp mid-batch.
                            // Replay the latest timeline level ≤ stamp so
                            // the model classifies command vs data bytes
                            // by the DC level at the transfer, not at the
                            // batch end (ILI9341 init commands read as
                            // data without this — proven vramFill 0).
                            try {
                                if (typeof spiStamp === 'number' && Number.isFinite(spiStamp)) {
                                    const tl = self.f1SpiPinTimeline;
                                    const pins = [...(self.f1SpiDcPins || []), ...(self.f1SpiCsPins || [])];
                                    for (const bp of pins) {
                                        // Max-stamp entry ≤ transfer stamp (NOT
                                        // last-appended: replay publishes append
                                        // old-stamp duplicates at the tail).
                                        let found: { high: boolean; stamp: number } | null = null;
                                        for (let ti = 0; ti < tl.length; ti++) {
                                            const e = tl[ti];
                                            if (e.pin === bp && e.stamp <= spiStamp && (!found || e.stamp > found.stamp)) found = e;
                                        }
                                        if (found && (self.pinStates as any)?.[bp] !== !!found.high) {
                                            try { (self as any).publishGpio(bp, !!found.high, undefined, found.stamp); } catch { /* ignore */ }
                                        }
                                    }
                                }
                            } catch { /* replay never breaks transfer */ }
                            // Cycle-derived sim time (base getSimulatedTimeMs
                            // = simCycleCount/sysclk, floored to integer ms):
                            // a 2ms sim gap closes + posts the previous
                            // frame (mirrors AVR's idle framing), starting
                            // fresh. Same clock + same >2.0 predicate as the
                            // drainUartOut idleFlush below, so both paths
                            // frame identically; in-burst bytes sit µs apart
                            // (same ms bucket) and never split.
                            const nowMs = self.getSimulatedTimeMs();
                            // Gap detection in ENGINE stamp cycles (exact
                            // per-transfer): the simCycleCount ms clock is
                            // stale by up to a whole tick during stepBudget,
                            // so ms-based gaps synth-closed CS mid-payload
                            // at tick boundaries (SD CMD24 aborted at CRC).
                            const cpusUs = Number(self.cyclesPerMicrosecond()) || 72;
                            const stampGapCycles = (typeof spiStamp === 'number' && Number.isFinite(spiStamp) && (self as any).__spiLastStamp !== undefined)
                                ? spiStamp - (self as any).__spiLastStamp : null;
                            if (stampGapCycles !== null ? stampGapCycles > 2.0 * 1000 * cpusUs : (nowMs - self.spiLastMs > 2.0)) {
                                try { br.frame(true); } catch { /* ignore */ }
                            }
                            if (typeof spiStamp === 'number' && Number.isFinite(spiStamp)) (self as any).__spiLastStamp = spiStamp;
                            self.spiLastMs = nowMs;
                            const stampMs = (typeof spiStamp === 'number' && Number.isFinite(spiStamp)) ? spiStamp / (cpusUs * 1000) : undefined;
                            const resps: number[] = [];
                            const arr = Array.isArray(tx) ? tx : [tx];
                            for (let i = 0; i < arr.length; i++) {
                                resps.push(br.exchange(Number(arr[i]) & 0xff, i, stampMs) & 0xff);
                            }
                            try { mcu.spi1.injectMiso(resps); } catch { /* older builds */ }
                        } catch { /* transfer never breaks the tick */ }
                    };
                } catch { /* ignore */ }
            }
        } catch { /* bridge wiring never breaks boot */ }
    }

    private makeEngine() {
        const self = this;
        const txQueue: number[] = [];
        const gpioUnsubs: Array<() => void> = [];
        return {
            async loadFirmware(firmware: string, _boardType: string) {
                // Browser-safe: vendored facade under public/vendor (the
                // package exports map + node:fs use break bundlers).
                const engineMod: any = await importEngine(
                    'stm32f1-emu/pkg/stm32f1.js',
                    '/vendor/board-engines/stm32f1-emu/pkg/stm32f1.js',
                );
                const { STM32F1 } = engineMod ?? {};
                if (!STM32F1) {
                    console.warn('[Stm32f1Runner] engine unavailable (test env?) — idle.');
                    return;
                }
                const s = String(firmware || '').trim();
                const decode = (): { kind: 'elf' | 'hex' | 'bin'; data: Uint8Array | string } | null => {
                    if (!s) return null;
                    if (s.startsWith('ELFBASE64:')) return { kind: 'elf', data: b64ToU8(s.slice('ELFBASE64:'.length)) };
                    if (s.startsWith('UF2BASE64:')) return null; // F1 has no UF2 path
                    if (s.startsWith(':')) return { kind: 'hex', data: s };
                    try {
                        const raw = b64ToU8(s);
                        if (raw.length > 4 && raw[0] === 0x7f && raw[1] === 0x45 && raw[2] === 0x4c && raw[3] === 0x46) {
                            return { kind: 'elf', data: raw };
                        }
                        return { kind: 'bin', data: raw };
                    } catch { return null; }
                };
                const fw = decode();
                // Virtual I2C devices (runner-owned bridge foundation): data
                // callbacks (onWrite) only flow with a device attached, so
                // attach the package's virtual devices at the owned slave
                // addresses — OLED pairs get i2c_oled, everything else an
                // i2c_eeprom ACK-sink. Our onStart/onWrite/onStop callbacks
                // observe alongside and feed the real component models
                // (AVR-adapter pattern, zero component patches).
                let extDevices: any = undefined;
                try {
                    const seen = new Set<number>();
                    const oledAddrs: number[] = [];
                    const sinkAddrs: number[] = [];
                    for (const inst of self.instances.values()) {
                        if (typeof (inst as any)?.onI2CStart !== 'function') continue;
                        const id = String((inst as any)?.id || '');
                        const attrs = self.compAttrById?.get(id) || {};
                        const cands = [
                            (inst as any)?.i2cAddr,
                            typeof (inst as any)?.getI2CAddress === 'function' ? (inst as any).getI2CAddress() : NaN,
                            attrs?.address, attrs?.i2cAddress, attrs?.addr,
                        ];
                        for (const c of cands) {
                            const v = Number(c);
                            if (!Number.isFinite(v)) continue;
                            const addr = v & 0x7f;
                            if (seen.has(addr)) break;
                            seen.add(addr);
                            const type = String((inst as any)?.type || '').toLowerCase();
                            if (type.includes('ssd1306') || type.includes('oled')) oledAddrs.push(addr);
                            else sinkAddrs.push(addr);
                            break;
                        }
                    }
                    if (oledAddrs.length > 0 || sinkAddrs.length > 0) {
                        extDevices = {};
                        if (oledAddrs.length > 0) {
                            extDevices.i2c_oled = oledAddrs.slice(0, 4).map((address) => ({
                                peripheral: 'I2C1', address, width: 128, height: 64,
                            }));
                        }
                        if (sinkAddrs.length > 0) {
                            extDevices.i2c_eeprom = sinkAddrs.slice(0, 4).map((address) => ({
                                peripheral: 'I2C1', address, data: new Uint8Array(1024),
                            }));
                        }
                    }
                } catch { /* devices never break boot */ }
                // SPI bus anchor — the MISO (slave->master) path.
                //
                // WHY: the F1 engine's SPI peripheral only consults the MISO
                // injection queue when an ext device is attached to the bus.
                // Its DR-write handler reads the injected byte INSIDE the
                // `if let Some(ref d) = device` branch and falls back to a
                // hard 0xFF with no device (engine src/peripherals/spi.rs,
                // the `0x000C` write arm). The F1 runner attached only I2C
                // devices, so EVERY SPI read on the F1 clocked in 0xFF —
                // that is the "MISO-read gap" the matrix carried.
                // (Engine probe: scripts/f1-spi-miso-engine-probe.mjs —
                //  no device  -> injected 0x42 is IGNORED (guest reads 0xFF)
                //  with device-> injected 0x42 lands on the next clock.)
                //
                // The anchor is the engine's OWN SPI NOR-flash model: it
                // answers the JEDEC ID (0x9F) and data reads (0x03) in-clock
                // (no transport lag), and its presence also re-enables the
                // injection queue for the JS slave models (those land one
                // transfer late — see tests/e2e/stm32f1-spi-miso.spec.js).
                // Opt-in per board via the `spiFlash` attr (JEDEC id); the
                // default anchor is attached automatically when the circuit
                // has a JS SPI slave, so ANY SPI device can be read.
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const want = (battrs as any)?.spiFlash;
                    let jedec = '';
                    let forced = false;
                    if (typeof want === 'string' && want.trim()) {
                        jedec = want.trim();
                        forced = true;
                    } else if (want && typeof want === 'object') {
                        jedec = String((want as any).jedec || '0xC84016');
                        forced = true;
                    }
                    let hasSpiSlave = false;
                    if (!forced) {
                        for (const inst of self.instances.values()) {
                            if (typeof (inst as any)?.onSPIByte === 'function'
                                || typeof (inst as any)?.onSPIByteExchange === 'function') { hasSpiSlave = true; break; }
                        }
                    }
                    if (forced || hasSpiSlave) {
                        extDevices = extDevices || {};
                        if (!extDevices.spi_flash) {
                            // 4 KB of 0xA5: a 0x03 data read returns a
                            // deterministic byte (the engine's flash
                            // streams `content[addr % size]`).
                            extDevices.spi_flash = [{
                                peripheral: 'SPI1',
                                jedec_id: jedec || '0xC84016',
                                data: new Uint8Array(4096).fill(0xA5),
                                cs: 'PA4',
                            }];
                        }
                    }
                } catch { /* spi anchor never breaks boot */ }
                const mkOpts = () => extDevices ? { chip: self.chip, ext_devices: extDevices } : { chip: self.chip };
                if (!fw) {
                    self.mcu = await STM32F1.create(mkOpts());
                } else if (fw.kind === 'elf') {
                    self.mcu = await STM32F1.fromELF(fw.data as Uint8Array, mkOpts());
                } else if (fw.kind === 'hex') {
                    self.mcu = await STM32F1.fromHex(fw.data as string, mkOpts());
                } else {
                    self.mcu = await STM32F1.fromBin(fw.data as Uint8Array, mkOpts());
                }
                // Modeled supply voltage (PWR / PVD): the board attr
                // `supplyMv` sets the engine's modeled supply (the
                // facade's pwrSetSupplyMv). The guest then reads the
                // POWER-VOLTAGE-DETECTOR level in PWR->CSR (bit 2 = PVDO)
                // — a host-side environment change the guest observes.
                // Default supply is 3300 mV (engine pwr.rs).
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const mv = Math.floor(Number((battrs as any)?.supplyMv) || 0);
                    if (mv > 0) {
                        const emu = (self.mcu as any)?._emu;
                        if (emu && typeof emu.pwrSetSupplyMv === 'function') {
                            emu.pwrSetSupplyMv(mv);
                        }
                    }
                } catch { /* modeled supply never breaks boot */ }
                self.mcu.usart1.onData = (b: number) => { txQueue.push(b & 0xff); };
                // Watchdog-reboot arm (see stepBudget): the facade reports
                // WdogReset bus events here; the flag survives only until
                // the next stopped chunk consumes it into an NRST reboot.
                // Single writer (per boot, fresh facade): the drain sys-
                // wiring must NOT assign onWdogReset or it clobbers this.
                // Also emits the F1WDOG_RST sys-cell marker (was wired in
                // the drain; folded here so marker + flag stay together).
                try {
                    (self.mcu as any).onWdogReset = (w: number) => {
                        try { (self as any).f1WdogFired = true; } catch { /* ignore */ }
                        try {
                            const tag = `F1WDOG_RST:${Number(w) | 0}\n`;
                            for (let i = 0; i < tag.length; i++) {
                                // Into the TX queue, not direct emit: the page
                                // arbitrates one serial source per 240ms window
                                // (useSerialIngress) and drops a second source
                                // in the same burst — direct markers eat the
                                // reboot's own setup prints (proven F1-wide).
                                try { txQueue.push(tag.charCodeAt(i) & 0xff); } catch { break; }
                            }
                        } catch { /* marker never breaks the drain */ }
                    };
                } catch { /* older facades */ }
                try { (self as any).f1WdogFired = false; } catch { /* ignore */ }
                try { (self as any).f1I2cReadActive = false; } catch { /* ignore */ }
                // Nucleo USART2 (PA2/PA3 ST-Link VCP): same TX queue, tagged
                // uart1 in the monitor via emitTxByte source below. Guarded —
                // older facade builds expose usart1 only.
                try { self.mcu.usart2.onData = (b: number) => { txQueue.push(b & 0xff); }; } catch { /* usart1-only */ }
                self.hookGpio(gpioUnsubs);
                // I2C/SPI bridges (runner-owned; no-ops without matching
                // peripherals or engine callbacks).
                try { self.wireBusBridges(); } catch { /* bridges never break boot */ }
                // Per-boot USB-sink cache reset (see drainUartOut).
                try { self.f1UsbSinkValid = false; self.f1UsbSink = null; } catch { /* ignore */ }
                // Per-boot net caches (ADC nets, PWM listeners, one-wire
                // presence) + tickMHz cursor reset (see field comment).
                try { self.buildF1Caches(); } catch { /* cache never breaks boot */ }
                try { self.f1TickDiv = 0; self.f1TickRaw = 0; self.f1TickApplied = 0; } catch { /* ignore */ }
            },
            stepBudget(budget: number): number {
                if (!self.mcu) return 0;
                try {
                    // Chunked coarse execute: 20K-instr chunks (the engine's
                    // native batch size — zero extra core pressure) with a
                    // scheduler drain + GPIO poll + fine-gate check between
                    // chunks. A single 1M execute starves step-domain chains
                    // for a whole tick (proven: DHT ACK stretched ~6ms, bits
                    // collapse) and can't notice a mid-tick WAKE (the DHT
                    // fine gate only re-evaluates per tick). 20K chunks bound
                    // scheduler lag to ~280us; a WAKE mid-tick flips to
                    // stepDhtFine for the remainder (512-instr slices for
                    // the 55us sensor-response window). ~50 FFI/tick — far
                    // from the 800+ starvation zone (see NOTE below).
                    // Throttle: with no one-wire model on the board
                    // (per-boot f1DhtPresent cache) the scheduler queue has
                    // no producer (verified: no _scheduleBoardCycles callers
                    // in-tree) and the GPIO poll only serves human-speed
                    // inputs + stiff rails, so drain+poll run every 4th chunk
                    // (lag ≤80K instr ≈1.1 sim-ms). The arm flush and the
                    // WAKE-gate check below stay EVERY chunk (sub-bit
                    // timing); DHT boards keep full per-chunk service.
                    // NOTE: small quanta were tried for MISO/RX timing
                    // (512-1024 inst slices) but starve the core (800+
                    // FFI calls/tick); single coarse execute + START
                    // prefill is the correct architecture instead.
                    // (20K chunks preserve it: same native batches, only the
                    // JS drain/poll runs between them.)
                    const n = Math.max(1, Math.floor(budget));
                    // SoftSerial TX observe: while armed, slice the budget
                    // into sub-bit steps and poll PB7 after each (the
                    // change-event path only arms — see softSerial fields).
                    if (self.softSerialArmed) return self.stepSoftSerialFine(n);
                    // DHT/OneWire bit-slot gate FIRST: stepDhtFine slices
                    // finer (512) than stepTimFine (2048) AND drains the
                    // scheduler + polls bidirectional pins per slice —
                    // taking timFine first on a OneWire board delays
                    // release publishes/presence drives by up to a tick
                    // (measured: 159ms), losing every presence sample.
                    // 128-instr slices when a OneWire model is engaged/
                    // present: read slots are sampled by the guest ~9µs
                    // after release, so 512-instr (7µs) quantization still
                    // races the sample slice ~half the time.
                    if (self.dhtFineEngaged()) return self.stepDhtFine(n, (self.f1OneWirePresent || self.f1HxPresent) ? 32 : undefined);
                    // OneWire presence: even the FIRST reset/search must
                    // land inside the guest's presence-sample window
                    // (release+70µs) — engaging only after ow_state
                    // leaves IDLE is one chunk too late by construction.
                    if (self.f1OneWirePresent) return self.stepDhtFine(n, 32);
                    // Timer-ISR latency gate: a running update-IRQ timer
                    // needs sub-bit ISR latency (see timFineEngaged).
                    if (self.timFineEngaged()) return self.stepTimFine(n);
                    // NOTE: I2C live-read slicing (1K chunks while a read is
                    // active) was tried here but reverted: takes run ahead
                    // of staging at ANY batch granularity (proven down to
                    // 128-instr slices), so slicing only reshuffles timing
                    // without fixing anything — and it perturbs sensitive
                    // tails (proven: BMP180 N=2 POS tail goes stale-dupe).
                    // Persistent staging (above) is the fix; keep 20K.
                    // HX711 boards: coarse chunks must stay below one
                    // bit period (~720cy at 5µs/5µs clocking) so the
                    // mid-tick wake below engages fine slicing before
                    // bit 2 samples — a whole 25-pulse read otherwise
                    // fits inside one 20K chunk and every sample reads
                    // the pre-edge DT level (proven: HX:0 forever).
                    const sliceSize = self.f1HxPresent ? 512 : 20000;
                    self.lastStepSlice = sliceSize;
                    let coarseTotal = 0;
                    let remaining = n;
                    while (remaining > 0) {
                        const c = Math.min(sliceSize, remaining);
                        let r: any = null;
                        try { r = self.mcu.execute(c); } catch { break; }
                        // Delta contract (see retiredDelta): the facade
                        // reports cumulative instCount; the base adds our
                        // return to simCycleCount, so accumulate retired.
                        coarseTotal += self.retiredDelta(Number(r?.instCount), c);
                        try { self.softSerialFlushPendingArm(); } catch { /* ignore */ }
                        // Mid-chunk service: full rate (pre-speed-lane behavior)
                        // until the DHT nan regression is root-caused; the
                        // throttled condition stays parked below.
                        const needService = true; // self.f1DhtPresent !== false || (self.f1ChunkCount & 3) === 0;
                        self.f1ChunkCount++;
                        if (needService) {
                            try { self.drainDueCallbacks(); } catch { /* scheduler never breaks the tick */ }
                            try { self.pollGpioBidirectional(); } catch { /* poll never breaks the tick */ }
                        }
                        remaining -= c;
                        if (r?.stopped) {
                            // Watchdog reboot (silicon NRST semantics): the
                            // engine latches stopped on an IWDG/WWDG reset;
                            // hardware reboots into setup(), so reboot in
                            // place (UART history kept: the 2nd READY is the
                            // proof). A non-watchdog stop still breaks.
                            let rebooted = false;
                            try {
                                if ((self as any).f1WdogFired && self.mcu) {
                                    (self as any).f1WdogFired = false;
                                    try { (self.mcu as any)._emu?.reset?.(); } catch { /* nrst never breaks */ }
                                    try { self.f1TickRaw = 0; self.f1TickApplied = 0; } catch { /* ignore */ }
                                    try { (self as any).f1I2cReadActive = false; } catch { /* ignore */ }
                                    rebooted = true;
                                }
                            } catch { /* reboot never breaks stepping */ }
                            if (!rebooted) break;
                        }
                        // Mid-tick WAKE: a DHT edge landed in this chunk —
                        // hand the remainder to fine slicing now instead of
                        // waiting for the next tick (the 55us ACK window
                        // cannot survive a coarse remainder).
                        try {
                            if (remaining > 0 && self.dhtFineEngaged()) {
                                try { self.stepDhtFine(remaining, (self.f1OneWirePresent || self.f1HxPresent) ? 32 : undefined); } catch { /* ignore */ }
                                remaining = 0;
                                break;
                            }
                        } catch { /* gate never breaks stepping */ }
                    }
                    return Math.max(1, Math.floor(coarseTotal));
                } catch { return 0; }
            },
            drainUartOut(): number[] {
                // Net leveling: model-driven pins (shift-register outputs
                // etc.) fan out across component-only nets (engine owns
                // board nets). Per-boot gate (f1NeedsLevel, resolved in
                // buildF1Caches — F4 f4NeedsLevel parity): a boot with no
                // actionable net skips the per-drain O(pinToNet) regroup —
                // the call is a proven no-op there. Fail-open while null.
                try {
                    if (self.f1NeedsLevel !== false) {
                        levelPassiveNets(self.boardId, (self as any).pinToNet, self.instances as any);
                    }
                } catch { /* never breaks drain */ }
                // Clock preset (virtual time compression): board attr tickMHz
                // (e.g. 24/36 on the 72MHz F1) divides the guest SysTick
                // reload so virtual milliseconds cost fewer host instructions.
                // Same design as the F4 runner (SysTick-LOAD divide + CSR
                // re-latch + telemetry rescale + marker, default-off opt-in
                // via board attr), adapted: the F1 facade exposes the
                // peripheral bus on mcu._emu (verified in the vendored
                // stm32f1.js — periphRead lives on the low-level emulator,
                // not the facade, unlike F4). The cell itself is the same
                // Cortex-M SysTick (CSR 0xE000E010, LOAD 0xE000E014). LOAD
                // rewrite alone is not enough — the period latches on CSR
                // writes (F4 engine behavior; on plain reload-latch hardware
                // the verbatim CSR rewrite below is a harmless no-op —
                // ENABLE/TICKINT/CLKSOURCE preserved, COUNTFLAG is
                // read-only-on-write) — so the guest CSR value is rewritten
                // verbatim to re-latch. Re-applies when the guest reconfigures
                // (LOAD returns to a full-clock value); the divided value is
                // remembered (f1TickApplied) so our own write is never
                // re-divided on the next drain. Guest baud/timer prescalers
                // are untouched (untimed in our models); PWM freq telemetry
                // is rescaled below. Default off (div=1).
                // NOTE: DWT/micros() busy-loops still assume the full clock —
                // do not combine tickMHz with microsecond-critical firmware.
                try {
                    let div = self.f1TickDiv || 0;
                    if (!div) {
                        const battrs = self.compAttrById?.get?.(self.boardId) || {};
                        const want = Math.floor(Number((battrs as any)?.tickMHz) || 0);
                        div = (want > 0 && want < 72) ? Math.max(1, Math.round(72 / want)) : 1;
                        self.f1TickDiv = div;
                    }
                    if (div > 1) {
                        const emu = (self.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function' && typeof emu.periphWrite === 'function') {
                            let csr = 0, load = 0;
                            try { csr = emu.periphRead(0xE000E010, 4) >>> 0; load = emu.periphRead(0xE000E014, 4) >>> 0; } catch { csr = 0; load = 0; }
                            const lastRaw = self.f1TickRaw || 0;
                            const lastApplied = self.f1TickApplied || 0;
                            // lastApplied is the value this divider wrote: without
                            // it the next drain would read back its own divided
                            // LOAD (read-your-writes regs) and divide AGAIN —
                            // runaway until LOAD <= div. A genuinely new guest
                            // LOAD differs from both cursors, so reconfig still
                            // re-applies exactly once.
                            if ((csr & 1) && load > div && load !== lastRaw && load !== lastApplied) {
                                const divided = Math.max(1, Math.floor(load / div));
                                self.f1TickRaw = load;
                                self.f1TickApplied = divided;
                                try {
                                    emu.periphWrite(0xE000E014, 4, divided);
                                    emu.periphWrite(0xE000E010, 4, csr >>> 0);
                                    const tag = `F1CLK:div=${div} `;
                                    for (let i = 0; i < tag.length; i++) {
                                        // Queue, not direct emit (see onWdogReset).
                                        try { txQueue.push(tag.charCodeAt(i) & 0xff); } catch { break; }
                                    }
                                } catch { /* ignore */ }
                            }
                        }
                    }
                } catch { /* clock preset never breaks the drain */ }
                // Flush any buffered CS/DC edges (tick-end levels for
                // non-transfer consumers) before the idle close below.
                try { self.flushSpiPins(Infinity); } catch { /* ignore */ }
                // Per-tick SPI idle flush (runs every base tick): closes a
                // frame whose last byte is older than the 2ms sim gap even
                // when setup-only traffic never triggers another transfer
                // or the real CS deassert never dispatches. See bus-bridge
                // idleFlush (single-slave synth-close, multi-slave safe).
                // nowMs is the same cycle-derived floored sim-ms the
                // onTransfer gap check uses, so both frame identically.
                try {
                    const br = self.spiBridge as any;
                    if (br && typeof br.idleFlush === 'function') {
                        let nowMs = 0;
                        try {
                            const ic = Number((self.mcu as any)?._emu?.instructionCountNow?.());
                            const cpusUs = Number(self.cyclesPerMicrosecond()) || 72;
                            nowMs = Number.isFinite(ic) && ic > 0 ? ic / (cpusUs * 1000) : self.getSimulatedTimeMs();
                        } catch { nowMs = 0; }
                        br.idleFlush(nowMs);
                    }
                } catch { /* flush never breaks the drain */ }
                // Per-tick ADC inject (3.3.0 ADC class): drive wired analog
                // voltages into ADC1 channels (PA0-7→ch0-7, PB0→8, PB1→9).
                // Pot wipers/sensors own the line here; firmware analogRead
                // samples it. No-op without ADC pins or engine support.
                try {
                    const adc = (self.mcu as any)?.adc1;
                    if (adc && typeof adc.setVoltage === 'function') {
                        // Net cache (built per boot — see buildF1Caches): the
                        // drain only walks the cache, no pinToNet scans in the
                        // hot loop (same pattern as F4 buildAdcCache — the old
                        // code scanned pinToNet twice per channel plus a full
                        // instance×rail×net scan for rails, every 8ms drain).
                        let cache = self.f1AdcCache;
                        if (!cache) {
                            try { self.buildF1Caches(); } catch { /* ignore */ }
                            cache = self.f1AdcCache;
                        }
                        if (cache) {
                            for (const rec of cache.pins) {
                                try {
                                    let volts: number | null = null;
                                    if (rec.netId !== undefined) {
                                        const dr = cache.driversOnNet.get(rec.netId);
                                        if (dr) {
                                            for (const d of dr) {
                                                try {
                                                    const v = Number(d.inst?.getPinVoltage?.(d.pin));
                                                    if (Number.isFinite(v)) { volts = v; break; }
                                                } catch { /* ignore */ }
                                            }
                                        }
                                    }
                                    if (volts !== null) {
                                        try { adc.setVoltage(rec.ch, Math.max(0, Math.min(3300, volts * 1000))); } catch { /* ignore */ }
                                    }
                                } catch { /* one pin never breaks the drain */ }
                            }
                            // Rail power for wiper sources (pots/dividers/servos):
                            // board power pins source no voltage today, so a pot
                            // wiper sits at 0V. Power VCC/5V rails (only) when the
                            // pin reads ~0 and its net touches a matching board
                            // rail pin — the model then divides honestly. Same
                            // rule as before, only the net resolution is cached.
                            for (const rt of cache.rails) {
                                try {
                                    let v = 0;
                                    try { v = Number(rt.inst?.getPinVoltage?.(rt.nm)) || 0; } catch { continue; }
                                    if (v > 0.2) continue;
                                    if (rt.netId === undefined) continue;
                                    const onRail = rt.hi5
                                        ? cache.netsWith5V.has(rt.netId)
                                        : cache.netsWith3V3.has(rt.netId);
                                    if (!onRail) continue;
                                    try { rt.inst?.setPinVoltage?.(rt.nm, rt.volts); } catch { /* ignore */ }
                                } catch { /* one rail never breaks the drain */ }
                            }
                        }
                        // PWM observe (3.3.0 TIM class): first enabled TIM in
                        // servo range (40-60Hz) drives wired servo PWM pins
                        // via onPWMSignal (measured freq/duty, no faking).
                        // Throttled to every 4th drain (~32ms wall — LED
                        // brightness tracks a cycle window, human-speed
                        // signals; steady-state identical, same rule as the
                        // pico slow-poll gate). Listeners resolved once per
                        // boot (f1PwmInsts) instead of a per-drain instance
                        // scan, and the ≤42-FFI TIM sweep (7 timers ×
                        // enabled/frequency/4×duty) runs at 1/4 rate.
                        try {
                            self.f1PwmTick++;
                            if ((self.f1PwmTick & 3) === 0) {
                            // No-listener skip: with no onPWM observer on this
                            // boot (per-boot f1PwmInsts cache) the TIM sweep
                            // below is pure telemetry with no consumer — the
                            // enabled()/frequency()/duty() reads are side-
                            // effect-free, so skipping the ≤42-FFI sweep is
                            // unobservable. Fail-open while the cache is null
                            // (legacy path runs the sweep).
                            let cachedListeners: any[] | null = null;
                            try { cachedListeners = self.f1PwmInsts; } catch { cachedListeners = null; }
                            let cachedEndpoints: Map<string, Array<{ inst: any; pinId: string }>> | null = null;
                            try { cachedEndpoints = self.f1PwmEndpoints; } catch { cachedEndpoints = null; }
                            if (cachedListeners !== null && cachedListeners.length === 0
                                && cachedEndpoints !== null && cachedEndpoints.size === 0) {
                                // No consumer — skip the sweep this round.
                            } else {
                            const mcu = self.mcu as any;
                            if (mcu) {
                                // Generalized: strongest duty across TIM1-7 drives
                                // LED models via onPWM({dutyCycle}) — no edge
                                // timing (GPIO batches + wall dilation make
                                // width measurement unreliable); the LED's
                                // cycle window holds brightness while polls
                                // land. Servos keep the bit-bang path below.
                                let best = 0;
                                let bestFreq = 0;
                                const chans: Array<{ pinName: string; duty01: number; freq: number }> = [];
                                for (let n = 1; n <= 7; n++) {
                                    const tim = mcu[`tim${n}`];
                                    if (!tim || typeof tim.enabled !== 'function') continue;
                                    let en = false;
                                    try { en = !!tim.enabled(); } catch { continue; }
                                    if (!en) continue;
                                    let freq = 0;
                                    try { freq = Number(tim.frequency()) || 0; } catch { /* ignore */ }
                                    for (let ch = 0; ch < 4; ch++) {
                                        try {
                                            const d = Number(tim.duty(ch));
                                            if (Number.isFinite(d) && d > best) { best = d; bestFreq = freq; }
                                            if (Number.isFinite(d) && d > 0 && typeof tim.pin === 'function') {
                                                const pp = tim.pin(ch);
                                                if (pp && pp.port && Number.isFinite(Number(pp.pin))) {
                                                    chans.push({ pinName: `P${pp.port}${Number(pp.pin)}`, duty01: Math.max(0, Math.min(1, d / 100)), freq });
                                                }
                                            }
                                        } catch { /* ignore */ }
                                    }
                                }
                                if (best > 0) {
                                    // Clock preset rescales wall-true frequencies:
                                    // the timer regs still describe full-clock
                                    // ticks (same rescale as the F4 buzzer tap).
                                    const tdiv = self.f1TickDiv || 1;
                                    const freqTrue = tdiv > 1 ? bestFreq / tdiv : bestFreq;
                                    const duty01 = Math.max(0, Math.min(1, best / 100));
                                    let listeners = self.f1PwmInsts;
                                    if (!listeners) {
                                        try { self.buildF1Caches(); } catch { /* ignore */ }
                                        listeners = self.f1PwmInsts || [];
                                    }
                                    for (const inst of listeners) {
                                        try {
                                            if (typeof (inst as any)?.onPWM !== 'function') continue;
                                            if (typeof (inst as any)?.getPWMPinNames === 'function') continue;
                                            for (const pn of ['A', 'ANODE', '+']) {
                                                try { (inst as any).onPWM(pn, { dutyCycle: duty01, frequencyHz: freqTrue }); } catch { /* ignore */ }
                                            }
                                        } catch { /* one instance never breaks pwm */ }
                                    }
                                    // Per-pin TIM -> onPWMSignal (servo/RGB/
                                    // buzzer/TB6612 models only implement
                                    // onPWMSignal; the LED path above is
                                    // global-best-duty and pin-name blind).
                                    try {
                                        const endpoints = self.f1PwmEndpoints;
                                        if (endpoints && endpoints.size > 0) {
                                            for (const c of chans) {
                                                const eps = endpoints.get(c.pinName.toUpperCase());
                                                if (!eps) continue;
                                                const fTrue = tdiv > 1 ? c.freq / tdiv : c.freq;
                                                const pulseUs = fTrue > 0 ? (c.duty01 / fTrue) * 1e6 : 0;
                                                for (const ep of eps) {
                                                    try { (ep.inst as any).onPWMSignal(ep.pinId, fTrue, c.duty01, pulseUs); } catch { /* ignore */ }
                                                }
                                            }
                                        }
                                    } catch { /* per-pin pwm never breaks the drain */ }
                                }
                            }
                            }
                            }
                        } catch { /* PWM observe never breaks the drain */ }
                    }
                } catch { /* ADC inject never breaks the drain */ }
                // System-cell markers (sys specs): arm host-observed
                // event callbacks once + poll power-mode on change + emit
                // the boot SYSCLK once. Additive; silent when unused.
                try {
                    const mcuS: any = self.mcu as any;
                    const say = (line: string) => {
                        try {
                            const tag = line + '\n';
                            for (let i = 0; i < tag.length; i++) {
                                // Queue, not direct emit (see onWdogReset).
                                try { txQueue.push(tag.charCodeAt(i) & 0xff); } catch { break; }
                            }
                        } catch { /* ignore */ }
                    };
                    try {
                        if (mcuS && !((self as any).f1SysWired)) {
                            (self as any).f1SysWired = true;
                            try { mcuS.onRtcAlarm = (a: number) => { try { say('F1RTC_ALARM:' + a); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            try { mcuS.onExtiEdge = (l: number) => { try { say('F1EXTI_EDGE:' + l); } catch { /* ignore */ } }; } catch { /* ignore */ }
                            try { mcuS.onItmByte = (p: number, b: number) => { try { (self as any).emitTxByte(Number(b) & 0xff, 'f1itm'); } catch { /* ignore */ } }; } catch { /* ignore */ }
                        }
                    } catch { /* wiring never breaks the drain */ }
                    // Power-mode poll, throttled to every 8th drain
                    // (~64ms wall; transitions are firmware-rare, and the
                    // emitted F1PWR_MODE sequence is unchanged — only the
                    // sampling rate). Builds without the probe FFI disable
                    // themselves after one check.
                    try {
                        self.f1PwrTick++;
                        if (self.f1PwrSupported !== false && (self.f1PwrTick & 7) === 0) {
                            const emu = mcuS?._emu;
                            if (!emu || typeof emu.pwrMode !== 'function') self.f1PwrSupported = false;
                            else {
                                self.f1PwrSupported = true;
                                const pm = Number(emu.pwrMode());
                                if (pm >= 0 && pm !== Number((self as any).f1PwrLast ?? 0)) { (self as any).f1PwrLast = pm; say('F1PWR_MODE:' + pm); }
                            }
                        }
                    } catch { /* ignore */ }
                    try {
                        // Decoded SYSCLK (engine RCC model, follows CFGR
                        // SWS/PLL). Reported on CHANGE, not once: a guest
                        // that reconfigures the clock tree must be
                        // observable from the host (the decoded frequency
                        // is the engine's answer to the guest's RCC
                        // writes — the other side's value, not the
                        // guest's own claim).
                        let hz = 0;
                        try { hz = Number(mcuS?._emu?.rccSysclkHz?.()) || 0; } catch { hz = 0; }
                        if (hz > 0 && hz !== Number((self as any).f1RccLastHz ?? 0)) {
                            (self as any).f1RccLastHz = hz;
                            say('F1RCC_HZ:' + hz);
                        }
                    } catch { /* ignore */ }
                } catch { /* f1sys markers never break the drain */ }
                // USB-FS host (F1 USB cell): when an openhw-usb-device
                // sink is on the board, play host against the guest
                // control endpoint — bus reset, enumeration through
                // SET_CONFIGURATION (the engine-side sequence, driven
                // incrementally: one inject or inbox check per drain).
                // Reports link state + IN bytes to the sink and emits
                // USB_ markers into the serial stream. Idle cost when
                // idle: one instanceof scan.
                try {
                    // Cached USB-sink ref (see field comment): O(1) per
                    // tick once resolved; full instance scans only per boot
                    // (plus every ~2s while sink-less, for late-added
                    // devices). Skipping the scan also skips the whole host
                    // block below when no sink exists — same silence as a
                    // scan that finds nothing.
                    self.f1DrainCount++;
                    let usink: any = null;
                    try {
                        let needScan = !self.f1UsbSinkValid;
                        if (!needScan && self.f1UsbSink) {
                            let live = false;
                            try { live = self.instances.get(String((self.f1UsbSink as any)?.id)) === self.f1UsbSink; } catch { live = false; }
                            if (!live) { self.f1UsbSink = null; needScan = true; }
                        } else if (!needScan) {
                            needScan = (self.f1DrainCount - self.f1UsbRescanAt) >= 250;
                        }
                        if (needScan) {
                            self.f1UsbRescanAt = self.f1DrainCount;
                            self.f1UsbSink = null;
                            for (const inst of self.instances.values()) {
                                try {
                                    if (String((inst as any)?.type || '').toLowerCase() === 'openhw-usb-device') { self.f1UsbSink = inst; break; }
                                } catch { /* ignore */ }
                            }
                            self.f1UsbSinkValid = true;
                        }
                        usink = self.f1UsbSink;
                    } catch { try { usink = self.f1UsbSink; } catch { usink = null; } }
                    const mcu: any = self.mcu;
                    const emu: any = mcu?._emu;
                    if (usink && mcu && emu && typeof emu.usbInjectSetup === 'function') {
                        const st: any = ((self as any).f1Usb = (self as any).f1Usb || { phase: 'init', waits: 0, rx: 0, echo: '', link: '', inbox: {} });
                        if (!st.wired) {
                            st.wired = true;
                            try {
                                mcu.onUsbIn = (ep: number, data: number[]) => {
                                    try {
                                        const arr: number[] = Array.isArray(data) ? data.slice() : Array.from(data || []);
                                        st.rx = Number(st.rx || 0) + arr.length;
                                        (st.inbox[ep] = st.inbox[ep] || []).push(...arr);
                                        // Event counter (ZLP-observability fix): a
                                        // zero-length status-IN fires onUsbIn with
                                        // [] and leaves no bytes, so the inbox
                                        // length alone can never observe it (cf.
                                        // engine tests/test_usb_cdc.mjs, which
                                        // takes one EVent per onUsbIn and asserts
                                        // `.length === 0` for status stages).
                                        // takeIn below pairs this counter with the
                                        // inbox to report ZLP completions.
                                        st.evc = st.evc || {};
                                        st.evc[ep] = Number(st.evc[ep] || 0) + 1;
                                    } catch { /* ignore */ }
                                };
                            } catch { /* ignore */ }
                        }
                        try {
                            let chunk = '';
                            // Post-enumeration skip: once the host machine
                            // reaches done/dead, UART markers no longer move
                            // the state machine (report below only re-fires
                            // on link/rx change, and rx moves only via the
                            // event-driven onUsbIn) — freezing st.uart keeps
                            // the latched 'USB enum done' includes() result
                            // identical while skipping the ≤1024-char rebuild
                            // per drain.
                            if (st.phase !== 'done' && st.phase !== 'dead') {
                            const qlen = Math.min(txQueue.length, 1024);
                            for (let i = 0; i < qlen; i++) chunk += String.fromCharCode(txQueue[i] & 0xff);
                            if (chunk) st.uart = (String(st.uart || '') + chunk).slice(-8000);
                            }
                        } catch { /* markers are best-effort */ }
                        const uart: string = String(st.uart || '');
                        const say = (line: string) => {
                            try {
                                const tag = line + '\n';
                                for (let i = 0; i < tag.length; i++) {
                                    // Queue, not direct emit (see onWdogReset).
                                    try { txQueue.push(tag.charCodeAt(i) & 0xff); } catch { break; }
                                }
                            } catch { /* ignore */ }
                        };
                        const report = (link: string) => {
                            try {
                                if (st.link !== link || st.repRx !== st.rx) {
                                    st.link = link; st.repRx = st.rx;
                                    (usink as any).onUsbState?.(link, st.rx, st.echo);
                                }
                            } catch { /* ignore */ }
                        };
                        const fail = (msg: string) => { st.phase = 'dead'; try { say('USB_HOST:FAIL ' + msg); } catch { /* ignore */ } };
                        const takeIn = (ep: number): number[] | null => {
                            try {
                                const q: number[] = st.inbox[ep] || [];
                                if (q.length) {
                                    st.inbox[ep] = [];
                                    try { st.evBase = Number((st.evc || {})[ep] || 0); } catch { /* ignore */ }
                                    return q;
                                }
                                // ZLP completion: an onUsbIn event arrived
                                // since the last take with no bytes attached
                                // (status-IN of SET_ADDRESS/SET_CONFIGURATION).
                                // Baseline re-syncs on every take so a stale
                                // event can never satisfy a later phase.
                                if (Number((st.evc || {})[ep] || 0) !== Number(st.evBase ?? 0)) {
                                    try { st.evBase = Number(st.evc[ep] || 0); } catch { /* ignore */ }
                                    return [];
                                }
                            } catch { /* ignore */ }
                            return null;
                        };
                        const outZlp = (ep: number) => { try { emu.usbInjectOut(ep, new Uint8Array(0)); } catch { /* ignore */ } };
                        const eq = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
                        const bump = () => { st.waits = Number(st.waits || 0) + 1; return Number(st.waits) > 3000; };
                        report(uart.includes('USB enum done') ? 'enumerated' : (st.phase === 'init' || st.phase === 'waitRst' ? 'init' : 'reset'));
                        switch (st.phase) {
                            case 'init':
                                if (uart.includes('USB init done')) {
                                    try { emu.usbBusReset(); } catch { /* ignore */ }
                                    say('USB_HOST:reset');
                                    st.phase = 'waitRst'; st.waits = 0;
                                } else if (bump()) fail('no init marker');
                                break;
                            case 'waitRst':
                                if (uart.includes('USBRST')) {
                                    st.phase = 'setupDev'; st.waits = 0;
                                } else if (bump()) fail('no USBRST');
                                break;
                            case 'setupDev':
                                try { emu.usbInjectSetup(new Uint8Array([0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 0x40, 0x00])); } catch { fail('setup inject'); break; }
                                st.phase = 'takeDev'; st.waits = 0;
                                break;
                            case 'takeDev': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r[1] !== 1 || r.length < 18) fail('bad device desc');
                                    else { outZlp(0); st.phase = 'setupCfg'; st.waits = 0; }
                                } else if (bump()) fail('device desc timeout');
                                break;
                            }
                            case 'setupCfg':
                                try { emu.usbInjectSetup(new Uint8Array([0x80, 0x06, 0x00, 0x02, 0x00, 0x00, 0xFF, 0x00])); } catch { fail('setup inject'); break; }
                                st.phase = 'takeCfg'; st.waits = 0; st.cfg = null;
                                break;
                            case 'takeCfg': {
                                // Control data stage can span IN packets (the
                                // 67B config descriptor arrives 64+3: EP0
                                // max-packet is 64). Accumulate across drains
                                // until the full descriptor is in, then run
                                // the status-OUT — like every real host.
                                const r = takeIn(0);
                                if (Array.isArray(r) && r.length) {
                                    st.cfg = (st.cfg || []).concat(r);
                                    if (st.cfg.length >= 67) {
                                        const c = st.cfg.slice(0, 67);
                                        const total = (c[2] | (c[3] << 8)) >>> 0;
                                        if (c[1] !== 2 || total !== 67 || c[4] !== 2) fail('bad config desc');
                                        else { outZlp(0); st.phase = 'setupLang'; st.waits = 0; st.cfg = null; }
                                    }
                                } else if (bump()) fail('config desc timeout');
                                break;
                            }
                            case 'setupLang':
                                try { emu.usbInjectSetup(new Uint8Array([0x80, 0x06, 0x00, 0x03, 0x00, 0x00, 0xFF, 0x00])); } catch { fail('setup inject'); break; }
                                st.phase = 'takeLang'; st.waits = 0;
                                break;
                            case 'takeLang': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (!eq(r.slice(0, 4), [4, 3, 9, 4])) fail('bad lang string');
                                    else { outZlp(0); st.phase = 'setupAddr'; st.waits = 0; }
                                } else if (bump()) fail('lang string timeout');
                                break;
                            }
                            case 'setupAddr':
                                try { emu.usbInjectSetup(new Uint8Array([0x00, 0x05, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00])); } catch { fail('setup inject'); break; }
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
                                try { emu.usbInjectSetup(new Uint8Array([0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00])); } catch { fail('setup inject'); break; }
                                st.phase = 'takeCfg1'; st.waits = 0;
                                break;
                            case 'takeCfg1': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) {
                                    if (r.length !== 0) fail('SET_CONFIGURATION should ZLP');
                                    else { say('USB_HOST:PASS'); st.phase = 'done'; st.waits = 0; }
                                } else if (bump()) fail('SET_CONFIGURATION timeout');
                                break;
                            }
                            default:
                                break; // done / dead: silent
                        }
                    }
                } catch { /* USB host never breaks the drain */ }
                if (!txQueue.length) return [];
                return txQueue.splice(0, Math.min(txQueue.length, 1024));
            },
            injectUartByte(value: number) {
                try { self.mcu?.usart1?.send?.(String.fromCharCode(value & 0xff)); } catch { /* ignore */ }
                try { self.mcu?.usart2?.send?.(String.fromCharCode(value & 0xff)); } catch { /* ignore */ }
            },
            getPc(): number {
                try { return Number(self.mcu?.getPc?.()) || 0; } catch { return 0; }
            },
            // Input injection for the base bidirectional poll: buttons and
            // sensors drive wired pins into the core. Package API:
            // gpio.pin(port, n).setInput(bool) / setAnalog(volts).
            setGpioInput(pinId: string, high: boolean): void {
                try {
                    const [port, n] = portPinFor(pinId);
                    if (!port) return;
                    self.mcu?.gpio?.pin?.(port, n)?.setInput?.(!!high);
                    // IDR is the register the firmware reads. The engine only
                    // refreshes it on an observed edge, so a level that is
                    // static from reset reads 0 forever (proven: readInput()
                    // 1, IDR 0 for minutes). Mirror the driven level into IDR
                    // so the very first digitalRead() sees it.
                    try {
                        const emu = (self.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function' && typeof emu.periphWrite === 'function') {
                            const idrAddr = 0x40010808 + (port.charCodeAt(0) - 65) * 0x400;
                            const cur = emu.periphRead(idrAddr, 4) >>> 0;
                            const mask = (1 << n) >>> 0;
                            const next = high ? ((cur | mask) >>> 0) : ((cur & ~mask) >>> 0);
                            if (next !== cur) emu.periphWrite(idrAddr, 4, next);
                        }
                    } catch { /* ignore */ }
                } catch { /* ignore */ }
            },
            readAnalog(ref: string): number {
                void ref;
                return NaN; // ADC inject is setAnalog (volts) — no read path.
            },
            close(): void {
                try { gpioUnsubs.forEach((u) => { try { u(); } catch { /* ignore */ } }); } catch { /* ignore */ }
                try { self.mcu?.close?.(); } catch { /* ignore */ }
                try { self.softSerialDisarm(); } catch { /* ignore */ }
                try { self.softSerialTxHandle = null; } catch { /* ignore */ }
                self.mcu = null;
            },
            resetEngine(): void {
                // Facade reset() recreates the emulator; fire-and-forget.
                // SoftSerial observer rebases (retired counter zeroes).
                try { self.softSerialDisarm(); } catch { /* ignore */ }
                try { self.softSerialLastAbs = -1; } catch { /* ignore */ }
                // Fresh emulator = fresh full-clock SysTick LOADs: clear the
                // divider cursors (keep f1TickDiv — the attr is unchanged) so
                // the guest reconfig re-arms instead of matching stale
                // cursors. Caches stay (nets/instances are reset-stable).
                try { self.f1TickRaw = 0; self.f1TickApplied = 0; } catch { /* ignore */ }
                try { void self.mcu?.reset?.(); } catch { /* ignore */ }
            },
        };
    }

    private hookGpio(unsubs: Array<() => void>): void {
        if (!this.mcu?.gpio) return;
        // Watch the pins the Blue Pill exposes; publish changes into SAB.
        const watch: Array<[string, number]> = [];        for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) watch.push(['A', n]);
        for (const n of [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) watch.push(['B', n]);
        for (const n of [13, 14, 15]) watch.push(['C', n]);
        const led = f1LedFor(this.chip);
        for (const [port, pin] of watch) {
            try {
                const h = this.mcu.gpio.pin(port, pin);
                const u = h.on('change', (high: boolean, tcount?: number) => {
                    this.publishGpio(`P${port}${pin}`, !!high, undefined, tcount);
                    // SoftSerial TX arm (decode itself is poll-driven while
                    // armed — see softSerial fields): a driven falling edge
                    // on PB7 while idle means a start bit began somewhere in
                    // the last engine batch; arm and resync on the next
                    // validated frame. Coarse level tracks for edge sense.
                    // With engine pin-event stamps the fall carries its exact
                    // instruction count → exact-phase arm (no hunt).
                    try {
                        if (`P${port}${pin}` === this.softSerialTxPinId) {
                            const wasHigh = this.softSerialCoarseHigh;
                            this.softSerialCoarseHigh = !!high;
                            // Defer the arm past the clock advance (see
                            // softSerialFlushPendingArm): the callback fires
                            // inside the engine step, a full slice before
                            // the observer clock accounts for it — arming
                            // here would back-date from a stale clock.
                            if (!this.softSerialArmed && wasHigh && !high
                                && this.softSerialPendingArm === null) {
                                this.softSerialPendingArm = Number(tcount);
                            }
                        }
                    } catch { /* observer never breaks gpio */ }
                    if (port === led.port && pin === led.pin) {
                        try { (this.instances.get(this.boardId) as any)?.setState?.({ builtInLed: !!high }); } catch { /* ignore */ }
                    }
                });
                if (typeof u === 'function') unsubs.push(u);
            } catch { /* skip missing pin */ }
        }
    }

    // ── SoftSerial TX observer (PB7 @ 9600, 'softserial' source) ──────
    // AVR-mirror decode (start-bit edge → mid-bit samples → stop validate)
    // in the retired-instruction time domain. Change events only arm (batch
    // quantization); softSerialPoll does the timed sampling on sub-bit
    // slices driven by stepSoftSerialFine.

    /** Retired-instruction clock advance from a facade absolute counter. */
    private softSerialAdvanceClock(abs: number): void {        const a = Math.floor(Number(abs));
        if (!Number.isFinite(a) || a < 0) return;
        if (this.softSerialLastAbs < 0 || a < this.softSerialLastAbs) {
            // First sighting, or emulator recreated under us (reset zeroes
            // the counter): rebase without advancing.
            this.softSerialLastAbs = a;
            return;
        }
        const d = a - this.softSerialLastAbs;
        if (d > 0) {
            this.softSerialClock += d;
            this.softSerialLastAbs = a;
        }
    }

    /** Facade absolute → per-call delta. execute()/step() report the
     * cumulative retired count (probed: 1000 then 2000 for two
     * execute(1000)s), but the base runLoop's `simCycleCount += steps`
     * contract is DELTA (pico/retro return deltas; retro says so
     * explicitly). Returning the absolute inflated simCycleCount
     * quadratically and broke every step-domain delay (observed: DHT
     * wakeUs 18M us, 7/9 reads nan). Same rebase rule as
     * softSerialAdvanceClock, so the softserial clock is untouched —
     * only the value returned to the base changes. */
    private retiredDelta(abs: number, fallback: number): number {
        const a = Math.floor(Number(abs));
        if (Number.isFinite(a) && a >= 0 && this.softSerialLastAbs >= 0 && a >= this.softSerialLastAbs) {
            const d = a - this.softSerialLastAbs;
            if (d > 0) this.softSerialClock += d;
            this.softSerialLastAbs = a;
            return Math.max(1, d);
        }
        try { this.softSerialAdvanceClock(a); } catch { /* ignore */ }
        return Math.max(1, Math.floor(Number(fallback)) || 1);
    }
    private softSerialSysclkHz(): number {
        try {
            const hz = Number((this.mcu as any)?._emu?.rccSysclkHz?.());
            if (Number.isFinite(hz) && hz >= 1_000_000 && hz <= 100_000_000) return hz;
        } catch { /* fall through to default */ }
        return 72_000_000;
    }

    private softSerialNominalBit(): number {
        return Math.max(64, Math.floor(this.softSerialSysclkHz() / Math.max(300, this.softSerialBaud)));
    }

    private softSerialArm(edgeCount?: number): void {
        if (!this.mcu) return;
        this.softSerialArmed = true;
        this.softSerialReceiving = false;
        this.softSerialSampleIndex = 0;
        this.softSerialCurrentByte = 0;
        this.softSerialLastActivity = this.softSerialClock;
        // Fresh nominal period each arming (clock tree may still be coming
        // up at first traffic); consecutive-start calibration refines it.
        try { this.softSerialBitInstr = this.softSerialNominalBit(); } catch { /* keep last */ }
        try {
            this.softSerialTxHandle = this.mcu?.gpio?.pin?.(this.softSerialTxPort, this.softSerialTxPinNum) || null;
        } catch { this.softSerialTxHandle = null; }
        const bit = Math.max(64, this.softSerialBitInstr | 0);
        const startNow = (startRel: number) => {
            this.softSerialLastPollHigh = false;
            this.softSerialLastActivity = startRel;
            this.softSerialLastStartAt = null;
            this.softSerialReceiving = true;
            this.softSerialCurrentByte = 0;
            this.softSerialSampleIndex = 0;
            this.softSerialStartAt = startRel;
            this.softSerialSampleAt = startRel + Math.max(64, this.softSerialBitInstr | 0) * 1.5;
        };
        const t = Math.floor(Number(edgeCount));
        if (Number.isFinite(t) && t >= 0) {
            // Tier 1 — stamped fall (engine pin-event tcount): measure the
            // edge age in the ENGINE domain (instructionCountNow — the
            // facade instCount skips IRQ-handler instructions, so mixing
            // domains drifts under interrupt load) and receive this byte
            // immediately at true phase. Batch-drain quantization alone
            // shifts every frame (proven: first start t=11300 armed at
            // clock=40000 → permanent hunt). The age guard (one chunk +
            // margin) rejects stale/foreign stamps; older engine builds
            // omit the stamp (tcount undefined → NaN → skip).
            let wNow = NaN;
            try {
                const v = (this.mcu as any)?._emu?.instructionCountNow?.();
                wNow = typeof v === 'bigint' ? Number(v) : Math.floor(Number(v));
            } catch { /* ignore */ }
            if (Number.isFinite(wNow)) {
                const age = wNow - t;
                if (age >= -1024 && age <= 24000) {
                    startNow(this.softSerialClock - Math.max(0, age));
                    return;
                }
            }
        }
        // Tier 2 — fine-slice arm (TIM-gated or armed stepping): the arming
        // fall fired at most one slice ago, so back-date half a slice and
        // receive immediately (error ≤0.14 nominal bit — inside margin).
        if (this.lastStepSlice <= 4096) {
            startNow(this.softSerialClock - Math.floor(this.lastStepSlice / 2));
            return;
        }
        // Tier 3 — legacy coarse arm: the fall is up to a full batch old;
        // back-dating would exceed margin, so init the level and hunt the
        // next fall (previous behavior, unchanged).
        try {
            const lv = this.softSerialTxHandle?.read?.();
            if (lv === 0 || lv === 1) this.softSerialLastPollHigh = lv === 1;
        } catch { /* level init is best-effort */ }
    }

    private softSerialDisarm(): void {
        this.softSerialArmed = false;
        this.softSerialReceiving = false;
        this.softSerialSampleIndex = 0;
        this.softSerialCurrentByte = 0;
        this.softSerialPendingArm = null;
    }

    /**
     * Consume a deferred pin-change arm after the observer clock has
     * accounted for the slice containing the edge (call sites: every step
     * loop right after the clock advance, plus the coarse path). Arming
     * inside the pin callback itself would align against a stale clock
     * (one slice behind), shifting every frame by up to a slice.
     */
    private softSerialFlushPendingArm(): void {
        if (this.softSerialArmed) { this.softSerialPendingArm = null; return; }
        const t = this.softSerialPendingArm;
        this.softSerialPendingArm = null;
        if (t === null || t === undefined) return;
        try { this.softSerialArm(t); } catch { /* arm never breaks stepping */ }
    }

    private softSerialEmitByte(value: number): void {
        // Same contract as AVRRunner.emitSoftSerialByte: 'softserial' source.
        try { this.emitTxByte(value & 0xff, 'softserial'); } catch { /* ignore */ }
    }

    /**
     * Timer-IRQ fine-step gate: true while any general-purpose timer runs
     * with its update IRQ armed (CR1.CEN && DIER.UIE on TIM2/3/4). Polled
     * once per tick (6 peripheral reads); timer per-bit ISRs need sub-bit
     * delivery latency that 20K batches cannot give (see the field comment).
     * No-op without the low-level emulator handle.
     */
    private timFineEngaged(): boolean {
        try {
            const emu = (this.mcu as any)?._emu;
            if (!emu || typeof emu.periphRead !== 'function') return false;
            for (const base of [0x40000000, 0x40000400, 0x40000800]) {
                let cr1 = 0, dier = 0;
                try { cr1 = emu.periphRead(base, 4) >>> 0; } catch { continue; }
                if ((cr1 & 1) === 0) continue;
                try { dier = emu.periphRead(base + 0x0c, 4) >>> 0; } catch { continue; }
                if ((dier & 1) !== 0) return true;
            }
        } catch { /* gate never breaks stepping */ }
        return false;
    }

    /**
     * Fine stepping for timer-IRQ firmware: fixed ~2K slices (ISR latency
     * ≤0.27 nominal 9600-baud bit) with the same retired-counter clock
     * advance as the coarse path. No polling — the SoftSerial observer (or
     * any pin watcher) still arms off change events; the slices just make
     * those events and the underlying ISR delivery timely. Returns the
     * retired delta (see retiredDelta).
     */
    private stepTimFine(budget: number): number {
        const mcu = this.mcu;
        if (!mcu) return 0;
        let remaining = Math.max(1, Math.floor(budget));
        const slice = 2048;
        let guard = 0;
        const maxSlices = 2048;
        let total = 0;
        this.lastStepSlice = slice;
        while (remaining > 0 && guard++ < maxSlices) {
            const s = Math.min(slice, remaining);
            let r: any = null;
            try { r = mcu.step(s); } catch { break; }
            total += this.retiredDelta(Number(r?.instCount), s);
            try { this.softSerialFlushPendingArm(); } catch { /* ignore */ }
            // Scheduler + bidirectional poll per slice (parity with
            // stepDhtFine): without it, _scheduleBoardCycles callbacks
            // and pin releases wait for the tick boundary (measured:
            // 159ms release latency when timFine pre-empted OneWire).
            try { this.drainDueCallbacks(); } catch { /* ignore */ }
            try { this.pollGpioBidirectional(); } catch { /* ignore */ }
            // A mid-tick arm must poll for the REST of this tick too —
            // otherwise the arming byte's samples collapse into one stale
            // catch-up read at the next tick (proven: bits 0-4 sampled from
            // a single level → garbage first byte, self-sync only after).
            if (this.softSerialArmed) {
                try { this.softSerialPoll(); } catch { /* poll never breaks stepping */ }
            }
            remaining -= s;
            if (r?.stopped) break;
        }
        if (remaining > 0 && guard >= maxSlices) {
            // Degenerate (giant budget): finish coarse so the sim cannot
            // stall; timer latency degrades for this tick only.
            try {
                const r3 = mcu.execute(remaining);
                total += this.retiredDelta(Number(r3?.instCount), remaining);
            } catch { /* ignore */ }
        }
        return Math.max(1, Math.floor(total));
    }

    /** Fine-grained stepping while armed: sub-bit slices + PB7 poll.
     * Returns the retired delta (see retiredDelta). */
    private stepSoftSerialFine(budget: number): number {
        const mcu = this.mcu;
        if (!mcu) { try { this.softSerialDisarm(); } catch { /* ignore */ } return 0; }
        let remaining = Math.max(1, Math.floor(budget));
        // Sub-bit slices (~bit/8 retired instructions) with sane clamps:
        // too fine starves the core (see stepBudget NOTE), too coarse
        // misses edges. Calibration shrinks the slice as bitInstr settles.
        const bit = Math.max(64, this.softSerialBitInstr | 0);
        const slice = Math.max(256, Math.min(4096, Math.floor(bit / 8)));
        this.lastStepSlice = slice;
        let guard = 0;
        const maxSlices = 4096;
        let total = 0;
        while (remaining > 0 && guard++ < maxSlices) {
            const s = Math.min(slice, remaining);
            let r: any = null;
            try { r = mcu.step(s); } catch { break; }
            total += this.retiredDelta(Number(r?.instCount), s);
            remaining -= s;
            try { this.softSerialPoll(); } catch { /* poll never breaks stepping */ }
            try { this.softSerialForwardRx(); } catch { /* forward never breaks stepping */ }
            try { this.softSerialFlushPendingArm(); } catch { /* ignore */ }
            if (r?.stopped) break;
            if (!this.softSerialArmed) {
                // Disarmed mid-budget (idle timeout): run the rest coarse.
                if (remaining > 0) {
                    try {
                        const r2 = mcu.execute(remaining);
                        total += this.retiredDelta(Number(r2?.instCount), remaining);
                    } catch { /* ignore */ }
                    remaining = 0;
                }
                break;
            }
        }
        if (remaining > 0 && guard >= maxSlices) {
            // Degenerate (giant budget vs tiny slice): finish coarse so the
            // sim cannot stall; decode may gap for this tick only.
            try {
                const r3 = mcu.execute(remaining);
                total += this.retiredDelta(Number(r3?.instCount), remaining);
            } catch { /* ignore */ }
        }
        return Math.max(1, Math.floor(total));
    }

    // ---- DHT-22 bit-slot fine stepping (DHT agent handoff) ----
    /** Board steps per microsecond: F1 sysclk (engine RCC, default 72M). */
    protected override cyclesPerMicrosecond(): number {
        try {
            return Math.max(1, Math.floor(this.softSerialSysclkHz() / 1_000_000));
        } catch { return 72; }
    }

    /** True while any DHT-22 component has an active transaction
     * (WAKE negotiation, ACK, or bit send). The model exposes
     * isTransactionActive(); anything else never engages. */
    private dhtFineEngaged(): boolean {
        try {
            // Per-boot presence cache (built with the ADC cache): no
            // one-wire model on the board means no transaction can ever be
            // active — skip the instance scan (this gate also runs per
            // 20K chunk in the coarse loop).
            if (this.f1DhtPresent === false) return false;
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.isTransactionActive === 'function'
                        && (inst as any).isTransactionActive()) return true;
                } catch { /* keep scanning */ }
            }
        } catch { /* gate never breaks stepping */ }
        return false;
    }

    /** Fine stepping for DHT transactions: 512-instr slices (~7µs at
     * 72MHz) with per-slice scheduler drain + GPIO poll, so release
     * detection and the model's 30/50/80µs ACK schedule meet the
     * firmware's CYCCNT bit reads in the same slot instead of
     * quantizing to whole-tick (~400K).
     * Counter discipline: the facade's execute() reports the ABSOLUTE
     * retired count, so derive per-slice deltas (same rebase rule as
     * softSerialAdvanceClock) — simCycleCount advances in real
     * instructions, the domain the DHT scheduler and firmware CYCCNT
     * share. Already advanced per-slice below, so return ~0: the base
     * runLoop's `simCycleCount += steps` then adds only its +1 floor
     * instead of double-counting the budget. */
    private stepDhtFine(budget: number, sliceOverride?: number): number {
        const mcu = this.mcu;
        if (!mcu) return 0;
        let remaining = Math.max(1, Math.floor(budget));
        // 512-instr slices (~7us at 72MHz): release detection and every
        // model edge land within 7us of target. Proven by sweep: sensor
        // lag 28us shifts the decode (12.00/25.00), per-edge jitter 28us
        // kills it (nan); lag<=7us + jitter<=7us decodes 24.00/50.00
        // deterministically. FFI cost (~800 slices/tick) applies only
        // while a transaction is active (~15 sim-ms per 2 sim-s).
        // sliceOverride: OneWire-presence mode (2048) before engagement.
        const slice = sliceOverride && sliceOverride > 0 ? Math.floor(sliceOverride) : 512;
        let guard = 0;
        const maxSlices = 4096;
        this.lastStepSlice = slice;
        while (remaining > 0 && guard++ < maxSlices) {
            // Land exactly on the next scheduled callback when it falls
            // inside this slice: presence/read-slot drives then take
            // effect at their exact guest-time target instead of up to
            // a slice late (which races the guest's fixed sample point,
            // e.g. OneWire presence sampled at release+70µs).
            let s = Math.min(slice, remaining);
            try {
                const nt = this.nextScheduledTarget();
                if (nt !== null && nt > this.simCycleCount) {
                    const toTarget = Math.floor(nt - this.simCycleCount);
                    if (toTarget >= 32 && toTarget < s) s = toTarget;
                }
            } catch { /* targeting never breaks stepping */ }
            let r: any = null;
            try { r = mcu.execute(s); } catch { break; }
            // Delta discipline (see retiredDelta): the facade reports a
            // cumulative count — derive retired-this-slice so the
            // scheduler domain matches firmware CYCCNT 1:1.
            const d = this.retiredDelta(Number(r?.instCount), s);
            try { this.simCycleCount += Math.max(1, Math.floor(d)); } catch { /* ignore */ }
            try { this.softSerialFlushPendingArm(); } catch { /* ignore */ }
            try { this.drainDueCallbacks(); } catch { /* scheduler never breaks the tick */ }
            try { this.pollGpioBidirectional(); } catch { /* poll never breaks the tick */ }
            remaining -= s;
            if (r?.stopped) break;
        }
        if (remaining > 0 && guard >= maxSlices) {
            // Chunked tail (was one coarse execute): while a OneWire
            // activity window is open, keep 64-cycle poll cadence so a
            // guest release publishes + the model slot drive lands
            // well inside the guest's release+10µs sample point
            // (512-cycle cadence left only ~3µs margin and lost
            // deterministically by batch phase — scratchpad bit
            // errors; proven garbled reads at 512, correct at 64).
            // Outside the window, 20K chunks with per-chunk poll.
            // Same direct-add discipline as the per-slice path above.
            let tailGuard = 0;
            while (remaining > 0 && tailGuard++ < 1000000) {
                const winOpen = this.f1OwWindowUntil > Number(this.simCycleCount || 0);
                const c = Math.min(remaining, winOpen ? 64 : 20000);
                let r3: any = null;
                try { r3 = mcu.execute(c); } catch { break; }
                const d3 = this.retiredDelta(Number(r3?.instCount), c);
                try { this.simCycleCount += Math.max(1, Math.floor(d3)); } catch { /* ignore */ }
                try { this.drainDueCallbacks(); } catch { /* ignore */ }
                try { this.pollGpioBidirectional(); } catch { /* ignore */ }
                remaining -= c;
                if (r3?.stopped) break;
            }
        }
        return 0;
    }

    /**
     * Base poll + release detection for bidirectional one-wire nets.
     * The engine's gpio change hooks fire on OUTPUT writes only, so a
     * firmware release to INPUT_PULLUP (DHT wake release → pull-up HIGH)
     * never publishes — the model would wait in WAKE_WAIT forever
     * (proven: edges=1). dhtPollInput() detects the release via the
     * GPIO MODE bits and emulates the pull-up the engine omits. Runs
     * every tick via the base runLoop and every slice via stepDhtFine;
     * same-level dedup keeps it a no-op when nothing moved.
     */
    protected override pollGpioBidirectional(): void {
        try { super.pollGpioBidirectional(); } catch { /* never break the tick */ }
        try { this.dhtPollInput(); } catch { /* poll never breaks the tick */ }
    }

    /** GPIO MODE bit for a board pin (RM0008 §9.2 CRL/CRH): true when the
     * firmware drives the pin as an output (MODE != 00). Null when the
     * mode register is unreadable — callers treat null as "unknown, the
     * publishing/source side wins" (same rule as the base peeker). */
    private gpioPinIsOutput(pinId: string): boolean | null {
        try {
            const [port, n] = portPinFor(pinId);
            if (!port || n < 0) return null;
            const emu = (this.mcu as any)?._emu;
            if (!emu || typeof emu.periphRead !== 'function') return null;
            const base = 0x40010800 + (port.charCodeAt(0) - 65) * 0x400;
            const cr = emu.periphRead(base + (n < 8 ? 0x00 : 0x04), 4) >>> 0;
            const shift = (n < 8 ? n : n - 8) * 4;
            return ((cr >>> shift) & 0x3) !== 0;
        } catch { return null; }
    }

    /** Board-to-board GPIO fan-out (loopback wires live here, not on any
     * component net): after the normal component publish, forward the
     * driven level into same-net board pins that the firmware does NOT
     * drive as outputs (output-vs-output is a short — skip). The base
     * has no board→board propagation (AVR does it via net traversal);
     * without this a TX→RX loopback wire is electrically dead (proven:
     * F1 softserial RX never fires). Change hooks quantize edges to
     * ~20K batches — in-frame exactness comes from softSerialForwardRx
     * below; this covers idle levels and coarse ticks. */
    // Edge-measurement state for software PWM (Servo/tone bit-bang the
    // pin from a timer ISR on STM32duino — no TIM PWM channel exists for
    // the duty observer to read, but edges reach publishGpio).
    private f1PwmEdges: Map<string, { level: boolean; rise: number; fall: number }> = new Map();

    /** Flush buffered SPI CS/DC edges with stamp ≤ upto (Infinity = all),
     *  in publish order, through the normal fan-out path. */
    private flushSpiPins(uptoStamp: number): void {
        if (this.f1SpiPinBuffer.length === 0) return;
        const keep: Array<{ pin: string; high: boolean; stamp: number }> = [];
        const due: Array<{ pin: string; high: boolean; stamp: number }> = [];
        for (const e of this.f1SpiPinBuffer) {
            if (e.stamp <= uptoStamp) due.push(e); else keep.push(e);
        }
        this.f1SpiPinBuffer = keep;
        if (due.length === 0) return;
        this.f1FlushingSpiPins = true;
        try {
            for (const e of due) {
                try { this.publishGpio(e.pin, e.high, undefined, e.stamp); } catch { /* ignore */ }
            }
        } finally { this.f1FlushingSpiPins = false; }
    }

    protected override publishGpio(pinId: string, isHigh: boolean, analogV?: number, stampOverride?: number): void {
        // NOTE: stampOverride (engine tcount) is for local exact-stamp
        // consumers only (PWM edge measurement + _boardEdgeCycle below)
        // — component fan-out stamps must stay in the simCycleCount
        // domain (DHT/OneWire slot timing depends on it; feeding tcount
        // broke DHT22 reads).
        const prevHigh = this.pinStates[pinId];
        // SPI CS/DC edge buffering (see field docs): queue the edge +
        // timeline instead of fan-out now; flushed interleaved by
        // stamp at onTransfer / tick end so future CS edges in the
        // same batch can't wipe model state ahead of their transfers.
        try {
            if (!this.f1FlushingSpiPins && prevHigh !== !!isHigh) {
                const csSet0 = this.f1SpiCsPins;
                const dcSet0 = this.f1SpiDcPins;
                if ((csSet0 && csSet0.includes(pinId)) || (dcSet0 && dcSet0.includes(pinId))) {
                    let st = Number(stampOverride);
                    if (!Number.isFinite(st)) {
                        try { st = Number((this.mcu as any)?._emu?.instructionCountNow?.()); } catch { st = NaN; }
                    }
                    if (!Number.isFinite(st)) st = Number(this.simCycleCount) || 0;
                    const entry = { pin: pinId, high: !!isHigh, stamp: st };
                    this.f1SpiPinBuffer.push(entry);
                    const tl = this.f1SpiPinTimeline;
                    tl.push(entry);
                    if (tl.length > 16384) tl.splice(0, 8192);
                    // Growth cap: a guest toggling CS/DC without SPI
                    // transfers must not buffer unboundedly between
                    // flush points (order preserved on early flush).
                    if (this.f1SpiPinBuffer.length > 16384) this.flushSpiPins(Infinity);
                    return;
                }
            }
        } catch { /* buffering never breaks propagation */ }
        try { super.publishGpio(pinId, isHigh, analogV); } catch { /* never break propagation */ }
        // SPI CS/DC edge timeline (see field docs): record exact-stamp
        // edges for transfer-time level replay in onTransfer.
        // (Buffered path above already recorded; flush re-entry skips.)
        try {
            const csSet = this.f1SpiCsPins;
            const dcSet = this.f1SpiDcPins;
            if (!this.f1FlushingSpiPins && ((csSet && csSet.includes(pinId)) || (dcSet && dcSet.includes(pinId)))) {
                let st = Number(stampOverride);
                if (!Number.isFinite(st)) {
                    try { st = Number((this.mcu as any)?._emu?.instructionCountNow?.()); } catch { st = NaN; }
                }
                if (!Number.isFinite(st)) st = Number(this.simCycleCount) || 0;
                const tl = this.f1SpiPinTimeline;
                tl.push({ pin: pinId, high: !!isHigh, stamp: st });
                if (tl.length > 16384) tl.splice(0, 8192);
            }
        } catch { /* timeline never breaks propagation */ }
        // OneWire slot dispatch: the F1 hook path never called
        // dispatchOptionalProtocols (only the sampler/replay paths do,
        // and F1 has neither replay nor a sampler), so DS18B20 reset/
        // slot edges were decoded from nothing. Dispatch cycle-stamped
        // edges for OneWire-wired pins only (the generic dispatch also
        // pokes onPWMSignal with a boolean meta — harmless for OneWire
        // models, toxic for TB6612 speed, hence the endpoint gate).
        try {
            if (this.f1OneWirePresent && prevHigh !== !!isHigh) {
                const eps = this.getProtocolEndpointsForPin(pinId);
                const hasOw = eps.some((e: any) => {
                    const inst = e?.inst as any;
                    return inst && (typeof inst?.onOneWireReset === 'function'
                        || typeof inst?.onOneWireWriteBit === 'function'
                        || typeof inst?.onOneWireSlot === 'function');
                });
                if (hasOw) {
                    // Open/refresh the activity window (see field docs):
                    // DQ edges from either side keep fine poll cadence
                    // alive through the transaction + presence tail.
                    try {
                        const cpus = Number(this.cyclesPerMicrosecond()) || 72;
                        this.f1OwWindowUntil = Number(this.simCycleCount || 0) + Math.floor(2000 * cpus);
                    } catch { /* window never breaks dispatch */ }
                    // Exact engine stamps for both edges: hook edges carry
                    // tcount; poll-published release edges pass
                    // instructionCountNow() (same domain). simCycleCount
                    // stamps quantize edges to slice boundaries, which
                    // shifts measured slot widths by up to a slice and
                    // garbles write-1 slots (~10µs) across the 20µs
                    // bit threshold.
                    const stamp = Number.isFinite(Number(stampOverride))
                        ? Math.floor(Number(stampOverride))
                        : Math.floor(Number(this.simCycleCount) || 0);
                    try { this.dispatchOptionalProtocols(pinId, !!isHigh, stamp); } catch { /* ignore */ }
                }
            }
        } catch { /* onewire dispatch never breaks propagation */ }
        try {
            if (Number.isFinite(Number(stampOverride))) {
                const net = this.pinToNet.get(`${this.boardId}:${pinId}`);
                const drivers = net !== undefined ? this.f1AdcCache?.driversOnNet.get(net) : undefined;
                if (drivers) {
                    for (const d of drivers) {
                        try { this.f1EdgeTcounts.set(`${String((d.inst as any)?.id || '')}:${d.pin}`, Number(stampOverride)); } catch { /* ignore */ }
                    }
                }
            }
        } catch { /* edge-stamp record never breaks propagation */ }
        // Measure software-PWM edges for onPWM/onPWMSignal endpoints
        // (servo/buzzer/TB6612): hardware-TIM PWM has no GPIO edges and
        // is covered by the TIM observer in the drain instead.
        try {
            const endpoints = this.f1PwmEndpoints;
            if (endpoints && endpoints.size > 0) {
                const key = pinId.toUpperCase();
                const eps = endpoints.get(key);
                if (eps && eps.length > 0) {
                    // Engine pin-event stamps (tcount) are exact; the
                    // runner cycle counter only advances per batch, which
                    // quantizes µs pulses into ~batch-size buckets.
                    const now = Number.isFinite(Number(stampOverride)) ? Number(stampOverride) : (Number(this.simCycleCount) || 0);
                    const prev = this.f1PwmEdges.get(key);
                    if (isHigh && !(prev?.level ?? false) && prev && prev.rise > 0) {
                        const periodCycles = now - prev.rise;
                        const highCycles = prev.fall > prev.rise ? prev.fall - prev.rise : 0;
                        if (periodCycles > 0 && highCycles > 0) {
                            const perUs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 72);
                            const periodUs = periodCycles / perUs;
                            const pulseUs = highCycles / perUs;
                            const meta = {
                                frequencyHz: periodUs > 0 ? 1e6 / periodUs : 0,
                                dutyCycle: periodCycles > 0 ? highCycles / periodCycles : 0,
                                pulseUs,
                                periodUs,
                                cycles: now,
                            };
                            for (const ep of eps) {
                                try {
                                    if (typeof (ep.inst as any)?.onPWM === 'function') {
                                        (ep.inst as any).onPWM(ep.pinId, meta);
                                    } else if (typeof (ep.inst as any)?.onPWMSignal === 'function') {
                                        (ep.inst as any).onPWMSignal(ep.pinId, meta.frequencyHz, meta.dutyCycle, meta.pulseUs);
                                    }
                                } catch { /* ignore */ }
                            }
                        }
                    }
                    const st = prev || { level: false, rise: 0, fall: 0 };
                    if (isHigh && !st.level) st.rise = now;
                    if (!isHigh && st.level) st.fall = now;
                    st.level = !!isHigh;
                    this.f1PwmEdges.set(key, st);
                }
            }
        } catch { /* pwm edge measurement never breaks propagation */ }
        try {
            const net = this.pinToNet.get(`${this.boardId}:${pinId}`);
            if (net === undefined) return;
            // Per-boot board-pin-by-net cache (same membership as the full
            // scan — nets are constructor-fixed); fail-open to the legacy
            // full-map scan while null.
            let targets: string[] | null = null;
            try { targets = this.f1BoardPinsByNet?.get(net) ?? null; } catch { targets = null; }
            if (targets) {
                for (const bPin of targets) {
                    if (!bPin || bPin === pinId) continue;
                    try {
                        if (this.gpioPinIsOutput(bPin) === true) continue; // driven: output wins
                    } catch { /* unknown mode: source wins */ }
                    try { this.engine.setGpioInput?.(bPin, !!isHigh); } catch { /* ignore */ }
                }
                return;
            }
            for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                const bPin = node.slice(sep + 1);
                if (!bPin || bPin === pinId) continue;
                try {
                    if (this.gpioPinIsOutput(bPin) === true) continue; // driven: output wins
                } catch { /* unknown mode: source wins */ }
                try { this.engine.setGpioInput?.(bPin, !!isHigh); } catch { /* ignore */ }
            }
        } catch { /* board fan-out never breaks the tick */ }
    }

    /** Sub-bit loopback forward: while the softserial observer is armed,
     * mirror the just-polled TX level into same-net board input pins
     * (the loopback RX). Hook/publish forwarding above quantizes to
     * batch edges (~2.7 bits at 9600 baud); the firmware's per-bit timer
     * ISR needs the bit/8-sampled waveform — same time base as the
     * decode poll. Change-gated (one setGpioInput per edge). */
    private softSerialRxForward = new Map<string, boolean>();
    private softSerialForwardRx(): void {
        if (!this.mcu) return;
        try {
            const net = this.pinToNet.get(`${this.boardId}:${this.softSerialTxPinId}`);
            if (net === undefined) return;
            const level = !!this.softSerialLastPollHigh;
            for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                const bPin = node.slice(sep + 1);
                if (!bPin || bPin === this.softSerialTxPinId) continue;
                let out = false;
                try { out = this.gpioPinIsOutput(bPin) === true; } catch { out = false; }
                if (out) continue;
                try {
                    if (this.softSerialRxForward.get(bPin) !== level) {
                        this.softSerialRxForward.set(bPin, level);
                        try { this.engine.setGpioInput?.(bPin, level); } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
        } catch { /* forward never breaks stepping */ }
    }

    /** Sample readInput() on board pins netted to a one-wire model and
     * publish edges the output-only change hooks miss (see above).
     * MODE-aware bus policy (RM0008 §9.2): the facade's readInput()
     * resolves external drive else 0 — the internal pull-up is NOT
     * modeled (probed: CNF=10/ODR=1 reads 0 undriven). So while the
     * firmware holds the pin as OUTPUT, hooks own the line (skip
     * injection — output wins); once firmware releases to INPUT, the
     * runner IS the pull-up: push HIGH while the model idles, or the
     * model's driven level while it drives (_drivingBus), and publish
     * changes so the model sees release + ACK edges. Without this the
     * wake release never arrives (proven: edges=1, WAKE_WAIT). */
    private dhtPollInput(): void {
        if (!this.mcu) return;
        // No one-wire model on this boot: the scan below would find
        // nothing — return on the cached flag (one property read). Runs
        // per chunk in the coarse loop, so this saves an instance scan
        // ~38×/tick on non-DHT boards.
        if (this.f1DhtPresent === false) return;
        for (const [id, inst] of this.instances) {
            let bidi = false;
            try { bidi = typeof (inst as any)?.isTransactionActive === 'function'; } catch { bidi = false; }
            if (!bidi) continue;
            let modelDriving = false;
            let modelHigh = true;
            try {
                modelDriving = !!(inst as any)?._drivingBus;
                const lv = Number((inst as any)?._lastDrivenVoltage);
                if (Number.isFinite(lv)) modelHigh = lv > 1.8;
            } catch { /* fall through to pull-up */ }
            for (const cPin of ['DATA', 'SDA', 'DQ', 'DT']) {
                const net = this.pinToNet.get(`${id}:${cPin}`);
                if (net === undefined) continue;
                for (const [node, netId] of this.pinToNet) {
                    if (netId !== net) continue;
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    if (node.slice(0, sep) !== this.boardId) continue;
                    const bPin = node.slice(sep + 1);
                    const [port, n] = portPinFor(bPin);
                    if (!port || n < 0) continue;
                    // MODE==00 (input) → firmware released the bus.
                    let inputMode = false;
                    try {
                        const emu = (this.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function') {
                            const base = 0x40010800 + (port.charCodeAt(0) - 65) * 0x400;
                            const cr = emu.periphRead(base + (n < 8 ? 0x00 : 0x04), 4) >>> 0;
                            const shift = (n < 8 ? n : n - 8) * 4;
                            inputMode = ((cr >>> shift) & 0x3) === 0;
                        }
                    } catch { continue; }
                    if (!inputMode) continue; // OUTPUT: hooks own it
                    const high = modelDriving ? modelHigh : true; // idle pull-up
                    try { this.engine.setGpioInput?.(bPin, high); } catch { /* ignore */ }
                    if (this.pinStates[bPin] !== !!high) {
                        // Exact engine clock for the release edge (same
                        // tcount domain as hook edges) so OneWire slot
                        // low-widths measure consistently.
                        let ic: number | undefined;
                        try { ic = Number((this.mcu as any)?._emu?.instructionCountNow?.()); } catch { ic = undefined; }
                        try { this.publishGpio(bPin, !!high, undefined, ic); } catch { /* ignore */ }
                    }
                }
            }
        }
    }

    private softSerialPollLevel(): boolean | null {
        try {
            if (!this.softSerialTxHandle && this.mcu) {
                try { this.softSerialTxHandle = this.mcu?.gpio?.pin?.(this.softSerialTxPort, this.softSerialTxPinNum) || null; } catch { /* ignore */ }
            }
            const lv = this.softSerialTxHandle?.read?.();
            if (lv === 0) return false;
            if (lv === 1) return true;
            return null;
        } catch { return null; }
    }

    /** Timed sampling on the instruction clock (AVR processSoftSerialDecode). */
    private softSerialPoll(): void {
        if (!this.softSerialArmed) return;
        const bit = Math.max(64, this.softSerialBitInstr | 0);
        const now = this.softSerialClock;
        const lv = this.softSerialPollLevel();
        if (lv === null) {
            // Dead pin read: only the idle timeout can release us.
            if (now - this.softSerialLastActivity > bit * 10 * 25) {
                try { this.softSerialDisarm(); } catch { /* ignore */ }
            }
            return;
        }
        const prev = this.softSerialLastPollHigh;
        if (lv !== prev) {
            this.softSerialLastPollHigh = lv;
            this.softSerialLastActivity = now;
        }
        // Idle timeout: ~25 byte-times without an edge → back to coarse.
        if (now - this.softSerialLastActivity > bit * 10 * 25) {
            try { this.softSerialDisarm(); } catch { /* ignore */ }
            return;
        }
        if (!this.softSerialReceiving) {
            // Candidate start on falling edge. Validated by the stop bit
            // below; false starts (mid-frame falls) are rejected there and
            // resync on the next fall.
            if (prev && !lv) {
                // Live calibration: back-to-back bytes start exactly 10
                // bits apart; refine the period from the measured delta so
                // instruction-vs-cycle skew cancels out. Window is TIGHT
                // around 10 CURRENT bits (not nominal): transmitters with
                // an inter-byte gap (STM32duino SoftwareSerial leaves ~1
                // idle bit: starts land ~11 bits apart) must NOT calibrate
                // — d/10 would lock 10% high and every later byte shifts
                // (proven runaway: 82K spacing → est 8227 → all garbage).
                if (this.softSerialLastStartAt !== null) {
                    const d = now - this.softSerialLastStartAt;
                    const b0 = Math.max(64, this.softSerialBitInstr | 0);
                    if (d > b0 * 9.7 && d < b0 * 10.3) {
                        const est = d / 10;
                        const nom = this.softSerialNominalBit();
                        const lo = Math.max(64, Math.floor(nom / 4));
                        const hi = Math.ceil(nom * 4);
                        this.softSerialBitInstr = Math.max(lo, Math.min(hi, Math.round(est)));
                    }
                }
                this.softSerialReceiving = true;
                this.softSerialCurrentByte = 0;
                this.softSerialSampleIndex = 0;
                this.softSerialStartAt = now;
                const b2 = Math.max(64, this.softSerialBitInstr | 0);
                this.softSerialSampleAt = now + b2 * 1.5;
            }
            return;
        }
        // Receiving: sample data bits at mid-bit (AVR: start+1.5B .. 8.5B),
        // then validate the stop bit at start+9.5B. Polls land ≤1 slice past
        // each sample point, so the current level reads the sampled bit
        // (same lastLevel semantics as AVR's processSoftSerialDecode).
        const b3 = Math.max(64, this.softSerialBitInstr | 0);
        let iter = 0;
        while (this.softSerialReceiving && now >= this.softSerialSampleAt && iter++ < 12) {
            if (this.softSerialSampleIndex < 8) {
                if (lv) this.softSerialCurrentByte |= (1 << this.softSerialSampleIndex);
                this.softSerialSampleIndex += 1;
                this.softSerialSampleAt = this.softSerialStartAt + b3 * (1.5 + this.softSerialSampleIndex);
                continue;
            }
            // Stop bit: valid frame when the line is HIGH (AVR parity).
            if (lv) {
                try { this.softSerialEmitByte(this.softSerialCurrentByte); } catch { /* ignore */ }
                this.softSerialLastStartAt = this.softSerialStartAt;
            }
            this.softSerialReceiving = false;
            this.softSerialSampleIndex = 0;
            this.softSerialCurrentByte = 0;
        }
    }

    /** Per-boot net caches (F4 buildAdcCache pattern): nets never change
     * mid-run, so resolve the ADC board-pin nets + off-board drivers +
     * rail targets + rail nets, the onPWM listener list, and one-wire
     * presence once instead of scanning pinToNet / instances on every 8ms
     * drain (and per 20K chunk for the DHT gates). Rebuilt every
     * loadFirmware; drains only walk the results. Predicate-identical to
     * the former per-drain scans, so the resolved sets match either way. */
    private buildF1Caches(): void {
        try {
            const chFor: Record<string, number> = {
                PA0: 0, PA1: 1, PA2: 2, PA3: 3,
                PA4: 4, PA5: 5, PA6: 6, PA7: 7,
                PB0: 8, PB1: 9,
            };
            const pins = Object.keys(chFor);
            const boardNetOf = new Map<string, number | undefined>();
            const driversOnNet = new Map<number, Array<{ inst: any; pin: string }>>();
            const netsWith3V3 = new Set<number>();
            const netsWith5V = new Set<number>();
            for (const p of pins) boardNetOf.set(p, undefined);
            for (const [node, netId] of this.pinToNet as Map<string, number>) {
                try {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    const id = node.slice(0, sep);
                    const pn = node.slice(sep + 1);
                    const up = pn.toUpperCase();
                    if (id === this.boardId) {
                        if (boardNetOf.has(up)) boardNetOf.set(up, netId);
                        if (/3V3/i.test(pn)) netsWith3V3.add(netId);
                        if (/^5V$/i.test(pn)) netsWith5V.add(netId);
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
            // Rail specs preserved verbatim from the former per-drain loop.
            const rails: Array<{ inst: any; nm: string; netId: number | undefined; volts: number; hi5: boolean }> = [];
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.getPinVoltage !== 'function'
                        || typeof (inst as any)?.setPinVoltage !== 'function') continue;
                    const specs: Array<{ nms: string[]; volts: number; hi5: boolean }> = [
                        { nms: ['VCC', 'vcc', 'VIN', 'vin', '1', '3V3', '3.3V'], volts: 3.3, hi5: false },
                        { nms: ['V+', 'VCC5', 'vcc5'], volts: 5.0, hi5: true },
                    ];
                    for (const spec of specs) {
                        for (const nm of spec.nms) {
                            try {
                                rails.push({
                                    inst, nm,
                                    netId: (this.pinToNet as Map<string, number>).get(`${(inst as any)?.id}:${nm}`),
                                    volts: spec.volts, hi5: spec.hi5,
                                });
                            } catch { /* ignore */ }
                        }
                    }
                } catch { /* one instance never breaks the cache */ }
            }
            this.f1AdcCache = { pins: pinRecs, driversOnNet, netsWith3V3, netsWith5V, rails };
            const pwm: any[] = [];
            let dht = false;
            let oneWire = false;
            let hx = false;
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.onPWM === 'function'
                        && typeof (inst as any)?.getPWMPinNames !== 'function') pwm.push(inst);
                } catch { /* ignore */ }
                try {
                    if (typeof (inst as any)?.isTransactionActive === 'function') dht = true;
                } catch { /* ignore */ }
                try {
                    // OneWireProtocol instances carry ow_state in state.
                    if ((inst as any)?.state && 'ow_state' in (inst as any).state) oneWire = true;
                } catch { /* ignore */ }
                try {
                    // HX711-class: isTransactionActive gate + a DT pin the
                    // model drives (bit-banged load-cell ADCs).
                    const pins = (inst as any)?.pins || {};
                    const hasDt = Object.keys(pins).some((k) => /^dt$/i.test(k));
                    if (hasDt && typeof (inst as any)?.isTransactionActive === 'function') hx = true;
                } catch { /* ignore */ }
            }
            this.f1PwmInsts = pwm;
            this.f1DhtPresent = dht;
            this.f1OneWirePresent = oneWire;
            this.f1HxPresent = hx;
            // Exact edge-stamp service for µs decoders (NeoPixel):
            // models opt in by reading _boardEdgeCycle(pinId) instead of
            // the tick-quantized fan-out stamp.
            // Phase 2: the @deprecated legacy handle is now installed FROM
            // the EngineAdapter (edgeCycleFor — same f1EdgeTcounts lookup).
            try {
                this.f1EdgeTcounts.clear();
                for (const inst of this.instances.values()) {
                    try {
                        const iid = String((inst as any)?.id || '');
                        (inst as any)._boardEdgeCycle = (pinId: string) => this.engineAdapter.edgeCycleFor(iid, pinId);
                    } catch { /* ignore */ }
                }
            } catch { /* service wiring never breaks the cache */ }
            // Per-pin PWM endpoints for onPWMSignal models (servo, RGB LED,
            // buzzer, TB6612): board pin -> wired component pins that
            // receive TIM channel duty. Pin-name filtered via the model's
            // getPWMPinNames when present (models without it self-filter).
            try {
                const endpoints = new Map<string, Array<{ inst: any; pinId: string }>>();
                const boardPinOfNet = new Map<number, string[]>();
                for (const [node, netId] of this.pinToNet as Map<string, number>) {
                    try {
                        const sep = node.indexOf(':');
                        if (sep < 0) continue;
                        if (node.slice(0, sep) !== this.boardId) continue;
                        const bp = node.slice(sep + 1).toUpperCase();
                        let arr = boardPinOfNet.get(netId);
                        if (!arr) { arr = []; boardPinOfNet.set(netId, arr); }
                        arr.push(bp);
                    } catch { /* ignore */ }
                }
                for (const [node, netId] of this.pinToNet as Map<string, number>) {
                    try {
                        const sep = node.indexOf(':');
                        if (sep < 0) continue;
                        const id = node.slice(0, sep);
                        if (id === this.boardId) continue;
                        const inst = this.instances.get(id);
                        if (!inst || typeof (inst as any)?.onPWMSignal !== 'function') continue;
                        const pn = node.slice(sep + 1);
                        try {
                            if (typeof (inst as any)?.getPWMPinNames === 'function') {
                                const names = ((inst as any).getPWMPinNames() || []).map((s: string) => String(s).toUpperCase());
                                if (!names.includes(pn.toUpperCase())) continue;
                            }
                        } catch { /* ignore */ }
                        for (const bp of boardPinOfNet.get(netId) || []) {
                            let arr = endpoints.get(bp);
                            if (!arr) { arr = []; endpoints.set(bp, arr); }
                            arr.push({ inst, pinId: pn });
                        }
                    } catch { /* ignore */ }
                }
                this.f1PwmEndpoints = endpoints;
            } catch { this.f1PwmEndpoints = null; }
            // Leveling gate (F4 f4NeedsLevel parity): a net is actionable
            // only when no board node touches it AND at least one component
            // member is voltage-capable. Same predicate the drain call
            // evaluates per net — frozen per boot, fail-open (true).
            try {
                let need = false;
                const seen = new Map<number, { board: boolean; cap: boolean }>();
                for (const [node, netId] of (this.pinToNet as Map<string, number>)) {
                    let e = seen.get(netId);
                    if (!e) { e = { board: false, cap: false }; seen.set(netId, e); }
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    if (node.slice(0, sep) === this.boardId) { e.board = true; continue; }
                    try {
                        const inst = this.instances.get(node.slice(0, sep));
                        if (inst && typeof (inst as any)?.getPinVoltage === 'function'
                            && typeof (inst as any)?.setPinVoltage === 'function') e.cap = true;
                    } catch { /* one node never breaks the gate */ }
                }
                for (const e of seen.values()) {
                    if (!e.board && e.cap) { need = true; break; }
                }
                this.f1NeedsLevel = need;
            } catch { try { this.f1NeedsLevel = true; } catch { /* ignore */ } }
            // SPI CS board-pin set (onTransfer pre-publish): same
            // instance/CS-name/net-membership predicate as the legacy
            // per-transfer scan, frozen per boot.
            try {
                this.f1SpiPinTimeline = [];
                const found: string[] = [];
                const foundDc: string[] = [];
                const seenCs = new Set<string>();
                const seenDc = new Set<string>();
                for (const inst of this.instances.values()) {
                    try {
                        if (typeof (inst as any)?.onSPIByte !== 'function'
                            && typeof (inst as any)?.onSPIByteExchange !== 'function') continue;
                        const pins = (inst as any)?.pins || {};
                        for (const nm of Object.keys(pins)) {
                            const isCs = /^(cs|ss|ssel|nss|cs_n|nce|sda|ce)$/i.test(nm);
                            const isDc = /^(dc|cd)$/i.test(nm);
                            if (!isCs && !isDc) continue;
                            const net = (this.pinToNet as Map<string, number>).get(`${(inst as any)?.id}:${nm}`);
                            if (net === undefined) continue;
                            for (const [node, netId] of (this.pinToNet as Map<string, number>)) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                const bp = node.slice(sep + 1);
                                const [port] = portPinFor(bp);
                                if (!port) continue;
                                if (isCs && !seenCs.has(bp)) { seenCs.add(bp); found.push(bp); }
                                if (isDc && !seenDc.has(bp)) { seenDc.add(bp); foundDc.push(bp); }
                            }
                        }
                    } catch { /* one instance never breaks the cache */ }
                }
                this.f1SpiCsPins = found;
                this.f1SpiDcPins = foundDc;
            } catch { try { this.f1SpiCsPins = null; this.f1SpiDcPins = null; } catch { /* ignore */ } }
            // Board fan-out map (publishGpio): netId → board pin labels.
            try {
                const byNet = new Map<number, string[]>();
                for (const [node, netId] of (this.pinToNet as Map<string, number>)) {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    if (node.slice(0, sep) !== this.boardId) continue;
                    const bp = node.slice(sep + 1);
                    let arr = byNet.get(netId);
                    if (!arr) { arr = []; byNet.set(netId, arr); }
                    if (!arr.includes(bp)) arr.push(bp);
                }
                this.f1BoardPinsByNet = byNet;
            } catch { try { this.f1BoardPinsByNet = null; } catch { /* ignore */ } }
        } catch {
            try { this.f1AdcCache = null; } catch { /* ignore */ }
            try { this.f1NeedsLevel = null; } catch { /* ignore */ }
            try { this.f1SpiCsPins = null; } catch { /* ignore */ }
            try { this.f1SpiDcPins = null; } catch { /* ignore */ }
            try { this.f1BoardPinsByNet = null; } catch { /* ignore */ }
        }
    }

    // Closed-loop pace state (runner-local; see stm32f4-runner.ts for the
    // base-governor rationale: it brakes a lead but never catches a lag).
    private paceWallAnchor = 0;
    private paceSimAnchor = 0;

    protected budgetForDelta(deltaMs: number): number {
        const now = performance.now();
        const sim = Number(this.getSimulatedTimeMs()) || 0;
        const instrPerGuestMs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 72) * 1000;
        const speed = Math.max(0.05, Number(this.speed) || 1);
        if (!this.paceWallAnchor) {
            this.paceWallAnchor = now;
            this.paceSimAnchor = sim;
        }
        const wallMs = Math.max(0, now - this.paceWallAnchor);
        let errMs = wallMs * speed - Math.max(0, sim - this.paceSimAnchor);
        if (errMs > 5000) {
            this.paceWallAnchor = now;
            this.paceSimAnchor = sim;
            errMs = 0;
        }
        // Keep the proven 500K/ms steady headroom (1x guest time needs
        // only ~168K/72K instr/ms; a 3x request lets the engine recover
        // from short CPU stalls), then modulate with the pace error.
        // Gain 0.25 (not full): full gain braked to a zero budget well
        // inside the governor's lead cap, so short loop windows finished
        // at/below 1.0x; the 300ms paceLeadCapMs is the sustained brake.
        const steady = Math.max(0, deltaMs) * 500000 * speed;
        const correction = errMs * instrPerGuestMs * 0.25;
        return Math.floor(Math.max(0, steady + correction));
    }

    protected override paceLeadCapMs(): number {
        // Same burst rationale as F4: the engine runs ahead on loop
        // workloads; a larger lead cap keeps short windows from being
        // spent paused while sustained pace still converges to
        // speed×wall (the governor still brakes at the cap).
        return 300;
    }

    protected maxBudgetPerTick(): number {
        return 20_000_000;
    }
}
