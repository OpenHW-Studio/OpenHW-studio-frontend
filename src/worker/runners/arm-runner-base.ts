/**
 * arm-runner-base.ts — shared BoardRunner scaffold for the 4 ARM board packages.
 *
 * Each board (pico/esp32/stm32f1/stm32f4) has its own thin runner file that
 * subclasses this base and fills in 4 hooks: loadFirmware, stepBudget,
 * drainUartOut, injectUartByte. Everything else — BoardRunner control plane,
 * SAB writers (pin bitfield, serial TX ring, state slots, telemetry ring),
 * peripheral instances, pause/resume/stop/reset — lives here once.
 *
 * Tick model (shared loop shape, mirrors AVRRunner.runLoop):
 *   drain SAB RX ring →inject→ CPU budget → drain TX → instances.update →
 *   emit state. DebugService/SAB writers ride the same hooks on every driver.
 *
 * Threading: runners execute EITHER in-process (legacy: constructed directly
 * by simulation.worker) OR one-per-board inside board.worker.ts compute
 * workers. The engine instance always belongs to the constructing thread —
 * engines are verified isolated per instance (pico 2×Module, stm32f1/4 2×
 * create, esp32 2×SimulatorWorker). Inter-board UART rides the parent
 * simulation.worker's routeUartByte + serialRxByteFromSource path — no new
 * control plane. The shared SAB carries pin/serial/state/telemetry; engines
 * never touch the SAB directly (only this base does).
 */
import { BaseComponent } from '@openhw/emulator';
import type { ComponentContext, EngineAdapter, IComponent } from '@openhw/emulator';
import { AnalogSolver } from 'pyodide/analog';
import {
    BoardRunner,
    AVRRunnerOptions,
    ConnectedComponentPin,
    LOGIC_REGISTRY,
    COMPONENT_PINS,
    getUnifiedComponentSyncState,
    collectComponentTelemetry,
    collectNeopixelShutdownStates,
    getInternalBridgesForComponent,
    collectConnectedComponentPins,
    invokeOptional,
} from '../registries/component-registry.ts';
import {
    SabStateWriter,
    SabCommandReader,
    SabEventWriter,
    SabPinWriter,
    SabDebugWriter,
    SabSerialRing,
    sabKindForType,
} from '../sab/layout.ts';
import { DebugService } from '../debug/service.ts';
import { SabTransport } from '../hal/transport.ts';
import type { SimTransport } from '../hal/types.ts';

/**
 * importEngine — resolve a board engine module in both worlds:
 *  1. Bundler path (node_modules, works in vitest + vite build AND vite
 *     dev — bare-specifier imports are pre-bundled, so the package "exports"
 *     map is honored: use the "." root or an exports-listed subpath only.
 *     Deep paths (./pkg/..., ./site/...) throw ERR_PACKAGE_PATH_NOT_EXPORTED
 *     and fall through to the vendor URL.)
 *  2. Runtime fallback (`/vendor/...` absolute URL, works in the deployed
 *     app where node_modules isn't served but public/ is). Under vitest,
 *     /vendor URLs can't resolve (public/ isn't served) — so swallow that
 *     failure and return null instead of an unhandled rejection. Runners
 *     treat null as "engine unavailable" and stay idle-but-constructed.
 *     NOTE: vite dev REFUSES ?import on public-dir files, and blob-URLs
 *     break the facades' relative imports (./emulator.js, wasm) — so the
 *     vendor fallback is DEPLOY-ONLY. In vite dev the bundler path must win;
 *     if it doesn't, the runner stays idle (honest warning, no silent HTML).
 */
export async function importEngine(bundlerSpec: string, vendorUrl: string): Promise<any> {
    // Runtime-only dynamic import: built via the Function constructor so NO
    // bundler (any vite/rollup version, dev or build) can statically trace a
    // /vendor/... or public-dir URL into the module graph (which fails the
    // build with "should not be imported from source code"). /* @vite-ignore */
    // on a variable specifier is version-fragile; this is bulletproof.
    const runtimeImport = (Function('u', 'return import(u);') as unknown) as (u: string) => Promise<any>;
    try {
        switch (bundlerSpec) {
            case 'pico-emu/picoemu.wasm.js':
                return await import('pico-emu/picoemu.wasm.js');
            case '../engines/pico-emu-fork/picoemu.wasm.js':
                // OpenHW-studio fork (jsmirror SDD) for I2C runs. Committed
                // under src so vite bundles it like any worker module; the
                // .wasm twin is fetched explicitly by the runner (bytes win
                // over locateFile), so no relative-URL fragility.
                return await import('../engines/pico-emu-fork/picoemu.wasm.js');
            case 'stm32f1-emu/pkg/stm32f1.js':
                return await import('stm32f1-emu');
            case 'stm32f1-emu/pkg/emulator.js':
                return await import('stm32f1-emu/emulator');
            case 'stm32f4-emu/site/stm32f4.js':
                return await import('stm32f4-emu/stm32f4');
            case 'uno-r4-emulator':
                return await import('uno-r4-emulator');
            case 'stm32f4-emu/site/vendor/stm32_periph_wasm.js':
                return await import('stm32f4-emu/vendor');
            // (esp32-emu case removed: the legacy SAB engine is retired;
            // every ESP32 board boots on esp32sim via esp32sc-runner.)
            case '8086emu/multi_cpu_emu.js':
                // wasm-bindgen ESM, no node: imports — safe in workers.
                // NOTE: 1.6 bytes (ppi_set_input et al.) are staged for the
                // npm 1.6.0 publish flip; the 1.6 docs/pkg build fails
                // browser-worker init as __wbindgen_malloc-of-undefined
                // (green in Node, dark in worker — engine-build issue filed
                // with the owner). Until then this stays bundler-first on
                // the matched 1.5.1 pair; NEVER mix glue/wasm versions.
                return await import('8086emu/multi_cpu_emu.js');
            default:
                return await runtimeImport(bundlerSpec);
        }
    } catch { /* fall through to vendor */ }
    // Deployed app only: node_modules isn't served, public/ is. The
    // facades' relative imports resolve against the /vendor/ URL, which
    // works because the whole package dir is mirrored there.
    try {
        return await runtimeImport(vendorUrl);
    } catch {
        return null;
    }
}

export interface ArmEngineHooks {    /** Load firmware (hexData string per board format) into a fresh engine. */
    loadFirmware(firmware: string, boardType: string): Promise<void> | void;
    /** Run an instruction budget; return executed count. */
    stepBudget(budget: number): number;
    /** Drain bytes the firmware transmitted since last tick. */
    drainUartOut(): number[];
    /** Inject one RX byte (host/UI or inter-board UART). */
    injectUartByte(value: number, source?: string): void;
    /** Optional: engine PC for debug snapshots. */
    getPc?(): number;
    /** Optional: halted flag. */
    isHalted?(): boolean;
    /** Optional: tear down engine resources. */
    close?(): void;
    /** Optional: called after component models update each tick. */
    tickEnd?(): void;
    /** Optional: reset engine to reset vector. */
    resetEngine?(): void;
    /**
     * Optional: sample one engine-driven GPIO output level. Return
     * `{ level: 0|1, driving: boolean }` — `driving:false` (or null/throw)
     * means "not driven by firmware" and the line keeps whatever the
     * external circuit (buttons, sensors, pull-ups) says. Engines that
     * already push changes via hooks (stm32 gpio.on('change')) omit this.
     */
    sampleGpioOut?(pinId: string): { level: number; driving: boolean } | null;
    /** Drain guest-driven output edges (pin, level, cycle stamp) since last call. */
    popGpioEdges?(): Array<{ pin: number; high: boolean; cycle: number }>;
    /**
     * Optional: force one engine-side GPIO input level (0|1). Used when a
     * wired component (button press, sensor) drives a pin the firmware
     * reads. Engines without input injection omit this (RX-only pins).
     */
    setGpioInput?(pinId: string, high: boolean): void;
    /**
     * Optional: sample one engine ADC channel in volts. Return NaN/null
     * when the channel is unmodeled. `ref` selects the pin label.
     */
    readAnalog?(ref: string): number;
    /**
     * Optional: push stereo i16le PCM frames into a guest I2S RX port
     * (host-microphone feed). Returns frames accepted (0 when the chip
     * has no such port / engine seam). Used by esp32sc-runner to feed
     * wired INMP441/SPH0645 models (`onMicrophoneRequest`) into GDMA-IN.
     */
    i2sPcm?(port: number, frames: Uint8Array): number;
}

// Phase 2 EngineAdapter (UNIFIED-API-PLAN.md §5): the former per-instance
// handle closures in instantiateComponents, formalized as a typed adapter.
// Legacy handles are installed FROM this adapter (bound fields, one
// allocation per runner) with identical calls/order/guards. The adapter
// holds NO engine reference: subclasses assign `engine` after super(), so
// every host callback resolves runner/engine state at call time.
// Fixed default seed: deterministic rng() until setSeed() is called.
const DEFAULT_ENGINE_SEED = 0xC0FFEE;

/** Runner-owned state the adapter reads lazily (call time, never cached). */
export interface ArmEngineAdapterHost {
    drive(pin: string, high: boolean): void;
    cyclesNow(): number;
    cyclesPerUs(): number;
    timeMs(): number;
    enqueue(delayCycles: number, cb: () => void): void;
    pinToNet(): Map<string, number>;
    solveNetOf(): Map<string, number>;
    boardId(): string;
    boardPinFor(compId: string, pin: string): string | null;
    peers(): IComponent[];
    stepQuantumMs(simMs: number): void;
}

export class ArmEngineAdapter implements EngineAdapter {
    private rngState: number;

    constructor(
        private readonly host: ArmEngineAdapterHost,
        seed: number = DEFAULT_ENGINE_SEED,
    ) {
        this.rngState = seed >>> 0;
    }

    capabilities(): string[] {
        // gpio: engine.setGpioInput injection + sample/publish poll.
        // i2c/spi: this base's bit-bang decoders (dispatchBitBangI2C/SPI)
        // genuinely decode guest pin traffic into component callbacks
        // (plus any hardware peripherals a subclass engine adds).
        // pwm: dispatchOptionalProtocols PWM edge dispatch.
        // No 'persistence': the base exposes no fs() backing-store seam —
        // not claimed for subclasses that may add one (do not invent).
        // No 'quantum-sync': stepQuantum below is lockstep pacing, not the
        // dual-core/WASM sync the flag denotes in the contract.
        return ['gpio', 'i2c', 'spi', 'pwm'];
    }

    drivePin = (boardPin: string, high: boolean): void => {
        try { this.host.drive(String(boardPin), !!high); } catch { /* ignore */ }
    };

    // No readPin: engine sampleGpioOut returns {level, driving}, not volts,
    // and probing it from here could consume the poll's edge dedup —
    // pollGpioBidirectional owns sampling; no clean mapping exists.

    nowCycles = (): number => this.host.cyclesNow();

    // Same simCycleCount domain as nowCycles, scaled by the runner's
    // cycles/µs (subclass override honored via the host callback).
    nowUs = (): number => this.nowCycles() / (Number(this.host.cyclesPerUs()) || 16);

    schedule = (delayCycles: number, cb: () => void): void => {
        try {
            const d = Math.max(0, Math.floor(Number(delayCycles) || 0));
            this.host.enqueue(d, cb);
        } catch { /* ignore */ }
    };

    // Runner stepQuantum takes sim MILLISECONDS (lockstep scheduler);
    // the adapter contract takes cycles — convert at this boundary.
    stepQuantum = (cycles: number): void => {
        const c = Number(cycles);
        if (!(c > 0) || !Number.isFinite(c)) return;
        const cpus = Number(this.host.cyclesPerUs()) || 16;
        this.host.stepQuantumMs(c / (cpus * 1000));
    };

    rng = (): number => {
        // mulberry32 — seeded PRNG, the only sanctioned randomness source.
        let t = (this.rngState = (this.rngState + 0x6D2B79F5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    setSeed = (seed: number): void => {
        this.rngState = seed >>> 0;
    };

    // @deprecated legacy _scheduleBoardCycles argument order (cb, delay).
    legacyScheduleBoardCycles = (cb: () => void, delayCycles: number): void => {
        this.schedule(delayCycles, cb);
    };

    // @deprecated legacy _boardTimeMs (floored ms; host owns the formula —
    // nowUs() differs: µs float in the schedCursor-inclusive domain).
    legacyBoardTimeMs = (): number => {
        try { return this.host.timeMs(); } catch { return 0; }
    };

    // @deprecated legacy _boardCyclesPerUs → hidden behind nowUs().
    legacyBoardCyclesPerUs = (): number => this.host.cyclesPerUs();

    /** Board-side pin label sharing a pinToNet net (was _boardPinOf). */
    boardPinOf(compId: string, componentPin: string): string | null {
        try {
            const pinToNet = this.host.pinToNet();
            const net = pinToNet.get(`${compId}:${componentPin}`);
            if (net === undefined) return null;
            for (const [node, netId] of pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0 || node.slice(0, sep) !== this.host.boardId()) continue;
                return node.slice(sep + 1);
            }
        } catch { /* ignore */ }
        return null;
    }

    /** pinToNet board-pin lookup via the runner (was _boardPinFor). */
    boardPinFor(compId: string, componentPin: string): string | null {
        try { return this.host.boardPinFor(compId, String(componentPin)); } catch { return null; }
    }

    /** Board-side pin label on the component pin's solve net (was _boardNetOf). */
    boardNetOf(compId: string, componentPin: string): string | null {
        try {
            // Wire-only solve map (see legacy install note): pinToNet would
            // merge pulled-up columns into the rail net.
            const solveNetOf = this.host.solveNetOf();
            const net = solveNetOf.get(`${compId}:${componentPin}`);
            if (net === undefined) return null;
            for (const [node, netId] of solveNetOf) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.host.boardId()) continue;
                return node.slice(sep + 1);
            }
            return null;
        } catch { return null; }
    }

    /**
     * ComponentContext factory (Phase 3 init seam). No existing call sites
     * in this base — components receive legacy handles today; this is
     * construction-time only, never built on the tick path.
     */
    contextFor(compId: string): ComponentContext {
        return {
            engine: this,
            netOf: (pinId: string): string | null =>
                this.boardNetOf(compId, pinId) ?? this.boardPinOf(compId, pinId) ?? this.boardPinFor(compId, pinId),
            peers: (): IComponent[] => this.host.peers(),
            rng: this.rng,
            setSeed: this.setSeed,
        };
    }
}

export abstract class ArmRunnerBase implements BoardRunner {
    cpu: any = null;
    boardId: string;
    instances: Map<string, BaseComponent> = new Map();
    running = false;
    // Phase A lockstep: when true, the runner never self-schedules —
    // a scheduler drives fixed quanta via stepQuantum() instead.
    externalStepping: boolean = false;
    solverMode: 'logic' = 'logic';
    debugService: DebugService | null = null;
    readyPromise: Promise<void> = Promise.resolve();

    protected currentWires: any[] = [];
    protected speed = 1.0;
    protected serialBaudRate = 9600;
    protected lastTime = 0;
    /** Monotonic executed-step counter fed to inst.update() as cpuCycles. */
    protected simCycleCount = 0;
    /** Offset into the current step budget (fine-sliced runners advance
     *  simCycleCount only once per tick; slices anchor on this). */
    protected schedCursor = 0;
    protected timer: any = null;
    protected pinStates: Record<string, boolean> = {};
    protected analogSolver: AnalogSolver | null = null;
    protected statusIntervalEmitCount = 0;
    protected abstract engine: ArmEngineHooks;
    protected abstract uartTxPins: string[];
    protected abstract uartRxPins: string[];
    // Netlist (same role as AVRRunner.buildNetlist): wire adjacency +
    // internal bridges so GPIO levels fan out to every connected component
    // (LEDs, buttons, sensors, I2C/SPI/UART protocol handlers, …).
    protected pinToNet: Map<string, number> = new Map();
    protected protocolEndpointsCache = new Map<string, ConnectedComponentPin[]>();
    /**
     * Nets the switch-input DC solve owns (buildInputSolveCache) plus the
     * rail voltage of every rail net. Both are wire-fixed, so they are
     * built once per boot; only switch state and resistor values move.
     */
    private inputSolveGroups: Array<{
        nodes: string[];
        parts: Array<{ id: string; kind: 'res' | 'stamp' }>;
    }> = [];
    private netRailVolts = new Map<number, number>();
    private inputSolveNetOf = new Map<string, number>();
    /** Board pins the DC solve drives (its nets). The legacy pump must not
     * push these: it re-asserts the same level every tick, which cancels the
     * solve's boot-time edge (see solveInputNets). */
    private solveOwnedPins = new Set<string>();
    /** Last DC-solve voltage per solve-net id (fixed nets + solutions), for
     * runners whose ADC inject must read the solved wiper voltage rather
     * than an arbitrary component pin voltage on the bridged pinToNet net
     * (Pico GP26-28: resistor p1 reads 0 while the solved p2 net is 3.3V). */
    protected solvedNetVolts = new Map<number, number>();
    /** Solved voltage for the solve-net holding a board pin, if solved. */
    protected solvedVoltageForBoardPin(pinId: string): number | null {
        try {
            const net = this.inputSolveNetOf.get(`${this.boardId}:${pinId}`);
            if (net === undefined) return null;
            const v = this.solvedNetVolts.get(net);
            return (v !== undefined && Number.isFinite(v)) ? v : null;
        } catch { return null; }
    }

    protected readonly onStateUpdate: (state: any) => void;
    protected readonly onByteTransmitCb?: (payload: { boardId: string; value: number; char: string; source?: string }) => void;

    protected sab: SharedArrayBuffer | null = null;
    protected sabOffsets: Record<string, number> = {};
    protected sabWriter: SabStateWriter | null = null;
    protected sabPinWriter: SabPinWriter | null = null;
    protected sabDebugWriter: SabDebugWriter | null = null;
    protected sabSerialTx: SabSerialRing | null = null;
    protected sabSerialRx: SabSerialRing | null = null;
    protected sabPinIndex: Map<string, number> = new Map();
    protected cmdReader: SabCommandReader | null = null;
    protected evtWriter: SabEventWriter | null = null;
    /**
     * Transport facade over the bound SAB writers (plan §5.4/§11.5).
     * All publish paths go through here; raw SAB primitives stay only on
     * read paths (RX drain, command reader, debug service) until Phase 2
     * completes. Null when SAB is absent (message fallback needs no writer).
     */
    protected transport: SimTransport | null = null;
    // Phase 2: typed EngineAdapter owning the bus services installed in
    // instantiateComponents; created lazily on first use (the subclass
    // engine does not exist yet during the base constructor). Named
    // distinctly: several subclasses declare their own `engineAdapter`
    // field (their adapter overwrites legacy handles after super()).
    private baseEngineAdapter: ArmEngineAdapter | null = null;
    private engineSeed: number | undefined = undefined;

    constructor(
        protected hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions = {},
    ) {
        this.currentWires = wiresDef || [];
        this.onStateUpdate = onStateUpdate;
        this.onByteTransmitCb = options.onByteTransmit;
        this.speed = options.speed ?? 1.0;
        this.boardId = options.boardId || (componentsDef || [])[0]?.id || 'board_0';
        this.setSerialBaudRate(options.serialBaudRate ?? 9600);
        this.engineSeed = (options as any)?.seed;
        this.attachSab(options);
        this.instantiateComponents(componentsDef || []);
        this.buildNetlist();
        // Apply START telemetry flags at construction (plan §5.5): the
        // enable message can race worker creation, so every run starts
        // with the postamble's intent already applied; later
        // SET_COMPONENT_TELEMETRY still toggles via setTelemetryEnabled.
        try {
            const o = options as any;
            if (o && typeof o.telemetryEnabled === 'boolean') {
                this.setTelemetryEnabled(
                    !!o.telemetryEnabled,
                    typeof o.telemetryMode === 'string' ? o.telemetryMode : undefined,
                    o.telemetryWatchedParams && typeof o.telemetryWatchedParams === 'object'
                        ? o.telemetryWatchedParams : undefined,
                    !!(o.deepSilicon ?? o.deepSiliconEnabled),
                );
            }
        } catch { /* telemetry defaults stand */ }
    }

    /** Async boot: load firmware, then start the tick timer. Subclasses call after super(). */
    protected boot(boardType: string): Promise<void> {
        this.readyPromise = (async () => {
            await this.engine.loadFirmware(this.hexData, boardType);
            // Input levels must exist BEFORE the first step: the firmware's very
            // first loop iteration samples GPIO earlier than any per-tick poll,
            // and F1/F4 latch IDR only from a level that was already present
            // (proven: first scan of a keypad reads every column LOW, then all
            // HIGH once a poll has run).
            try { this.pollGpioBidirectional(); } catch { /* never blocks boot */ }
            this.running = true;
            this.lastTime = performance.now();
            this.runLoop();
        })();
        return this.readyPromise;
    }

    // ── Engine tick ──────────────────────────────────────────────
    private runLoop = (virtualDeltaMs?: number) => {
        if (!this.running) return;
        // Lockstep guard: externally-stepped runners ignore wall-driven
        // ticks (a pending setTimeout may still fire once after handoff).
        if (this.externalStepping && virtualDeltaMs === undefined) return;
        try {
            // SAB RX ring: UI bytes → engine.
            try {
                const rx = this.sabSerialRx;
                if (rx && typeof (rx as any).drain === 'function') {
                    const bytes = (rx as any).drain(256);
                    for (const b of bytes) this.serialRxByte(b & 0xff);
                }
            } catch { /* RX drain never breaks the tick */ }
            // HALT support (debug service).
            try {
                if (this.cmdReader && this.debugService) {
                    this.debugService.drainCommands(this.cmdReader, 0);
                    if (this.debugService.isHalted()) {
                        const budget = this.debugService.takeStepBudget(0);
                        if (budget <= 0) {
                            this.lastTime = performance.now();
                            if (!this.externalStepping) this.timer = setTimeout(this.runLoop, 8);
                            return;
                        }
                    }
                }
            } catch { /* ring drain never breaks the tick */ }

            const now = performance.now();
            const deltaMs = virtualDeltaMs !== undefined ? virtualDeltaMs : Math.max(0, now - this.lastTime);
            this.lastTime = now;
            // Pace governor (Wokwi-style wall sync): budgets only set the
            // rate — a fast engine (Pico C models, WFI fast-forward) would
            // otherwise outrun wall clock. If virtual time leads wall×speed
            // by >120ms, skip stepping this tick (drains, GPIO, telemetry
            // still run). Slow engines never trigger it. Free-running cores
            // (ESP32's SAB worker) advance on their own cadence and are not
            // governed here — their pace comes from their own budget.
            let governed = false;
            try {
                if (virtualDeltaMs === undefined) {
                    if (!(this as any).paceWallAnchor) {
                        (this as any).paceWallAnchor = now;
                        try { (this as any).paceSimAnchor = Number(this.getSimulatedTimeMs()) || 0; } catch { (this as any).paceSimAnchor = 0; }
                    }
                    const wallElapsed = Math.max(0, now - Number((this as any).paceWallAnchor));
                    let simElapsed = 0;
                    try { simElapsed = Math.max(0, Number(this.getSimulatedTimeMs()) - Number((this as any).paceSimAnchor)); } catch { simElapsed = 0; }
                    // Anchors are set on the first tick — which fires at page
                    // load, long before Run (compile + idle included). Without
                    // this, wallElapsed starts minutes ahead and the governor
                    // can never engage. Rebase whenever hopelessly behind;
                    // the lead cap below is unaffected.
                    const target0 = wallElapsed * Math.max(0.05, Number(this.speed) || 1);
                    if (simElapsed + 5000 < target0) {
                        (this as any).paceWallAnchor = now;
                        try { (this as any).paceSimAnchor = Number(this.getSimulatedTimeMs()) || 0; } catch { (this as any).paceSimAnchor = 0; }
                    }
                    const target = Math.max(0, now - Number((this as any).paceWallAnchor)) * Math.max(0.05, Number(this.speed) || 1);
                    if (simElapsed - target > this.paceLeadCapMs()) governed = true;
                }
            } catch { governed = false; }
            // Budget scales with wall time × speed, capped so a stalled tab
            // can't burst the engine. Baselines per core clock (see runners).
            const budget = governed ? 0 : Math.min(this.budgetForDelta(deltaMs), this.maxBudgetPerTick());
            if (budget > 0 && !this.engine.isHalted?.()) {
                let steps = 0;
                try { steps = Number(this.engine.stepBudget(budget)) || 0; } catch { steps = 0; }
                // Monotonic step counter for component update()/getSyncState()
                // duty-cycle tracking (LEDs, etc.). AVR passes cpu.cycles;
                // ARM/retro engines have no cycle counter, so accumulate
                // executed steps (falls back to budget when engines report 0,
                // e.g. halted cores still tick peripherals/animations).
                this.simCycleCount += Math.max(1, Math.floor(steps)) || Math.max(1, Math.floor(budget));
            } else {
                this.simCycleCount += 1;
            }
            // TX drain → serial path (SAB ring + postMessage callback).
            const out = this.engine.drainUartOut();
            for (const b of out) this.emitTxByte(b & 0xff, 'uart0');
            // Step-counted callbacks (_scheduleBoardCycles service): due
            // callbacks fire in FIFO order right after the engine advanced,
            // so component timing tracks simulated steps, not wall clocks.
            try { this.drainDueCallbacks(); } catch { /* scheduler never breaks tick */ }
            // Bidirectional GPIO: sample external inputs (buttons, sensors,
            // pull-ups) into the engine, then publish engine-driven outputs
            // back out. Push-model engines (stm32 on('change') hooks) already
            // published during stepBudget; the poll here is a no-op for them
            // (sampleGpioOut absent) and the source of truth for poll-model
            // engines (pico/esp32/retro) that only expose a whole-port read.
            this.pollGpioBidirectional();
            // Peripheral instances tick. Pass the monotonic step counter
            // (NOT 0): components derive duty cycles / PWM windows from
            // cpuCycle deltas (e.g. LED getSyncState duty = illum/total).
            // A constant 0 freezes every duty tracker at illuminated:false.
            const dtUs = Math.max(1, deltaMs * 1000 * this.speed);
            for (const inst of this.instances.values()) {
                try { inst.update(this.simCycleCount, this.currentWires, this.instances as any); } catch { /* never break tick */ }
                if (typeof (inst as any).step === 'function' && (!inst.update || inst.update === BaseComponent.prototype.update)) {
                    try {
                        (inst as any).step(dtUs, {
                            voltage: (pinId: string) => Number((inst as any).getPinVoltage?.(pinId)) || 0,
                        });
                    } catch { /* never break tick */ }
                }
            }
            try { this.engine.tickEnd?.(); } catch { /* engine tick-end never breaks tick */ }
        } catch (e) {
            console.error(`[${this.boardId}] tick error:`, e);
        }
        if (!this.externalStepping) this.timer = setTimeout(this.runLoop, this.tickIntervalMs());
    };

    /**
     * Lockstep tick (Phase A multi-board): advance a fixed sim-time quantum
     * with no wall reads and no timer reschedule. Budgets derive from the
     * virtual delta exactly like wall time. Single-board path never calls
     * this (own runLoop, untouched).
     */
    public stepQuantum = (simMs: number): void => {
        try {
            if (!this.running) return;
            this.runLoop(Math.max(0.5, Number(simMs) || 8));
        } catch { /* scheduler tick never breaks the loop */ }
    };

    protected budgetForDelta(deltaMs: number): number {
        // Default: ~ core instructions per ms × speed. Subclasses override
        // with their core clock (e.g. pico 133MHz → too fast; use measured
        // sustainable budget instead — see pico-runner).
        return Math.floor(deltaMs * 1000 * this.speed);
    }

    protected maxBudgetPerTick(): number {
        return 2_500_000;
    }

    protected tickIntervalMs(): number {
        return 8;
    }

    /** Guest-time lead (ms over wall×speed) the pace governor tolerates
     *  before zeroing a tick's budget. Larger caps let a fast engine
     *  burst through short stalls instead of pausing on every tick;
     *  sustained pace still converges to speed×wall. */
    protected paceLeadCapMs(): number {
        return 120;
    }

    // ── Serial ───────────────────────────────────────────────────
    protected emitTxByte(value: number, source: string): void {
        const char = String.fromCharCode(value);
        try { this.transport?.publishSerial(this.boardId, [value & 0xff], source); } catch { /* ignore */ }
        if (this.onByteTransmitCb) {
            this.onByteTransmitCb({ boardId: this.boardId, value, char, source });
        } else {
            this.onStateUpdate({ type: 'serial', data: char, value, boardId: this.boardId, source });
        }
    }

    serialRx(data: string): void {
        for (let i = 0; i < data.length; i++) this.serialRxByte(data.charCodeAt(i));
    }

    serialRxByte(value: number): void {
        try { this.engine.injectUartByte(value & 0xff, 'uart0'); } catch { /* ignore */ }
    }

    serialRxByteFromSource(value: number, source?: string): void {
        try { this.engine.injectUartByte(value & 0xff, source || 'uart0'); } catch { /* ignore */ }
    }

    softSerialRxByte(value: number): void {
        this.serialRxByte(value);
    }

    setSerialBaudRate(baud: number): void {
        const parsed = Number(baud);
        if (!Number.isFinite(parsed)) return;
        this.serialBaudRate = Math.max(300, Math.min(2000000, Math.floor(parsed)));
    }

    getSerialBaudRate(): number {
        return this.serialBaudRate;
    }

    // ── Control plane ────────────────────────────────────────────
    setSpeed(speed: number): void {
        const s = Number(speed);
        if (Number.isFinite(s) && s > 0) this.speed = s;
    }

    setSolverMode(_mode: 'logic'): void {
        this.solverMode = 'logic';
    }

    setTelemetryEnabled(enabled: boolean, mode?: string, watchedParamsMap?: Record<string, string[]>, deepSilicon?: boolean): void {
        // Real per-instance application (mirrors AVRRunner): the previous
        // no-op meant ARM-family telemetry was state-only forever.
        try {
            for (const inst of this.instances.values()) {
                (inst as any).telemetryEnabled = !!enabled;
                if (typeof mode === 'string' && mode) (inst as any).telemetryMode = mode;
                try {
                    (inst as any).telemetryWatchedParams =
                        (watchedParamsMap && watchedParamsMap[(inst as any).id]) || ['all'];
                } catch { (inst as any).telemetryWatchedParams = ['all']; }
                (inst as any).deepSiliconEnabled = !!deepSilicon;
            }
        } catch { /* telemetry flags never break construction */ }
    }

    getRichTelemetrySnapshot(_options: any = {}): any {
        return { boardId: this.boardId, pins: { ...this.pinStates }, components: [] };
    }

    getSimulatedTimeMs(): number {
        // REAL virtual time: executed steps ÷ core clock. (Previously wall
        // time — the pace pill then read ~100% no matter how slow the
        // engine ran. AVR already reports cpu.cycles honestly; ARM now
        // matches via the monotonic step counter.)
        try {
            const cpus = Number(this.cyclesPerMicrosecond()) || 16;
            return Math.floor(Number(this.simCycleCount || 0) / cpus / 1000);
        } catch { return 0; }
    }

    forceEmitState(): void {
        const msg: any = { type: 'state', boardId: this.boardId, pins: { ...this.pinStates }, components: [] };
        const slotFrames: Array<{ id: string; slot: number; version: number; kind: number; f: number[]; i: number[] }> = [];
        for (const inst of this.instances.values()) {
            try {
                const syncState = getUnifiedComponentSyncState(inst);
                msg.components.push({ id: inst.id, type: inst.type, state: syncState, ...collectComponentTelemetry(inst, undefined, undefined) });
                if ((inst as any).sabSlot >= 0) {
                    try {
                        const ui = typeof (inst as any).uiState === 'function' ? (inst as any).uiState() : null;
                        const f = ui?.f ? Object.values(ui.f).map(Number) : [];
                        const i = ui?.i ? Object.values(ui.i).map(Number) : [];
                        slotFrames.push({
                            id: inst.id, slot: (inst as any).sabSlot,
                            version: (inst as any).stateVersion || 0,
                            kind: sabKindForType(inst.type), f, i,
                        });
                    } catch { /* SAB write never breaks sim */ }
                }
            } catch { /* never break emit */ }
        }
        try { this.transport?.publishComponentSlots(slotFrames); } catch { /* never break emit */ }
        msg._emitSeq = ++this.statusIntervalEmitCount;
        msg._emitTime = performance.now();
        msg.simTimeMs = this.getSimulatedTimeMs();
        this.onStateUpdate(msg);
    }

    pause(): void {
        this.running = false;
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    }

    resume(): void {
        if (!this.running) {
            this.running = true;
            this.lastTime = performance.now();
            this.runLoop();
        }
    }

    stepCycles(n: number): number {
        try { return this.engine.stepBudget(Math.min(Math.max(1, Math.floor(n)), 1000000)); }
        catch { return 0; }
    }

    getDebugSnapshot(): any {
        let pc = 0;
        try { pc = Number(this.engine.getPc?.()) || 0; } catch { /* ignore */ }
        const snap: any = { halted: false, pc: pc >>> 0, boardId: this.boardId };
        try { (this as any).sabDebugWriter?.write(snap); } catch { /* ignore */ }
        return snap;
    }

    stop(): void {
        this.running = false;
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        try { collectNeopixelShutdownStates(this.instances); } catch { /* ignore */ }
        try { this.engine.close?.(); } catch { /* ignore */ }
    }

    reset(): void {
        try { this.engine.resetEngine?.(); } catch { /* ignore */ }
    }

    // ── SAB attach (same shape as AVRRunner + v2 per-board regions) ──
    // boardIdx selects this runner's OWN serial pair + debug region from
    // the shared SAB (options.sabBoardSerialBase / sabBoardDebugBase).
    // Falls back to the legacy shared offsets (board 0) when absent.
    private attachSab(options: AVRRunnerOptions & { boardIdx?: number }): void {
        this.sab = (options as any).sab || null;
        const rawOffsets = (options as any).sabOffsets || {};
        this.sabOffsets = {};
        for (const key of Object.keys(rawOffsets)) {
            const v = Number(rawOffsets[key]);
            this.sabOffsets[key] = Number.isFinite(v) && v >= 64 ? Math.floor(v / 64) : (Number.isFinite(v) ? v : 0);
        }
        // Board pin list is SAB-INDEPENDENT: the GPIO bidirectional poll
        // iterates it every tick, including in postMessage-fallback mode
        // (no SAB, e.g. dev without COOP/COEP). Resolve from boardPinMaps
        // when present, else from COMPONENT_PINS (manifest truth).
        try {
            const maps = (options as any)?.boardPinMaps;
            const myMap = Array.isArray(maps) ? maps.find((m: any) => String(m?.boardId) === String(this.boardId)) || maps[0] : null;
            let pins: string[] = myMap && Array.isArray(myMap.pins) ? myMap.pins.map((p: any) => String(p)) : [];
            if (!pins.length) {
                const fb = (COMPONENT_PINS as any)[String((options as any)?.boardType || '')];
                if (Array.isArray(fb)) pins = fb.map((p: any) => String(p?.id ?? p));
            }
            pins.forEach((p: any, i: number) => { this.sabPinIndex.set(String(p), i); });
            try {
                this.boardPinList = pins.map((p: any) => String(p));
            } catch { this.boardPinList = []; }
        } catch { /* board pin list stays empty → poll no-op */ }
        if (!this.sab) return;
        try {
            this.sabWriter = new SabStateWriter(this.sab as SharedArrayBuffer);
            const pinWriter = new SabPinWriter(this.sab as SharedArrayBuffer);
            const geo = (options as any)?.sabGeometry as any;
            if (geo && Number(geo.pinBitWords) > 0) {
                pinWriter.bindGeometry(Number(geo.pinBitWords), Number(geo.analogBase));
                this.sabPinWriter = pinWriter;
            }
            const dbgOff = Number((options as any)?.sabDebugOffset);
            if (Number.isFinite(dbgOff) && dbgOff > 0) this.sabDebugWriter = new SabDebugWriter(this.sab as SharedArrayBuffer, dbgOff);
            const rxOff = Number((options as any)?.sabSerialRxOffset);
            const txOff = Number((options as any)?.sabSerialTxOffset);
            if (Number.isFinite(rxOff) && rxOff > 0) this.sabSerialRx = new SabSerialRing(this.sab as SharedArrayBuffer, rxOff);
            // Phase B: worker-hosted runners emit serial via postMessage
            // (single coherent channel); SAB TX stays unbound so the UI poll
            // doesn't deliver every byte a second time. RX untouched.
            const txDisabled = !!(options as any)?.sabSerialTxDisabled;
            if (!txDisabled && Number.isFinite(txOff) && txOff > 0) this.sabSerialTx = new SabSerialRing(this.sab as SharedArrayBuffer, txOff);
            // v2 per-board override: rebind serial + debug to this board's
            // own regions so engines never share head/tail words. Stride
            // math mirrors boardSerialOffsets()/boardDebugOffset() in
            // sab/layout.ts (inlined: no extra import in the tick path).
            try {
                const bi = Math.max(0, Number((options as any)?.boardIdx) || 0);
                const serialBase = Number((options as any)?.sabBoardSerialBase);
                const debugBase = Number((options as any)?.sabBoardDebugBase);
                const nBoards = Number((options as any)?.sabNumBoards) || 0;
                if (Number.isFinite(serialBase) && serialBase > 0 && (!nBoards || bi < nBoards)) {
                    // SAB_BOARD_SERIAL_STRIDE_B = (8 + 4096) * 2; keep in sync.
                    const stride = (8 + 4096) * 2;
                    const rx = serialBase + bi * stride;
                    const tx = rx + 8 + 4096;
                    this.sabSerialRx = new SabSerialRing(this.sab as SharedArrayBuffer, rx);
                    // TX unbound for worker-hosted runners (see above); the
                    // per-board RX rebind always applies (UI input path).
                    if (!txDisabled) {
                        this.sabSerialTx = new SabSerialRing(this.sab as SharedArrayBuffer, tx);
                    }
                }
                if (Number.isFinite(debugBase) && debugBase > 0 && (!nBoards || bi < nBoards)) {
                    this.sabDebugWriter = new SabDebugWriter(this.sab as SharedArrayBuffer, debugBase + bi * 24);
                }
            } catch { /* keep legacy bindings */ }
            const cmdBuf = (options as any).cmdBuffer as SharedArrayBuffer | undefined;
            const evtBuf = (options as any).evtBuffer as SharedArrayBuffer | undefined;
            if (cmdBuf) this.cmdReader = new SabCommandReader(cmdBuf);
            if (evtBuf) this.evtWriter = new SabEventWriter(evtBuf);
            if (this.cmdReader || this.evtWriter) {
                this.debugService = new DebugService(this.sab as SharedArrayBuffer, { ...this.sabOffsets }, this.evtWriter);
            }
            // Transport facade (plan §5.4): publish paths go through here
            // from now on. Same writers, same order, same values — behavior
            // identical to the direct calls above; the indirection is the
            // point (runners stop knowing SAB primitives).
            try {
                this.transport = new SabTransport({
                    buffer: this.sab as SharedArrayBuffer,
                    pinIndex: this.sabPinIndex,
                    pinWriter: this.sabPinWriter || undefined,
                    stateWriter: this.sabWriter || undefined,
                    serialTx: this.sabSerialTx || undefined,
                    evtWriter: this.evtWriter || undefined,
                    cmdReader: this.cmdReader || undefined,
                    railVoltage: this.gpioRailV(),
                    clock: () => performance.now(),
                });
            } catch { this.transport = null; }
        } catch { /* writers stay null → postMessage paths */ }
    }

    /** Lazily create the Phase 2 EngineAdapter. Host callbacks read live
     *  runner/engine state at call time (subclass `engine` field does not
     *  exist during the base constructor); seed defaults to the fixed
     *  test seed unless options.seed was supplied. */
    protected getEngineAdapter(): ArmEngineAdapter {
        if (!this.baseEngineAdapter) {
            this.baseEngineAdapter = new ArmEngineAdapter({
                drive: (pin: string, high: boolean) => { this.engine.setGpioInput?.(pin, high); },
                cyclesNow: () => this.simCycleCount + this.schedCursor,
                cyclesPerUs: () => this.cyclesPerMicrosecond(),
                timeMs: () => {
                    try { return this.getSimulatedTimeMs(); } catch { return 0; }
                },
                enqueue: (delayCycles: number, cb: () => void) => {
                    this.schedQueue.push({ target: this.simCycleCount + this.schedCursor + delayCycles, cb });
                },
                pinToNet: () => this.pinToNet,
                solveNetOf: () => this.inputSolveNetOf,
                boardId: () => this.boardId,
                boardPinFor: (compId: string, pin: string) => this.boardPinForComponentPin(compId, pin),
                peers: () => Array.from(this.instances.values()) as unknown as IComponent[],
                stepQuantumMs: (simMs: number) => this.stepQuantum(simMs),
            }, this.engineSeed);
        }
        return this.baseEngineAdapter;
    }

    /** Seed the adapter PRNG (ComponentContext.rng determinism seam). */
    setSeed(seed: number): void {
        try { this.getEngineAdapter().setSeed(seed); } catch { /* seed never breaks sim */ }
    }

    /** Phase 3C/4 FaultModel runner seam. */
    injectComponentFault(compId: string, fault: any): boolean {
        const inst = this.instances.get(compId) as any;
        if (!inst || typeof inst.injectFault !== 'function') return false;
        try { inst.injectFault(fault); return true; } catch { return false; }
    }

    clearComponentFault(compId: string): boolean {
        const inst = this.instances.get(compId) as any;
        if (!inst || typeof inst.clearFault !== 'function') return false;
        try { inst.clearFault(); return true; } catch { return false; }
    }

    private instantiateComponents(componentsDef: any[]): void {
        for (const cDef of componentsDef) {
            const LogicClass = (LOGIC_REGISTRY as any)[cDef.type];
            if (!LogicClass) continue;
            try {
                const manifestPins = (LogicClass as any)?.manifest?.pins || (cDef as any)?.pins || (COMPONENT_PINS as any)[cDef.type] || [{ id: 'GND' }];
                const inst = new LogicClass(cDef.id, { type: cDef.type, attrs: cDef.attrs || {}, pins: manifestPins });
                const slot = this.sabOffsets[cDef.id];
                inst.sabSlot = Number.isFinite(Number(slot)) ? Number(slot) : -1;
                if (cDef.attrs) inst.state = { ...inst.state, ...cDef.attrs };
                // Phase 2: legacy handles installed FROM ArmEngineAdapter
                // (same calls/order/only-if-missing guards as the former
                // closures). Engines without input injection simply ignore
                // the drive call (adapter host optional-chains the hook).
                const adapter = this.getEngineAdapter();
                // Board clock (monotonic simulated milliseconds). Component
                // animations (servo travel) need a time base; cycles are
                // NOT milliseconds on non-AVR engines (ESP32 executes far
                // fewer steps per emulated microsecond than its 240 MHz
                // core implies), so 400 deg/s at 16 MHz steps moves ~36x
                // too slowly there. AVR reports cycles/16 MHz, i.e. the
                // exact same number as before — no AVR change.
                // @deprecated _boardTimeMs → nowUs()/1000 via EngineAdapter
                if (!(inst as any)._boardTimeMs) {
                    (inst as any)._boardTimeMs = adapter.legacyBoardTimeMs;
                }
                // @deprecated _driveBoardPin → EngineAdapter.drivePin
                if (!(inst as any)._driveBoardPin) {
                    (inst as any)._driveBoardPin = adapter.drivePin;
                }
                // Runner-agnostic clock + net services (plan §5.3).
                // @deprecated _scheduleBoardCycles → EngineAdapter.schedule(delayCycles, cb)
                if (!(inst as any)._scheduleBoardCycles) {
                    (inst as any)._scheduleBoardCycles = adapter.legacyScheduleBoardCycles;
                }
                // @deprecated _boardCyclesNow → EngineAdapter.nowCycles()
                if (!(inst as any)._boardCyclesNow) {
                    (inst as any)._boardCyclesNow = adapter.nowCycles;
                }
                // @deprecated _boardCyclesPerUs → hidden behind EngineAdapter.nowUs()
                if (!(inst as any)._boardCyclesPerUs) {
                    (inst as any)._boardCyclesPerUs = adapter.legacyBoardCyclesPerUs;
                }
                // Full-netlist board pin lookup (pinToNet): _boardNetOf only
                // claims passive-only nets, so protocol parts on active nets
                // (DS18B20 DQ, DHT DATA) resolved to null and their drives
                // never reached the engine pin. This is the drive-side twin.
                // @deprecated _boardPinOf → ComponentContext.netOf (pinToNet flavour)
                if (!(inst as any)._boardPinOf) {
                    (inst as any)._boardPinOf = (componentPin: string): string | null => adapter.boardPinOf(cDef.id, componentPin);
                }
                // @deprecated _boardPinFor → ComponentContext.netOf (pinToNet flavour)
                if (!(inst as any)._boardPinFor) {
                    // pinToNet-based board-pin lookup (wire+bridge netlist):
                    // unlike _boardNetOf (solve map, wire-only nets), this
                    // resolves pins on active-component nets too — models
                    // driving outputs (74HC165 Q7) need their MCU pin even
                    // when the net isn't solve-owned.
                    (inst as any)._boardPinFor = (componentPin: string): string | null => adapter.boardPinFor(cDef.id, componentPin);
                }
                // NeoPixelProtocol freq detection defaults non-Pico/ESP32
                // boards to 16MHz (bit threshold 9 cycles) — preset the
                // runner's real cycles/us so WS2812 decode thresholds
                // match the stamp domain on STM32F1/F4 (72/84-180MHz).
                // (Emulator-package detection now prefers the service too;
                // this keeps older bundles correct via freqDetected.)
                if (typeof (inst as any)?.onNeoPixelFrame === 'function' && !(inst as any)?.freqDetected) {
                    try {
                        (inst as any).cpuFreqMHz = this.cyclesPerMicrosecond();
                        (inst as any).freqDetected = true;
                    } catch { /* preset never breaks boot */ }
                }
                // @deprecated _boardNetOf → ComponentContext.netOf (solve-map flavour)
                if (!(inst as any)._boardNetOf) {
                    // Wire-only map: pinToNet bridges resistor bodies
                    // on purpose (output fan-out), which merges every
                    // pulled-up keypad column into the rail net — the
                    // handler then drove the WRONG column (or a rail
                    // pin). The solve map keeps wires ideal and parts
                    // separate, which is what a component pin's own
                    // net means. (Adapter.boardNetOf — same body.)
                    (inst as any)._boardNetOf = (componentPin: string): string | null => adapter.boardNetOf(cDef.id, componentPin);
                }
                this.instances.set(cDef.id, inst);
                try { (inst as any).init?.(adapter.contextFor(cDef.id)); } catch { /* init never breaks boot */ }
                if (typeof (inst as any).stamp === 'function') {
                    if (!this.analogSolver) this.analogSolver = new AnalogSolver();
                    try { (inst as any).stamp(this.analogSolver); } catch { /* stamp never breaks init */ }
                }
            } catch { /* skip bad component */ }
        }
    }

    /** Publish one GPIO output level into pinStates + SAB pin bitfield,
     * then fan out to every connected component pin (same contract as
     * AVRRunner.propagateBoardPin: voltage + isHigh + onPinStateChange).
     * Retro boards are 5V TTL (8086/8085/8051/6502/Z80/rv32 kit); ARM
     * boards are 3.3V CMOS. LEDs need ≥1.5V over drop and burn out >4V
     * without a series resistor, so the rail voltage matters. */
    protected publishGpio(pinId: string, isHigh: boolean, analogV?: number, stampOverride?: number, edgeKind?: number): void {
        // Same-level dedup: transfer callbacks fire during execute() while
        // GPIO change events dispatch after it, so a stale assert arriving
        // late would wipe an already-accumulated SPI frame (observed: F1
        // MAX7219 10 bytes then late assert → empty frame). Identical
        // re-delivery is semantically a no-op — skip it (analogV-carrying
        // calls always fan out).
        if (!Number.isFinite(analogV as number) && this.pinStates[pinId] === !!isHigh) return;
        this.pinStates[pinId] = !!isHigh;
        const railV = this.gpioRailV();
        try {
            this.transport?.publishPins(
                this.boardId,
                { [pinId]: !!isHigh },
                Number.isFinite(analogV as number) ? { [pinId]: analogV as number } : undefined,
            );
        } catch { /* pin publish never breaks propagation */ }
        const boardInst = this.instances.get(this.boardId);
        // Cycle stamp: pass the live board counter (NOT 0) so components
        // can derive pulse widths / duty from deltas (AVR passes cpu.cycles;
        // ARM/retro pass simCycleCount in the engine's step domain; the
        // _boardCyclesPerUs service gives the divisor).
        const stamp = Number.isFinite(stampOverride as number) ? Math.floor(stampOverride as number) : Math.floor(this.simCycleCount);
        try { boardInst?.onPinStateChange(pinId, !!isHigh, stamp); } catch { /* ignore */ }
        // Component fan-out: LEDs light, buttons/sensors react, protocol
        // handlers (I2C/SPI/UART/PWM/OneWire) get their signal callbacks.
        const voltage = isHigh ? railV : 0.0;
        for (const endpoint of this.getProtocolEndpointsForPin(pinId)) {
            // OE-release restore edges (kind=1) are spurious for strobed
            // parallel buses (init OE toggles corrupt HD44780 nibble
            // decode); host-release protocols (DHT/1-Wire) consume them.
            if (edgeKind === 1 && /^openhw-lcd(1602|2004)$/i.test(String((endpoint.inst as any)?.type || ''))) continue;
            try {
                endpoint.inst.setPinVoltage(endpoint.pinId, voltage);
                if ((endpoint.inst as any).pins?.[endpoint.pinId]) {
                    (endpoint.inst as any).pins[endpoint.pinId].isHigh = !!isHigh;
                    (endpoint.inst as any).pins[endpoint.pinId].voltage = voltage;
                }
                endpoint.inst.onPinStateChange(endpoint.pinId, !!isHigh, stamp);
            } catch { /* one bad component never breaks the fan-out */ }
        }
    }

    /** Logic rail for publishGpio fan-out voltage. Retro TTL kit = 5V,
     * everything else (AVR 5V excepted — AVR has its own runner) = 3.3V.
     * Overridden per runner family via board-type sniff (no extra option). */
    protected gpioRailV(): number {
        return 3.3;
    }

    /** Board steps (instructions/cycles) per microsecond in the
     * simCycleCount domain. Default 16 (AVR 16MHz). Runners with a
     * different core clock override (F1 = sysclk, typically 72).
     * Consumed via the _boardCyclesPerUs component service so
     * microsecond-scale protocols (DHT, OneWire) scale correctly. */
    protected cyclesPerMicrosecond(): number {
        return 16;
    }

    /** Board-pin aliases for netlist lookup (D13/13, GPIOx/GPx, PA9/A9…). */
    protected getPinAliases(pinId: string): string[] {
        const raw = String(pinId || '').toUpperCase();
        const out = new Set<string>([raw]);
        if (/^D\d+$/.test(raw)) out.add(raw.slice(1));
        else if (/^\d+$/.test(raw)) out.add(`D${raw}`);
        if (/^GPIO\d+$/.test(raw)) { out.add(raw.replace(/^GPIO/, 'GP')); out.add(raw.slice(4)); }
        if (/^GP\d+$/.test(raw)) { out.add(raw.replace(/^GP/, 'GPIO')); out.add(raw.slice(2)); }
        if (/^PA\d+$/.test(raw) || /^PB\d+$/.test(raw) || /^PC\d+$/.test(raw) || /^PD\d+$/.test(raw)) {
            out.add(raw.slice(1)); // PA9 → A9
        }
        // Retro boards (8086/8085/8051/6502/Z80/rv32): shells expose
        // L0–L19/R0–R19; L0 = console TX, L1 = console RX (never GPIO).
        // GPIO view: Ln/Rn (2<=n<=17) → bit (n&7); L2–L9 = port-0 byte
        // (PA/P1/ORA), L10–L17 = port-2 byte (PC/P2/ORB). Legacy Pn/Dn/An
        // labels alias the same bits. So Pn aliases every Ln/Rn with
        // (n&7)==b, and Ln aliases Pn plus its same-bit siblings:
        //   P2 ↔ L2/R2/L10/R10; L2 ↔ P2/L10/R2/R10; L10 ↔ P2/L2/R2/R10.
        // L0/L1/L18/L19/R18/R19 are console/serial — no GPIO aliases.
        const lr = raw.match(/^[LR](\d{1,2})$/);
        if (lr) {
            const n = Number(lr[1]);
            if (n >= 2 && n <= 17) {
                const b = n & 7;
                out.add(`P${b}`);
                const sib = n <= 9 ? n + 8 : n - 8;
                const side = raw[0];
                const other = side === 'L' ? 'R' : 'L';
                out.add(`${side}${sib}`); out.add(`${other}${n}`); out.add(`${other}${sib}`);
            }
        } else {
            const pm = raw.match(/^(?:P|D|GPIO|GP|A)(\d{1,2})$/);
            if (pm) {
                // Every L/R pin whose bit (n&7) matches is the same net.
                const b = Number(pm[1]) & 7;
                for (let n = 2; n <= 17; n++) {
                    if ((n & 7) === b) { out.add(`L${n}`); out.add(`R${n}`); }
                }
            }
        }
        // GND variants (GND/GND_1/GND.1…) share one net; 5V/VCC likewise.
        if (raw === 'GND' || /^GND[._]?\d*$/.test(raw)) {
            out.add('GND'); out.add('GND_1'); out.add('GND.1');
        }
        if (raw === '5V' || raw === 'VCC') { out.add('5V'); out.add('VCC'); }
        if (raw === '3V3' || raw === '3.3V') out.add('3V3');
        return Array.from(out);
    }

    protected getProtocolEndpointsForPin(pinId: string): ConnectedComponentPin[] {
        const key = String(pinId || '').toUpperCase();
        const cached = this.protocolEndpointsCache.get(key);
        if (cached) return cached;
        const endpoints = collectConnectedComponentPins(
            this.boardId,
            this.getPinAliases(key),
            this.currentWires,
            this.instances,
        );
        this.protocolEndpointsCache.set(key, endpoints);
        return endpoints;
    }

    /** Build the wire+bridge netlist (mirrors AVRRunner.buildNetlist). */
    protected buildNetlist(): void {
        this.protocolEndpointsCache.clear();
        const adj = new Map<string, string[]>();
        const addEdge = (a: string, b: string) => {
            if (!adj.has(a)) adj.set(a, []);
            if (!adj.has(b)) adj.set(b, []);
            adj.get(a)!.push(b);
            adj.get(b)!.push(a);
        };
        for (const wire of this.currentWires) {
            if (wire?.from && wire?.to) addEdge(String(wire.from), String(wire.to));
        }
        for (const [id, inst] of this.instances) {
            for (const bridge of getInternalBridgesForComponent(id, inst.type)) {
                addEdge(bridge[0], bridge[1]);
            }
        }
        const visited = new Set<string>();
        let currentNet = 0;
        for (const startNode of adj.keys()) {
            if (visited.has(startNode)) continue;
            const queue = [startNode];
            visited.add(startNode);
            while (queue.length > 0) {
                const node = queue.shift()!;
                this.pinToNet.set(node, currentNet);
                const parts = node.split(':');
                if (parts.length === 2) {
                    const compId = parts[0];
                    const pId = parts[1];
                    const upper = pId.toUpperCase();
                    if (!pId.startsWith('D') && !pId.startsWith('A') && /^\d+$/.test(pId)) {
                        this.pinToNet.set(`${compId}:D${pId}`, currentNet);
                    } else if (pId.startsWith('D')) {
                        this.pinToNet.set(`${compId}:${pId.substring(1)}`, currentNet);
                    }
                    if (/^GPIO\d+$/.test(upper)) {
                        this.pinToNet.set(`${compId}:${upper.replace(/^GPIO/, 'GP')}`, currentNet);
                    } else if (/^GP\d+$/.test(upper)) {
                        this.pinToNet.set(`${compId}:${upper.replace(/^GP/, 'GPIO')}`, currentNet);
                    }
                    if (upper === 'GND' || /^GND[._]?\d*$/.test(upper)) {
                        this.pinToNet.set(`${compId}:GND`, currentNet);
                    }
                    if (upper === '5V' || upper === 'VCC') {
                        this.pinToNet.set(`${compId}:5V`, currentNet);
                        this.pinToNet.set(`${compId}:VCC`, currentNet);
                    }
                    if (upper === '3V3' || upper === '3.3V') {
                        this.pinToNet.set(`${compId}:3V3`, currentNet);
                    }
                }
                for (const neighbor of adj.get(node) || []) {
                    if (!visited.has(neighbor)) {
                        visited.add(neighbor);
                        queue.push(neighbor);
                    }
                }
            }
            currentNet++;
        }
        try { this.buildInputSolveCache(); } catch { /* solve cache never blocks boot */ }
    }

    /** Dispatch optional protocol callbacks for a pin edge (PWM/OneWire…). */
    protected dispatchOptionalProtocols(pinId: string, isHigh: boolean, cycles?: number): void {
        try { this.dispatchBitBangI2C(pinId, isHigh); } catch { /* never break tick */ }
        // Dedupe by instance: endpoint BFS traverses pull-up resistors
        // into power rails, so the same instance can appear twice for
        // one pin (e.g. DS18B20 via DQ and via VCC through the 4.7k
        // pull-up to 3V3). Protocol handlers must fire once per edge.
        const seenInst = new Set<any>();
        for (const endpoint of this.getProtocolEndpointsForPin(pinId)) {
            if (seenInst.has(endpoint.inst)) continue;
            seenInst.add(endpoint.inst);
            try {
                invokeOptional(endpoint.inst as any, ['onPWM', 'onPwm', 'onPWMSignal'], [endpoint.pinId, { boardPin: pinId, isHigh }]);
            } catch { /* ignore */ }
        }
        // OneWire bit-bang decode rides the same edge (AVR parity):
        // DS18B20 needs onOneWireReset (≥360µs low) + onOneWireWriteBit /
        // onOneWireSlot (1–120µs low). Wall-clock approximation — engines
        // don't expose cycle counters, so timing uses performance.now().
        // Only fires when a OneWire-capable endpoint is actually wired.
        try {
            this.dispatchOptionalOneWire(pinId, isHigh, cycles);
        } catch { /* ignore */ }
    }

    /** Edge-driven bit-bang I2C decoder: retro boards drive SDA/SCL as
     *  GPIO; host models only expose onI2CStart/onI2CByte/onI2CStop. */
    private i2cBitState = new Map<string, {
      sda: boolean; scl: boolean; active: boolean; bits: number;
      byte: number; address: number;
    }>();

    /** Board GPIO pins carrying SDA/SCL for a bit-bang I2C bus on this runner. */
    protected bitBangI2CBoardPins(): Array<{ pinId: string; role: 'sda' | 'scl' }> {
      const out: Array<{ pinId: string; role: 'sda' | 'scl' }> = [];
      const seen = new Set<string>();
      try {
        for (const wire of this.currentWires || []) {
          for (const end of [wire?.from, wire?.to]) {
            const [compId, pinId] = String(end || '').split(':');
            if (!compId || !pinId || !/^(sda|scl)$/i.test(pinId)) continue;
            const inst = this.instances.get(compId) as any;
            if (typeof inst?.onI2CStart !== 'function') continue;
            const net = (this as any).pinToNet?.get(String(end));
            if (net === undefined) continue;
            for (const [node, id] of this.pinToNet) {
              if (id !== net) continue;
              const sep = node.indexOf(':');
              if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
              const bPin = node.slice(sep + 1);
              const key = `${bPin}:${pinId.toLowerCase()}`;
              if (seen.has(key)) continue;
              seen.add(key);
              out.push({ pinId: bPin, role: /^sda$/i.test(pinId) ? 'sda' : 'scl' });
            }
          }
        }
      } catch { /* discovery never breaks the tick */ }
      return out;
    }

    /** Board GPIO pins carrying MOSI/SCK/CS for a bit-bang SPI target. */
    protected bitBangSPIPins(): Array<{ pinId: string; role: 'mosi' | 'sck' | 'cs' }> {
      const out: Array<{ pinId: string; role: 'mosi' | 'sck' | 'cs' }> = [];
      const seen = new Set<string>();
      try {
        for (const wire of this.currentWires || []) {
          for (const end of [wire?.from, wire?.to]) {
            const [compId, pinId] = String(end || '').split(':');
            if (!compId || !pinId || !/^(mosi|din|sdi|sck|clk|cs|ss|csn)$/i.test(pinId)) continue;
            const inst = this.instances.get(compId) as any;
            if (typeof inst?.onSPIByte !== 'function') continue;
            const net = (this as any).pinToNet?.get(String(end));
            if (net === undefined) continue;
            for (const [node, id] of this.pinToNet) {
              if (id !== net) continue;
              const sep = node.indexOf(':');
              if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
              const bPin = node.slice(sep + 1);
              const role = /^(mosi|din|sdi)$/i.test(pinId) ? 'mosi'
                : /^(sck|clk)$/i.test(pinId) ? 'sck' : 'cs';
              const key = `${bPin}:${role}`;
              if (seen.has(key)) continue;
              seen.add(key);
              out.push({ pinId: bPin, role });
            }
          }
        }
      } catch { /* discovery never breaks the tick */ }
      return out;
    }

    private spiBitState = new Map<string, {
      mosi: boolean; sck: boolean; cs: boolean; bits: number; byte: number;
    }>();

    protected dispatchBitBangSPI(pinId: string, isHigh: boolean): void {
      const endpoints = this.getProtocolEndpointsForPin(pinId).filter(
        (e) => typeof (e.inst as any)?.onSPIByte === 'function',
      );
      if (!endpoints.length) return;
      const role = /^(mosi|din|sdi)$/i.test(String(endpoints[0].pinId)) ? 'mosi'
        : /^(sck|clk)$/i.test(String(endpoints[0].pinId)) ? 'sck' : 'cs';
      const key = String((endpoints[0].inst as any)?.id || pinId);
      let st = this.spiBitState.get(key);
      if (!st) {
        st = { mosi: true, sck: false, cs: true, bits: 0, byte: 0 };
        this.spiBitState.set(key, st);
      }
      const wasSck = st.sck;
      if (role === 'mosi') st.mosi = isHigh;
      else if (role === 'sck') st.sck = isHigh;
      else if (!st.cs && isHigh) {
        // CS deassert: SPIProtocol commits the frame on the CS pin edge.
        for (const ep of endpoints) {
          try { (ep.inst as any).onPinStateChange?.(ep.pinId, true, 0); } catch { /* ignore */ }
        }
        st.cs = true;
        return;
      } else {
        if (st.cs && !isHigh) {
          st.bits = 0; st.byte = 0; // CS assert starts a frame
          for (const ep of endpoints) {
            try { (ep.inst as any).onPinStateChange?.(ep.pinId, false, 0); } catch { /* ignore */ }
          }
        }
        st.cs = isHigh;
      }
      if (!st.cs && !wasSck && st.sck) {
        st.byte = ((st.byte << 1) | (st.mosi ? 1 : 0)) & 0xff;
        st.bits += 1;
        if (st.bits === 8) {
          const byte = st.byte;
          st.bits = 0; st.byte = 0;
          for (const ep of endpoints) {
            try { (ep.inst as any).onSPIByte(byte); } catch { /* ignore */ }
          }
        }
      }
    }

    protected dispatchBitBangI2C(pinId: string, isHigh: boolean): void {
      const net = (this as any).pinToNet?.get(`${this.boardId}:${pinId}`);
      if (net === undefined) return;
      const endpoints = this.getProtocolEndpointsForPin(pinId).filter(
        (e) => typeof (e.inst as any)?.onI2CStart === 'function',
      );
      if (!endpoints.length) return;
      const role = /sda/i.test(String(endpoints[0].pinId)) ? 'sda'
        : /scl/i.test(String(endpoints[0].pinId)) ? 'scl' : null;
      if (!role) return;
      // SDA and SCL sit on different nets; key the decoder by the slave
      // instance so both edges feed one bus state.
      const key = String((endpoints[0].inst as any)?.id || net);
      let st = this.i2cBitState.get(key);
      if (!st) {
        st = { sda: true, scl: true, active: false, bits: 0, byte: 0, address: 0 };
        this.i2cBitState.set(key, st);
      }
      const wasScl = st.scl;
      const wasSda = st.sda;
      if (role === 'sda') st.sda = isHigh; else st.scl = isHigh;
      if (role === 'sda' && wasScl && wasSda !== isHigh) {
        if (!isHigh) {
          st.active = true; st.bits = 0; st.byte = 0; st.address = 0;
        }
        else if (st.active) {
          for (const ep of endpoints) {
            try { (ep.inst as any).onI2CStop?.(); } catch { /* ignore */ }
          }
          st.active = false;
        }
        return;
      }
      if (role !== 'scl' || !st.active || wasScl || !isHigh) return;
      st.byte = ((st.byte << 1) | (st.sda ? 1 : 0)) & 0xff;
      st.bits += 1;
      if (st.bits < 8) return;
      const byte = st.byte;
      st.bits = 0; st.byte = 0;
      if (!st.address) {
        st.address = byte >> 1;
        for (const ep of endpoints) {
          try { (ep.inst as any).onI2CStart?.(st.address, !!(byte & 1)); } catch { /* ignore */ }
        }
      } else {
        for (const ep of endpoints) {
          try { (ep.inst as any).onI2CByte?.(st.address, byte); } catch { /* ignore */ }
        }
      }
    }

    private oneWireState = new Map<string, { lowStartUs: number | null; highStartUs: number | null }>();

    private dispatchOptionalOneWire(pinId: string, isHigh: boolean, cycles?: number): void {
        const key = String(pinId || '').toUpperCase();
        let state = this.oneWireState.get(key);
        if (!state) {
            state = { lowStartUs: null, highStartUs: null };
            this.oneWireState.set(key, state);
        }
        // Engine cycle stamps beat wall clock: fine slicing makes wall time
        // stretch with wasm crossings, so a guest 5.8ms pulse measured 13ms.
        const cpus = Number(this.cyclesPerMicrosecond()) || 16;
        const nowUs = (typeof cycles === 'number' && Number.isFinite(cycles))
            ? cycles / cpus
            : performance.now() * 1000;
        // Dedupe by instance (BFS can reach the same part via a pull-up
        // into the power rail, e.g. DS18B20 DQ + VCC): protocol hooks
        // must fire once per edge, not once per reachable pin.
        const rawEndpoints = this.getProtocolEndpointsForPin(pinId);
        const seenOw = new Set<any>();
        const endpoints = rawEndpoints.filter((e: any) => {
            if (seenOw.has(e.inst)) return false;
            seenOw.add(e.inst);
            return true;
        });
        const hasOneWire = endpoints.some((e: any) => {
            const inst = e?.inst as any;
            return inst && (typeof inst.onOneWireReset === 'function' || typeof inst.onOnewireReset === 'function'
                || typeof inst.onOneWireWriteBit === 'function' || typeof inst.onOnewireWriteBit === 'function'
                || typeof inst.onOneWireSlot === 'function' || typeof inst.onOnewireSlot === 'function'
                || typeof inst.onPulseLow === 'function' || typeof inst.onDigitalPulseLow === 'function'
                || typeof inst.onOneWirePulseLow === 'function' || typeof inst.onPulseHigh === 'function'
                || typeof inst.onDigitalPulseHigh === 'function' || typeof inst.onOneWirePulseHigh === 'function');
        });
        // Model-driven DQ edges (presence/read-slot releases replayed by
        // poll publishes) must not enter slot timing at all: they would
        // clobber the guest fall stamp and re-fire bogus resets measured
        // from presence edges. Models with pending own-release echoes
        // consume them here (one credit per hook dispatch).
        if (hasOneWire && endpoints.length > 0 && endpoints.every((e: any) => {
            const inst = e?.inst as any;
            if (typeof inst?.consumeOwnReleaseEcho !== 'function') return false;
            // Drain ALL pending echo credits for this edge (the model
            // arms 2 — one per hook dispatch — but this gate replaces
            // both hook calls with a single skip).
            let consumed = false;
            while (inst.consumeOwnReleaseEcho()) consumed = true;
            return consumed;
        })) {
            // Own-release echo: swallow the edge entirely, including
            // slot-timing state — otherwise the presence fall stamp
            // lingers and pairs with the next guest rise as a bogus
            // multi-second low pulse (spurious resets mid-transaction).
            state.lowStartUs = null;
            state.highStartUs = nowUs;
            return;
        }
        if (!hasOneWire) {
            if (isHigh) { state.lowStartUs = null; state.highStartUs = nowUs; }
            else { state.highStartUs = null; state.lowStartUs = nowUs; }
            return;
        }
        if (!isHigh) {
            if (state.highStartUs != null) {
                const highUs = Math.max(0, (nowUs - state.highStartUs));
                if (highUs > 0) {
                    const meta = { protocol: 'pulse', boardPin: key, pulseUs: highUs, highUs, edge: 'falling', cycles };
                    for (const endpoint of endpoints) {
                        invokeOptional(endpoint.inst as any, ['onPulseHigh', 'onDigitalPulseHigh', 'onOneWirePulseHigh'], [endpoint.pinId, meta]);
                    }
                }
            }
            state.highStartUs = null;
            state.lowStartUs = nowUs;
            return;
        }
        if (state.lowStartUs == null) return;
        const lowUs = Math.max(0, (nowUs - state.lowStartUs));
        state.lowStartUs = null;
        state.highStartUs = nowUs;
        if (lowUs > 0) {
            const meta = { protocol: 'pulse', boardPin: key, pulseUs: lowUs, lowUs, edge: 'rising', cycles };
            for (const endpoint of endpoints) {
                invokeOptional(endpoint.inst as any, ['onPulseLow', 'onDigitalPulseLow', 'onOneWirePulseLow'], [endpoint.pinId, meta]);
            }
        }
        if (lowUs >= 360) {
            const meta = { protocol: 'onewire', boardPin: key, pulseUs: lowUs, kind: 'reset', cycles };
            for (const endpoint of endpoints) {
                invokeOptional(endpoint.inst as any, ['onOneWireReset', 'onOnewireReset'], [endpoint.pinId, meta]);
            }
            return;
        }
        if (lowUs >= 1 && lowUs <= 120) {
            // Threshold 30 (was 20): F1 edge stamps quantize to slice
            // boundaries (~7µs), stretching true ~10µs write-1 lows to
            // ~24µs worst-case; write-0 lows are ~60µs. AVR stamps are
            // exact, so 30µs separates identically there.
            const bit = lowUs < 30 ? 1 : 0;
            const meta = { protocol: 'onewire', boardPin: key, pulseUs: lowUs, kind: 'slot', bit, cycles };
            for (const endpoint of endpoints) {
                invokeOptional(endpoint.inst as any, ['onOneWireWriteBit', 'onOnewireWriteBit'], [endpoint.pinId, bit, meta]);
                invokeOptional(endpoint.inst as any, ['onOneWireSlot', 'onOnewireSlot'], [endpoint.pinId, meta]);
            }
        }
    }

    /**
     * Per-boot netlist for the switch-input DC solve below. Only nets that
     * hold a board GPIO and nothing but passives we can model are claimed:
     * resistors, push-buttons, slide switches, membrane keypads. A net with
     * any other part (sensor, LED, active driver) stays with the legacy
     * component-voltage pump, so this pass can never fight those paths.
     */
    protected buildInputSolveCache(): void {
        this.inputSolveGroups = [];
        this.netRailVolts.clear();
        this.inputSolveNetOf.clear();
        this.solveOwnedPins.clear();
        this.solvedNetVolts.clear();
        const railVolts = (pin: string): number | null => {
            if (/^(GND|AGND)([._]?\d*)?$/i.test(pin)) return 0;
            if (/^(3V3|3\.3V|VCC|VDD)([._]?\d*)?$/i.test(pin)) return 3.3;
            if (/^(5V|VBUS|VSYS|VIN)([._]?\d*)?$/i.test(pin)) return 5;
            return null;
        };
        try {
            // Own union-find over the wires: the shared pinToNet is built for
            // GPIO fan-out and bridges passive bodies (a resistor's p1↔p2
            // lands in one net), which would short every divider the solve
            // needs to see.
            const parent = new Map<string, string>();
            const find = (node: string): string => {
                let root = node;
                while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
                let cur = node;
                while (cur !== root) { const next = parent.get(cur)!; parent.set(cur, root); cur = next; }
                return root;
            };
            const union = (a: string, b: string) => {
                if (!parent.has(a)) parent.set(a, a);
                if (!parent.has(b)) parent.set(b, b);
                const ra = find(a);
                const rb = find(b);
                if (ra !== rb) parent.set(ra, rb);
            };
            for (const wire of this.currentWires) {
                if (wire?.from && wire?.to) union(String(wire.from), String(wire.to));
            }
            // Breadboard internal bridges are ideal conductors (rows a-e /
            // f-j and power rails), unlike resistor bodies which must stay
            // separate nets for the divider math below. Without them a
            // board→breadboard→LED path never conducts in the solve (LEDs
            // through breadboards stayed dark on ESP32; observed in the
            // ESP32 catalog sweep, breadboards test).
            try {
                for (const [compId, inst] of this.instances) {
                    const t = String((inst as any)?.type || '');
                    if (!t.includes('breadboard')) continue;
                    for (const bridge of getInternalBridgesForComponent(compId, t)) {
                        if (bridge?.[0] && bridge?.[1]) union(bridge[0], bridge[1]);
                    }
                }
            } catch { /* breadboard unions never block the solve cache */ }
            const netIds = new Map<string, number>();
            for (const node of parent.keys()) {
                const root = find(node);
                let id = netIds.get(root);
                if (id === undefined) { id = netIds.size; netIds.set(root, id); }
                this.inputSolveNetOf.set(node, id);
            }
            const byNet = new Map<number, string[]>();
            for (const [node, net] of this.inputSolveNetOf) {
                let arr = byNet.get(net);
                if (!arr) { arr = []; byNet.set(net, arr); }
                arr.push(node);
            }
            for (const [net, nodes] of byNet) {
                for (const node of nodes) {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    const v = railVolts(node.slice(sep + 1));
                    if (v !== null) { this.netRailVolts.set(net, v); break; }
                }
            }
            // Rail write-back (boot): a rail is a stiff source — every
            // component pin on a rail net reads the rail voltage from
            // t=0. Without this, models powering from VCC/GND (ePaper,
            // displays, radios) saw pin voltage 0 and dropped every
            // transaction until some unrelated event raised it.
            for (const [node, net] of this.inputSolveNetOf) {
                const rv = this.netRailVolts.get(net);
                if (rv === undefined) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                const compId = node.slice(0, sep), pinId = node.slice(sep + 1);
                if (compId === this.boardId) continue;
                const inst = this.instances.get(compId) as any;
                if (!inst || typeof inst.setPinVoltage !== 'function') continue;
                try { inst.setPinVoltage(pinId, rv); } catch { /* ignore */ }
            }
            for (const [net, nodes] of byNet) {
                if (this.netRailVolts.has(net)) continue; // a rail net is a source, not a group
                const pins: string[] = [];
                const ids = new Set<string>();
                for (const node of nodes) {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    const compId = node.slice(0, sep);
                    const pinId = node.slice(sep + 1);
                    if (compId === this.boardId) {
                        if (railVolts(pinId) === null && !/^(VBAT|RESET|RST|BOOT0|SWD|SWCLK|SWDIO)/i.test(pinId)) pins.push(pinId);
                        continue;
                    }
                    ids.add(compId);
                }
                if (!pins.length || nodes.length > 24) continue;
                const parts: Array<{ id: string; kind: 'res' | 'stamp' }> = [];
                let dirty = false;
                for (const id of ids) {
                    const inst = this.instances.get(id) as any;
                    if (!inst) { dirty = true; break; }
                    const t = String(inst.type || '');
                    if (t === 'openhw-resistor') { parts.push({ id, kind: 'res' }); continue; }
                    if (t === 'openhw-slide-switch' || t === 'openhw-membrane-keypad'
                        || (/pushbutton|ks2e/i.test(t) && typeof inst.getMnaStamps === 'function')) {
                        parts.push({ id, kind: 'stamp' });
                        continue;
                    }
                    dirty = true;
                    break;
                }
                if (dirty || !parts.length) continue;
                for (const p of pins) this.solveOwnedPins.add(p);
                this.inputSolveGroups.push({ nodes: Array.from(new Set(nodes)), parts });
            }
        } catch { this.inputSolveGroups = []; }
    }

    /**
     * DC solve for switch-style input nets.
     *
     * Button/switch/keypad models publish conductances (getMnaStamps) and
     * never a pin voltage, and the ARM runners have no netlist solve of
     * their own — so a 10k pull-up to 3V3 produced 0 V on every net and the
     * guest read digitalRead() as permanently LOW (proven on F1+F4: model
     * pressed=true, analogVoltages all 0, serial stuck at the boot level).
     * Rails, resistors and two-terminal contacts form a linear network
     * small enough for a direct solve; the result is written back onto the
     * component pins only, and the base pump keeps owning the engine push
     * (output-wins and transaction guards stay in one place).
     *
     * Row scans (keypad) need the firmware's driven level as a source, so
     * a board pin the engine drives is fixed at its level: sampleGpioOut
     * where the engine has it, else the published pin state (change-hook
     * engines such as F1/F4).
     */
    protected solveInputNets(peek: ((pinId: string) => { level: number; driving: boolean } | null) | null): void {
        if (!this.inputSolveGroups.length) return;
        for (const group of this.inputSolveGroups) {
            const netCache = new Map<number, number>();
            // Fixed voltage of a net outside the matrix: a rail, or a net the
            // firmware drives as an output (keypad row scan).
            const fixedVolts = (net: number): number => {
                const cached = netCache.get(net);
                if (cached !== undefined) return cached;
                let out = NaN;
                const rail = this.netRailVolts.get(net);
                if (rail !== undefined) out = rail;
                else {
                    for (const [nd, n2] of this.inputSolveNetOf) {
                        if (n2 !== net) continue;
                        const sep = nd.indexOf(':');
                        if (sep < 0 || nd.slice(0, sep) !== this.boardId) continue;
                        const label = nd.slice(sep + 1);
                        if (peek) {
                            let s: { level: number; driving: boolean } | null = null;
                            try { s = peek(label); } catch { s = null; }
                            if (s && s.driving) { out = s.level ? 3.3 : 0; break; }
                            continue;
                        }
                        const st = this.pinStates[label];
                        if (st !== undefined) { out = st ? 3.3 : 0; break; }
                    }
                }
                netCache.set(net, out);
                return out;
            };
            // One matrix node per NET (wires are ideal): distinct pins on the
            // same net are the same electrical node. A net the firmware
            // drives (or a rail) is a source, never an unknown.
            const netIndex = new Map<number, number>();
            for (const node of group.nodes) {
                const net = this.inputSolveNetOf.get(node);
                if (net === undefined || netIndex.has(net)) continue;
                if (Number.isFinite(fixedVolts(net))) continue;
                netIndex.set(net, netIndex.size);
            }
            const n = netIndex.size;
            // Record fixed-net voltages for ADC injects (see solvedNetVolts).
            for (const node of group.nodes) {
                const net0 = this.inputSolveNetOf.get(node);
                if (net0 === undefined) continue;
                const fv = fixedVolts(net0);
                if (Number.isFinite(fv)) this.solvedNetVolts.set(net0, fv);
            }
            if (n < 1) {
                // Source-only group (every net fixed — e.g. a GPIO driving a
                // resistor end): no unknowns to solve, but the component
                // pins on those nets still need the driven level written
                // back. The legacy pump skips solve-owned pins, so without
                // this the far pin reads the stale 0 forever (Pico resistor
                // p1 mirror stuck at 0 while GP16 is HIGH).
                for (const node of group.nodes) {
                    const net0 = this.inputSolveNetOf.get(node);
                    if (net0 === undefined) continue;
                    const v = fixedVolts(net0);
                    if (!Number.isFinite(v)) continue;
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    const compId = node.slice(0, sep), pinId = node.slice(sep + 1);
                    if (compId === this.boardId) continue;
                    const inst = this.instances.get(compId) as any;
                    if (!inst || typeof inst.setPinVoltage !== 'function') continue;
                    if (inst._drivingBus === true) continue;
                    try { inst.setPinVoltage(pinId, Math.max(0, v)); } catch { /* ignore */ }
                }
                continue;
            }
            if (n > 24) continue;
            const netVolts = new Map<number, number>();
            for (const node of group.nodes) {
                const net = this.inputSolveNetOf.get(node);
                if (net === undefined || netVolts.has(net)) continue;
                const fv = fixedVolts(net);
                if (Number.isFinite(fv)) netVolts.set(net, fv);
            }

            const G = new Float64Array(n * n);
            const I = new Float64Array(n);
            const stamp = (na: string, nb: string, g: number) => {
                if (!(g > 0) || !Number.isFinite(g)) return;
                const netA = this.inputSolveNetOf.get(na);
                const netB = this.inputSolveNetOf.get(nb);
                const ia = netA !== undefined && netIndex.has(netA) ? netIndex.get(netA)! : -1;
                const ib = netB !== undefined && netIndex.has(netB) ? netIndex.get(netB)! : -1;
                const va = ia >= 0 ? NaN : (netA !== undefined ? fixedVolts(netA) : NaN);
                const vb = ib >= 0 ? NaN : (netB !== undefined ? fixedVolts(netB) : NaN);
                if (ia < 0 && !Number.isFinite(va)) return; // far end unknown: open
                if (ib < 0 && !Number.isFinite(vb)) return;
                if (ia >= 0) G[ia * n + ia] += g;
                if (ib >= 0) G[ib * n + ib] += g;
                if (ia >= 0 && ib >= 0) { G[ia * n + ib] -= g; G[ib * n + ia] -= g; }
                else if (ia >= 0) I[ia] += g * vb;
                else if (ib >= 0) I[ib] += g * va;
            };
            for (const part of group.parts) {
                const inst = this.instances.get(part.id) as any;
                if (!inst) continue;
                try {
                    if (part.kind === 'res') {
                        stamp(`${part.id}:p1`, `${part.id}:p2`, Number(inst.getConductance?.()) || 0);
                        continue;
                    }
                    const stamps = inst.getMnaStamps?.() || [];
                    for (const st of stamps) {
                        const pins = Array.isArray(st?.pins) ? st.pins : [];
                        if (pins.length !== 2) continue;
                        stamp(`${part.id}:${pins[0]}`, `${part.id}:${pins[1]}`, Number(st?.g) || 0);
                    }
                } catch { /* one part never breaks the solve */ }
            }
            // Leak to ground keeps an isolated terminal (a button's far
            // contact) a defined row instead of a singular matrix.
            for (let k = 0; k < n; k++) G[k * n + k] += 1e-12;
            const sol = n >= 1 ? ArmRunnerBase.linearSolve(G, I, n) : [];
            if (!sol) continue;
            // The solve owns these nets end to end: write the levels onto the
            // component pins and push the board pins (the legacy pump skips
            // nets with an engine sampler / driven pins, which is why the
            // solved level never reached the guest on its own).
            for (const [net, k] of netIndex) netVolts.set(net, sol[k]);
            for (const [net, v] of netVolts) this.solvedNetVolts.set(net, v);
            const drivenNets = new Set<number>();
            for (const node of group.nodes) {
                const sp = node.indexOf(':');
                if (sp < 0) continue;
                if (node.slice(0, sp) === this.boardId) continue;
                const inst = this.instances.get(node.slice(0, sp)) as any;
                if (!inst || inst._drivingBus !== true) continue;
                const net = this.inputSolveNetOf.get(node);
                if (net !== undefined) drivenNets.add(net);
            }
            for (const node of group.nodes) {
                const net = this.inputSolveNetOf.get(node);
                if (net === undefined) continue;
                // A component that actively drives this net (keypad column
                // drive, same contract as AVR) is the source of truth.
                if (drivenNets.has(net)) continue;
                const v = netVolts.get(net);
                if (v === undefined || !Number.isFinite(v) || v < -0.01 || v > 5.5) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                const compId = node.slice(0, sep);
                const pinId = node.slice(sep + 1);
                if (compId === this.boardId) {
                    if (typeof this.engine.setGpioInput !== 'function') continue;
                    // F1/F4 latch IDR only when the CPU observes a level
                    // change across steps. The boot pre-poll in boot() runs
                    // before the first step, so the initial level is part of
                    // the reset state and the guest's first digitalRead()
                    // sees it (proven: keypad first scan reads all columns
                    // HIGH instead of LOW).
                    try { this.engine.setGpioInput(pinId, v > 0.5); } catch { /* ignore */ }
                    continue;
                }
                const inst = this.instances.get(compId) as any;
                if (!inst || typeof inst.setPinVoltage !== 'function') continue;
                try { inst.setPinVoltage(pinId, Math.max(0, v)); } catch { /* ignore */ }
            }
        }
    }

    /** Gaussian elimination with partial pivoting; null when singular. */
    private static linearSolve(G: Float64Array, I: Float64Array, n: number): Float64Array | null {
        try {
            const w = n + 1;
            const a = new Float64Array(n * w);
            for (let r = 0; r < n; r++) {
                for (let c = 0; c < n; c++) a[r * w + c] = G[r * n + c];
                a[r * w + n] = I[r];
            }
            for (let col = 0; col < n; col++) {
                let piv = col;
                for (let r = col + 1; r < n; r++) {
                    if (Math.abs(a[r * w + col]) > Math.abs(a[piv * w + col])) piv = r;
                }
                if (Math.abs(a[piv * w + col]) < 1e-15) return null;
                if (piv !== col) {
                    for (let c = 0; c < w; c++) {
                        const t = a[col * w + c];
                        a[col * w + c] = a[piv * w + c];
                        a[piv * w + c] = t;
                    }
                }
                const d = a[col * w + col];
                for (let r = col + 1; r < n; r++) {
                    const f = a[r * w + col] / d;
                    if (!f) continue;
                    for (let c = col; c < w; c++) a[r * w + c] -= f * a[col * w + c];
                }
            }
            const x = new Float64Array(n);
            for (let r = n - 1; r >= 0; r--) {
                let s = a[r * w + n];
                for (let c = r + 1; c < n; c++) s -= a[r * w + c] * x[c];
                x[r] = s / a[r * w + r];
                if (!Number.isFinite(x[r])) return null;
            }
            return x;
        } catch { return null; }
    }

    /**
     * Bidirectional GPIO poll (runs every tick, after stepBudget):
     *  1. INPUT: read each wired non-board pin's driven voltage and push it
     *     into the engine (setGpioInput when available). Buttons/sensors own
     *     the line here — publishGpio is NOT called for input-driven levels.
     *  2. OUTPUT: ask the engine for each board pin it drives
     *     (sampleGpioOut) and publishGpio on change (LEDs, protocol pins,
     *     dispatchOptionalProtocols for PWM/OneWire edges).
     * Engines with neither hook (pure push-model, e.g. stm32 change hooks)
     * skip both halves silently.
     */
    /** Hook: true suppresses sampler OUTPUT-half publishes for a pin this
     * tick (fine edge-replay runners publish SIO edges authoritatively). */
    protected suppressSampledOutput(_pinId: string): boolean { return false; }

    protected pollGpioBidirectional(): void {
        // Sampler resolution: engine hook wins; fall back to a runner-class
        // method of the same name (a missing engine hook used to silently
        // disable ALL GPIO publishing — never again). Resolved FIRST so the
        // input half can ask it whether the engine drives a pin: engines
        // whose input injection unconditionally overwrites the pin level
        // (proven: pico-emu `_set_gpio` clears the SIO OUT latch) must not
        // be fed the lagging component-side voltage of a net the engine
        // itself drives — output wins, exactly like real hardware.
        const sampler: ((pinId: string) => { level: number; driving: boolean } | null) | null =
            typeof this.engine.sampleGpioOut === 'function'
                ? (pinId: string) => { try { return this.engine.sampleGpioOut!(pinId); } catch { return null; } }
                : (typeof (this as any).sampleGpioOut === 'function'
                    ? (pinId: string) => { try { return (this as any).sampleGpioOut(pinId); } catch { return null; } }
                    : null);
        // Non-consuming peek for the INPUT half below: probing a pin to
        // decide input injection must not consume change dedup owned by
        // the sampler (observed starving retro GPIO output publishing).
        // Engines without peek keep the legacy shared-sampler behavior.
        const peeker: ((pinId: string) => { level: number; driving: boolean } | null) | null =
            typeof (this.engine as any)?.peekGpioOut === 'function'
                ? (pinId: string) => { try { return (this.engine as any).peekGpioOut!(pinId); } catch { return null; } }
                : (typeof (this as any).peekGpioOut === 'function'
                    ? (pinId: string) => { try { return (this as any).peekGpioOut(pinId); } catch { return null; } }
                    : sampler);
        if (!sampler && typeof this.engine.setGpioInput !== 'function') return;
        // Switch nets: rails + resistors + contacts solved as a DC network,
        // result written back onto the component pins the input half reads.
        try { this.solveInputNets(peeker); } catch { /* solve never breaks the tick */ }
        // INPUT half: external components driving nets the board reads.
        // Skipped per-pin when the engine drives that pin (output wins).
        if (typeof this.engine.setGpioInput === 'function') {
            try {
                const seen = new Set<string>();
                for (const wire of this.currentWires) {
                    for (const end of [wire?.from, wire?.to]) {
                        if (!end || typeof end !== 'string') continue;
                        const [compId, pinId] = end.split(':');
                        if (!compId || !pinId || compId === this.boardId) continue;
                        if (seen.has(end)) continue;
                        seen.add(end);
                        const inst = this.instances.get(compId);
                        if (!inst || typeof (inst as any).getPinVoltage !== 'function') continue;
                        // A component pin typed "input" never sources its
                        // net (ePaper DC/CS/RST, display control lines).
                        try {
                            const manPins: any[] = Array.isArray((inst as any).manifest?.pins) ? (inst as any).manifest.pins : [];
                            const pdef = manPins.find((pp: any) => String(pp?.id) === String(pinId));
                            if (pdef && String(pdef?.type || '').toLowerCase() === 'input') continue;
                        } catch { /* fall through to legacy push */ }
                        // A resistor never sources a level: its pin voltage is
                        // only meaningful once the net solve wrote it back, and
                        // the far end of a pull-up reads 0 V by construction.
                        try { if (String((inst as any).type || '') === 'openhw-resistor') continue; } catch { /* keep going */ }
                        // Bidirectional one-wire models (DHT-22 et al., marked
                        // by isTransactionActive) drive the engine directly via
                        // _driveBoardPin at signal time; the idle pull-up is
                        // engine-side. Pushing the component pin voltage here
                        // would force a STALE level (e.g. the 0V left by the
                        // firmware-LOW fan-out) over the release/HIGH the
                        // model waits for, deadlocking the transaction
                        // (observed: F1 DHT stuck in WAKE_WAIT, edges=1).
                        // Rails/buttons on other nets are unaffected.
                        try {
                            if (typeof (inst as any).isTransactionActive === 'function') continue;
                        } catch { /* fall through to legacy push */ }
                        let voltage = 0;
                        try { voltage = Number((inst as any).getPinVoltage(pinId)) || 0; } catch { continue; }
                        // Find the board pin on the same net. Nets come from
                        // the wire-only map: the shared pinToNet bridges
                        // resistor bodies, which made a pull-up's rail the SAME
                        // net as the pin it pulls (the far pin's 0 V then
                        // overrode the real level every tick).
                        const net = this.inputSolveNetOf.get(end);
                        if (net === undefined) continue;
                        for (const [node, netId] of this.inputSolveNetOf) {
                            if (netId !== net) continue;
                            const [bId, bPin] = node.split(':');
                            if (bId !== this.boardId || !bPin) continue;
                            if (/^(GND|AGND|3V3|5V|VCC|VDD|VBAT|VBUS|VSYS|VIN)([._]?\d*)?$/i.test(bPin)) continue;
                            if (this.solveOwnedPins.has(bPin)) continue; // solve owns its nets
                            try {
                                if (peeker) {
                                    const s = peeker(bPin);
                                    if (s && s.driving) break; // engine drives: output wins
                                }
                            } catch { /* sampler failure never blocks input */ }
                            try { this.engine.setGpioInput!(bPin, voltage > 0.5); } catch { /* ignore */ }
                            break;
                        }
                    }
                }
            } catch { /* input sampling never breaks the tick */ }
        }
        // Static rails: board-to-board wires (rail → input pin) have no
        // component endpoint, so the loop above skips them (compId ===
        // boardId filters both ends). Without this, a pin wired to 3V3
        // reads 0 forever (observed: F1 PB0→3V3 reads 0, DHT all-NaN).
        // Rails are stiff drivers — re-asserted every tick like
        // component inputs. Output-wins applies via the peeker where the
        // engine offers one; otherwise the rail wins (a real
        // output-vs-rail contention is a short anyway).
        if (typeof this.engine.setGpioInput === 'function') {
            try {
                const byNet = new Map<number, string[]>();
                // Wire-only nets: with resistor bodies bridged, a 10k pull-up
                // to 3V3 put the rail on the SAME net as the pin and this pass
                // drove it HIGH over the button's LOW every tick.
                for (const [node, net] of this.inputSolveNetOf) {
                    const sep = node.indexOf(':');
                    if (sep < 0) continue;
                    if (node.slice(0, sep) !== this.boardId) continue;
                    const p = node.slice(sep + 1);
                    let arr = byNet.get(net);
                    if (!arr) { arr = []; byNet.set(net, arr); }
                    arr.push(p);
                }
                const isLowRail = (p: string) => /^(GND|AGND)([._]?\d*)?$/i.test(p);
                const isHighRail = (p: string) => /^(3V3|3\.3V|5V|VCC)([._]?\d*)?$/i.test(p);
                for (const pins of byNet.values()) {
                    let railHigh: boolean | null = null;
                    for (const p of pins) {
                        if (isLowRail(p)) { railHigh = false; break; }
                        if (isHighRail(p)) { railHigh = true; break; }
                    }
                    if (railHigh === null) continue;
                    for (const p of pins) {
                        if (isLowRail(p) || isHighRail(p)) continue;
                        try {
                            if (peeker) {
                                const s = peeker(p);
                                if (s && s.driving) continue; // engine drives: output wins
                            }
                        } catch { /* sampler failure never blocks input */ }
                        try { this.engine.setGpioInput!(p, railHigh); } catch { /* ignore */ }
                    }
                }
            } catch { /* rail drive never breaks the tick */ }
        }
        // OUTPUT half: engine-driven levels → publishGpio on change.
        if (!sampler) return;
        try {
            const boardMap = this.boardPinMap();
            const published = new Set<string>();
            for (const pinId of boardMap) {
                let sample: { level: number; driving: boolean } | null = null;
                try { sample = sampler(pinId); } catch { sample = null; }
                if (!sample || !sample.driving) continue;
                const high = !!sample.level;
                // Retro alias guard: Ln/Rn and Pn are the SAME electrical
                // net (see getPinAliases). Publishing both would double-fire
                // edges into the component; publish the first label only.
                const netKey = this.netKeyForPin(pinId);
                if (published.has(netKey)) continue;
                published.add(netKey);
                // Fine edge-replay runners (Pico): the ring replay is the
                // authoritative SIO-edge stream; sampled-level publishes
                // here would interleave stale tick-boundary snapshots
                // between replayed edges and corrupt edge-sensitive
                // decodes (HD44780 parallel LCD RS sampling observed).
                if (this.suppressSampledOutput(pinId)) continue;
                if (this.pinStates[pinId] === high && this.pinStatesInit.has(pinId)) continue;
                this.pinStatesInit.add(pinId);
                this.publishGpio(pinId, high);
                try { this.dispatchOptionalProtocols(pinId, high); } catch { /* ignore */ }
            }
        } catch { /* output poll never breaks the tick */ }
    }

    /** Fire due _scheduleBoardCycles callbacks (FIFO). Extracted so
     * fine-slicing step paths (DHT bit slots, softserial bits) can drain
     * mid-tick instead of quantizing microsecond timing to whole ticks. */
    protected drainDueCallbacks(): void {
        this.drainDueAt(this.simCycleCount);
    }

    protected nextScheduledTarget(): number | null {
        let min: number | null = null;
        for (const item of this.schedQueue) {
            if (min === null || item.target < min) min = item.target;
        }
        return min;
    }

    protected drainDueAt(cycle: number): void {
        const due: Array<() => void> = [];
        this.schedQueue = this.schedQueue.filter((item) => {
            if (item.target <= cycle) { due.push(item.cb); return false; }
            return true;
        });
        for (const cb of due) {
            try { cb(); } catch { /* never break tick */ }
        }
    }

    /** Map engine GPIO index → board pin label (built lazily per boot). */
    private gpioEdgeLabels: Map<number, string> | null = null;
    protected gpioEdgeLabel(idx: number): string | null {
        if (!this.gpioEdgeLabels || this.gpioEdgeLabels.size === 0) {
            const m = new Map<number, string>();
            const idxOf = typeof (this as any).gpioIndex === 'function'
                ? (p: string): number => Number((this as any).gpioIndex(p))
                : (_p: string): number => -1;
            try {
                for (const p of this.boardPinMap()) {
                    const n = idxOf(p);
                    if (Number.isInteger(n) && n >= 0 && !m.has(n)) m.set(n, p);
                }
                for (const node of this.pinToNet.keys()) {
                    const sep = node.indexOf(':');
                    if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
                    const p = node.slice(sep + 1);
                    const n = idxOf(p);
                    if (Number.isInteger(n) && n >= 0 && !m.has(n)) m.set(n, p);
                }
            } catch { /* fall back to canonical GP names */ }
            this.gpioEdgeLabels = m;
        }
        if (this.gpioEdgeLabels.size === 0) return `GP${idx}`;
        return this.gpioEdgeLabels.get(idx) ?? null;
    }

    /** Replay the engine's guest-output edge ring into component models. */
    protected replayGpioEdges(): void {
        const pop = this.engine.popGpioEdges;
        if (typeof pop !== 'function') return;
        let edges: Array<{ pin: number; high: boolean; cycle: number }> = [];
        try { edges = pop.call(this.engine) || []; } catch { return; }
        for (const e of edges) {
            const pinId = this.gpioEdgeLabel(e.pin);
            if (!pinId) continue;
            try { this.publishGpio(pinId, !!e.high, undefined, e.cycle, (e as any).kind || 0); } catch { /* never break tick */ }
            try { this.dispatchOptionalProtocols(pinId, !!e.high, e.cycle); } catch { /* ignore */ }
        }
    }

    /** Board pins worth polling (manifest order; cached per runner). */
    private pinPollCache: string[] | null = null;
    private pinStatesInit = new Set<string>();
    private boardPinList: string[] = [];
    /** Step-counted callback queue backing _scheduleBoardCycles. */
    private schedQueue: Array<{ target: number; cb: () => void }> = [];

    /**
     * Board-side pin label sharing a net with one of a component's pins
     * (backs the _boardNetOf bus service). Returns the bare pin label.
     */
    protected boardPinForComponentPin(compId: string, componentPin: string): string | null {
        const net = this.pinToNet.get(`${compId}:${componentPin}`);
        if (net === undefined) return null;
        for (const [node, netId] of this.pinToNet) {
            if (netId !== net) continue;
            const [bId, bPin] = node.split(':');
            if (bId === this.boardId && bPin) return bPin;
        }
        return null;
    }

    /** Net identity for the alias guard: board pins aliasing to the same
     * net (Ln/Rn ↔ Pn on retro, Dx ↔ x on AVR-likes) share one key. */
    private netKeyForPin(pinId: string): string {
        const raw = String(pinId || '').toUpperCase();
        const lr = raw.match(/^[LR](\d{1,2})$/);
        if (lr) {
            const n = Number(lr[1]);
            if (n >= 2 && n <= 17) return `RETRO_P${n & 7}`;
        }
        const pm = raw.match(/^P([0-7])$/);
        if (pm) return `RETRO_P${pm[1]}`;
        return `PIN:${raw}`;
    }

    protected boardPinMap(): string[] {
        if (this.pinPollCache) return this.pinPollCache;
        try {
            const pins = Array.isArray(this.boardPinList) ? this.boardPinList : [];
            this.pinPollCache = pins.map(String).filter((p) => p && !/^(GND|5V|3V3|VIN|VBUS|VSYS|VCC|AGND|VBAT|RESET|RST|RUN|3V3_EN|ADC_VREF|SWD|SWCLK|SWDIO)/i.test(p));
        } catch {
            this.pinPollCache = [];
        }
        return this.pinPollCache;
    }
}
