/**
 * pico-runner.ts — Raspberry Pi Pico (RP2040) + Pico 2 (RP2350) BoardRunner
 * over pico-emu@1.0.3.
 *
 * Engine: Emscripten `picoemu.wasm.js` (`_picoemu_*`). One Module instance per
 * board runner (verified isolated). Arch select: 0 = RP2040 M0+ (Pico),
 * 2 = RP2350 M33 (Pico 2 default), 1 = RP2350 RISC-V Hazard3 (attr arch=rv32).
 * Chip variant select (`_picoemu_set_chip`, engine): 0=rp2040, 1=rp2350a
 * (Pico 2 / Pico 2 W / Pico2-eth default), 2=rp2350b, 3=rp2354a,
 * 4=rp2354b (RP2354B board). Board attr `chip` wins; else the
 * boards-registry family chip; the engine default is rp2350b, so Pico 2
 * boards MUST set 1 or guests read the QFN-80 package.
 * Same UF2 family-ID auto-detect rule as the pico-emu CLI.
 *
 * Firmware contract (boardHexMap carries `compiled.hex`):
 *   Arduino `.uf2` → backend `uf2` artifact (`UF2BASE64:…`) → _load_uf2.
 *   NOTE: arduino-pico `Serial` is USB CDC (unmodeled) — genericBoardCompile
 *   rewrites bare `Serial.` → `Serial1.` (UART0 GP0/GP1) before compile.
 *   Verified: Serial1.println reaches _read_uart(0); plain Serial is silent.
 *   MicroPython: bundled `micropython_rp2040.uf2` / `micropython_rp2350.uf2`
 *   base image + user `main.py` injected over the REPL.
 *
 * UART: `_write_uart` RX, `_read_uart(0)` TX drain. GPIO: `_set_gpio` in,
 * `_get_gpio_out` out, published into pinStates + SAB pin bitfield.
 * Network: Pico W / Pico 2 W (CYW43) and pico-eth / pico-2-eth (W5500
 * MACRAW) ride the unified gateway (openhw-unified-gateway :5030) —
 * `_wifi_enable(1)` / `_board_eth` + `_w5500_gw_enable(1)`, WS uplink,
 * per-tick TX pump (see startNetLink/pumpNetLink). The W6300 carrier
 * (board attr ethChip:'w6300') uses the same gateway bus via
 * `_board_eth6300` + `_w6300_gw_enable(1)` (one room, one DHCP pool).
 * Sockets 1-7 offload stay on the proxy path (deferred). BLE HCI deferred.
 * Opt-in board attrs (post-init, pre-load, mirroring applyPicoChip):
 * `psram=<MB>` → `_picoemu_psram_set_size` (QSPI PSRAM XIP window);
 * `secureBoot=1` (+ optional `secureBootOtpPubkeyHash=<hex64>`) →
 * `_picoemu_set_secure_boot` (picobin HASH_DEF/SIGNATURE gate inside the
 * engine load; verdict read back via `_picoemu_secure_boot_status` after
 * every load and published as board telemetry). Both default OFF:
 * absent attrs skip the calls entirely.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import { createSPIBridge, levelPassiveNets } from '../bus-bridge.ts';
import { GatewayLink, GATEWAY_DEFAULT_URL, resolveGatewayUrl } from '../net/gateway-link.ts';
import { matchBoardFamily } from '../boards-registry.ts';
// Folder-first engine bytes (owner `rp2350/Pico-emu`, aliased in
// vite.config.js): glue + wasm are a matched pair from the same folder,
// never mixed with npm bytes (see glue×wasm pairing matrix in git log).
import picoFolderWasmUrl from 'pico-emu/picoemu.wasm.wasm?url';
import type { ComponentContext, EngineAdapter, IComponent } from '@openhw/emulator';

const PICO_UART_TX = ['GP0', 'GPIO0', '0', 'D0', 'TX', 'TX0'];
const PICO_UART_RX = ['GP1', 'GPIO1', '1', 'D1', 'RX', 'RX0'];
const MICROPYTHON_RP2040_URL = '/firmware/micropython_rp2040.uf2';
const MICROPYTHON_RP2350_URL = '/firmware/micropython_rp2350.uf2';

/** Split a MicroPython script into exec()-ready escaped chunks (see
 * PicoRunner.startPythonInject). Cuts only at blank lines or between
 * zero-indent lines so indented blocks (try/while) never split; caps
 * payloads at maxChars so no REPL line exceeds the readline buffer. */
function chunkExecLines(script: string, maxChars: number): string[] {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
    const lines = String(script || '').split('\n');
    const paras: string[][] = [];
    let cur: string[] = [];
    const push = () => { if (cur.length) paras.push(cur); cur = []; };
    for (const ln of lines) {
        if (ln.trim() === '') { push(); continue; }
        cur.push(ln);
        // Cut between zero-indent lines (never inside an indented block).
        if (!/^\s/.test(ln)) {
            const joined = cur.join('\n').length;
            // Peek: cut here only if the block so far is closed (no open
            // `:` block pending). Track simply: an opener (`...:`) followed
            // only by indented lines stays open; a zero-indent non-continuation
            // line after indented lines closes it — cut AFTER such a line only
            // when the accumulated chunk fits.
            void joined;
        }
    }
    push();
    // Sub-split long zero-indent runs (writeto sequences) every few lines.
    const out: string[] = [];
    for (const para of paras) {
        let buf: string[] = [];
        const flush = () => { if (buf.length) { out.push(esc(buf.join('\n'))); buf = []; } };
        for (const ln of para) {
            buf.push(ln);
            const hasIndent = buf.some((l) => /^\s/.test(l));
            if (!hasIndent && buf.join('\n').length >= maxChars) flush();
        }
        flush();
    }
    return out.filter((s) => s.length > 0);
}
// pico-emu arch ids (same as CLI --arch): 0 = M0+ (RP2040), 2 = M33
// (RP2350 ARM, Pico 2 default), 1 = RV32 Hazard3 (RP2350 RISC-V).
const PICO_ARCH_M0 = 0;
const PICO_ARCH_RV32 = 1;
const PICO_ARCH_M33 = 2;
// pico-emu chip-variant ids (`_picoemu_set_chip`, engine emulator.h):
// 0=rp2040, 1=rp2350a (QFN-60), 2=rp2350b (QFN-80), 3=rp2354a, 4=rp2354b.
const PICO_CHIP_RP2040 = 0;
const PICO_CHIP_RP2350A = 1;
const PICO_CHIP_RP2350B = 2;
const PICO_CHIP_RP2354A = 3;
const PICO_CHIP_RP2354B = 4;
// QSPI PSRAM XIP aperture cap (engine qspidev.h QDEV_PSRAM_XIP_MAX = 16 MiB
// at 0x11000000; SDK auto-detect EID encodings exist for 2/4/8/16 MiB).
const PICO_PSRAM_MAX_MB = 16;

/** Parse a PSRAM size attr (MB): '2'/'4MB'/8 → MB; absent/'0'/'disabled'/
 *  'none'/'off'/invalid → 0 (= no PSRAM, engine default). Clamped to the
 *  16 MiB XIP aperture the engine itself enforces. */
export function parsePicoPsramMb(raw: unknown): number {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return Math.max(0, Math.min(PICO_PSRAM_MAX_MB, Math.floor(raw)));
    }
    const s = String(raw ?? '').trim().toLowerCase();
    if (!s || s === 'disabled' || s === 'none' || s === 'off') return 0;
    const m = /^(\d+)/.exec(s);
    if (!m) return 0;
    return Math.max(0, Math.min(PICO_PSRAM_MAX_MB, Number.parseInt(m[1], 10) || 0));
}

/** Resolve the secure-boot request from board attrs (engine
 *  `_picoemu_set_secure_boot(enabled, otp_hex)`; native CLI parity:
 *  `-secure-boot` enables, `-otp-pubkey-hash <hex64>` also enables).
 *  `otpHex` is the hash only when it is exactly 64 hex chars (the engine
 *  setter rejects anything else); invalid hash text is reported and
 *  dropped (NULL binding), never a boot break. Default (no truthy
 *  secureBoot, no valid hash) → disabled, unsigned images boot. */
export function picoSecureBootRequest(secureBootRaw: unknown, otpHashRaw: unknown): { enabled: boolean; otpHex: string | null } {
    const sb = typeof secureBootRaw === 'boolean'
        ? (secureBootRaw ? '1' : '0')
        : String(secureBootRaw ?? '').trim().toLowerCase();
    const on = sb === '1' || sb === 'true' || sb === 'on' || sb === 'yes';
    const hash = String(otpHashRaw ?? '').trim();
    const otpHex = /^[0-9a-fA-F]{64}$/.test(hash) ? hash : null;
    if (hash && !otpHex) {
        try { console.warn('[PicoRunner] secureBootOtpPubkeyHash ignored (needs 64 hex chars)'); } catch { /* ignore */ }
    }
    return { enabled: on || otpHex !== null, otpHex };
}

// Engine secure-boot status codes (`_picoemu_secure_boot_status` →
// secureboot_last_status, include/secureboot.h): SB_OK=0 at least one
// HASH_DEF block verified, SB_NONE=1 no HASH_DEF metadata (nothing
// signed), SB_FAIL=-1 verification failed. CAVEAT: sb_last initializes
// to 0 and the gate (secureboot.c secureboot_gate) leaves it untouched
// while secure boot is disabled, so the code is only meaningful after a
// load attempted WITH secure boot enabled — callers must gate on the
// enabled flag, never read the raw 0 as "verified" when off.
export const PICO_SB_OK = 0;
export const PICO_SB_NONE = 1;
export const PICO_SB_FAIL = -1;

/** Human label + refusal flag for one load attempt. `refused` is the
 *  loader's -1 (the engine gate refuses exactly on SB_FAIL, or SB_NONE
 *  with an OTP pubkey hash configured — hence 'refused-unsigned'). */
export function picoSecureBootStatusLabel(enabled: boolean, code: number | null, loadRet: number): { label: string; refused: boolean } {
    if (!enabled) return { label: 'off', refused: false };
    const refused = loadRet === -1;
    if (code === PICO_SB_OK) return { label: refused ? 'refused' : 'verified', refused };
    if (code === PICO_SB_NONE) return { label: refused ? 'refused-unsigned' : 'unsigned', refused };
    if (code === PICO_SB_FAIL) return { label: 'failed', refused };
    return { label: refused ? 'refused' : 'unknown', refused };
}
// UF2 family IDs at offset 28 of block 0 (same table as pico-emu cli.js).
const UF2_FAMILY_ARCH: Record<number, number> = {
  0xe48bff56: PICO_ARCH_M0,
  0xe48bff59: PICO_ARCH_M33,
  0xe48bff5a: PICO_ARCH_RV32,
};

function b64ToU8(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function payloadToU8(firmware: string): Uint8Array | null {
    const s = String(firmware || '').trim();
    if (!s) return null;
    if (s.startsWith('UF2BASE64:')) return b64ToU8(s.slice('UF2BASE64:'.length));
    // Raw UF2 bytes are never passed as text; ELF as base64 with prefix.
    if (s.startsWith('ELFBASE64:')) return b64ToU8(s.slice('ELFBASE64:'.length));
    return null;
}

/** pico-emu `usb_enum_state_t` → label (engine include/usb.h order). */
const USB_ENUM_LABELS = [
    'detached', 'wait_pullup', 'bus_reset', 'get_desc_8', 'set_address',
    'get_desc_full', 'get_config_short', 'get_config_full', 'get_config_data',
    'get_string_lang', 'get_string_mfr', 'get_string_prod', 'get_string_sn',
    'set_config', 'set_interface', 'cdc_set_line_coding', 'cdc_set_ctrl_line',
    'active',
];
function usbEnumLabel(state: number): string {
    return USB_ENUM_LABELS[state] || `enum_${state}`;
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
// (Phase 3 init(ctx)); rng/setSeed are wired here for that seam. The
// runner's existing Math.random BLE LE-rand site is NOT rerouted (guest-
// facing bytes; rerouting would change behavior — see Phase 2 report).
interface PicoAdapterHost {
    drivePin(boardPin: string, high: boolean): void;
    pinLevel(boardPin: string): boolean | undefined;
    nowCycles(): number;
    cyclesPerUs(): number;
    schedule(delayCycles: number, cb: () => void): void;
    stepQuantumMs?(simMs: number): void;
    /** Canonical seeded-PRNG state lives on the base adapter (options.seed
     *  honored there); this adapter delegates so every ctx shares one state. */
    drawRng(): number;
    reseedRng(seed: number): void;
}

export class PicoEngineAdapter implements EngineAdapter {
    constructor(private readonly host: PicoAdapterHost) {}
    capabilities(): string[] {
        // Verified code paths in this runner: gpio (_set_gpio in /
        // _get_gpio_out out + edge ring), uart (UART0 _write_uart/_read_uart),
        // i2c (jsmirror bridge) and spi (spimirror + sync exchange hook) —
        // both attach only when the fork core exports the mirror channel
        // (stock core: attach no-ops, documented in this file), pwm
        // (pollPicoPWM/drivePicoPwm → onPWM, fork-core observation likewise),
        // i2s (BCK/WS/DATA pin tap decoding guest PIO output → onI2SFrame),
        // quantum-sync (RP2040/RP2350 are dual-core; _picoemu_step advances
        // both cores per quantum). NOT claimed: neopixel (pollPicoNeopixel
        // is imported but has no call site in this runner), 1wire (no
        // dedicated path — generic GPIO edge replay only), sd/persistence
        // (SD rides generic SPI-bridge models; no runner-attached SD/fs).
        return ['gpio', 'uart', 'i2c', 'spi', 'pwm', 'i2s', 'quantum-sync'];
    }
    drivePin(boardPin: string, high: boolean): void {
        try { this.host.drivePin(String(boardPin), !!high); } catch { /* drive never breaks tick */ }
    }
    readPin(boardPin: string): number | null {
        // No analog read path on this engine (readAnalog returns NaN), so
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
     *  uses. Both engine cores advance inside _picoemu_step. */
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
}

export class PicoRunner extends ArmRunnerBase {
    protected uartTxPins = PICO_UART_TX;
    protected uartRxPins = PICO_UART_RX;
    protected engine = this.makeEngine();

    /** Phase 2 EngineAdapter over the base-installed legacy handles (same
     *  underlying ops; see PicoEngineAdapter). Declared after `engine` so
     *  host closures defer to it at call time. */
    readonly engineAdapter = new PicoEngineAdapter({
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
    });
    private mod: any = null;
    private isMicroPython = false;
    private pyInjected = false;
    // Prompt-driven REPL injection (the old fire-once on first tick raced
    // the REPL boot: bytes typed pre-prompt are lost and never retried).
    // Paced + output-gated: the friendly REPL consumes input line by line,
    // so a 1KB blast overruns the UART RX FIFO and wedges the core in an
    // RX storm (observed live). 16 chars/tick matches REPL consumption;
    // retry only while the script produced no MP_ output yet.
    private pyPromptSeen = false;
    private pyInjectAttempts = 0;
    private pyLastInjectAt = 0;
    private pyUartTail = '';
    private pyQueue = '';
    private pyQueuePos = 0;
    private pyOutputSeen = false;
    private pyExecBuf = '';
    private pyScript = '';
    private archOpt = '';
    private chipOpt = '';
    // Opt-in engine board attrs (see applyPicoPsram/applyPicoSecureBoot):
    // deriveOpts forwards the board `psram` / `secureBoot` /
    // `secureBootOtpPubkeyHash` attrs here; the board-attr fallback in
    // the apply methods covers direct constructions.
    private psramOpt = '';
    private secureBootOpt = '';
    private secureBootOtpOpt = '';
    // Secure-boot status surfacing (see publishSecureBootStatus): whether
    // the gate was armed for this boot (the status code is meaningless
    // otherwise) + change-dedup key, publishBleStatus pattern.
    private secureBootActive = false;
    private secureBootLastPublished = '';
    // Set when the engine gate refuses a load (loadRet -1): the loader
    // has already populated flash by then, so honoring the refusal means
    // never resetting/stepping (stepBudget guard). Cleared only by a
    // fresh runner (START recreates it), never by a later load here.
    private secureBootRefusedBoot = false;
    private chipVariant = PICO_CHIP_RP2350B;
    private boardTypeStr = '';
    private fixedFirmwareUrl = '';
    private isPico2 = false;
    private arch = PICO_ARCH_M0;
    // I2C mirror bridge (runner-owned, AVR-TWIAdapter pattern): boards that
    // own I2C peripherals get the core's virtual mirror slaves attached at
    // the models' addresses; per-tick ring drains feed the standard
    // onI2CStart/onI2CByte/onI2CStop model interface. No component patches,
    // no per-board special casing — addresses come from the instances
    // themselves (generic accessor chain). Requires the fork core with the
    // jsmirror SDD (stock 1.0.3 has no observation channel); without it the
    // attach no-ops and behavior is exactly today's (blank I2C displays).
    private wantI2CBridge = false;
    private mirrorAttached = false;
    private mirrorActiveAddr: number | null = null;
    private mirrorBuf: number[] = [];
    private mirrorSlave: any = null;
    // SPI mirror bridge (runner-owned, same pattern): boards owning SPI
    // peripherals get the core's spimirror slave attached; per-tick ring
    // drains feed the standard onSPIByte path. Requires the fork core
    // with the spimirror SDD (stock 1.0.3 has no SPI channel either).
    private wantSPIBridge = false;
    private spiMirrorAttached = false;
    private spiBridge: any = null;
    /** SPI firmware provenance (options.compileSourceBrowser): browser-pack
     * firmware bit-reverses MOSI in its SPI driver (pack ABI: sketch TU vs
     * prebuilt core TU disagree on bit order handling). The ENGINE now owns
     * the compensation at its mirror boundary via
     * `_picoemu_spimirror_set_byte_reverse(1)` (cleared by the engine on
     * every reset/load, so each runner reset site re-applies after reset); the runner must NOT
     * bit-reverse locally or bytes double-reverse. Backend-compiled firmware is
     * verbatim (flag off). This field is provenance only — no local math. */
    private spiByteReverse = false;
    /** Sync engine→JS SPI exchange hook (owner engine EM_JS callback)
     * registered: drain must not re-exchange ring bytes. */
    private spiSyncHook = false;
    /** Any attached SPI instance with a DC pin (ST7735/ILI9341 class):
     * sync hook replays GPIO edges first so DC/CS are current at exchange. */
    private hasDcDisplay = false;
    /** Runner-side SPI frame byte index for the sync hook (engine frame
     * index needs CS events the ARM path never delivers; reset on CS
     * assert publishes instead — see publishGpio). */
    private spiFrameIdx = 0;
    private spiCsBoardPins = new Set<string>();
    /** I2S output tap state per instance id (BCK/WS/DATA decode). */
    private i2sTap = new Map<string, { bckPin: string; wsPin: string; dinPin: string; lastBck: boolean; ws: boolean; shift: number; bits: number }>();
    // ADC/PWM observation also requires the fork core (see constructor).
    private wantADC = false;
    private wantPWM = false;
    // Unified-gateway network (CYW43 WiFi / W5500 Ethernet): board-type
    // detection in the constructor; startNetLink (boot) performs the
    // engine enables + WS link, pumpNetLink (stepBudget) drains TX,
    // stopNetLink (close) tears down. Fork-core runs stay offline unless
    // the fork exports the net functions (typeof-guarded per call).
    private netWifi = false;
    private netEth: '' | 'w5500' | 'w6300' = '';
    // USB-CDC device mode (board attr `usbCdc`): host-injected serial bytes
    // land in the CDC OUT endpoint, not UART0 (see the constructor).
    private usbCdcMode = false;
    // USB-CDC observation state (enumeration label + host→device byte count).
    private usbLastState = '';
    private usbRxBytes = 0;
    private netSpi = 0;
    private netSessionId = '';
    private netGatewayUrl = '';
    private netLink: GatewayLink | null = null;
    private netIp = '';
    private netUp = false;
    private netLastPublished = '';
    // BLE HCI uplink (opt-in board attr `ble: 'hci'`): the owner engine's
    // `picoemu_bt_hci_{enable,pop_tx,push_rx}` exports mirror the native
    // `-bt-hci` socket path into the browser. H4 packets ([type]+payload)
    // travel guest → engine ring → this WS → unified gateway `/api/ble-gateway`
    // → external controller (Bumble on :9544), and back. Host telemetry
    // (bleUp/bleTx/bleRx/bleCmds) is the proof, not just guest serial.
    // Per-board CYW43 MAC (board attr `macAddress`, e.g. "DE:AD:BE:EF:00:01").
    // Shared rooms need distinct MACs: the engine filters a BLE ADV whose
    // source equals the receiver's own MAC.
    private boardMac = '';
    // Guest-defined GATT table (board attr `gattDb`): [{handle, uuid, props,
    // value}] with hex or numeric handle/uuid and a hex byte string value.
    // Registered with the engine's host bridge before boot so an external
    // central reads the GUEST table, not the engine's static DB.
    private gattDb: Array<{ handle: number; uuid: number; props: number; value: Uint8Array }> = [];
    private netBle = false;
    private bleVirtual = false;
    private onBleHciTx?: (buf: ArrayBuffer) => void;
    private bleEverOpened = false;
    private bleWs: WebSocket | null = null;
    private bleQueue: Uint8Array[] = [];
    private bleClosed = false;
    private bleUp = false;
    private bleTx = 0;
    private bleRx = 0;
    private bleCmds = 0;
    private bleLastPublished = '';
    private compAttrById: Map<string, any> = new Map();
    // Runner-side watchdog countdown (RP2040/RP2350 WDT recipe check):
    // pico-emu models the watchdog registers + TRIGGER reboot but runs no
    // timeout countdown (clocks.c has no tick/decrement path), so unfed
    // firmware would never reboot. This poll owns the countdown via
    // _picoemu_mem_read32 (stock + fork cores): ENABLE edge or LOAD change
    // arms/re-feeds, expiry performs the silicon-true reboot by setting
    // the WDT TRIGGER bit via _picoemu_mem_write32 (the engine turns it
    // into the full watchdog reboot: peripherals + cores re-init,
    // setup() re-runs — headless: 209 triggers → 209 boots). While armed
    // the poll also pins the guest clock every tick (reboots reset clocks
    // to the 1MHz fast-forward default; unpinned timers warp ~200x and
    // flood serial). Bare _picoemu_reset() is NOT a reboot (cores-only;
    // the guest wedges after the first reset — headless: 198 resets, 1 boot — and the
    // wedged engine hangs the run). Additive-only (never fires until
    // firmware sets CTRL.ENABLE). Limitation: same-value periodic feeds
    // (watchdog_update rewrites the identical LOAD) are not observable
    // without an engine write-trap — the engine-side countdown is the
    // correct fix; unfed shapes (all WDT cells) are exact.
    private wdtArmed = false;
    private wdtDeadlineMs = 0;
    private wdtPeriodMs = 0;
    private wdtLastLoad = 0;
    private wdtExpiredOnce = false;
    // Guest clock + slow-observe state (timing/pace honesty):
    // picoClockMHz mirrors every _picoemu_set_clock call (arch default
    // 200 M0 / 150 M33 — toolchain truth, opt-in tickMHz attr) so the
    // sim-time divisors track the engine rate. adcLastCode skips redundant ADC register
    // writes (idempotent sets — engine state identical). slowPollTick
    // gates ADC/PWM observation to every 4th tick (human-speed signals;
    // steady-state identical, see drivePicoADC/pollPicoPWM).
    private picoClockMHz = 200;
    private tickMHzOpt = '';
    private adcLastCode: Array<number | null> = [null, null, null];
    private slowPollTick = 0;

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { pyScript?: string; arch?: string | number; boardSpi?: string | number; tickMHz?: string | number; boardTickMHz?: string | number; sessionId?: string; gatewayUrl?: string; psram?: string | number; secureBoot?: string | boolean; secureBootOtpPubkeyHash?: string } = {},
    ) {
        super(hexData, componentsDef, wiresDef, onStateUpdate, options);
        this.onBleHciTx = typeof (options as any)?.onBleHciTx === 'function' ? (options as any).onBleHciTx : undefined;
        this.pyScript = String((options as any)?.pyScript || '');
        this.archOpt = String((options as any)?.arch || (options as any)?.boardArch || '').toLowerCase();
        // Chip variant opt (deriveOpts forwards the board `chip` attr here;
        // battrs.chip is read as a fallback in loadFirmware for direct
        // constructions that skip deriveOpts). Resolved in applyPicoChip.
        this.chipOpt = String((options as any)?.chipVariant ?? (options as any)?.chip ?? '').trim().toLowerCase();
        this.tickMHzOpt = String((options as any)?.tickMHz ?? (options as any)?.boardTickMHz ?? '').trim();
        this.psramOpt = String((options as any)?.psram ?? (options as any)?.psramMb ?? '').trim();
        this.secureBootOpt = String((options as any)?.secureBoot ?? '').trim().toLowerCase();
        this.secureBootOtpOpt = String((options as any)?.secureBootOtpPubkeyHash ?? '').trim();
        this.fixedFirmwareUrl = String((options as any)?.fixedFirmware || '').trim();
        const typeStr = String((options as any)?.boardType || '') + ' ' + String(this.boardId || '');
        this.boardTypeStr = typeStr;
        this.isPico2 = /pico-?2|rp2350|2350|2354|clintech/.test(typeStr);
        // Network (unified-gateway path, owner folder rp2350/Pico-emu):
        // Pico W / Pico 2 W → CYW43 WiFi; pico-eth / pico-2-eth → W5500
        // on SPI (boardSpi attr selects SPI0/SPI1). The W6300 carrier
        // rides the SAME gateway bus (MACRAW socket 0 joins the shared
        // vnet) but a different engine board attach, so the chip is
        // selected by the board attr `ethChip` ('w6300'); the default
        // stays W5500 so the existing eth shells are unchanged.
        // Enables + WS link happen post-init in startNetLink (boot), the
        // TX pump rides stepBudget, teardown rides close().
        this.netWifi = /pico-?w|picow|-w\b/.test(typeStr)
            && !/pico-?eth|picoeth|w5500|w6300/.test(typeStr);
        if (/pico-?2-?eth|picoeth2|2-eth/.test(typeStr)) this.netEth = 'w5500';
        else if (/pico-?eth|picoeth|w5500/.test(typeStr)) this.netEth = 'w5500';
        // Ethernet chip override (attr ethChip / board type token).
        // 'w6300' → the engine's pico-w6300 board (CSn=16/RSTn=22/INTn=15);
        // anything else keeps the W5500 default (never silently mapped).
        const ethChipOpt = String((options as any)?.ethChip ?? '').trim().toLowerCase();
        if (this.netEth && ethChipOpt === 'w6300') this.netEth = 'w6300';
        else if (/w6300/.test(typeStr)) this.netEth = 'w6300';
        const spiOpt = Number.parseInt(String((options as any)?.boardSpi ?? '0'), 10);
        this.netSpi = spiOpt === 1 ? 1 : 0;
        this.netSessionId = String((options as any)?.sessionId || '').trim();
        this.netGatewayUrl = String((options as any)?.gatewayUrl || '').trim();
        // Snapshot component attrs for generic I2C address resolution + arm
        // the mirror bridge when any owned instance speaks the I2C slave
        // interface (mirror attach happens post-engine-init in loadFirmware).
        try {
            const defs = Array.isArray(componentsDef) ? componentsDef : [];
            for (const c of defs) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), c.attrs || {});
            }
            // USB-CDC device mode (board attr `usbCdc`): the sketch keeps
            // arduino-pico's `Serial` (the real USB CDC device — the compile
            // side skips its Serial->Serial1 rewrite in this mode) and the
            // engine's USB model enumerates it. Serial bytes injected from
            // the host go into the CDC OUT endpoint (engine `_picoemu_write_usb`)
            // instead of UART0, so the cell proves the CDC path end-to-end.
            try {
                const battrs: any = this.compAttrById.get(this.boardId) || {};
                this.spiByteReverse = (options as any)?.compileSourceBrowser === true;
                // Chip-variant attr fallback (options path is deriveOpts).
                if (!this.chipOpt && battrs?.chip != null && String(battrs.chip).trim()) {
                    this.chipOpt = String(battrs.chip).trim().toLowerCase();
                }
                // CYW43 opt-in (board attr `cyw43`): Pico W / Pico 2 W set
                // netWifi from the type above; a board that DEFINES a radio
                // in its attrs (e.g. an RP2354B variant) turns it on the
                // same way. Ethernet carriers keep eth priority.
                try {
                    const cywRaw = String(battrs?.cyw43 ?? '').toLowerCase();
                    if (!this.netEth && (cywRaw === '1' || cywRaw === 'true' || cywRaw === 'on' || cywRaw === 'yes')) {
                        this.netWifi = true;
                    }
                } catch { /* attr detection never breaks construction */ }
                const raw = String(battrs?.usbCdc ?? '').toLowerCase();
                this.usbCdcMode = raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
                // BLE HCI is opt-in (board attr `ble: 'hci'`): the gateway BLE
                // route needs an external controller, so existing WiFi cells
                // stay byte-for-byte unchanged when the attr is absent.
                const bleRaw = String(battrs?.ble ?? (options as any)?.bleHci ?? '').toLowerCase();
                this.netBle = bleRaw === 'hci' || bleRaw === '1' || bleRaw === 'true' || bleRaw === 'on';
                this.bleVirtual = bleRaw === 'virtual' || bleRaw === 'virtual-worker' || !!(options as any)?.bleVirtual;
                this.boardMac = String(battrs?.macAddress ?? '').trim();
                // Guest GATT table registration. Bare-metal guests cannot
                // call JS exports, so the board definition supplies the same
                // (handle/uuid/props/value) rows the guest would emit via
                // vendor HCI 0xFCD2; the runner registers them on its behalf.
                let rows: any[] = [];
                if (Array.isArray(battrs?.gattDb)) rows = battrs.gattDb;
                else if (typeof battrs?.gattDb === 'string' && battrs.gattDb.trim()) {
                    try {
                        const parsed = JSON.parse(battrs.gattDb);
                        if (Array.isArray(parsed)) rows = parsed;
                    } catch { /* ignore */ }
                }
                const num = (v: any): number => {
                    if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
                    const s = String(v ?? '').trim();
                    return /^0x/i.test(s) ? Number.parseInt(s, 16) >>> 0 : Number.parseInt(s, 10) >>> 0;
                };
                const bytesOf = (v: any): Uint8Array => {
                    const s = String(v ?? '').replace(/[\s:]/g, '');
                    const out: number[] = [];
                    for (let i = 0; i + 1 < s.length; i += 2) {
                        const b = Number.parseInt(s.slice(i, i + 2), 16);
                        out.push(Number.isFinite(b) ? b : 0);
                    }
                    return new Uint8Array(out);
                };
                this.gattDb = rows.map((r: any) => ({
                    handle: num(r?.handle), uuid: num(r?.uuid),
                    props: num(r?.props) & 0xFF, value: bytesOf(r?.value),
                })).filter((r: any) => Number.isFinite(r.handle) && r.handle > 0
                    && Number.isFinite(r.uuid) && r.uuid > 0);
            } catch { /* attr detection never breaks construction */ }
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2CStart === 'function') { this.wantI2CBridge = true; break; }
            }
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onSPIByte === 'function'
                    || typeof (inst as any)?.onSPIByteExchange === 'function') { this.wantSPIBridge = true; break; }
            }
            // ADC/PWM observation needs the fork core too (stock 1.0.3 has
            // neither export): analog sources wired to GP26-28, or models
            // speaking onPWM/onPWMSignal (capability detection, no per-type
            // code — without this the run silently loads stock and every
            // tap guarded-misses, observed live as adcSet=undefined).
            try {
                for (const inst of this.instances.values()) {
                    if (typeof (inst as any)?.onPWM === 'function'
                        || typeof (inst as any)?.onPWMSignal === 'function') { this.wantPWM = true; break; }
                }
                if (!this.wantADC) {
                    try {
                        for (const w of (wiresDef as any[]) || []) {
                            for (const end of [w?.from, w?.to]) {
                                const m = /^[^:]+:(GP2[678])$/i.exec(String(end || ''));
                                if (m) { this.wantADC = true; break; }
                            }
                            if (this.wantADC) break;
                        }
                    } catch { /* ignore */ }
                }
            } catch { /* detection never breaks construction */ }
        } catch { /* detection never breaks construction */ }
        void this.boot(this.isPico2 ? 'openhw-pico-2' : 'openhw-pico');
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

    /** Resolve the 7-bit I2C address a model answers on (same chain as attach). */
    private i2cAddrOf(inst: any): number | null {
        try {
            const id = String(inst?.id || '');
            const attrs = this.compAttrById.get(id) || {};
            const cands = [
                // getI2CAddress() BEFORE the raw address fields: I2CProtocol
                // stores the constructor-time attrs address in `address`
                // (no strap OR-ing), which shadowed dynamic overrides —
                // PCF8574 strapped A0=3V3 attached at 0x20, never 0x21.
                // Same order as bus-bridge collectI2CSlaveAddresses.
                inst?.i2cAddr,
                typeof inst?.getI2CAddress === 'function' ? inst.getI2CAddress() : NaN,
                inst?.i2cAddress, inst?.address,
                attrs?.address, attrs?.i2cAddress, attrs?.addr,
            ];
            for (const c of cands) {
                const v = Number(c);
                if (Number.isFinite(v)) return v & 0x7f;
            }
        } catch { /* resolution never breaks the tick */ }
        return null;
    }

    /** Generic I2C slave addresses owned by this board (no per-type code). */
    private i2cSlaveAddresses(): number[] {
        const out = new Set<number>();
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2CStart !== 'function') continue;
                const addr = this.i2cAddrOf(inst);
                if (addr !== null) out.add(addr);
            }
        } catch { /* address scan never breaks the tick */ }
        return [...out];
    }

    /** Refresh each model's register image in the engine I2C mirror so a
     *  guest master read sees values written by the previous tick. */
    private pushI2CReadMaps(): void {
        if (!this.mirrorAttached || !this.mod) return;
        try {
            const mod = this.mod;
            const setFn = mod?._picoemu_jsmirror_set_map;
            const setRegFn = mod?._picoemu_jsmirror_set_regmap;
            if (typeof setFn !== 'function' && typeof setRegFn !== 'function') return;
            const seen = new Set<number>();
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2CReadRequest !== 'function') continue;
                const addr = this.i2cAddrOf(inst);
                if (addr === null || seen.has(addr)) continue;
                seen.add(addr);
                const mode = String((inst as any)?.i2cMirrorMode || 'byte');
                const stride = Math.max(1, Math.min(2, Number((inst as any)?.i2cRegStride) || 1));
                if (typeof setRegFn === 'function' && (mode === 'noreg' || mode === 'reg' || stride > 1)) {
                    // Register-scoped / pointer-less push (owner engine
                    // set_regmap): multi-byte registers and command-based
                    // devices cannot be served by the flat byte stream.
                    try {
                        if (mode === 'noreg') {
                            let stream: any = [];
                            try { stream = (inst as any).onI2CReadRequest(0, 256) || []; } catch { stream = []; }
                            if (!Array.isArray(stream) || stream.length === 0) continue;
                            const n = Math.min(256, stream.length);
                            const ptr = mod._malloc(256);
                            try {
                                mod.HEAPU8.fill(0xff, ptr, ptr + 256);
                                for (let i = 0; i < n; i++) mod.HEAPU8[ptr + i] = Number(stream[i]) & 0xff;
                                setRegFn(addr, ptr, 256, 1, 2);
                            } finally { mod._free(ptr); }
                        } else {
                            const total = 256 * stride;
                            const ptr = mod._malloc(total);
                            try {
                                mod.HEAPU8.fill(0xff, ptr, ptr + total);
                                for (let r = 0; r < 256; r++) {
                                    let resp: any = [];
                                    try { resp = (inst as any).onI2CReadRequest(r, stride) || []; } catch { resp = []; }
                                    if (Array.isArray(resp)) {
                                        for (let k = 0; k < stride && k < resp.length; k++) {
                                            mod.HEAPU8[ptr + r * stride + k] = Number(resp[k]) & 0xff;
                                        }
                                    }
                                }
                                setRegFn(addr, ptr, total, stride, 1);
                            } finally { mod._free(ptr); }
                        }
                    } catch { /* one bad model never breaks the push */ }
                    continue;
                }
                let map: any = [];
                try { map = (inst as any).onI2CReadRequest(0, 256) || []; } catch { map = []; }
                if (!Array.isArray(map) || map.length === 0) continue;
                const n = Math.min(256, map.length);
                const ptr = mod._malloc(256);
                try {
                    mod.HEAPU8.fill(0xff, ptr, ptr + 256);
                    for (let i = 0; i < n; i++) mod.HEAPU8[ptr + i] = Number(map[i]) & 0xff;
                    setFn(addr, ptr, 256);
                } finally { mod._free(ptr); }
            }
        } catch { /* map push never breaks the tick */ }
    }

    /** Attach one mirror call batching every owned address (single call — registry resets per call). */
    private attachI2CMirrors(): void {
        if (!this.wantI2CBridge || this.mirrorAttached) return;
        try {
            const mod = this.mod;
            const addFn = typeof mod?._picoemu_sdd_add_keep === 'function'
                ? mod._picoemu_sdd_add_keep : mod?._picoemu_sdd_add;
            if (typeof addFn !== 'function') return;
            const addrs = this.i2cSlaveAddresses();
            if (addrs.length === 0) return;
            const arg = `jsmirror:i2c=0,${addrs.map((a) => `addr=0x${a.toString(16)}`).join(',')}`;
            const ptr = mod._malloc(arg.length + 1);
            mod.HEAPU8.set(new TextEncoder().encode(arg + '\0'), ptr);
            let r = -1;
            try { r = addFn(ptr); } finally { mod._free(ptr); }
            if (r >= 0) {
                this.mirrorAttached = true;
            } else {
                console.warn('[PicoRunner] jsmirror attach failed (stock core?) — I2C displays stay blank');
            }
        } catch { /* attach never breaks boot */ }
    }

    /** Drain mirror ring entries into the component models (AVR-adapter semantics). */
    private drainI2CMirror(): void {
        if (!this.mirrorAttached || !this.mod) return;
        try {
            const mod = this.mod;
            if (typeof mod._picoemu_jsmirror_pending !== 'function'
                || typeof mod._picoemu_jsmirror_pop !== 'function') return;
            if ((mod._picoemu_jsmirror_pending() || 0) <= 0) return;
            const max = 1024;
            const ptr = mod._malloc(max * 2);
            let n = 0;
            try {
                n = mod._picoemu_jsmirror_pop(ptr, max) || 0;
                if (n <= 0) return;
                // NOTE: read via HEAPU8, never HEAPU16 — emscripten 6.x
                // builds may not export HEAPU16 (undefined → the old
                // fallback manufactured zero entries and starved models).
                const bu8 = mod.HEAPU8;
                const view = Array.from({ length: n }, (_, i) => {
                    try { return ((bu8[ptr + i * 2] || 0) | ((bu8[ptr + i * 2 + 1] || 0) << 8)) & 0xffff; }
                    catch { return 0; }
                });
                for (let i = 0; i < n; i++) this.feedMirrorEntry(view[i] & 0xffff);
            } finally {
                mod._free(ptr);
            }
        } catch { /* drain never breaks the tick */ }
    }

    private feedMirrorEntry(entry: number): void {
        try {
            if (entry === 0x200) {
                this.mirrorStop();
                return;
            }
            if ((entry & 0x100) !== 0) {
                this.mirrorStart(entry & 0x7f);
                return;
            }
            this.mirrorByte(entry & 0xff);
        } catch { /* one bad entry never breaks the drain */ }
    }

    private mirrorStart(addr: number): void {
        this.mirrorActiveAddr = addr & 0x7f;
        this.mirrorBuf = [];
        this.mirrorSlave = null;
        try {
            // First ACK wins (mirrors AVR connectToSlave); the core already
            // ACKed via the mirror device, so this is purely JS-side routing.
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2CStart !== 'function') continue;
                let ack = false;
                try { ack = !!(inst as any).onI2CStart(this.mirrorActiveAddr, false); } catch { ack = false; }
                if (ack && !this.mirrorSlave) this.mirrorSlave = inst;
            }
        } catch { /* start never breaks the drain */ }
    }

    private mirrorByte(value: number): void {
        this.mirrorBuf.push(value & 0xff);
        try {
            // Addressed-slave-only delivery (mirrors AVR writeByte: no
            // broadcast corruption across multi-slave buses). Falls back to
            // all only when no slave claimed the address (general call).
            const targets = this.mirrorSlave ? [this.mirrorSlave] : Array.from(this.instances.values());
            for (const inst of targets) {
                if (typeof (inst as any)?.onI2CByte !== 'function') continue;
                try { (inst as any).onI2CByte(-1, value & 0xff); } catch { /* ignore */ }
            }
        } catch { /* byte never breaks the drain */ }
    }

    private mirrorStop(): void {
        try {
            const instArray = Array.from(this.instances.values());
            for (const inst of instArray) {
                try { if (typeof (inst as any)?.onI2CStop === 'function') (inst as any).onI2CStop(); } catch { /* ignore */ }
            }
            const addr = this.mirrorActiveAddr;
            const data = this.mirrorBuf;
            if (addr !== null && addr !== undefined && data.length > 0) {
                try {
                    this.onStateUpdate({
                        type: 'protocol:i2c',
                        boardId: this.boardId,
                        address: addr,
                        data: [...data],
                        isWrite: true,
                        timestamp: this.getSimulatedTimeMs(),
                    });
                } catch { /* protocol lane never breaks the drain */ }
            }
        } catch { /* stop never breaks the drain */ }
        this.mirrorActiveAddr = null;
        this.mirrorBuf = [];
        this.mirrorSlave = null;
    }

    /** Attach the SPI mirror slave (single call — one mirror per bus). */
    private attachSPIMirrors(): void {
        if (!this.wantSPIBridge || this.spiMirrorAttached) return;
        try {
            const mod = this.mod;
            const addFn = typeof mod?._picoemu_sdd_add_keep === 'function'
                ? mod._picoemu_sdd_add_keep : mod?._picoemu_sdd_add;
            if (typeof addFn !== 'function') return;
            for (const bus of [0]) {
                try {
                    const arg = `spimirror:spi=${bus}`;
                    const ptr = mod._malloc(arg.length + 1);
                    mod.HEAPU8.set(new TextEncoder().encode(arg + '\0'), ptr);
                    try { addFn(ptr); } finally { mod._free(ptr); }
                } catch { /* one bus never breaks attach */ }
            }
            this.spiMirrorAttached = true;
            try {
                const ctx: any = {
                    boardId: this.boardId,
                    onStateUpdate: (msg: any) => { try { this.onStateUpdate(msg); } catch { /* ignore */ } },
                    getSimTimeMs: () => { try { return this.getSimulatedTimeMs(); } catch { return 0; } },
                    instances: this.instances,
                    compAttrById: this.compAttrById,
                    pinToNet: (this as any).pinToNet,
                    boardPinLevel: (pin: string) => {
                        try {
                            const v = ((this as any).pinStates as any)?.[pin];
                            return typeof v === 'boolean' ? v : null;
                        } catch { return null; }
                    },
                };
                this.spiBridge = createSPIBridge(ctx);
                // Synchronous exchange hook (owner engine EM_JS): the guest
                // DR write calls back into JS mid-step, so full-duplex
                // models (MFRC522/SD/NRF24/CC1101/MCP3008) answer in the same
                // byte they are clocked in — the ring drain alone is one
                // byte late. Browser-pack bit reversal is the ENGINE's job
                // now (see applySpiMirrorProvenance): the byte arrives here
                // already corrected and the reply goes back verbatim.
                try {
                    this.hasDcDisplay = false;
                    this.spiCsBoardPins.clear();
                    this.spiFrameIdx = 0;
                    for (const inst of this.instances.values()) {
                        if ((inst as any)?.pins?.['DC'] !== undefined) this.hasDcDisplay = true;
                        try {
                            const csName = typeof (inst as any)?.getCSPinName === 'function' ? String((inst as any).getCSPinName()) : 'CS';
                            const bp = this.boardPinForComponentPin(String((inst as any)?.id || ''), csName);
                            if (bp) this.spiCsBoardPins.add(bp);
                        } catch { /* ignore */ }
                    }
                    (globalThis as any).__picoemuSpiXfer = (mosi: number, idx: number) => {
                        // Replay queued GPIO edges first so CS/DC pin states
                        // (bridge frame lifecycle, DC level) are current for
                        // this byte. Hardware-SPI clock edges are peripheral-
                        // driven (not SIO writes), so they never enter the
                        // edge ring — pin-bit-bang paths are unaffected.
                        try { this.replayGpioEdges(); } catch { /* ignore */ }
                        const v = mosi & 0xff;
                        let r: any;
                        try { r = this.spiBridge?.exchange(v, this.spiFrameIdx++); } catch { return 0xff; }
                        return (r === undefined || r === null) ? 0xff : (Number(r) & 0xff);
                    };
                    this.spiSyncHook = true;
                } catch { /* hook registration never breaks attach */ }
            } catch { /* bridge never breaks attach */ }
        } catch { /* attach never breaks boot */ }
    }

    /** ADC inject: RP2040 ADC0-2 live on GP26-28. Read wired wiper
     * voltages per tick into _picoemu_adc_set (12-bit code). Rails power
     * like the F1 path (boards source no power today). No-ops on cores
     * without the export. */
    private drivePicoADC(): void {
        try {
            const mod = this.mod;
            if (!mod || typeof mod._picoemu_adc_set !== 'function') return;
            const chFor: Record<string, number> = { GP26: 0, GP27: 1, GP28: 2 };
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.getPinVoltage !== 'function') continue;
                    for (const nm of ['VCC', 'vcc', '1']) {
                        let v = 0;
                        try { v = Number((inst as any).getPinVoltage(nm)) || 0; } catch { continue; }
                        if (v > 0.2) continue;
                        const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:${nm}`);
                        if (net === undefined) continue;
                        for (const [node, netId] of (this as any).pinToNet) {
                            if (netId !== net) continue;
                            const sep = node.indexOf(':');
                            if (sep < 0) continue;
                            if (node.slice(0, sep) !== this.boardId) continue;
                            if (!/3V3/i.test(node.slice(sep + 1))) continue;
                            try { (inst as any).setPinVoltage(nm, 3.3); } catch { /* ignore */ }
                            break;
                        }
                    }
                } catch { /* one instance never breaks rails */ }
            }
            for (const [pin, ch] of Object.entries(chFor)) {
                try {
                    // Solved-net voltage first: pinToNet bridges passive bodies
                    // (resistor p1/p2 are one net there), so the first component
                    // pin found below can be the driven end (0V mirror) instead
                    // of the wiper end the ADC pin actually sits on. The DC
                    // solve net for this board pin is exact (Pico resistor
                    // GP16->R->GP27 read 0 while the solved wiper net is 3.3V).
                    let volts: number | null = null;
                    try { volts = this.solvedVoltageForBoardPin(pin); } catch { volts = null; }
                    if (volts === null) for (const [node, netId] of (this as any).pinToNet) {
                        const sep = node.indexOf(':');
                        if (sep < 0) continue;
                        if (node.slice(0, sep) !== this.boardId) continue;
                        if (node.slice(sep + 1).toUpperCase() !== pin) continue;
                        for (const [node2, net2] of (this as any).pinToNet) {
                            if (net2 !== netId) continue;
                            const s2 = node2.indexOf(':');
                            if (s2 < 0) continue;
                            if (node2.slice(0, s2) === this.boardId) continue;
                            const inst = this.instances.get(node2.slice(0, s2));
                            const v = Number((inst as any)?.getPinVoltage?.(node2.slice(s2 + 1)));
                            if (Number.isFinite(v)) { volts = v; break; }
                        }
                        break;
                    }
                    if (volts !== null) {
                        const code = Math.max(0, Math.min(4095, Math.round(volts / 3.3 * 4095)));
                        try {
                            // Idempotent register set: skip the engine call
                            // when the code is unchanged (engine state
                            // identical, analogRead returns the same value).
                            if (this.adcLastCode[ch] !== code) {
                                this.adcLastCode[ch] = code;
                                mod._picoemu_adc_set(ch, code);
                            }
                        } catch { /* ignore */ }
                    }
                } catch { /* one pin never breaks the drain */ }
            }
        } catch { /* ADC never breaks the tick */ }
    }

    /** GPIO number carried by a Pico pin id (`GP16`, `GPIO16`, `16`). */
    private static gpioOfPin(pinId: string): number | null {
        const m = /^(?:GPIO|GP)?\s*(\d+)$/i.exec(String(pinId || '').trim());
        if (!m) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) ? n : null;
    }

    /**
     * Fan one PWM channel's state to a component pin.
     *
     * Two consumer shapes exist (same contract as the ESP32 LEDC path):
     *  - plain brightness consumers (openhw-led): onPWM(<pin>, meta);
     *  - PWMProtocol subclasses (servo, buzzer): settle only when the meta
     *    carries a pulse width AND the call names one of their monitored
     *    pins (servo PWM/SIG, buzzer SIG/1/2). The old funnel called the
     *    fixed LED names 'A'/'ANODE'/'+' with no pulseUs, so a servo or
     *    buzzer on Pico never reacted at all while the LED did.
     */
    private drivePicoPwm(inst: any, pinId: string, duty01: number, freq: number): void {
        try {
            if (!(freq > 0) || !(duty01 > 0)) return;
            if (typeof inst?.onPWM !== 'function') return;
            const names = typeof inst?.getPWMPinNames === 'function'
                ? (inst.getPWMPinNames() as any[]).map((n) => String(n).toUpperCase())
                : null;
            // PWMProtocol ignores unmonitored pins; callers pass the real
            // wired pin, so a mismatch means the consumer does not own it.
            if (names && !names.includes(String(pinId).toUpperCase())) return;
            const periodUs = 1e6 / freq;
            inst.onPWM(pinId, {
                dutyCycle: duty01,
                frequencyHz: freq,
                periodUs,
                pulseUs: duty01 * periodUs,
                widthExact: true,
                cycles: this.simCycleCount,
            });
        } catch { /* PWM fan-out never breaks the tick */ }
    }

    /** PWM observe: read slices 0-7 once, then drive every component pin
     * wired to a GPIO on that slice/channel.
     *
     * The slice number alone does not identify a GPIO (GP0 and GP16 are both
     * slice 0 channel A), so the wired pins are resolved through pinToNet
     * and the duty is read for THEIR channel. The engine's readout swaps the
     * CC halves relative to silicon (CH_CC is CC_B high / CC_A low, but
     * picoemu_pwm_read reports A from the high half): channel A's level
     * arrives as `db`, B's as `da`. Proven on GP16 (25% → db 2509) and GP17
     * (75% → da 7529) in a live M0 run.
     *
     * No-ops on cores without the export. Single scratch allocation per
     * poll. */
    private pollPicoPWM(): void {
        try {
            const mod = this.mod;
            if (!mod || typeof mod._picoemu_pwm_read !== 'function' || typeof mod._malloc !== 'function') return;
            const ptr = mod._malloc(16);
            try {
                const b = mod.HEAPU8;
                const u32 = (o: number) => ((b[o] || 0) | ((b[o + 1] || 0) << 8) | ((b[o + 2] || 0) << 16) | ((b[o + 3] || 0) << 24)) >>> 0;
                const freqs: number[] = [], da: number[] = [], db: number[] = [], ens: number[] = [];
                for (let slice = 0; slice < 8; slice++) {
                    try {
                        const r = mod._picoemu_pwm_read(slice, ptr, ptr + 4, ptr + 8, ptr + 12);
                        // NOTE: returns 0 on success (like POSIX), nonzero
                        // on bad slice — the old `if (!r) continue` was
                        // inverted and skipped every valid slice.
                        freqs[slice] = r === 0 ? u32(ptr) : 0;
                        da[slice] = r === 0 ? u32(ptr + 4) : 0;
                        db[slice] = r === 0 ? u32(ptr + 8) : 0;
                        ens[slice] = r === 0 && u32(ptr + 12) ? 1 : 0;
                    } catch { freqs[slice] = 0; ens[slice] = 0; }
                }
                // net id → board GPIO (first board pin on the net wins; the
                // aliases all name the same physical pin).
                const netToGpio = new Map<number, number>();
                this.pinToNet.forEach((netId, node) => {
                    const sep = node.indexOf(':');
                    if (sep < 0) return;
                    if (node.slice(0, sep) !== this.boardId) return;
                    const g = PicoRunner.gpioOfPin(node.slice(sep + 1));
                    if (g !== null && !netToGpio.has(netId)) netToGpio.set(netId, g);
                });
                if (netToGpio.size === 0) return;
                const driven = new Set<string>();
                this.pinToNet.forEach((netId, node) => {
                    const sep = node.indexOf(':');
                    if (sep < 0) return;
                    const compId = node.slice(0, sep);
                    if (!compId || compId === this.boardId) return;
                    if (driven.has(`${compId}:${netId}`)) return;
                    const gpio = netToGpio.get(netId);
                    if (gpio === undefined) return;
                    const slice = (gpio >> 1) & 7;
                    const ch = gpio & 1;
                    if (!ens[slice] || !(freqs[slice] > 0)) return;
                    const duty = (ch === 0 ? db[slice] : da[slice]) / 10000;
                    if (!(duty > 0)) return;
                    const inst = this.instances.get(compId);
                    if (!inst) return;
                    // Pick the alias that the consumer actually monitors
                    // (servo PWM/SIG, buzzer SIG; plain LEDs have none).
                    let pinId = node.slice(sep + 1);
                    if (typeof (inst as any)?.getPWMPinNames === 'function') {
                        const names = ((inst as any).getPWMPinNames() as any[]).map((n) => String(n).toUpperCase());
                        if (!names.includes(pinId.toUpperCase())) {
                            let alt: string | null = null;
                            this.pinToNet.forEach((n2, node2) => {
                                if (alt || n2 !== netId) return;
                                const s2 = node2.indexOf(':');
                                if (s2 < 0 || node2.slice(0, s2) !== compId) return;
                                const p2 = node2.slice(s2 + 1);
                                if (names.includes(p2.toUpperCase())) alt = p2;
                            });
                            if (!alt) return;
                            pinId = alt;
                        }
                    }
                    driven.add(`${compId}:${netId}`);
                    this.drivePicoPwm(inst, pinId, Math.max(0, Math.min(1, duty)), freqs[slice]);
                });
            } finally { try { mod._free(ptr); } catch { /* ignore */ } }
        } catch { /* PWM never breaks the tick */ }
    }

    /** Runner-side watchdog countdown (see field note). Polls the
     *  watchdog CTRL/LOAD via _picoemu_mem_read32; expiry sets the TRIGGER
     *  bit via _picoemu_mem_write32 so unfed firmware reboots (WDT_BOOT
     *  needles repeat). Register map from the pico-sdk (RP2040
     *  CTRL=0x40058000, RP2350=0x400D8000; CTRL off 0x00 ENABLE=bit30
     *  TRIGGER=bit31, LOAD off 0x04 in 1us ticks, RP2040 XFACTOR 2 per
     *  errata RP2040-E1, RP2350 XFACTOR 1). No-ops when the export is
     *  absent or the firmware never arms the WDT. */
    private pollPicoWDT(): void {
        try {
            const mod = this.mod;
            if (!mod || typeof mod._picoemu_mem_read32 !== 'function'
                || typeof mod._picoemu_reset !== 'function') return;
            const base = this.arch === PICO_ARCH_M0 ? 0x40058000 : 0x400D8000;
            let ctrl = 0, load = 0;
            try {
                ctrl = mod._picoemu_mem_read32(base) >>> 0;
                load = mod._picoemu_mem_read32(base + 4) >>> 0;
            } catch { return; }
            // Firmware-requested reboot (TRIGGER) is engine-owned — stay out.
            if ((ctrl & 0x80000000) !== 0) { this.wdtArmed = false; this.wdtExpiredOnce = false; return; }
            if ((ctrl & 0x40000000) === 0) { this.wdtArmed = false; this.wdtExpiredOnce = false; return; }
            // While armed, pin the guest clock EVERY tick: an engine-side
            // reboot (our TRIGGER path runs reset_runtime_peripherals →
            // clocks back to the 1MHz fast-forward default) would otherwise
            // leave timers warping ~200x — delay() elapses instantly, serial
            // floods, and the page drowns. The re-arm edge is NOT a reliable
            // reboot detector (fast boots complete between polls), so this
            // is unconditional while armed. Idempotent (same MHz re-set);
            // zero behavior change when never armed.
            if (this.wdtArmed) { try { this.applyPicoClock(); } catch { /* clock never breaks tick */ } }
            const xfactor = this.arch === PICO_ARCH_M0 ? 2 : 1;
            const periodMs = Math.max(1, (load >>> 0) / (1000 * xfactor));
            const now = performance.now();
            if (!this.wdtArmed || load !== this.wdtLastLoad) {
                // ENABLE edge or LOAD change (re-arm / feed with new period).
                this.wdtArmed = true;
                this.wdtLastLoad = load;
                this.wdtPeriodMs = periodMs;
                this.wdtDeadlineMs = now + periodMs;
                this.wdtExpiredOnce = false;
                return;
            }
            if (now < this.wdtDeadlineMs) { this.wdtExpiredOnce = false; return; }
            // Expired: debounce one extra poll (bus misread guard), then
            // reboot via the WDT TRIGGER bit — the silicon-true path (the
            // engine turns TRIGGER into the full watchdog reboot, setup()
            // re-runs and the ARMED needle repeats). Bare _picoemu_reset()
            // only resets the cores and the guest wedges after the first
            // reset (proven headless) — kept as last-resort fallback.
            // The watchdog stays conceptually armed (silicon keeps it running
            // across its own reset); setup's wdt_begin re-feeds anyway.
            if (!this.wdtExpiredOnce) { this.wdtExpiredOnce = true; return; }
            this.wdtExpiredOnce = false;
            this.wdtDeadlineMs = now + this.wdtPeriodMs;
            try {
                const c = mod._picoemu_mem_read32(base) >>> 0;
                mod._picoemu_mem_write32(base, (c | 0x80000000) >>> 0);
            } catch { try { mod._picoemu_reset(); this.applySpiMirrorProvenance(); } catch { /* reset never breaks tick */ } }
        } catch { /* WDT never breaks the tick */ }
    }

    /** Drain SPI mirror ring entries into the bridge (AVR-adapter semantics). */
    private drainSPIMirror(): void {
        // Per-tick idle flush first (closes setup-only frames / missing CS
        // edges even when no new entries arrive — same contract as F1/ESP32).
        try {
            const br0 = this.spiBridge as any;
            if (br0 && typeof br0.idleFlush === 'function') {
                let nowMs = 0;
                try { nowMs = this.getSimulatedTimeMs(); } catch { nowMs = 0; }
                br0.idleFlush(nowMs);
            }
        } catch { /* flush never breaks the tick */ }
        if (!this.spiMirrorAttached || !this.mod) return;
        try {
            const mod = this.mod;
            if (typeof mod._picoemu_spimirror_pending !== 'function'
                || typeof mod._picoemu_spimirror_pop !== 'function') return;
            if ((mod._picoemu_spimirror_pending() || 0) <= 0) return;
            if (!this.spiBridge) return;
            const max = 512;
            const ptr = mod._malloc(max * 2);
            let n = 0;
            try {
                n = mod._picoemu_spimirror_pop(ptr, max) || 0;
                if (n <= 0) return;
                // NOTE: HEAPU8, never HEAPU16 (see I2C drain — 6.x may not
                // export HEAPU16 and the fallback manufactures zeros).
                const bu8s = mod.HEAPU8;
                const view = Array.from({ length: n }, (_, i) => {
                    try { return ((bu8s[ptr + i * 2] || 0) | ((bu8s[ptr + i * 2 + 1] || 0) << 8)) & 0xffff; }
                    catch { return 0; }
                });
                const br = this.spiBridge;
                let idx = 0;
                for (let i = 0; i < n; i++) {
                    const entry = view[i] & 0xffff;
                    if (entry === 0x200 || entry === 0x201) {
                        try { br.frame(true); } catch { /* ignore */ }
                    } else if (entry === 0x100 || entry === 0x101) {
                        continue;
                    } else if (this.spiSyncHook) {
                        // Already exchanged synchronously by the engine hook
                        // during the guest DR write — ring entry is observer
                        // record only (protocol lane via br.frame above).
                        idx++;
                    } else {
                        try {
                            // Ring entries are already engine-corrected
                            // (provenance reversal happens at the mirror
                            // boundary) — exchange and inject verbatim.
                            const v = entry & 0xff;
                            const resp = br.exchange(v, idx++);
                            // Legacy lag-1 inject: queue the model response
                            // for the next clocked byte (register-read
                            // protocols clock dummies after the address).
                            if (typeof mod._picoemu_spimirror_inject === 'function' && resp !== undefined && resp !== null) {
                                const out = Number(resp) & 0xff;
                                const iptr = mod._malloc(1);
                                try { mod.HEAPU8[iptr] = out; mod._picoemu_spimirror_inject(iptr, 1); } finally { mod._free(iptr); }
                            }
                        } catch { /* ignore */ }
                    }
                }
            } finally {
                mod._free(ptr);
            }
        } catch { /* drain never breaks the tick */ }
    }

    /** Start the unified-gateway network link (boot, post-init).
     * Owner parity (rp2350/Pico-emu web/cli.js): `_wifi_enable(1)`
     * (nodhcp — DHCP flows to the gateway) for Pico W; `_board_eth`
     * + `_w5500_gw_enable(1)` (MACRAW sock0 joins the shared vnet bus)
     * for pico-eth; `_eth_set_uplink(1)` immediately, before first step.
     * W6300 carrier: `_board_eth6300` + `_w6300_gw_enable(1)` — SAME
     * gateway room, SAME DHCP pool, SAME per-tick TX pump (the MACRAW
     * socket 0 joins the same shared vnet bus as CYW43). Only the chip
     * differs; the pinout (CSn=16/RSTn=22/INTn=15) is engine-side.
     * Sockets 1-7 TCP/UDP offload stay on the proxy path (deferred). */
    private startNetLink(): void {
        if (this.netLink || !this.mod) return;
        const mod = this.mod;
        let kind: '' | 'wifi' | 'eth' = '';
        if (this.netWifi && typeof mod._picoemu_wifi_enable === 'function') {
            try { mod._picoemu_wifi_enable(1); kind = 'wifi'; } catch { /* older builds */ }
        }
        if (!kind && this.netEth === 'w5500') {
            try {
                // live=1: proven green twice in this runner (live=0 stalls
                // DHCP here even though the owner demo uses live=0 — the
                // demo's extra proxy-socket/upload path likely covers the
                // difference; flagged upstream).
                if (typeof mod._picoemu_board_eth === 'function') mod._picoemu_board_eth(1, 1, this.netSpi);
            } catch { /* older builds */ }
            try {
                if (typeof mod._picoemu_w5500_gw_enable === 'function') {
                    mod._picoemu_w5500_gw_enable(1);
                    kind = 'eth';
                }
            } catch { /* older builds */ }
        }
        if (!kind && this.netEth === 'w6300') {
            // W6300-EVB-Pico / Pico2 (engine board `pico-w6300`):
            // CSn=16 / RSTn=22 / INTn=15, MACRAW socket 0 on the shared
            // vnet bus (same room + DHCP pool as WiFi and the W5500).
            try {
                if (typeof mod._picoemu_board_eth6300 === 'function') mod._picoemu_board_eth6300(1, 1, this.netSpi);
            } catch { /* older builds */ }
            try {
                if (typeof mod._picoemu_w6300_gw_enable === 'function') {
                    mod._picoemu_w6300_gw_enable(1);
                    kind = 'eth';
                }
            } catch { /* older builds */ }
        }
        if (!kind) return;
        if (typeof mod._picoemu_eth_set_uplink !== 'function'
            || typeof mod._picoemu_eth_push_rx !== 'function'
            || typeof mod._picoemu_eth_pop_tx !== 'function') return;
        const room = this.netSessionId || String(this.boardId || 'pico');
        const battrs: any = this.compAttrById?.get?.(this.boardId) || {};
        const isPrivate = String(battrs?.privateGateway || '') === 'true';
        const gwUrl = resolveGatewayUrl(battrs?.gatewayUrl || battrs?.netGatewayUrl, isPrivate, this.netGatewayUrl || GATEWAY_DEFAULT_URL);
        const link = new GatewayLink(gwUrl, room, {
            onFrame: (frame: Uint8Array) => {
                try {
                    const m = this.mod;
                    if (!m) return;
                    const p = m._malloc(frame.length);
                    m.HEAPU8.set(frame, p);
                    try { m._picoemu_eth_push_rx(p, frame.length); } catch { /* push never breaks ingress */ }
                    m._free(p);
                } catch { /* ingress never breaks the sim */ }
            },
            onStatus: (s) => {
                try {
                    this.netUp = !!s.up;
                    if (s.ip) this.netIp = s.ip;
                    this.publishNetStatus();
                } catch { /* status never breaks the sim */ }
            },
        });
        this.netLink = link;
        try { mod._picoemu_eth_set_uplink(1); } catch { /* older builds */ }
        link.open();
    }

    /** TX pump (stepBudget): ≤16 queued frames per tick to the gateway.
     * Owner parity (cli.js main loop). No-op when the link is down. */
    private pumpNetLink(): void {
        const link = this.netLink;
        const mod = this.mod;
        if (!link || !link.isOpen || !mod) return;
        try {
            if (typeof mod._picoemu_eth_pop_tx !== 'function') return;
            for (let i = 0; i < 16; i++) {
                const p = mod._malloc(2048);
                let got = -1;
                try { got = mod._picoemu_eth_pop_tx(p, 2048); }
                catch { try { mod._free(p); } catch { /* ignore */ } break; }
                if (got <= 0) { try { mod._free(p); } catch { /* ignore */ } break; }
                try { link.send(mod.HEAPU8.slice(p, p + got)); } catch { /* send never breaks the tick */ }
                try { mod._free(p); } catch { /* ignore */ }
            }
            this.publishNetStatus();
        } catch { /* pump never breaks the tick */ }
    }

    /** Per-board CYW43 MAC for shared rooms (native `-mac` parity). */
    private applyBoardMac(): void {
        const m = this.mod as any;
        if (!m || typeof m._picoemu_set_mac !== 'function' || !this.boardMac) return;
        const parts = this.boardMac.split(/[:-]/).map((s: string) => s.trim());
        if (parts.length !== 6) return;
        const bytes = parts.map((s: string) => Number.parseInt(s, 16));
        if (bytes.some((b: number) => !Number.isFinite(b) || b < 0 || b > 255)) return;
        try {
            const p = m._malloc(6);
            m.HEAPU8.set(bytes, p);
            try { m._picoemu_set_mac(p, 6); } catch { /* older engines */ }
            m._free(p);
        } catch { /* MAC never breaks boot */ }
    }

    /** Register the guest's GATT table with the host bridge (post-init,
     * pre-boot). Each row mirrors the engine's guest-DB ABI; guest rows
     * survive the static reset on LE Connect, so the external Bumble
     * central sees these handles/values, not the hardcoded DB. */
    private applyGattDb(): void {
        const m = this.mod as any;
        if (!m || typeof m._picoemu_gatt_register_attr !== 'function'
            || this.gattDb.length === 0) return;
        for (const r of this.gattDb) {
            let p = 0;
            try {
                if (r.value.length > 0) {
                    p = m._malloc(r.value.length);
                    m.HEAPU8.set(r.value, p);
                }
                m._picoemu_gatt_register_attr(r.handle, r.uuid, r.props, p, r.value.length);
            } catch { /* guest DB never breaks boot */ }
            finally { if (p) { try { m._free(p); } catch { /* ignore */ } } }
        }
    }

    /** BLE HCI gateway URL: same unified gateway, different WS route. The
     * gateway proxies raw H4 bytes to a host controller (Bumble on :9544). */
    private bleGatewayUrl(): string {
        const battrs = this.compAttrById?.get?.(this.boardId) || {};
        const custom = String((battrs as any)?.bleGatewayUrl || '').trim();
        if (custom) return custom;
        const raw = this.netGatewayUrl || GATEWAY_DEFAULT_URL;
        return raw.replace(/\/api\/network-gateway(?:\?.*)?$/, '/api/ble-gateway');
    }

    /** Push an H4 packet from the in-browser virtual BLE hub into the CYW43 RX ring. */
    public bleHciRx(data: ArrayBuffer | Uint8Array | number[]): number {
        const mod: any = this.mod;
        if (!mod || typeof mod._picoemu_bt_hci_push_rx !== 'function') return 1;
        const h4 = data instanceof Uint8Array ? data
            : data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
        if (!h4.length || h4.length > 1088) return 1;
        const p = mod._malloc(h4.length);
        mod.HEAPU8.set(h4, p);
        try { mod._picoemu_bt_hci_push_rx(p, h4.length); this.bleRx += h4.length; }
        catch { try { mod._free(p); } catch { /* ignore */ } return 1; }
        try { mod._free(p); } catch { /* ignore */ }
        this.publishBleStatus();
        return 0;
    }

    /** Start the opt-in BLE HCI uplink (boot, post-init). Owner parity:
     * `web/cli.js --ble-hci` calls `_picoemu_bt_hci_enable(1)` and pumps the
     * H4 ring in both directions; here the WS replaces the native socket. */
    private startBleHci(): void {
        const mod: any = this.mod;
        if ((!this.netBle && !this.bleVirtual) || !mod || this.bleWs) return;
        if (typeof mod._picoemu_bt_hci_enable !== 'function'
            || typeof mod._picoemu_bt_hci_pop_tx !== 'function'
            || typeof mod._picoemu_bt_hci_push_rx !== 'function') return;
        try { mod._picoemu_bt_hci_enable(1); } catch { return; }
        this.bleClosed = false;
        if (!this.netBle) {
            this.bleUp = true;
            this.publishBleStatus();
            return;
        }
        let ws: WebSocket;
        try { ws = new WebSocket(this.bleGatewayUrl()); }
        catch {
            this.bleVirtual = true;
            this.bleUp = true;
            this.publishBleStatus();
            return;
        }
        this.bleWs = ws;
        try { ws.binaryType = 'arraybuffer'; } catch { /* ignore */ }
        ws.onopen = () => {
            this.bleUp = true;
            this.bleEverOpened = true;
            try {
                while (this.bleQueue.length > 0 && ws.readyState === 1) {
                    const f = this.bleQueue.shift();
                    if (f) ws.send(f as any);
                }
            } catch { /* flush never breaks the link */ }
            this.publishBleStatus();
        };
        ws.onmessage = (ev: MessageEvent) => {
            try {
                const data = (ev as any).data;
                if (!(data instanceof ArrayBuffer)) return;
                const h4 = new Uint8Array(data);
                if (h4.length === 0 || h4.length > 1088) return;
                const p = mod._malloc(h4.length);
                mod.HEAPU8.set(h4, p);
                try { mod._picoemu_bt_hci_push_rx(p, h4.length); this.bleRx += h4.length; }
                catch { /* ingress never breaks the sim */ }
                try { mod._free(p); } catch { /* ignore */ }
                this.publishBleStatus();
            } catch { /* ingress never breaks the sim */ }
        };
        const down = () => {
            this.bleUp = false;
            if (!this.bleEverOpened) this.bleVirtual = true;
            this.publishBleStatus();
        };
        ws.onerror = down;
        ws.onclose = () => { if (this.bleWs === ws) this.bleWs = null; down(); };
        this.publishBleStatus();
    }

    /** Virtual HCI responder for standalone Pico W / Pico 2 W BLE sketches
     *  when no external Bumble controller is attached. */
    private respondVirtualHci(h4: Uint8Array): void {
        const mod: any = this.mod;
        if (!mod || h4.length < 4 || h4[0] !== 0x01) return;
        const lo = h4[1];
        const hi = h4[2];
        const op = lo | (hi << 8);
        let extra: number[] = [];
        if (op === 0x1001) extra = [0x09, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00]; // Local Version
        else if (op === 0x1002) extra = new Array(64).fill(0xff); // Supported Commands
        else if (op === 0x1003) extra = [0xff, 0xff, 0x8f, 0xfe, 0xdb, 0xff, 0x5b, 0x87]; // Local Features (LE + BR/EDR)
        else if (op === 0x1005) extra = [0xfb, 0x00, 0x40, 0x08, 0x00, 0x08, 0x00]; // Read Buffer Size
        else if (op === 0x0c14) extra = new Array(248).fill(0x00); // Read Local Name
        else if (op === 0x1009) extra = [0x01, 0x00, 0xef, 0xbe, 0xad, 0xde]; // BD_ADDR
        else if (op === 0x2002) extra = [0xfb, 0x00, 0x08]; // LE Read Buffer Size
        else if (op === 0x2003) extra = [0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]; // LE Local Features
        else if (op === 0x2007) extra = [0x00]; // LE Read Advertising Channel Tx Power
        else if (op === 0x200f) extra = [0x08]; // LE White List Size
        else if (op === 0x2018) extra = Array.from({ length: 8 }, () => Math.floor(Math.random() * 256)); // LE Rand
        else if (op === 0x201c) extra = new Array(8).fill(0xff); // LE Supported States
        else if (op === 0x202f) extra = [0xfb, 0x00, 0x48, 0x08, 0xfb, 0x00, 0x48, 0x08]; // LE Max Data Len
        const evt = new Uint8Array(7 + extra.length);
        evt[0] = 0x04;
        evt[1] = 0x0e;
        evt[2] = 4 + extra.length;
        evt[3] = 0x01;
        evt[4] = lo;
        evt[5] = hi;
        evt[6] = 0x00;
        for (let i = 0; i < extra.length; i++) evt[7 + i] = extra[i];
        const p = mod._malloc(evt.length);
        mod.HEAPU8.set(evt, p);
        try { mod._picoemu_bt_hci_push_rx(p, evt.length); this.bleRx += evt.length; }
        catch { /* ignore */ }
        try { mod._free(p); } catch { /* ignore */ }
    }

    /** ≤16 H4 packets per tick from the engine's BT JS ring to the gateway.
     * HCI opcodes are counted host-side (H4 type 0x01 = command). */
    private pumpBleHci(): void {
        const ws = this.bleWs;
        const mod: any = this.mod;
        if (!mod || ((!ws || ws.readyState !== 1) && !this.bleVirtual)) return;
        try {
            for (let i = 0; i < 16; i++) {
                const p = mod._malloc(1088);
                let got = -1;
                try { got = mod._picoemu_bt_hci_pop_tx(p, 1088); }
                catch { try { mod._free(p); } catch { /* ignore */ } break; }
                if (got <= 0) { try { mod._free(p); } catch { /* ignore */ } break; }
                const h4 = mod.HEAPU8.slice(p, p + got);
                try { mod._free(p); } catch { /* ignore */ }
                if (h4[0] === 0x01) {
                    this.bleCmds++;
                }
                this.bleTx += h4.length;
                if (ws && ws.readyState === 1) {
                    try { ws.send(h4 as any); }
                    catch { this.bleQueue.push(h4); break; }
                } else if (this.bleVirtual) {
                    this.respondVirtualHci(h4);
                    try { this.onBleHciTx?.(h4.slice().buffer); } catch { /* ignore */ }
                }
            }
            this.publishBleStatus();
        } catch { /* pump never breaks the tick */ }
    }

    /** Host-visible HCI proof: board telemetry, not guest serial alone. */
    private publishBleStatus(): void {
        try {
            const key = `${this.bleUp ? 1 : 0}|${this.bleTx}|${this.bleRx}|${this.bleCmds}`;
            if (key === this.bleLastPublished) return;
            this.bleLastPublished = key;
            const inst = this.instances.get(this.boardId);
            try {
                (inst as any)?.setState?.({
                    bleUp: this.bleUp, bleTx: this.bleTx, bleRx: this.bleRx, bleCmds: this.bleCmds,
                });
            } catch { /* telemetry never breaks the sim */ }
        } catch { /* telemetry never breaks the sim */ }
    }

    /** Secure-boot verdict after a load attempt: read the engine's
     *  `_picoemu_secure_boot_status()` (SB_OK/SB_NONE/SB_FAIL — see
     *  picoSecureBootStatusLabel for the disabled-mode caveat) and publish
     *  it on the board instance (publishBleStatus pattern, change-deduped).
     *  A refused load (loader returned -1 with the gate armed) also logs a
     *  console warning on EVERY attempt — a silently dead board is the
     *  failure mode this exists to prevent. Never breaks the boot. */
    private publishSecureBootStatus(loadRet: number): boolean {
        try {
            let code: number | null = null;
            if (this.secureBootActive) {
                const fn = (this.mod as any)?._picoemu_secure_boot_status;
                if (typeof fn === 'function') {
                    try { code = Number(fn.call(this.mod)); } catch { code = null; }
                    if (code !== null && !Number.isFinite(code)) code = null;
                }
            }
            const { label, refused } = picoSecureBootStatusLabel(this.secureBootActive, code, loadRet);
            if (refused) {
                try {
                    console.warn(`[PicoRunner] secure boot REFUSED firmware load (status=${label}, code=${code}, loadRet=${loadRet})`);
                } catch { /* ignore */ }
            }
            const key = `${label}|${code}|${refused ? 1 : 0}`;
            if (key === this.secureBootLastPublished) return refused;
            this.secureBootLastPublished = key;
            const inst = this.instances.get(this.boardId);
            try {
                (inst as any)?.setState?.({
                    secureBootStatus: label, secureBootStatusCode: code, secureBootRefused: refused,
                });
            } catch { /* telemetry never breaks the sim */ }
            return refused;
        } catch { /* telemetry never breaks the sim */ return false; }
    }

    private stopBleHci(): void {
        try { this.bleClosed = true; this.bleWs?.close(); } catch { /* ignore */ }
        this.bleWs = null;
        try { (this.mod as any)?._picoemu_bt_hci_enable?.(0); } catch { /* ignore */ }
    }

    /** Publish link status to the board instance (change-triggered, so the
     * live-OOP snapshot carries human-senses telemetry, not just serial). */
    private publishNetStatus(): void {
        try {
            const st = this.netLink?.getStats();
            const txBytes = st?.txBytes || 0;
            const rxBytes = st?.rxBytes || 0;
            const portForward = st?.portForward || '';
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
                        room: st?.room || '',
                        portForward,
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

    /** USB-CDC observation: the engine's simulated host enumerates the
     *  guest's CDC device; `_picoemu_usb_state32()` packs
     *  (enum_state << 16) | ctrl_state. Report the enumeration state to an
     *  `openhw-usb-device` sink (live-OOP + telemetry proof that the CDC
     *  really enumerated, not just that some bytes appeared). */
    private pollPicoUsb(): void {
        if (!this.usbCdcMode || !this.mod) return;
        try {
            const fn = (this.mod as any)._picoemu_usb_state32;
            if (typeof fn !== 'function') return;
            const packed = Number(fn.call(this.mod)) >>> 0;
            const enumState = (packed >>> 16) & 0xffff;
            const ctrlState = packed & 0xffff;
            const key = `${enumState}:${ctrlState}:${this.usbRxBytes}`;
            if (key === this.usbLastState) return;
            this.usbLastState = key;
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onUsbState !== 'function') continue;
                try {
                    (inst as any).onUsbState(usbEnumLabel(enumState), this.usbRxBytes, '');
                } catch { /* sink never breaks the tick */ }
            }
        } catch { /* USB observation never breaks the tick */ }
    }

    /** Tear down the network link (close). */
    private stopNetLink(): void {
        try {
            const mod = this.mod;
            if (mod && typeof mod._picoemu_eth_set_uplink === 'function') {
                try { mod._picoemu_eth_set_uplink(0); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
        try { this.netLink?.close(); } catch { /* ignore */ }
        this.netLink = null;
        if (this.netUp) {
            this.netUp = false;
            try { this.publishNetStatus(); } catch { /* ignore */ }
        }
    }

    private makeEngine() {
        const self = this;
        return {
            async loadFirmware(firmware: string, _boardType: string) {
                // Engine loader: bundler first (node_modules, works in
                // vitest + vite build), public/vendor fallback at runtime
                // (workers serving the built app resolve /vendor/...).
                // ONE engine for every Pico run: the rebuilt first-party
                // pico-emu (rp2350/Pico-emu) with jsmirror + spimirror
                // exports. The retired pico-emu-fork snapshot is no longer
                // imported (it lacks jsmirror_set_map → I2C reads 0xFF).
                const engineMod: any = await importEngine(
                    'pico-emu/picoemu.wasm.js',
                    '/vendor/board-engines/pico-emu/picoemu.wasm.js',
                );
                const PicoemuModule = engineMod?.default;
                if (!PicoemuModule) {
                    console.warn('[PicoRunner] engine unavailable (test env?) — idle.');
                    return;
                }
                // MATCHED pair: glue + its own wasm from ONE build
                // (owner `rp2350/Pico-emu` via ?url). Never mix builds —
                // mismatched exports misbind (proven 2026-10-14).
                const wasmUrl = picoFolderWasmUrl;
                let wasmBinary: ArrayBuffer | undefined;
                try {
                    const r = await fetch(wasmUrl);
                    if (r.ok) wasmBinary = await r.arrayBuffer();
                } catch { /* glue falls back to its own URL */ }
                try {
                    self.mod = await (PicoemuModule as any)({
                        print: () => {}, printErr: () => {},
                        // locateFile: the glue resolves its .wasm relative to
                        // import.meta.url (vite serves the glue from
                        // /src/... or /vendor/... where no .wasm sits, and the
                        // HTML fallback then fails wasm magic). Point it at
                        // the MATCHED wasm for the loaded glue (stock runs:
                        // the npm package twin — see wasmUrl note above;
                        // a mismatched build misbinds exports). wasmBinary
                        // above wins when the glue honors it (this glue
                        // ignores it and streams from locateFile instead —
                        // the URL alone decides the build).
                        locateFile: (f: string) => f === 'picoemu.wasm.wasm'
                            ? wasmUrl
                            : f,
                        ...(wasmBinary ? { wasmBinary } : {}),
                    });
                } catch (e) {
                    console.log('[PicoRunner BOOT] factory threw:', String(e && (e as any).message || e).slice(0, 200));
                    throw e;
                }
                // Arch select: explicit attr (arch=m33/rv32/m0) wins, else
                // Pico 2 board default (M33), else UF2 family-ID auto-detect
                // (CLI rule), else board default (M0 Pico / M33 Pico 2).
                // Fixed-firmware cells init after the image loads (branch
                // below re-inits from the image family ID); skip here.
                // Attr fallback: execute.ts deriveOpts may not carry board
                // attrs (boardId-gated lookup) — read them directly so
                // arch/firmware attrs always land.
                try {
                    const battrs = (self as any).compAttrById?.get?.(self.boardId) || {};
                    if (!(self as any).fixedFirmwareUrl && (battrs as any).firmware) {
                        (self as any).fixedFirmwareUrl = String((battrs as any).firmware);
                    }
                    if (!self.archOpt && (battrs as any).arch) {
                        self.archOpt = String((battrs as any).arch).toLowerCase();
                    }
                    if (!self.tickMHzOpt && (battrs as any).tickMHz) {
                        self.tickMHzOpt = String((battrs as any).tickMHz).trim();
                    }
                } catch { /* attrs never break boot */ }
                if (!self.fixedFirmwareUrl) {
                    self.arch = self.resolveArch(payloadToU8(firmware));
                    self.mod._picoemu_init(self.arch);
                    self.applyPicoChip();
                    self.applyPicoPsram();
                    self.applyPicoSecureBoot();
                }
                // JIT block cache (cpu.c jit_*, default on in jit_init but
                // the wasm boot path never calls it; picoemu_set_jit is the
                // export). Guarded: older builds without it stay
                // interpreted. Board attr jit=off escapes to interpreter.
                try {
                    const jitOff = String(((self.compAttrById as any)?.get?.(self.boardId) || (self as any).compAttrs?.get?.(self.boardId) || {}).jit || '').toLowerCase() === 'off';
                    if (!jitOff && typeof self.mod._picoemu_set_jit === 'function') self.mod._picoemu_set_jit(1);
                } catch { /* JIT optional */ }
                self.applyBoardMac();
                self.applyGattDb();
                // Guest clock: arch default (200 M0 / 150 M33), opt-in
                // tickMHz attr — the engine honors it for guest timing
                // (timers/SysTick/PWM divide by cycles_per_us).
                self.applyPicoClock();
                // One clean slate per boot, then additive attaches: the
                // legacy sdd_add resets its registry on every call, which
                // detached earlier I2C mirrors when SPI was also wired.
                try {
                    if (typeof self.mod._picoemu_sdd_reset === 'function') {
                        self.mod._picoemu_sdd_reset();
                        self.mirrorAttached = false;
                        self.spiMirrorAttached = false;
                    }
                    // Stale sync hook from a previous run must not answer
                    // this run's transfers (attach re-registers live).
                    (globalThis as any).__picoemuSpiXfer = undefined;
                    self.spiSyncHook = false;
                } catch { /* reset never breaks boot */ }
                // I2C mirror attach (post-init, pre-firmware): one call for
                // every owned slave address (see attachI2CMirrors).
                try { self.attachI2CMirrors(); } catch { /* attach never breaks boot */ }
                // SPI mirror attach (post-init, pre-firmware): spimirror
                // slave on SPI0 (see attachSPIMirrors).
                try { self.attachSPIMirrors(); } catch { /* attach never breaks boot */ }
                // Network link (post-init, pre-firmware): CYW43/W5500
                // enables + gateway WS uplink before the guest boots so
                // the first DHCP frame is never lost.
                try { self.startNetLink(); } catch { /* net never breaks boot */ }
                // BLE HCI uplink (opt-in): gateway WS route, host controller
                // round trip. No-op unless the board attrs ask for `ble: hci`.
                try { self.startBleHci(); } catch { /* ble never breaks boot */ }
                const u8 = payloadToU8(firmware);
                if (self.fixedFirmwareUrl) {
                    // Fixed-firmware cells (RV32 proof images, etc.): the
                    // backend cannot compile for these cores, so boot a
                    // curated image instead of the (trivial) sketch payload.
                    // Arch auto-detects from the UF2 family ID below.
                    try {
                        const res = await fetch(self.fixedFirmwareUrl);
                        if (res.ok) {
                            const buf = new Uint8Array(await res.arrayBuffer());
                            self.arch = self.resolveArch(buf);
                            self.mod._picoemu_init(self.arch);
                            self.applyPicoChip();
                            self.applyPicoPsram();
                            self.applyPicoSecureBoot();
                            try { if (typeof self.mod._picoemu_set_jit === 'function') self.mod._picoemu_set_jit(1); } catch { /* JIT optional */ }
                            if ((self.netBle || self.bleVirtual) && typeof self.mod._picoemu_bt_hci_enable === 'function') {
                                try { self.mod._picoemu_bt_hci_enable(1); } catch { /* ignore */ }
                            }
                            if (self.netBle && self.bleWs && self.bleWs.readyState === 0) {
                                await new Promise<void>((resolve) => {
                                    const ws = self.bleWs;
                                    if (!ws || ws.readyState !== 0) { resolve(); return; }
                                    const done = () => { clearTimeout(t); resolve(); };
                                    const t = setTimeout(done, 600);
                                    ws.addEventListener('open', done, { once: true });
                                    ws.addEventListener('error', done, { once: true });
                                    ws.addEventListener('close', done, { once: true });
                                });
                            }
                            self.applyBoardMac();
                            self.applyGattDb();
                            self.applyPicoClock();
                            self.loadImage(buf);
                        } else {
                            console.warn('[PicoRunner] fixed firmware unavailable:', res.status);
                        }
                    } catch (e) {
                        console.warn('[PicoRunner] fixed firmware load failed:', e);
                    }
                } else if (u8 && u8.length > 0) {
                    self.loadImage(u8);
                } else if (self.pyScript.trim()) {
                    await self.bootMicroPython();
                } else {
                    // No firmware: idle halted engine (canvas stays live).
                    // _picoemu_is_halted gates stepping; engine idles.
                }
            },
            /** Fine-slice + edge replay only for sub-tick pulse/OneWire
             *  models. Coarse cells keep HEAD's single-step/instruction
             *  domain: the guest then advances at the pace their per-tick
             *  input pumps expect (fine stepping made its sim run 2.2x
             *  faster per tick and starved those pumps). */
            needsFineEdgeReplay(): boolean {
                return self.fineReplayWanted();
            },
            stepBudget(budget: number): number {
                if (!self.mod) return 0;
                // Secure-boot refusal: never step a refused image (its
                // flash is populated; only this guard keeps it dead).
                if (self.secureBootRefusedBoot) return 0;
                // Refresh sensor register images BEFORE stepping so a
                // master read inside this budget sees last tick's writes.
                try { self.pushI2CReadMaps(); } catch { /* map push never breaks tick */ }
                const fine = this.needsFineEdgeReplay();
                try {
                    if (!fine) {
                        const sc = Number(self.mod._picoemu_step(Math.max(1, Math.floor(budget)))) || 0;
                        this.runTickPostamble();
                        return sc;
                    }
                    // Fine path: scheduling domain is RETIRED CYCLES (what
                    // guest micros() and component callbacks use), not the
                    // instruction count _picoemu_step consumes (~2.2x off).
                    const cyclesFn = self.mod._picoemu_cycle_count;
                    const cycleNow = () => {
                        try { return Number(cyclesFn?.call(self.mod)) || 0; } catch { return 0; }
                    };
                    const startCycles = cycleNow();
                    const baseSched = self.simCycleCount;
                    let remaining = Math.max(1, Math.floor(budget));
                    let spentInstr = 0;
                    let spentCycles = 0;
                    let cpi = 2.8;
                    let guard = 0;
                    try { self.drainDueAt(baseSched); } catch { /* ignore */ }
                    while (remaining > 0 && guard++ < 10000) {
                        let slice = Math.min(remaining, 512);
                        const next = self.nextScheduledTarget();
                        if (next !== null) {
                            const deltaCycles = Math.floor(next - (baseSched + spentCycles));
                            if (deltaCycles <= 0) {
                                try { self.drainDueAt(baseSched + spentCycles); } catch { /* ignore */ }
                                continue;
                            }
                            slice = Math.max(1, Math.min(slice, Math.ceil(deltaCycles / cpi)));
                        }
                        const ran = Number(self.mod._picoemu_step(slice)) || 0;
                        remaining -= slice;
                        spentInstr += ran > 0 ? ran : slice;
                        const cy = cycleNow();
                        spentCycles = Math.max(0, cy - startCycles);
                        if (spentInstr >= 4096) cpi = Math.min(8, Math.max(1, spentCycles / spentInstr));
                        self.schedCursor = spentCycles;
                        try { self.drainDueAt(baseSched + spentCycles); } catch { /* ignore */ }
                        try { self.drainSPIMirror(); } catch { /* drain never breaks tick */ }
                        try { self.replayGpioEdges(); } catch { /* never break tick */ }
                        if (ran <= 0) break;
                    }
                    self.schedCursor = 0;
                    this.runTickPostamble();
                    return Math.max(1, Math.floor(spentCycles));
                } catch { return 0; }
            },
            /** Shared per-tick polls (identical for coarse and fine paths). */
            runTickPostamble(): void {
                // After MicroPython REPL is up, inject the user script.
                if (self.isMicroPython && self.pyScript.trim() && self.pyPromptSeen
                    && self.pyInjectAttempts < 3 && !self.pyOutputSeen
                    && self.pyQueuePos >= self.pyQueue.length
                    && (performance.now() - self.pyLastInjectAt > 3000 || self.pyLastInjectAt === 0)) {
                    self.startPythonInject();
                    self.pyInjectAttempts++;
                }
                if (self.pyQueuePos < self.pyQueue.length) {
                    try {
                        const chunk = self.pyQueue.slice(self.pyQueuePos, self.pyQueuePos + 16);
                        for (const ch of chunk) self.mod._picoemu_write_uart(ch.charCodeAt(0) & 0xff);
                        self.pyQueuePos += chunk.length;
                    } catch { /* pump never breaks tick */ }
                }
                try { self.pollGpio(); } catch { /* LED mirror never breaks tick */ }
                try { self.pumpNetLink(); } catch { /* pump never breaks tick */ }
                try { self.pumpBleHci(); } catch { /* ble pump never breaks tick */ }
                try { self.drainI2CMirror(); } catch { /* drain never breaks tick */ }
                try { self.drainSPIMirror(); } catch { /* drain never breaks tick */ }
                self.slowPollTick = (self.slowPollTick + 1) & 0xffff;
                if ((self.slowPollTick & 3) === 0) {
                    try { self.drivePicoADC(); } catch { /* drain never breaks tick */ }
                }
                try { self.pollPicoPWM(); } catch { /* drain never breaks tick */ }
                try { self.pollPicoWDT(); } catch { /* drain never breaks tick */ }
                try {
                    const mod = self.mod;
                    if (mod && typeof mod._picoemu_pio_drain_ws2812 === 'function' && typeof mod._malloc === 'function' && typeof mod._free === 'function') {
                        const sinks: any[] = [];
                        for (const inst of self.instances.values()) {
                            if (inst && typeof (inst as any).onNeoPixelFrame === 'function') sinks.push(inst);
                        }
                        if (sinks.length > 0) {
                            const maxPx = 16;
                            const ptr = mod._malloc(maxPx * 4);
                            try {
                                const n = mod._picoemu_pio_drain_ws2812(0, 0, ptr, maxPx);
                                if (n > 0) {
                                    const b = mod.HEAPU8;
                                    const buf: number[] = (self as any).__picoPioBuf || ((self as any).__picoPioBuf = []);
                                    for (let i = 0; i < n; i++) {
                                        const off = ptr + i * 4;
                                        const px = ((b[off] || 0) | ((b[off + 1] || 0) << 8) | ((b[off + 2] || 0) << 16) | ((b[off + 3] || 0) << 24)) >>> 0;
                                        buf.push(px);
                                    }
                                    const complete = Math.floor(buf.length / 3) * 3;
                                    if (complete > 0) {
                                        const frame = buf.splice(0, complete);
                                        for (const sink of sinks) {
                                            try { sink.onNeoPixelFrame(frame.slice()); } catch { /* ignore */ }
                                        }
                                    }
                                }
                            } finally {
                                try { mod._free(ptr); } catch { /* ignore */ }
                            }
                        }
                    }
                } catch { /* never breaks tick */ }
                try { self.pollPicoUsb(); } catch { /* drain never breaks tick */ }
                try { levelPassiveNets(self.boardId, (self as any).pinToNet, self.instances as any); } catch { /* ignore */ }
            },
            drainUartOut(): number[] {
                if (!self.mod) return [];
                const out: number[] = [];
                try {
                    let ch: number; let guard = 0;
                    while ((ch = self.mod._picoemu_read_uart(0)) !== -1 && guard++ < 1024) out.push(ch & 0xff);
                    // REPL prompt sniffing for script injection (MicroPython).
                    // Execution proof = a BARE marker line (echoes carry the
                    // source text, e.g. `>>> print("MP_READY")`, so only
                    // bare lines count — otherwise retries die with the
                    // first echo and a wedged script never recovers).
                    if (self.isMicroPython && out.length > 0) {
                        try {
                            // Consume the WHOLE drain into the exec buffer
                            // (per-drain tail-slicing drops markers when a
                            // 1024-byte drain buries them mid-chunk —
                            // observed: bare MP_READY printed but missed,
                            // spawning a wedging retype).
                            const text = String.fromCharCode(...out);
                            // Reboot gate: the run-start engine reset cuts an
                            // in-flight queue; its leftovers would poison the
                            // fresh REPL. Abandon the stale queue and allow
                            // an immediate clean retype (every run shows
                            // exactly one banner repeat at run start).
                            // Split-proof: banners can straddle two drains,
                            // so match on (carry + text), not text alone.
                            try {
                                (self as any).pyBannerCarry = (((self as any).pyBannerCarry || '') + text).slice(-120);
                            } catch { /* ignore */ }
                            if (String((self as any).pyBannerCarry || '').includes('MicroPython v1.22.1')) {
                                (self as any).pyReboots = (((self as any).pyReboots || 0) + 1);
                                (self as any).pyBannerCarry = '';
                                if (((self as any).pyReboots || 0) > 1) {
                                    self.pyQueuePos = self.pyQueue.length;
                                    self.pyOutputSeen = false;
                                    self.pyLastInjectAt = 0;
                                }
                            }
                            self.pyUartTail = (self.pyUartTail + text).slice(-8);
                            if (self.pyUartTail.endsWith('>>> ')) self.pyPromptSeen = true;
                            self.pyExecBuf = (self.pyExecBuf + text).slice(-600);
                            const lines = self.pyExecBuf.split('\n');
                            for (const ln of lines) {
                                const t = ln.trim().replace(/\r/g, '');
                                if (t === 'MP_READY' || t === 'MP_READY2' || t === 'MP_DRAWN'
                                    || t === 'MP_PIXELS' || t === 'MP_TICK' || t.startsWith('MP_SCAN:')) {
                                    self.pyOutputSeen = true;
                                    break;
                                }
                            }
                        } catch { /* sniffing never breaks drain */ }
                    }
                } catch { /* ignore */ }
                return out;
            },
            injectUartByte(value: number) {
                try {
                    // USB-CDC mode: the byte belongs on the CDC OUT endpoint
                    // (host → device), which is where the engine's USB model
                    // delivers it to the guest's CDC bulk-OUT endpoint.
                    if (self.usbCdcMode && typeof self.mod?._picoemu_write_usb === 'function') {
                        self.mod._picoemu_write_usb(value & 0xff);
                        self.usbRxBytes++;
                        return;
                    }
                    self.mod?._picoemu_write_uart(value & 0xff);
                } catch { /* ignore */ }
            },
            getPc(): number {
                try {
                    if (!self.mod) return 0;
                    const pcP = self.mod._malloc(4); const spP = self.mod._malloc(4);
                    self.mod._picoemu_get_core_state(0, pcP, spP);
                    const pc = self.mod.HEAPU32[pcP >> 2];
                    self.mod._free(pcP); self.mod._free(spP);
                    return pc >>> 0;
                } catch { return 0; }
            },
            isHalted(): boolean {
                try { return !!self.mod?._picoemu_is_halted?.(); } catch { return false; }
            },
            // Engine-driven output sampler for the base bidirectional poll.
            // _get_gpio_out is the whole-port output latch; pins the
            // firmware never drives read back their external level, so
            // report driving:false for those (input sampling owns them).
            sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
                try {
                    const m = self.mod;
                    if (!m?.get_gpio_out && !m?._picoemu_get_gpio_out) return null;
                    const getOut = m._picoemu_get_gpio_out?.bind(m) || m.get_gpio_out?.bind(m);
                    const getOe = m._picoemu_get_gpio_oe?.bind(m) || m.get_gpio_oe?.bind(m);
                    const n = self.gpioIndex(pinId);
                    if (n < 0) return null;
                    // HI pads (GP32–47, QFN-80 silicon): the whole-port
                    // latch export is low-32 only (JS >> would wrap), so
                    // read the per-pin raw OUT latch instead. No OE-hi
                    // export exists — report driving (header GP32+ pins
                    // are firmware-driven in practice).
                    if (n >= 32) {
                        const rawFn = m._picoemu_get_gpio_raw;
                        if (typeof rawFn !== 'function') return null;
                        return { level: Number(rawFn.call(m, n)) & 1, driving: true };
                    }
                    const out = Number(getOut()) || 0;
                    // OE mask when available: only driven pins publish.
                    if (getOe) {
                        const oe = Number(getOe()) || 0;
                        if (!((oe >> n) & 1)) return { level: 0, driving: false };
                    }
                    return { level: (out >> n) & 1, driving: true };
                } catch { return null; }
            },
            popGpioEdges(): Array<{ pin: number; high: boolean; cycle: number; kind: number }> {
                const out: Array<{ pin: number; high: boolean; cycle: number }> = [];
                try {
                    const m = self.mod;
                    const pop = m?._picoemu_gpio_edge_pop;
                    if (typeof pop !== 'function') return out;
                    const maskFn = m._picoemu_gpio_edge_mask;
                    const highFn = m._picoemu_gpio_edge_high;
                    const cycleFn = m._picoemu_gpio_edge_cycle;
                    const kindFn = m._picoemu_gpio_edge_kind;
                    let guard = 0;
                    while (guard++ < 20000 && pop()) {
                        const mask = Number(maskFn()) >>> 0;
                        const high = Number(highFn()) >>> 0;
                        const cycle = Number(cycleFn()) || 0;
                        const kind = typeof kindFn === 'function' ? (Number(kindFn()) || 0) : 0;
                        for (let b = 0; b < 32; b++) {
                            if ((mask >>> b) & 1) out.push({ pin: b, high: ((high >>> b) & 1) === 1, cycle, kind });
                        }
                    }
                } catch { /* edge replay never breaks the tick */ }
                return out;
            },
            setGpioInput(pinId: string, high: boolean): void {
                try {
                    const n = self.gpioIndex(pinId);
                    if (n < 0) return;
                    // ── IN-LATCH injection ────────────────────────────────────
                    // The guest-visible IN latch is what digitalRead()/
                    // attachInterrupt() sample; the OUT latch is NOT it.
                    // `_picoemu_set_gpio` writes the OUT latch only
                    // (engine gpio.c: gpio_set_pin -> gpio_state.gpio_out),
                    // so every external level was invisible to the guest
                    // (stuck-at-HIGH inputs).
                    //
                    // Preferred route: the owner's direct export
                    // `_picoemu_set_gpio_input` (patches/
                    // pico-in-latch-inject.patch). Only present in engine
                    // builds newer than the 2026-10-20 snapshot.
                    const direct = self.mod?._picoemu_set_gpio_input;
                    if (typeof direct === 'function') {
                        direct.call(self.mod, n, high ? 1 : 0);
                        return;
                    }
                    // Fallback (2026-10-20 build): the engine's devtools
                    // script path reaches the same C function —
                    // `_picoemu_script_load` -> script_init/script_poll ->
                    // gpio_set_input_pin(pin, value) (engine devtools.c:696).
                    // Script line format (engine devtools.c sscanf):
                    //   "<ms>ms: gpio<pin> <level>"   (e.g. "0ms: gpio7 0")
                    // Events fire on the next 1024-instruction poll, so the
                    // level lands within a few microseconds of guest time.
                    self.injectGpioInputLevel(n, high);
                } catch { /* ignore */ }
            },
            // ADC sampler (GP26/27/28 → ADC0/1/2): volts → raw level pushed
            // through the engine's ADC pin override when the package
            // exposes one (pico-emu has no ADC inject — returns NaN so the
            // base falls back to pinStates voltage for analog widgets).
            readAnalog(_ref: string): number {
                return NaN;
            },
            close(): void {
                try { self.stopBleHci(); } catch { /* ignore */ }
                try { self.stopNetLink(); } catch { /* ignore */ }
                self.mod = null;
            },
            resetEngine(): void {
                try { self.mod?._picoemu_reset?.(); self.applySpiMirrorProvenance(); } catch { /* ignore */ }
            },
        };
    }

    /** Chip variant for `_picoemu_set_chip`: explicit `chip` attr
     *  (name or id) wins, else the boards-registry family chip
     *  (rp2350/pico_2_w/pico_2_eth=1 rp2350a, rp2354b=4, rp2040/pico_w=0),
     *  else the same type tokens the arch/net detection uses. */
    private resolveChipVariant(): number {
        const opt = String(this.chipOpt || '').trim().toLowerCase();
        const named: Record<string, number> = {
            rp2040: PICO_CHIP_RP2040, rp2350a: PICO_CHIP_RP2350A,
            rp2350b: PICO_CHIP_RP2350B, rp2354a: PICO_CHIP_RP2354A,
            rp2354b: PICO_CHIP_RP2354B, '2350a': PICO_CHIP_RP2350A,
            '2350b': PICO_CHIP_RP2350B, '2354a': PICO_CHIP_RP2354A,
            '2354b': PICO_CHIP_RP2354B,
        };
        if (opt in named) return named[opt];
        if (/^\d$/.test(opt)) {
            const n = Number(opt);
            if (n >= PICO_CHIP_RP2040 && n <= PICO_CHIP_RP2354B) return n;
        }
        try {
            const fam = matchBoardFamily(this.boardTypeStr);
            if (typeof fam.chip === 'number') return fam.chip;
        } catch { /* fall through to type tokens */ }
        const t = String(this.boardTypeStr || '').toLowerCase();
        if (/2354b|clintech/.test(t)) return PICO_CHIP_RP2354B;
        if (/2354a/.test(t)) return PICO_CHIP_RP2354A;
        if (/rp2350b/.test(t)) return PICO_CHIP_RP2350B;
        if (/pico-?2|rp2350|2350/.test(t)) return PICO_CHIP_RP2350A;
        return PICO_CHIP_RP2040;
    }

    /** Record + apply the chip variant. The engine default is rp2350b
     *  even on RP2040/Pico 2 boots (membus.c), so this must run on every
     *  boot path right after `_picoemu_init` (init does not reset the
     *  variant; guests read SYSINFO_PACKAGE_SEL at runtime). */
    private applyPicoChip(): void {
        try {
            try {
                const battrs: any = this.compAttrById?.get?.(this.boardId) || {};
                if (!this.chipOpt && battrs?.chip != null && String(battrs.chip).trim()) {
                    this.chipOpt = String(battrs.chip).trim().toLowerCase();
                }
            } catch { /* attrs never break boot */ }
            this.chipVariant = this.resolveChipVariant();
            if (this.mod && typeof this.mod._picoemu_set_chip === 'function') {
                this.mod._picoemu_set_chip(this.chipVariant);
            }
        } catch { /* chip select never breaks boot */ }
    }

    /** QSPI PSRAM size (`_picoemu_psram_set_size`, engine FEATURES 'QSPI
     *  devices': backing RAM at XIP 0x11000000 on CS1, sized in MB,
     *  0 = none). Opt-in board attr `psram` (MB; the RP2354B board
     *  definition exposes 2/4/8/16 in BoardConfigModal); options path is
     *  deriveOpts, board attrs are the fallback (applyPicoChip pattern).
     *  Runs right after `_picoemu_init` on every boot path, before the
     *  firmware load. The engine call happens ONLY when the attr
     *  resolves > 0 — absent/0 keeps the engine default (no PSRAM), so
     *  existing boards boot byte-for-byte as before. */
    private applyPicoPsram(): void {
        try {
            let raw = this.psramOpt;
            if (!raw) {
                const battrs: any = this.compAttrById?.get?.(this.boardId) || {};
                if (battrs?.psram != null) raw = String(battrs.psram).trim();
                else if (battrs?.psramMb != null) raw = String(battrs.psramMb).trim();
            }
            const mb = parsePicoPsramMb(raw);
            if (mb <= 0) return;
            if (this.mod && typeof this.mod._picoemu_psram_set_size === 'function') {
                this.mod._picoemu_psram_set_size(mb);
            }
        } catch { /* PSRAM select never breaks boot */ }
    }

    /** Secure boot (`_picoemu_set_secure_boot(enabled, otp_hex)`, engine
     *  FEATURES 'Security blocks'; native CLI `-secure-boot` /
     *  `-otp-pubkey-hash <hex64>`): board attrs `secureBoot=1` + optional
     *  `secureBootOtpPubkeyHash=<64 hex>`. The verification gate runs
     *  INSIDE the engine UF2/ELF load (picobin HASH_DEF/SIGNATURE check;
     *  failure makes the load return -1), so this runs after
     *  `_picoemu_init` and before any load — same sites as applyPicoChip.
     *  Default OFF: with no attr the call is skipped entirely and the
     *  engine leaves unsigned images booting exactly as before. A valid
     *  OTP hash alone also enables (CLI parity); the hash pointer is
     *  passed only when valid hex64, else NULL (0) with no OTP binding. */
    private applyPicoSecureBoot(): void {
        try {
            let sbRaw = this.secureBootOpt;
            let hashRaw = this.secureBootOtpOpt;
            if (!sbRaw || !hashRaw) {
                const battrs: any = this.compAttrById?.get?.(this.boardId) || {};
                if (!sbRaw && battrs?.secureBoot != null) sbRaw = String(battrs.secureBoot).trim().toLowerCase();
                if (!hashRaw && battrs?.secureBootOtpPubkeyHash != null) hashRaw = String(battrs.secureBootOtpPubkeyHash).trim();
            }
            const req = picoSecureBootRequest(sbRaw, hashRaw);
            this.secureBootActive = req.enabled;
            this.secureBootLastPublished = '';
            if (!req.enabled) return;
            const m = this.mod as any;
            if (!m || typeof m._picoemu_set_secure_boot !== 'function') return;
            if (!req.otpHex) {
                m._picoemu_set_secure_boot(1, 0);
                return;
            }
            const p = m._malloc(req.otpHex.length + 1);
            try {
                m.HEAPU8.set(new TextEncoder().encode(req.otpHex + '\0'), p);
                m._picoemu_set_secure_boot(1, p);
            } finally { try { m._free(p); } catch { /* ignore */ } }
        } catch { /* secure boot select never breaks boot */ }
    }

    /** SPI mirror provenance: browser-pack firmware gets the engine-side
     *  byte reversal (`_picoemu_spimirror_set_byte_reverse(1)`), backend
     *  firmware stays verbatim (0). The engine clears the flag in
     *  `spimirror_reset()` (via `_picoemu_reset()` / sdd reset), so every
     *  runner reset site calls this AFTER `_picoemu_reset()`. */
    private applySpiMirrorProvenance(): void {
        try {
            const fn = this.mod?._picoemu_spimirror_set_byte_reverse;
            if (typeof fn !== 'function') return;
            fn.call(this.mod, this.spiByteReverse ? 1 : 0);
        } catch { /* provenance never breaks boot */ }
    }

    private resolveArch(u8: Uint8Array | null): number {
        const opt = String(this.archOpt || '').toLowerCase();
        if (opt === 'm0' || opt === 'rp2040' || opt === '0') return PICO_ARCH_M0;
        if (opt === 'm33' || opt === 'arm' || opt === '2') return PICO_ARCH_M33;
        if (opt === 'rv32' || opt === 'riscv' || opt === 'risc-v' || opt === '1') return PICO_ARCH_RV32;
        if (u8 && u8.length >= 32) {
            const fam = (u8[28] | (u8[29] << 8) | (u8[30] << 16) | (u8[31] << 24)) >>> 0;
            if (fam in UF2_FAMILY_ARCH) return UF2_FAMILY_ARCH[fam];
        }
        return this.isPico2 ? PICO_ARCH_M33 : PICO_ARCH_M0;
    }

    /** Guest clock in MHz for _picoemu_set_clock. Opt-in board attr
     *  `tickMHz` (integer 1–250, mirrors the engine web-UI clock
     *  dropdown) wins; otherwise `fallback` when given, else the arch
     *  default (200 RP2040 / 150 RP2350 — toolchain truth: arduino-cli
     *  6.x builds option-less rpipico at 200MHz and rpipico2 at 150MHz
     *  — first `freq` menu item — and the core reconfigures the PLL to
     *  F_CPU at boot (cores/rp2040/main.cpp:92-114), while engine
     *  timing follows ONLY set_clock (cpu.c timing_config), so the
     *  runner must carry the F_CPU rate). Absent/invalid attr leaves
     *  the default untouched. */
    private resolvePicoClockMHz(fallback?: number): number {
        try {
            const v = Number(String(this.tickMHzOpt || '').trim());
            if (Number.isFinite(v) && v >= 1 && v <= 250) return Math.max(1, Math.floor(v));
        } catch { /* fall through to default */ }
        if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
        return this.arch === PICO_ARCH_M0 ? 200 : 150;
    }

    /** Record + apply the guest clock (see resolvePicoClockMHz). The
     *  engine honors it for guest timing: retired cycles convert to
     *  timer/RTC/TIMER1 microseconds via cycles_per_us and SysTick
     *  counts raw cycles (src/cpu.c timing_tick); the PWM readback
     *  derives sysclk from it (src/pwm.c:182); RV32 CLINT re-latches
     *  (src/picoemu_wasm.c picoemu_set_clock). Load-bearing, not
     *  cosmetic: picoemu_init resets the clock to 1MHz (fast-forward
     *  default), so without this call guest timers would run 200x fast
     *  on M0 (150x on M33).
     *  picoClockMHz doubles as the sim-time divisor below. */
    private applyPicoClock(fallback?: number): void {
        try {
            const mhz = this.resolvePicoClockMHz(fallback);
            this.picoClockMHz = mhz;
            try { console.log('[PicoRunner CRUMB] applyPicoClock mhz=', mhz, 'hasSetClock=', typeof this.mod?._picoemu_set_clock); } catch {}
            try { this.mod?._picoemu_set_clock?.(mhz); } catch { /* older builds */ }
        } catch { /* clock never breaks boot */ }
    }

    private loadImage(u8: Uint8Array): void {
        // UF2 magic is 'UF2\n' = 55 46 32 0A (NOT 55 46 44 32 = 'UFD2';
        // probed live: every backend UF2 starts 55 46 32 0A and the old
        // check misrouted all Arduino UF2 builds into the ELF loader).
        const looksUf2 = u8.length >= 512 && u8[0] === 0x55 && u8[1] === 0x46 && u8[2] === 0x32 && u8[3] === 0x0a;
        const ptr = this.mod._malloc(u8.length);
        this.mod.HEAPU8.set(u8, ptr);
        let loadRet = 0;
        try {
            loadRet = Number(looksUf2 ? this.mod._picoemu_load_uf2(ptr, u8.length) : this.mod._picoemu_load_elf(ptr, u8.length)) || 0;
        } finally {
            this.mod._free(ptr);
        }
        // Secure-boot verdict, read AFTER the load attempt (the gate runs
        // inside the engine load; refusal returns -1): publish it so a
        // refused boot is visible in telemetry/console, never silent.
        // Covers every path — loadImage is the single funnel (direct,
        // fixed-firmware, and bootMicroPython all load through here).
        let refused = false;
        try { refused = this.publishSecureBootStatus(loadRet) === true; } catch { /* status never breaks boot */ }
        if (refused) {
            // Engine gate refused this image (loadRet -1): the loader has
            // already populated flash, so resetting here would boot the
            // refused guest. Stay dead (stepBudget guard) — the warning +
            // board state above are the visible refusal, never silent.
            this.secureBootRefusedBoot = true;
            return;
        }
        this.mod._picoemu_reset();
        // Engine cleared SPI provenance on this load/reset — re-apply
        // from the compile-source flag (browser=1, backend=verbatim).
        this.applySpiMirrorProvenance();
    }

    private async bootMicroPython(): Promise<void> {
        try {
            const url = this.arch === PICO_ARCH_M0 ? MICROPYTHON_RP2040_URL : MICROPYTHON_RP2350_URL;
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const buf = new Uint8Array(await res.arrayBuffer());
            this.loadImage(buf);
            this.isMicroPython = true;
            // MicroPython USB-CDC timing is validated at 125MHz (engine
            // harness proof); the generic 150MHz M33 clock leaves the
            // M33 image silent. An explicit tickMHz attr still wins
            // (opt-in), otherwise the validated 125 stands.
            try { this.applyPicoClock(125); } catch { /* ignore */ }
        } catch (e) {
            console.warn('[PicoRunner] MicroPython base UF2 unavailable:', e);
        }
    }

    private startPythonInject(): void {
        // Chunked exec() injection: the REPL line buffer cannot swallow a
        // 1.1KB one-liner (observed: full echo, zero execution), so the
        // script rides sequential short exec('...') lines sharing __main__
        // globals — imports/i2c state persist across them. Cuts only at
        // blank lines or between zero-indent lines, so try/while blocks
        // never split (generated scripts keep blocks blank-free and small).
        // Single Ctrl-C prefix aborts strays; a cut line is a SyntaxError
        // and the next retry retypes cleanly (self-healing).
        try {
            const script = this.pyScript.replace(/\r\n/g, '\n');
            const chunks = chunkExecLines(script, 150);
            this.pyQueue = `\x03${chunks.map((c) => `exec('${c}')\r\n`).join('')}`;
            this.pyQueuePos = 0;
            this.pyOutputSeen = false;
            this.pyInjected = true;
        } catch { /* retry next tick */ }
    }


    private lastGpioOut = 0;
    private lastCyw43Led: boolean | null = null;

    /** Board-to-board GPIO fan-out (mirrors the ESP32/F1 override).
     *
     * The base runner has NO board→board propagation: publishGpio only
     * fans a driven level out to COMPONENT pins. Without this override a
     * wire between two pins of the SAME board (the classic
     * GP12→GP13 loopback an EXTI/ISR cell needs) is electrically dead —
     * the guest's own output never reaches its input latch, so the ISR
     * count stays 0 even though the engine's IN-latch injection works.
     *
     * Output-vs-output is a short: a target pin the firmware drives as an
     * output is skipped (the engine's OE mask says so).
     */
    /** Fine-slice + edge-replay gate (single predicate shared by the engine
     * adapter's needsFineEdgeReplay and suppressSampledOutput below). */
    fineReplayWanted(): boolean {
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any).onPulseReceived === 'function'
                    || typeof (inst as any).onOneWireReset === 'function'
                    || typeof (inst as any).onOnewireReset === 'function'
                    // DHT22: guest-timed ack/bit pulses (30/80/50us) only
                    // exist in the edge ring; the model exposes
                    // isTransactionActive() for exactly this gate. Presence
                    // (not current activity) must gate: between library
                    // reads the model is IDLE and coarse sampling quantizes
                    // the wake LOW start stamp, intermittently rejecting
                    // valid 18ms wakes.
                    || typeof (inst as any).isTransactionActive === 'function'
                    // I2S mics (INMP441/SPH0645 drive SD on SCK edges) and
                    // I2S outputs (MAX98357/PCM5102 decoded by the BCK tap)
                    // need per-edge replay, not levels.
                    || /inmp441|sph0645|max98357|pcm5102/i.test(String((inst as any).type || ''))
                    // TM1637 bit-bang frames fit inside one coarse tick.
                    || /tm1637/i.test(String((inst as any).type || ''))
                    // Parallel HD44780 LCDs decode GPIO strobes (RS/E/D4-D7)
                    // that collapse in a coarse tick.
                    || /^openhw-lcd(1602|2004)$/i.test(String((inst as any).type || ''))
                    // Dynamically injected custom components (MCP
                    // createComponent / Creator / ZIP upload) decode
                    // GPIO edges in onPinStateChange (e.g. bit-banged
                    // 74HC595 SRCLK at 200us pulses collapse in one
                    // coarse tick) — same fine-replay requirement.
                    || (inst as any).constructor?.__openhwCustomInjected) return true;
            }
        } catch { /* no instances yet */ }
        return false;
    }

    /** While fine replay is active it is the authoritative SIO-edge stream:
     * sampled-level publishes from the OUTPUT-half poll interleave stale
     * tick-boundary snapshots between replayed edges and corrupt
     * edge-sensitive decodes (observed: HD44780 parallel LCD RS sampling
     * flipped by sampler publishes). Peripheral-driven pads (SPI/UART/PWM)
     * are not SIO writes and never enter the ring; their consumers use
     * dedicated taps, so suppressing the sampler here is safe. */
    protected override suppressSampledOutput(_pinId: string): boolean {
        return this.fineReplayWanted();
    }

    protected override publishGpio(pinId: string, isHigh: boolean, analogV?: number, stampOverride?: number, edgeKind?: number): void {
        try { super.publishGpio(pinId, isHigh, analogV, stampOverride, edgeKind); } catch { /* never break propagation */ }
        // SPI frame index resets on CS assert (active-low) publishes.
        try { if (!isHigh && this.spiCsBoardPins.has(pinId)) this.spiFrameIdx = 0; } catch { /* ignore */ }

        // I2S output tap: decode BCK/WS/DATA pin-edge streams (PIO-generated
        // I2S, RP2040 has no hardware I2S block) into frames for models
        // speaking onI2SFrame (MAX98357/PCM5102). Rising BCK samples WS+DATA;
        // WS transitions frame the sample (MSB-first, sign-extended int32).
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2SFrame !== 'function') continue;
                const id = String((inst as any)?.id || '');
                let tap = this.i2sTap.get(id);
                if (!tap) {
                    const findPin = (...names: string[]) => {
                        for (const nm of names) {
                            try { const bp = this.boardPinForComponentPin(id, nm); if (bp) return bp; } catch { /* ignore */ }
                        }
                        return '';
                    };
                    const bckPin = findPin('BCLK', 'BCK');
                    const wsPin = findPin('LRC', 'LCK', 'WS', 'LRCL', 'LRCK');
                    const dinPin = findPin('DIN', 'SD', 'DOUT');
                    if (!bckPin || !wsPin || !dinPin) continue;
                    tap = { bckPin, wsPin, dinPin, lastBck: false, ws: false, shift: 0, bits: 0 };
                    this.i2sTap.set(id, tap);
                }
                if (pinId !== tap.bckPin) continue;
                const rising = !!isHigh && !tap.lastBck;
                tap.lastBck = !!isHigh;
                if (!rising) continue;
                const wsNow = !!(this.pinStates as any)?.[tap.wsPin];
                const din = !!(this.pinStates as any)?.[tap.dinPin];
                if (wsNow !== tap.ws) {
                    if (tap.bits > 0) {
                        const n = Math.min(32, tap.bits);
                        const sample = n >= 32 ? (tap.shift | 0) : ((tap.shift << (32 - n)) | 0);
                        try { (inst as any).onI2SFrame(tap.ws ? 1 : 0, sample, n); } catch { /* one frame never breaks the tap */ }
                    }
                    tap.ws = wsNow;
                    tap.shift = 0;
                    tap.bits = 0;
                }
                tap.shift = ((tap.shift << 1) | (din ? 1 : 0)) >>> 0;
                tap.bits++;
            }
        } catch { /* I2S tap never breaks propagation */ }
        try {
            const src = this.gpioIndex(pinId);
            if (src < 0) return;
            let net: number | undefined;
            for (const cand of [`${this.boardId}:GP${src}`, `${this.boardId}:GPIO${src}`,
                `${this.boardId}:${src}`, `${this.boardId}:D${src}`]) {
                const v = this.pinToNet.get(cand);
                if (v !== undefined) { net = v; break; }
            }
            if (net === undefined) return;
            for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                const bPin = node.slice(sep + 1);
                if (!bPin) continue;
                const tgt = this.gpioIndex(bPin);
                if (tgt < 0 || tgt === src) continue;
                try {
                    // Firmware drives it → output wins (a short otherwise).
                    const s = this.engine.sampleGpioOut?.(bPin);
                    if (s && s.driving) continue;
                } catch { /* unknown drive: source wins */ }
                try { this.engine.setGpioInput?.(bPin, !!isHigh); } catch { /* ignore */ }
            }
        } catch { /* board fan-out never breaks the tick */ }
    }

    /** Guest-visible IN-latch levels injected so far (pin index → 0/1).
     *  Used by the script-path fallback in setGpioInput. */
    private gpioInLevels = new Map<number, number>();

    /**
     * Inject a level into the guest-visible IN latch through the engine's
     * devtools script path (the only exported route to `gpio_set_input_pin`
     * in the 2026-10-20 engine build; the owner's direct export
     * `_picoemu_set_gpio_input` is preferred when present).
     *
     * Engine side (pico-emu): `_picoemu_script_load` writes the text to
     * /script.txt and `script_init` parses lines of the form
     *     "<ms>ms: gpio<pin> <level>"
     * (devtools.c sscanf "%ums: %31s %255[^\n]"), and `script_poll` fires
     * each event through `gpio_set_input_pin(pin, value)` — the IN latch
     * the guest samples, with edge/IRQ detection.
     *
     * The whole map is rewritten on every change so several pins keep
     * their levels (the engine holds one script at a time). Re-injecting
     * an unchanged level is edge-free (old == new effective level).
     */
    private injectGpioInputLevel(pin: number, high: boolean): void {
        const level = high ? 1 : 0;
        if (this.gpioInLevels.get(pin) === level) return;
        this.gpioInLevels.set(pin, level);
        try {
            const m = this.mod;
            const load = m?._picoemu_script_load;
            if (typeof load !== 'function') return;
            const lines: string[] = [];
            for (const [p, lv] of this.gpioInLevels) lines.push(`0ms: gpio${p} ${lv}`);
            if (!lines.length) return;
            const bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
            const ptr = m._malloc(bytes.length);
            if (!ptr) return;
            m.HEAPU8.set(bytes, ptr);
            load.call(m, ptr, bytes.length);
            m._free(ptr);
        } catch { /* ignore */ }
    }

    /** Board pin label → GPIO index (GPn, Dn/An aliases, bare n).
     *  Header pins cap at GP28; QFN-80 silicon (rp2350b/rp2354b, chip
     *  2/4) additionally exposes GP29–GP47 to firmware pins. */
    public gpioIndex(pinId: string): number {
        const raw = String(pinId || '').toUpperCase();
        let m = raw.match(/^GP(?:IO)?(\d{1,2})$/);
        if (m) {
            const n = Number(m[1]);
            if (n <= 28) return n;
            const isB = this.chipVariant === PICO_CHIP_RP2350B
                || this.chipVariant === PICO_CHIP_RP2354B
                || this.resolveChipVariant() === PICO_CHIP_RP2350B
                || this.resolveChipVariant() === PICO_CHIP_RP2354B;
            return isB && n <= 47 ? n : -1;
        }
        m = raw.match(/^D(\d{1,2})$/);
        if (m) {
            const d = Number(m[1]);
            // Arduino-pico mapping: D0..D21 → GP0..GP21 (D22+ unmapped here).
            return d <= 21 ? d : -1;
        }
        m = raw.match(/^A([0-5])$/);
        if (m) return [20, 21, 26, 27, 28, 22][Number(m[1])] ?? -1;
        if (/^\d{1,2}$/.test(raw)) return Number(raw) <= 28 ? Number(raw) : -1;
        return -1;
    }
    private pollGpio(): void {
        // Legacy whole-port publisher — superseded by pollGpioBidirectional
        // → sampleGpioOut (direction-gated via OE, per-pin). Kept only for
        // the onboard LED state mirror (the shell's builtInLed dot is
        // not a wire net, so the base poll never touches it).
        try {
            // W boards (Pico W / Pico 2 W, netWifi): the onboard LED is
            // CYW43 chip GPIO0 (WL_GPIO0), NOT RP2040/RP2350 GP25 — poll
            // the engine's CYW43 GPIO-out state (bit0) into the same
            // builtInLed state the board view renders.
            if (this.netWifi) {
                const fn = this.mod?._picoemu_cyw43_gpio_out;
                if (typeof fn === 'function') {
                    const led = !!((Number(fn.call(this.mod)) || 0) & 1);
                    if (led !== this.lastCyw43Led) {
                        this.lastCyw43Led = led;
                        const ledInst = this.instances.get(this.boardId);
                        try { (ledInst as any)?.setState?.({ builtInLed: led }); } catch { /* ignore */ }
                    }
                }
                return;
            }
            const out = Number(this.mod?._picoemu_get_gpio_out?.()) || 0;
            const changed = (out ^ this.lastGpioOut) >>> 0;
            this.lastGpioOut = out;
            // Onboard LED is GP25 (bare Pico / Pico 2 / RP2354B boards).
            if ((changed >> 25) & 1) {
                const ledInst = this.instances.get(this.boardId);
                try { (ledInst as any)?.setState?.({ builtInLed: !!((out >> 25) & 1) }); } catch { /* ignore */ }
            }
        } catch { /* GPIO poll never breaks the tick */ }
    }

    protected budgetForDelta(deltaMs: number): number {
        // 1x-real-time per ARCH clock (M0 200 / M33 150 / tickMHz opt-in):
        // same code on different silicon must advance the same virtual ms.
        // A single flat budget made M33 boards lag M0 boards (~84 vs ~109).
        return Math.floor(deltaMs * 1000 * this.resolvePicoClockMHz() * this.speed);
    }

    /** Board steps per microsecond: active guest clock (200 RP2040 /
     *  150 RP2350 / tickMHz opt-in). Same override shape as F1/F4.
     *  NOTE the simCycleCount domain counts _picoemu_step returns, which
     *  are core-0 *instructions*, not cycles (docs/PICOEMU.md:
     *  "Execute up to N instructions; returns count run";
     *  src/picoemu_wasm.c returns `total`, plus WFI fast-forward chunks
     *  counted in cycle units, so the return even mixes units). This
     *  divisor therefore yields instruction-time (≈ cycle-time: modeled
     *  per-instruction costs average ~1 cycle, see cpu.c
     *  timing_instruction_cycles) — the honest available measure.
     *  NO engine-cycle override: _picoemu_cycle_count reads
     *  global_cycle_count, which advances ONLY while the irq-latency
     *  profiler runs (cpu.c:1610-1611 gated on irq_latency_enabled,
     *  default 0 in devtools.c:925; the runner never starts it), so it
     *  is 0 on every M0/M33 run; on RV32 it counts exactly 1/retired
     *  step, i.e. numerically identical to this domain anyway. Base
     *  instruction-time stands — no fabricated clocks. (Ungated-counter
     *  engine ask: vendor/emulator-hook-specs/pico-emu.md P2.) */
    protected override cyclesPerMicrosecond(): number {
        try {
            const m = Math.floor(Number(this.picoClockMHz) || 0);
            if (m >= 1 && m <= 1000) return m;
        } catch { /* fall through */ }
        return this.arch === PICO_ARCH_M0 ? 200 : 150;
    }

    protected maxBudgetPerTick(): number {
        // Speed-aware cap: a flat 2.5M bound the 8ms tick at 2x on M0
        // (budget 8ms*200MHz*2 = 3.2M > 2.5M), silently capping pace at
        // 1.5625x (measured delay trueRate ~1.55 at the 2x setting).
        // Scale with the tick budget; the pace governor still bounds
        // sustained guest time to speed x wall.
        const tickBudget = this.budgetForDelta(this.tickIntervalMs());
        return Math.max(2_500_000, Math.min(12_000_000, Math.floor(tickBudget * 1.25)));
    }
}
