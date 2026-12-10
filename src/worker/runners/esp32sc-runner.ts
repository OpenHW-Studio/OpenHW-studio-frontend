/**
 * esp32sc-runner.ts — classic ESP32 DevKit board runner over the esp32sim
 * (xtensa LX6) WASM, driven through the direct WASM ABI proven by
 * `sperte/esp32sim/wasm/openhw-probe/{boot,bridge,components}-proof.mjs`.
 *
 * WHY A SECOND ESP32 RUNNER: `openhw-esp32` stays on esp32-emu (SAB worker
 * split mode). This board runs the SAME compiled Arduino merged-bin on a
 * different engine so the two can be A/B'd in the browser. Both runners are
 * isolated instances; no shared engine state.
 *
 * ENGINE RESOLUTION: there is no JS glue to import — esp32sim's WASM is
 * instantiated here from `/wasm/esp32sim-bridge.wasm` (byte-identical to
 * `src/engines/esp32sim/esp32sim-bridge.wasm` and the vendor mirror). The
 * pinned rebuilt bridge (sha256
 * 1ea7e4e977db57c482a5cb23f4feeaa02ec9d78f3710657ae8e793a0286d218e) adds
 * controller-framed I2C/SPI transaction exports to the artifact the clone's
 * boot/component proofs use for all four chips. Each chip
 * loads its OWN mask ROM from `/firmware/<chip>_rom.elf`. When esp32sim
 * becomes an npm package only these fetch pairs move; the runner ABI calls
 * and family registration stay put.
 *
 * CHIPS: classic esp32 (unchanged, board arg 'esp32'), ESP32-S3 ('none'),
 * ESP32-C3 ('esp32c3') and ESP32-C6 ('esp32c6'). Selection comes from the
 * board type / chip attr via `execute.ts`; classic remains the default.
 *
 * FIRMWARE CONTRACT: boardHexMap carries base64 of the backend's
 * `<sketch>.ino.merged.bin` — a full 4 MB flash image (bootloader@0x1000,
 * partitions@0x8000, app@0x10000). It is loaded with `esp32sim_load(kind=5)`
 * after the mask ROM (`kind=0`). Intel HEX text (compiler `hex` artifact) is
 * parsed into the same flat image. MicroPython is NOT bridged here.
 *
 * PROVEN / NOT PROVEN (see boards-registry family `esp32sc`):
 *   PROVEN  boot to setup()/loop(), guest serial TX, guest millis()/delay().
 *   PROVEN  classic `esp32sim_new_bridge` now creates the machine; all 17
 *           bridge exports are reachable. The runner drives GPIO readback /
 *           input, controller-framed I2C + SPI transactions (real START/STOP
 *           and RW, no byte-pattern guessing), ADC source and I2S PCM through
 *           those exports and feeds the shared bus bridges (`bus-bridge.ts`)
 *           from host-captured guest traffic.
 *   GAP     no bridge for one-wire/RMT (DS18B20, DHT22, NeoPixel) or camera;
 *           those cells stay explicitly skipped.
 *   BLE     opt-in built-in virtual controller (board attrs ble:1, bleElfUrl,
 *           bleNearby, bleConnect): the runner installs the VHCI hooks from a
 *           symbol-only ELF that matches the bundled firmware. Forwarded HCI
 *           is opt-in too: `bleForwardMode` (1 external, 2 Bluedroid compat)
 *           plus `bleHciRelayUrl` (a ws:// endpoint speaking one H4 packet per
 *           binary frame, Bumble's ws-server framing). The same H4 path is
 *           reachable from the worker's ble-forward / ble-hci-rx /
 *           ble-hci-relay ops; no socket or extra WASM call exists when off.
 *   NETWORK  optional frame-level unified-gateway relay (ethernet relay ABI),
 *           OFF unless the board config carries gatewayUrl / gateway:1. With
 *           it off there is no socket, no poll and no extra WASM call.
 *           Board attr `wifiSta` (ssid=...,psk=...) instead joins the guest's
 *           OWN access point as a virtual station (gateway stays DHCP client);
 *           absent, the built-in AP path above is used. With `wifiSta` set,
 *           startGateway also sends the exact text token `AP_OWNER` on the
 *           gateway socket (queued pre-open via GatewayLink.sendText); the
 *           unified gateway accepts that exact string (hub.go) and yields
 *           DHCP/VN feed for the claimed guest AP before the guest's first
 *           ARP. Its ARP-snoop claim from 192.168.4.1 remains the fallback.
 *   THREAD   optional 802.15.4 relay (C6 only), OFF unless board attr
 *           `thread:1` (or `threadGatewayUrl`). Frames pump through the
 *           gateway's thread room as [channel][rssi i8][PSDU, no FCS] binary
 *           messages; injection uses esp32sim_radio154_receive_ch. The dumb
 *           Go thread room (ble_thread.go) forwards binary frames only and
 *           has no pending/control convention, so frame-pending is NOT a
 *           wire message: use the public `threadSetPending(shortAddr,
 *           pending)` method (esp32sim_radio154_set_pending, explicit calls
 *           only — pumpThread never calls it per frame), or the board attr
 *           `threadPending` (comma list of short addrs, `0x..` hex or
 *           decimal) applied once in startThread after socket setup.
 *           Default (attr unset/empty) = no ABI call, current behaviour.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import { createI2CBridge, createSPIBridge, collectI2CSlaveAddresses } from '../bus-bridge.ts';
import { GatewayLink, GATEWAY_DEFAULT_URL, resolveGatewayUrl } from '../net/gateway-link.ts';

const WASM_URL = '/wasm/esp32sim-bridge.wasm';
const MICROPYTHON_BASE_URL = '/firmware/micropython_esp32.bin';
/** Max cycles per esp32sim_run call. The worker entry uses the same 1 M slice. */
const RUN_SLICE = 1_000_000;

/**
 * Chip config for every board that shares this runner. The board argument is
 * the one proven by the clone's boot/component proofs:
 *   classic → 'esp32' (Xtensa LX6), S3 → 'none' (the bare-module factory),
 *   C3 → 'esp32c3', C6 → 'esp32c6'.
 * Each chip has its OWN mask ROM; mixing them fails before setup().
 * The runner ABI (GPIO/I2C/SPI/PWM/ADC/I2S bridge) is identical across chips.
 */
type Esp32ChipKey = 'esp32' | 'esp32s3' | 'esp32c3' | 'esp32c6';
interface Esp32ChipConfig {
  board: string;
  romUrl: string;
  flashMb: number;
  psramMb: number;
  cpuHz: number;
  family: string;
  /** GPIO numbers wired to ADC1/ADC2 on this chip (host potentiometer cells). */
  adcPins: number[];
}
const CHIP_CONFIG: Record<Esp32ChipKey, Esp32ChipConfig> = {
  esp32: {
    board: 'esp32', romUrl: '/firmware/esp32sc_rev300_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 240_000_000, family: 'esp32sc',
    adcPins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39],
  },
  esp32s3: {
    board: 'none', romUrl: '/firmware/esp32s3_rev0_rom.elf',
    flashMb: 4, psramMb: 2, cpuHz: 240_000_000, family: 'esp32s3',
    adcPins: Array.from({ length: 20 }, (_, i) => i + 1),
  },
  esp32c3: {
    board: 'esp32c3', romUrl: '/firmware/esp32c3_rev3_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 160_000_000, family: 'esp32c3',
    adcPins: Array.from({ length: 11 }, (_, i) => i),
  },
  esp32c6: {
    board: 'esp32c6', romUrl: '/firmware/esp32c6_rev0_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 160_000_000, family: 'esp32c6',
    adcPins: Array.from({ length: 8 }, (_, i) => i),
  },
};

/** The board type / chip attr chooses the engine chip. Classic stays the
 *  default so no existing esp32sc circuit or test changes behavior. */
function resolveChip(options: any): Esp32ChipKey {
  const raw = String(options?.chip || options?.boardType || '').toLowerCase();
  if (raw.includes('esp32s3') || raw === 's3') return 'esp32s3';
  if (raw.includes('esp32c3') || raw === 'c3') return 'esp32c3';
  if (raw.includes('esp32c6') || raw === 'c6') return 'esp32c6';
  return 'esp32';
}

/** Board attr `threadPending`: comma-separated short addresses (`0x..` hex
 *  or plain decimal) that have data pending at boot. Syntactically valid
 *  numbers are returned as-is (even >0xffff, so `threadSetPending` can
 *  report them as rc 2); empty/garbage tokens are ignored. */
export function parseThreadPendingAttr(raw: unknown): number[] {
    if (raw == null) return [];
    const out: number[] = [];
    for (const tok of String(raw).split(',')) {
        const t = tok.trim();
        if (!t) continue;
        if (/^0x[0-9a-fA-F]+$/i.test(t)) out.push(parseInt(t, 16));
        else if (/^\d+$/.test(t)) out.push(parseInt(t, 10));
    }
    return out;
}

function b64ToU8(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** Intel HEX → flat flash image (same parser as esp32-runner; record types
 *  00 data, 01 EOF, 02 ext segment, 04 ext linear). */
function intelHexToU8(text: string, size: number): Uint8Array {
    const out = new Uint8Array(size).fill(0xff);
    let base = 0;
    for (const line of text.split(/\r?\n/)) {
        const s = line.trim();
        if (!s.startsWith(':') || s.length < 11) continue;
        const n = parseInt(s.slice(1, 3), 16);
        const addr = parseInt(s.slice(3, 7), 16);
        const type = parseInt(s.slice(7, 9), 16);
        if (type === 0) {
            const at = base + addr;
            for (let i = 0; i < n; i++) {
                const v = parseInt(s.slice(9 + i * 2, 11 + i * 2), 16);
                if (at + i < size) out[at + i] = v;
            }
        } else if (type === 1) break;
        else if (type === 2) base = parseInt(s.slice(9, 13), 16) << 4;
        else if (type === 4) base = parseInt(s.slice(9, 13), 16) << 16;
    }
    return out;
}

/**
 * Minimal equivalent of esp32sim's `web/wasm/jit.mjs` host. The WASM module
 * imports exactly three env functions: host_jit_compile, host_jit_release and
 * host_log. JIT compilation failures are safe (return 0 → the engine
 * interprets that block), so this host never fails a boot.
 */
function createJitHost() {
    const free: number[] = [];
    const live = new Map<number, number>();
    let w: any = null;
    const stats = { compiled: 0, failed: 0, released: 0, compileMs: 0 };
    const imports = {
        host_jit_compile(ptr: number, len: number): number {
            const start = performance.now();
            try {
                const bytes = new Uint8Array(w.memory.buffer, ptr, len).slice();
                const module = new WebAssembly.Module(bytes);
                const instance = new WebAssembly.Instance(module, {
                    env: { memory: w.memory, table: w.__indirect_function_table },
                });
                const slot = free.length ? free.pop()! : w.__indirect_function_table.grow(1);
                w.__indirect_function_table.set(slot, (instance.exports as any).run);
                live.set(slot, len);
                stats.compiled++;
                return slot;
            } catch {
                stats.failed++;
                return 0;
            } finally {
                stats.compileMs += performance.now() - start;
            }
        },
        host_jit_release(slot: number): void {
            if (!live.has(slot)) return;
            live.delete(slot);
            try { w.__indirect_function_table.set(slot, null); } catch { /* ignore */ }
            free.push(slot);
            stats.released++;
        },
    };
    return {
        imports,
        stats,
        attach(instanceExports: any) { w = instanceExports; },
    };
}

export class Esp32ScRunner extends ArmRunnerBase {
    protected uartTxPins = ['1', 'D1', 'TX', 'TX0', 'GPIO1'];
    protected uartRxPins = ['3', 'D3', 'RX', 'RX0', 'GPIO3'];

    private w: any = null;              // WASM exports
    private emu = 0;                    // esp32sim emulator handle
    private jit = createJitHost();
    private txQueue: number[] = [];
    private logs: string[] = [];
    private boards: any[] = [];
    private bootRc = -1;
    private runRc = 0;
    private bootAt = 0;
    /** Diagnostic counters surfaced on request via console (worker side). */
    private outMessages = 0;
    private insnsAtBoot = 0;
    /** Which esp32sim chip this board boots. Set from board type/chip attr. */
    private chip: Esp32ChipKey = 'esp32';
    private pyScript = '';
    private isMicroPython = false;
    private pyPromptSeen = false;
    private pyUartTail = '';
    private pyPendingLines: string[] = [];
    private pyQueue = '';
    private pyQueuePos = 0;
    private pyWaitingPrompt = false;
    private pyInjectAttempts = 0;
    private pyLastPumpMs = 0;

    protected engine = this.makeEngine();

    private get cfg(): Esp32ChipConfig { return CHIP_CONFIG[this.chip] || CHIP_CONFIG.esp32; }

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { pyScript?: string; gatewayUrl?: string; sessionId?: string } = {},
    ) {
        // Telemetry-only wrapper: esp32sc's base simTimeMs is already guest
        // cycles ÷ 240 MHz, so just mirror it as `guestMs` on the state
        // message. No runner pacing is changed.
        const self: { runner?: Esp32ScRunner } = {};
        super(hexData, componentsDef, wiresDef, (state: any) => {
            if (state && state.type === 'state' && self.runner) {
                try {
                    const guestMs = Number(state.simTimeMs);
                    if (Number.isFinite(guestMs) && guestMs >= 0) {
                        state.perf = { ...(state.perf || {}), guestMs };
                    }
                } catch { /* telemetry never breaks the state channel */ }
            }
            onStateUpdate(state);
        }, options);
        self.runner = this;
        try { this.pyScript = String((options as any)?.pyScript || ''); } catch { this.pyScript = ''; }
        this.chip = resolveChip(options);
        this.firmwareElfBase64 = typeof (options as any)?.firmwareElf === 'string'
            ? (options as any).firmwareElf : '';
        try {
            for (const w of (wiresDef || [])) {
                const ends = [String((w as any)?.from || ''), String((w as any)?.to || '')];
                const boardEnd = ends.find((e) => e.startsWith(`${this.boardId}:`));
                const other = ends.find((e) => e !== boardEnd);
                if (!boardEnd || !other) continue;
                const otherPin = String(other.split(':')[1] || '');
                if (!/^(sda|scl)$/i.test(otherPin)) continue;
                const pin = this.pinNumber(boardEnd.split(':')[1]);
                if (pin >= 0) this.i2cBusPins.add(pin);
            }
        } catch { /* pin scan never breaks construction */ }
        try {
            for (const c of (componentsDef || [])) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), (c as any).attrs || {});
            }
            const o = options as any;
            if (o?.gatewayUrl) this.netGatewayUrl = String(o.gatewayUrl).trim();
            if (o?.sessionId) this.netRoom = String(o.sessionId).trim();
            if (typeof o?.onBleHciTx === 'function') this.bleHciTxHook = o.onBleHciTx;
        } catch { /* attrs snapshot never breaks construction */ }
        void this.boot(this.cfg.family);
    }

    /** Board GPIOs wired to a host I2C SDA/SCL line. I2C is open-drain: an
     *  unaddressed slave model reports 0 V on SDA, which must NOT be injected
     *  as a constant LOW into the guest — the classic ESP32 I2C peripheral
     *  refuses to enable when SCL/SDA read low, so Wire.begin() silently
     *  fails and no display/sensor traffic ever reaches the bridge. The
     *  shared base runner pushes every component pin voltage, so keep these
     *  two lines at their idle-HIGH pull-up level here. */
    private i2cBusPins = new Set<number>();

    private compAttrById = new Map<string, any>();
    /** Optional host-bus bridges (only when wired components claim a bus). */
    private i2cBridge: any = null;
    private spiBridge: any = null;
    private spiDcEntries: Array<{ inst: any; dcGpios: Set<number>; csGpios: Set<number> }> = [];
    private spiEdgeStash: Array<{ gpio: number; high: boolean }> = [];
    private spiDcCarry = false;
    private spiDcApplied: boolean | null = null;
    private i2cAddrs: number[] = [];
    private bridgeStats = { i2cWrites: 0, i2cReadBytes: 0, i2cTxns: 0, spiBytes: 0, spiTxns: 0, gpioEdges: 0, adcSets: 0, pcmFrames: 0, i2sFrames: 0 };
    /** Samples already published from the cumulative I2S TX snapshot. */
    private i2sFed = 0;
    /** Opt-in unified-gateway frame relay (never allocated when disabled). */
    private netLink: GatewayLink | null = null;
    private netRx: Uint8Array[] = [];
    private netUp = false;
    private netIp = '';
    private netRoom = '';
    private netGatewayUrl = '';
    private netFramesOut = 0;
    private netFramesIn = 0;

    /** Opt-in virtual BLE: install only when board attrs or compiled ELF ask for it. */
    private firmwareElfBase64 = '';
    private bleEnabled = false;
    private bleElfRc = -1;
    private bleNearbyRc = -1;
    private bleForwardRc = -1;
    private bleForward = 0;
    private bleConnectCmd = '';
    private bleConnectRc = -1;
    private bleLines: string[] = [];
    private bleConnectedLogged = false;
    /** Opt-in H4 relay. One binary WebSocket frame is one complete H4 packet,
     *  the same contract as the clone's `ble-hci-relay` worker op. Owned by the
     *  runner so both single-worker and board-worker boards use one path. */
    private bleRelay: WebSocket | null = null;
    private bleRelayUrl = '';
    private bleRelayState = 'off';
    private bleHciTxCount = 0;
    private bleHciRxCount = 0;
    private bleHciRxRejects = 0;
    /** H4 packets produced before the relay socket opens (boot is fast on C6). */
    private bleRelayQueue: Uint8Array[] = [];
    private bleRelayFrameLogs = 0;
    /** Parent/worker tap for H4 packets, used by the message router to publish
     *  `BLE_HCI_TX` to the page. Never installed for other boards. */
    private bleHciTxHook: ((data: ArrayBuffer) => void) | null = null;

    /** Opt-in Thread (802.15.4) relay to the gateway thread room. Only the bare
     *  C6 exports radio154; other chips never allocate it. Wire format per binary
     *  message: [channel u8][rssi i8][PSDU without FCS] (gateway forwards verbatim). */
    private threadWs: WebSocket | null = null;
    private threadEnabled = false;
    private threadUp = false;
    private threadUrl = '';
    private threadRoom = '';
    private threadOut = 0;
    private threadIn = 0;
    private threadRejects = 0;
    private threadQueue: Uint8Array[] = [];
    private threadRx: { ch: number; rssi: number; frame: Uint8Array }[] = [];
    /** Frame-pending telemetry for explicit `threadSetPending` calls only. */
    private threadPendingSet = 0;
    private threadPendingClear = 0;
    private threadPendingRejects = 0;
    private threadPendingLastRc = -1;
    private threadPendingLastAddr: number | null = null;
    private threadPendingLastPending: boolean | null = null;
    private threadPendingApplied = false;
    /** Text claim token sent for guest-AP (`wifiSta`) mode, '' when not sent. */
    private netApClaimToken = '';

    /** Opt-in virtual BLE controller. Needs a symbol-only ELF whose hook
     *  addresses match the firmware image; a different build would install
     *  hooks at wrong addresses, so the URL is explicit board config. */
    private async startBle(): Promise<void> {
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_ble_virtual !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const url = String(attrs.bleElfUrl || '').trim();
        let elf: Uint8Array | null = null;
        if (url) {
            let res: Response;
            try { res = await fetch(url); } catch (e) { console.warn('[Esp32ScRunner] BLE ELF fetch failed', String(e)); return; }
            if (!res.ok) { console.warn('[Esp32ScRunner] BLE ELF HTTP', res.status); return; }
            elf = new Uint8Array(await res.arrayBuffer());
        } else if (this.firmwareElfBase64) {
            try { elf = b64ToU8(this.firmwareElfBase64); } catch { return; }
        }
        if (!elf || !elf.length) return;
        this.bleElfRc = this.withBytes(elf, (p, n) => Number(w.esp32sim_ble_virtual(this.emu, p, n)) || 0) ?? -1;
        if (this.bleElfRc !== 0) {
            if (url) console.warn('[Esp32ScRunner] BLE ELF rejected', this.bleElfRc, this.logs.slice(-3));
            return;
        }
        this.bleEnabled = true;
        const nearby = String(attrs.bleNearby || '').trim();
        if (nearby && typeof w.esp32sim_ble_nearby === 'function') {
            this.bleNearbyRc = this.withText(nearby, (p, n) => Number(w.esp32sim_ble_nearby(this.emu, p, n)) || 0) ?? -1;
        }
        const rawBle = String(attrs.ble ?? '').trim().toLowerCase();
        const wantH4 = rawBle === 'virtual' || rawBle === 'virtual-worker' || rawBle === 'hci' || rawBle === '1' || rawBle === 'true' || rawBle === 'on';
        this.bleForward = Math.max(0, Math.min(2, Number(attrs.bleForwardMode ?? (wantH4 ? 2 : 0)) || 0));
        if (this.bleForward && typeof w.esp32sim_ble_forward_mode === 'function') {
            this.bleForwardRc = Number(w.esp32sim_ble_forward_mode(this.emu, this.bleForward)) || 0;
        }
        this.bleConnectCmd = String(attrs.bleConnect || '').trim();
        const relay = String(attrs.bleHciRelayUrl || '').trim();
        if (this.bleForward && relay) this.bleHciRelay(relay);
        this.publishBleState();
    }

    /** Worker op `ble-forward`: opt in/out of page-side H4 forwarding before boot.
     *  0 off, 1 external-only, 2 Bluedroid compatibility (same ABI as the clone). */
    public bleForward(mode: number): number {
        const w = this.w, m = Math.max(0, Math.min(2, Number(mode) || 0));
        if (!w || !this.emu || typeof w.esp32sim_ble_forward_mode !== 'function') return 1;
        const rc = Number(w.esp32sim_ble_forward_mode(this.emu, m)) || 0;
        if (rc === 0) this.bleForward = m;
        this.publishBleState();
        return rc;
    }

    /** Worker op `ble-hci-rx`: one complete H4 packet from the page controller. */
    public bleHciRx(data: ArrayBuffer | Uint8Array | number[]): number {
        const w = this.w;
        if (!w || !this.emu || !this.bleForward || typeof w.esp32sim_ble_hci_rx_push !== 'function') return 1;
        const bytes = data instanceof Uint8Array ? data
            : data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
        if (!bytes.length || bytes.length > 1024) { this.bleHciRxRejects++; return 1; }
        const rc = this.withBytes(bytes, (p, n) => Number(w.esp32sim_ble_hci_rx_push(this.emu, p, n)) || 0) ?? 1;
        if (rc !== 0 && this.bleHciRxRejects < 3) {
            console.warn('[Esp32ScRunner] BLE H4 push rejected', JSON.stringify({ rc, len: bytes.length, forward: this.bleForward }));
        }
        if (rc === 0) {
            this.bleHciRxCount++;
            if (this.bleHciRxCount === 1) {
                console.log('[Esp32ScRunner] BLE H4 host truth', JSON.stringify({
                    chip: this.chip, dir: 'relay-to-guest', hex: Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(''),
                    tx: this.bleHciTxCount, rx: this.bleHciRxCount, relay: this.bleRelayState,
                }));
            }
            this.publishBleState();
        } else this.bleHciRxRejects++;
        return rc;
    }

    /** Worker op `ble-hci-relay`: a ws:// endpoint that speaks one H4 packet per
     *  binary frame (Bumble's ws-server transport). An empty url disconnects. */
    public bleHciRelay(url: string): void {
        const target = String(url || '').trim();
        if (this.bleRelay) {
            const old = this.bleRelay;
            this.bleRelay = null;
            try { old.close(); } catch { /* ignore */ }
        }
        this.bleRelayUrl = target;
        if (!target) { this.bleRelayState = 'closed'; this.publishBleState(); return; }
        if (typeof WebSocket === 'undefined') { this.bleRelayState = 'unsupported'; return; }
        try {
            const ws = new WebSocket(target);
            ws.binaryType = 'arraybuffer';
            this.bleRelay = ws;
            this.bleRelayState = 'connecting';
            ws.onopen = () => {
                if (this.bleRelay !== ws) return;
                this.bleRelayState = 'open';
                const queued = this.bleRelayQueue.splice(0);
                for (const bytes of queued) { try { ws.send(bytes.buffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] BLE H4 relay', JSON.stringify({ url: target, queued: queued.length }));
                this.publishBleState();
            };
            ws.onclose = () => { if (this.bleRelay === ws) { this.bleRelay = null; this.bleRelayState = 'closed'; } this.publishBleState(); };
            ws.onerror = () => { if (this.bleRelay === ws) this.bleRelayState = 'error'; this.publishBleState(); };
            ws.onmessage = (e) => {
                // Bumble's ws-server sends binary frames. Workers normally
                // deliver ArrayBuffer because binaryType is set on open, but
                // accept a Blob too (some browser builds hand one over).
                try {
                    const d: any = e.data;
                    if (this.bleRelayFrameLogs < 3) {
                        this.bleRelayFrameLogs++;
                        console.log('[Esp32ScRunner] BLE relay frame', JSON.stringify({
                            kind: d?.constructor?.name || typeof d, byteLength: d?.byteLength ?? -1,
                        }));
                    }
                    if (d instanceof ArrayBuffer || d instanceof Uint8Array) this.bleHciRx(d);
                    else if (d && typeof d.arrayBuffer === 'function') {
                        void d.arrayBuffer().then((buf: ArrayBuffer) => this.bleHciRx(buf)).catch(() => { /* ignore */ });
                    }
                } catch (err) { console.warn('[Esp32ScRunner] BLE relay frame error', String(err)); }
            };
        } catch (e) {
            this.bleRelay = null;
            this.bleRelayState = 'error';
            console.warn('[Esp32ScRunner] BLE HCI relay failed', String(e));
        }
        this.publishBleState();
    }

    /** Drain complete H4 packets from the engine to the relay and the worker tap.
     *  Called only while forwarding is on, so a stock run pays no ABI call. */
    private pumpBleHci(): void {
        const w = this.w;
        if (!w || !this.emu || !this.bleForward || typeof w.esp32sim_ble_hci_take !== 'function') return;
        try {
            const n = Number(w.esp32sim_ble_hci_take(this.emu)) || 0;
            for (let i = 0; i < n; i++) {
                const p = Number(w.esp32sim_ble_hci_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_ble_hci_len(this.emu, i)) || 0;
                if (!p || !len || len > 1024) continue;
                const bytes = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
                const buf = bytes.buffer as ArrayBuffer;
                this.bleHciTxCount++;
                if (this.bleHciTxCount === 1) {
                    console.log('[Esp32ScRunner] BLE H4 host truth', JSON.stringify({
                        chip: this.chip, dir: 'guest-to-relay', hex: Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(''),
                        tx: this.bleHciTxCount, rx: this.bleHciRxCount, relay: this.bleRelayState,
                    }));
                }
                if (this.bleRelay && this.bleRelay.readyState === 1) {
                    try { this.bleRelay.send(buf); } catch { /* send never breaks the tick */ }
                } else if (this.bleRelay && this.bleRelayQueue.length < 64) {
                    // Socket still connecting: keep the earliest H4 commands.
                    this.bleRelayQueue.push(bytes);
                }
                if (this.bleHciTxHook) {
                    try { this.bleHciTxHook(buf.slice(0)); } catch { /* tap never breaks the tick */ }
                }
            }
        } catch { /* H4 tap never breaks the tick */ }
    }

    /** Host truth from the built-in controller, published with the board state. */
    private publishBleState(): void {
        const state = { ble: {
            enabled: this.bleEnabled, elfRc: this.bleElfRc, nearbyRc: this.bleNearbyRc,
            forward: this.bleForward, forwardRc: this.bleForwardRc,
            connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
            relay: this.bleRelayState, relayUrl: this.bleRelayUrl,
            hciTx: this.bleHciTxCount, hciRx: this.bleHciRxCount, hciRejects: this.bleHciRxRejects,
            lines: this.bleLines.slice(-12),
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Opt-in Thread relay: same room discipline as the network gateway, on the
     *  gateway's thread endpoint. Derived from the network URL when no explicit
     *  threadGatewayUrl attr is given. No exports = silently off (non-C6 chips). */
    private startThread(): void {
        const w = this.w;
        if (!w || !this.emu || this.threadWs || this.threadEnabled) return;
        if (typeof w.esp32sim_radio154_take !== 'function'
            || typeof w.esp32sim_radio154_receive_ch !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const explicit = String(attrs.threadGatewayUrl || '').trim();
        const optIn = String(attrs.thread ?? attrs.threadEnabled ?? '') === '1' || !!explicit;
        if (!optIn) return;
        let url = explicit;
        if (!url) {
            const netUrl = resolveGatewayUrl(attrs.gatewayUrl, String(attrs.privateGateway ?? '') === 'true', this.netGatewayUrl);
            url = netUrl.includes('/api/network-gateway')
                ? netUrl.replace('/api/network-gateway', '/api/thread-gateway')
                : 'ws://127.0.0.1:5099/api/thread-gateway';
        }
        // Distinct per-board MAC (the listen address peers filter on); idempotent
        // with startGateway's own apply when both relays run.
        if (typeof w.esp32sim_set_mac === 'function') {
            const macStr = String(attrs.macAddress || '').trim();
            const parsed = macStr.split(':').map((x) => parseInt(x, 16)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
            if (parsed.length === 6) { const mac = new Uint8Array(parsed); this.withBytes(mac, (p, n) => w.esp32sim_set_mac(this.emu, p, n)); }
        }
        this.threadRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        this.threadUrl = url + '?sessionId=' + encodeURIComponent(this.threadRoom);
        this.threadEnabled = true;
        if (typeof WebSocket !== 'undefined') try {
            const ws = new WebSocket(this.threadUrl);
            ws.binaryType = 'arraybuffer';
            this.threadWs = ws;
            ws.onopen = () => {
                if (this.threadWs !== ws) return;
                this.threadUp = true;
                const queued = this.threadQueue.splice(0);
                for (const f of queued) { try { ws.send(f.buffer as ArrayBuffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] thread relay', JSON.stringify({ url: this.threadUrl, queued: queued.length }));
            };
            ws.onclose = () => { if (this.threadWs === ws) { this.threadWs = null; this.threadUp = false; } };
            ws.onerror = () => { if (this.threadWs === ws) this.threadUp = false; };
            ws.onmessage = (e) => {
                try {
                    const d: any = e.data;
                    const buf = d instanceof Uint8Array ? d.buffer : d;
                    if (!(buf instanceof ArrayBuffer)) return;
                    const msg = new Uint8Array(buf);
                    if (msg.length < 5) return;
                    if (this.threadRx.length >= 64) this.threadRx.shift();
                    this.threadRx.push({ ch: msg[0], rssi: msg[1] < 128 ? msg[1] : msg[1] - 256, frame: msg.slice(2) });
                } catch { /* ingress never breaks the sim */ }
            };
        } catch (e) {
            this.threadWs = null;
            console.warn('[Esp32ScRunner] thread relay failed', String(e));
        }
        // Frame-pending is engine state, not a wire message: apply the
        // `threadPending` attr once here (after socket setup, before boot).
        // Unset/empty = zero ABI calls, exactly the previous behaviour.
        this.applyThreadPendingAttr(attrs);
    }

    /** Apply board attr `threadPending` once: each listed short address has
     *  data pending at boot (`threadSetPending(addr, true)`). */
    private applyThreadPendingAttr(attrs: any): void {
        if (this.threadPendingApplied) return;
        this.threadPendingApplied = true;
        for (const addr of parseThreadPendingAttr(attrs?.threadPending)) {
            this.threadSetPending(addr, true);
        }
    }

    /** Record that a short-addressed Thread peer does (`pending=true`) or no
     *  longer (`pending=false`) has data pending, via
     *  `esp32sim_radio154_set_pending` (C6 only): the frame-pending bit of
     *  the synthesised enhanced ACK. Explicit calls only — `pumpThread`
     *  never calls this per frame. Mirrors the ABI rc order (bad args
     *  outrank no-radio): returns 2 for a non-integer/out-of-range address
     *  or a non-boolean `pending`, 1 when there is no radio (non-C6 chip,
     *  no emulator/export yet), otherwise the ABI rc (0 recorded).
     *  Counters/last result are published on the thread telemetry object. */
    public threadSetPending(shortAddr: number, pending: boolean): number {
        const addr = Number(shortAddr);
        const validAddr = Number.isInteger(addr) && addr >= 0 && addr <= 0xffff;
        const validPending = pending === true || pending === false;
        if (!validAddr || !validPending) {
            this.threadPendingLastRc = 2;
            this.threadPendingRejects++;
            if (Number.isFinite(addr)) this.threadPendingLastAddr = addr;
            if (validPending) this.threadPendingLastPending = pending;
            this.publishThreadState();
            return 2;
        }
        const w = this.w;
        if (this.chip !== 'esp32c6' || !w || !this.emu
            || typeof w.esp32sim_radio154_set_pending !== 'function') {
            this.threadPendingLastRc = 1;
            this.threadPendingRejects++;
            this.threadPendingLastAddr = addr;
            this.threadPendingLastPending = pending;
            this.publishThreadState();
            return 1;
        }
        let rc = 1;
        try {
            rc = Number(w.esp32sim_radio154_set_pending(this.emu, addr, pending ? 1 : 0));
            if (!Number.isFinite(rc)) rc = 1;
        } catch { rc = 1; }
        this.threadPendingLastRc = rc;
        this.threadPendingLastAddr = addr;
        this.threadPendingLastPending = pending;
        if (rc === 0) {
            if (pending) this.threadPendingSet++; else this.threadPendingClear++;
        } else {
            this.threadPendingRejects++;
        }
        this.publishThreadState();
        return rc;
    }

    /** Thread state + frame-pending counters, published like BLE state. */
    private publishThreadState(): void {
        const state = { thread: {
            enabled: this.threadEnabled, up: this.threadUp,
            url: this.threadUrl, room: this.threadRoom,
            framesOut: this.threadOut, framesIn: this.threadIn, rejects: this.threadRejects,
            pendingSet: this.threadPendingSet, pendingClear: this.threadPendingClear,
            pendingRejects: this.threadPendingRejects,
            pendingLastRc: this.threadPendingLastRc,
            pendingLastAddr: this.threadPendingLastAddr,
            pendingLastPending: this.threadPendingLastPending,
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Drain guest 802.15.4 TX (and hardware ACKs) to the thread room; inject
     *  queued peer frames (≤8 per tick). Runs only when Thread was opted in.
     *  Never calls `esp32sim_radio154_set_pending` per frame — frame-pending
     *  changes only via explicit `threadSetPending` / `threadPending` calls. */
    private pumpThread(): void {
        const w = this.w;
        if (!w || !this.emu || !this.threadEnabled) return;
        try {
            const n = Number(w.esp32sim_radio154_take?.(this.emu)) || 0;
            const hasChan = typeof w.esp32sim_radio154_chan === 'function';
            for (let i = 0; i < Math.min(n, 64); i++) {
                const p = Number(w.esp32sim_radio154_ptr?.(this.emu, i)) || 0;
                const len = Number(w.esp32sim_radio154_len?.(this.emu, i)) || 0;
                if (!p || len < 3 || len > 125) continue;
                const psdu = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
                const ch = hasChan ? (Number(w.esp32sim_radio154_chan(this.emu, i)) || 0) : 0;
                const msg = new Uint8Array(2 + len);
                msg[0] = ch & 0xff; msg[1] = 0xbf; // rssi -65 dBm placeholder for guest TX
                msg.set(psdu, 2);
                if (this.threadWs && this.threadWs.readyState === 1) {
                    try { this.threadWs.send(msg.buffer as ArrayBuffer); this.threadOut++; } catch { /* ignore */ }
                } else if (this.threadQueue.length < 256) {
                    this.threadQueue.push(msg);
                    this.threadOut++;
                }
            }
        } catch { /* thread tap never breaks the tick */ }
        try {
            for (let i = 0; i < 8 && this.threadRx.length > 0; i++) {
                const m = this.threadRx.shift();
                if (!m) break;
                const rc = this.withBytes(m.frame, (p, len) =>
                    Number(w.esp32sim_radio154_receive_ch(this.emu, p, len, m.rssi, 255, m.ch)));
                if (rc === 0) this.threadIn++; else this.threadRejects++;
            }
        } catch { /* inject never breaks the tick */ }
    }

    private stopThread(): void {
        try { this.threadWs?.close(); } catch { /* ignore */ }
        this.threadWs = null;
        this.threadEnabled = false;
        this.threadUp = false;
        this.threadQueue = [];
        this.threadRx = [];
    }

    /** Opt-in frame-level link to the unified gateway (:5030).
     *  Board attrs `gateway:1` / `gatewayUrl` (or runner options) turn it on;
     *  absent attrs leave the engine's internal VirtualNet path untouched. */
    private startGateway(): void {
        const w = this.w;
        if (!w || !this.emu || this.netLink) return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const isPrivate = String(attrs.privateGateway ?? '') === 'true';
        const optIn = String(attrs.gateway ?? attrs.gatewayEnabled ?? '') === '1' || isPrivate;
        const url = resolveGatewayUrl(attrs.gatewayUrl, isPrivate, this.netGatewayUrl);
        if (!optIn && !String(attrs.gatewayUrl ?? '').trim() && !this.netGatewayUrl) return;
        const staSpec = String(attrs.wifiSta || '').trim();
        if (typeof w.esp32sim_ethernet_relay !== 'function'
            || typeof w.esp32sim_ethernet_take !== 'function'
            || typeof w.esp32sim_ethernet_ptr !== 'function'
            || typeof w.esp32sim_ethernet_len !== 'function'
            || typeof w.esp32sim_ethernet_receive !== 'function'
            || (staSpec ? typeof w.esp32sim_wifi_sta !== 'function' : typeof w.esp32sim_wifi !== 'function')) return;
        // Association still happens in the emulator: a virtual AP with the
        // gateway's SSID; DHCP/TCP come from the host behind the relay.
        if (typeof w.esp32sim_set_mac === 'function') {
            const macStr = String(attrs.macAddress || '').trim();
            const parsed = macStr.split(':').map((x) => parseInt(x, 16)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
            let mac: Uint8Array;
            if (parsed.length === 6) {
                mac = new Uint8Array(parsed);
            } else {
                let h = 2166136261 >>> 0;
                for (let i = 0; i < this.boardId.length; i++) {
                    h ^= this.boardId.charCodeAt(i);
                    h = Math.imul(h, 16777619) >>> 0;
                }
                mac = new Uint8Array([0x24, 0x6f, 0x28, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff]);
            }
            this.withBytes(mac, (p, n) => w.esp32sim_set_mac(this.emu, p, n));
        }
        if (staSpec) {
            // Guest's own AP: virtual station joins it over the air; the gateway
            // behind the relay stays DHCP client (firmware AP serves DHCP).
            if (this.withText(staSpec, (p, n) => w.esp32sim_wifi_sta(this.emu, p, n)) !== 0) {
                console.warn('[Esp32ScRunner] guest-AP station config refused', staSpec);
                return;
            }
        } else {
            const ssid = String(attrs.ssid || 'ESP-GUEST').trim() || 'ESP-GUEST';
            const spec = `ssid=${ssid}`;
            if (this.withText(spec, (p, n) => w.esp32sim_wifi(this.emu, p, n)) !== 0) {
                console.warn('[Esp32ScRunner] gateway AP config refused', spec);
                return;
            }
        }
        if (w.esp32sim_ethernet_relay(this.emu, 1) !== 0) {
            console.warn('[Esp32ScRunner] ethernet relay unsupported by this chip; staying internal');
            return;
        }
        this.netRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        const link = new GatewayLink(url || GATEWAY_DEFAULT_URL, this.netRoom, {
            onFrame: (frame: Uint8Array) => {
                // GatewayLink delivers a fresh Uint8Array; cap the ingress
                // queue so a stalled guest cannot grow memory without bound.
                if (this.netRx.length >= 64) this.netRx.shift();
                this.netRx.push(frame.slice());
            },
            onStatus: (s) => {
                this.netUp = !!s.up;
                if (s.ip) this.netIp = s.ip;
                console.log('[Esp32ScRunner] gateway status', JSON.stringify({ room: s.room, ip: s.ip, up: s.up }));
                const inst = this.instances.get(this.boardId) as any;
                try { inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, netRoom: s.room, txBytes: s.txBytes || 0, rxBytes: s.rxBytes || 0 }); } catch { /* status never breaks the sim */ }
                try {
                    (self as any).postMessage?.({
                        type: 'NET_STATUS',
                        boardId: this.boardId,
                        status: {
                            up: this.netUp,
                            ip: this.netIp,
                            room: s.room || '',
                            txBytes: s.txBytes || 0,
                            rxBytes: s.rxBytes || 0,
                            txPackets: s.txPackets || 0,
                            rxPackets: s.rxPackets || 0,
                        },
                    });
                } catch { /* ignore */ }
            },
        });
        this.netLink = link;
        link.open();
        if (staSpec) {
            // Guest-AP claim: this board's firmware owns the AP address
            // (typically 192.168.4.1). Send the exact text token `AP_OWNER`
            // on the gateway socket (GatewayLink queues it pre-open, in
            // order); the unified gateway accepts that exact string
            // (hub.go, alongside `RESET`) and yields DHCP/VN before the
            // guest's first ARP. Its ARP-snoop claim remains the fallback
            // either way. Never sent without `wifiSta`.
            this.netApClaimToken = 'AP_OWNER';
            try { link.sendText('AP_OWNER'); } catch { /* claim never breaks boot */ }
        }
    }

    private netLastPublished = '';
    private publishNetStatus(): void {
        try {
            const st = this.netLink?.getStats();
            const txBytes = st?.txBytes || 0;
            const rxBytes = st?.rxBytes || 0;
            const key = `${this.netUp ? '1' : '0'}|${this.netIp}|${txBytes}|${rxBytes}`;
            if (key === this.netLastPublished) return;
            this.netLastPublished = key;
            const inst = this.instances.get(this.boardId) as any;
            try { inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, netRoom: st?.room || this.netRoom, txBytes, rxBytes }); } catch { /* ignore */ }
            try {
                (self as any).postMessage?.({
                    type: 'NET_STATUS',
                    boardId: this.boardId,
                    status: {
                        up: this.netUp,
                        ip: this.netIp,
                        room: st?.room || this.netRoom || '',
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

    /** TX: drain the engine's relay queue into the gateway (≤64 frames, the
     *  engine's own cap). RX: feed queued gateway frames back, ≤8 per tick.
     *  WASM memory is re-viewed after EVERY ABI call that may grow it. */
    private pumpGateway(): void {
        const w = this.w, link = this.netLink;
        if (!w || !this.emu || !link) return;
        const n = Number(w.esp32sim_ethernet_take(this.emu)) || 0;
        for (let i = 0; i < Math.min(n, 64); i++) {
            const p = Number(w.esp32sim_ethernet_ptr(this.emu, i)) || 0;
            const len = Number(w.esp32sim_ethernet_len(this.emu, i)) || 0;
            if (!p || len < 14 || len > 1522) continue;
            const frame = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
            try {
                link.send(frame);
                this.netFramesOut++;
                if (this.netFramesOut === 1) console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn }));
            } catch { /* send never breaks the sim */ }
        }
        if (typeof w.esp32sim_espnow_take === 'function'
            && typeof w.esp32sim_espnow_ptr === 'function'
            && typeof w.esp32sim_espnow_len === 'function') {
            const en = Number(w.esp32sim_espnow_take(this.emu)) || 0;
            for (let i = 0; i < Math.min(en, 64); i++) {
                const p = Number(w.esp32sim_espnow_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_espnow_len(this.emu, i)) || 0;
                if (!p || len < 28 || len > 1518) continue;
                const raw = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len);
                const marked = new Uint8Array(4 + len);
                marked[0] = 0xE5; marked[1] = 0x50; marked[2] = 0x4E; marked[3] = 0x57;
                marked.set(raw, 4);
                try {
                    link.send(marked);
                    this.netFramesOut++;
                } catch { /* send never breaks the sim */ }
            }
        }
        for (let i = 0; i < 8 && this.netRx.length > 0; i++) {
            const frame = this.netRx.shift();
            if (!frame) break;
            try {
                const isEspNow = frame.length > 4
                    && frame[0] === 0xE5 && frame[1] === 0x50 && frame[2] === 0x4E && frame[3] === 0x57;
                if (isEspNow) {
                    if (typeof w.esp32sim_espnow_receive === 'function'
                        && this.withBytes(frame.subarray(4), (p, len) => w.esp32sim_espnow_receive(this.emu, p, len)) === 0) {
                        this.netFramesIn++;
                    }
                } else if (this.withBytes(frame, (p, len) => w.esp32sim_ethernet_receive(this.emu, p, len)) === 0) {
                    this.netFramesIn++;
                    if (this.netFramesIn === 1) console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn }));
                }
            } catch { /* inject never breaks the sim */ }
        }
        this.publishNetStatus();
    }

    /** Close the socket and restore the built-in VirtualNet path. */
    private stopGateway(): void {
        if (this.netLink) {
            console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn, ip: this.netIp }));
        }
        try { this.netLink?.close(); } catch { /* ignore */ }
        this.netLink = null;
        this.netRx = [];
        this.netUp = false;
        this.netIp = '';
        if (this.w && this.emu && typeof this.w.esp32sim_ethernet_relay === 'function') {
            try { this.w.esp32sim_ethernet_relay(this.emu, 0); } catch { /* ignore */ }
        }
    }

    /** Step budget is guest CYCLES (not instructions): 160k/240k cycles per ms
     *  at the chip's native clock. Keep the 8 ms base tick under the per-tick
     *  cap. A slow engine simply takes longer wall time — the A/B number is
     *  the guest/wall ratio measured from the guest's millis(). */
    protected budgetForDelta(deltaMs: number): number {
        return Math.floor(Math.max(0, deltaMs) * (this.cfg.cpuHz / 1000) * Math.max(0.05, Number(this.speed) || 1));
    }
    protected maxBudgetPerTick(): number { return 4_000_000; }
    protected cyclesPerMicrosecond(): number { return this.cfg.cpuHz / 1_000_000; }

    /** Build the paced REPL line queue using base64 chunks so indentation,
     *  quotes, and newlines never corrupt, and wait for `>>> ` between lines. */
    private startPythonInject(): void {
        try {
            const script = this.pyScript.replace(/\r\n/g, '\n');
            const bytes = new TextEncoder().encode(script);
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            const b64 = btoa(bin);
            const lines: string[] = ['_b=b""'];
            for (let i = 0; i < b64.length; i += 48) {
                lines.push(`_b+=b"${b64.slice(i, i + 48)}"`);
            }
            lines.push('import ubinascii;exec(ubinascii.a2b_base64(_b).decode())');
            this.pyPendingLines = lines;
            this.pyQueue = '';
            this.pyQueuePos = 0;
            this.pyWaitingPrompt = false;
        } catch { /* retry next pump */ }
    }

    /** Paced MP inject: `esp32sim_in_text` `{t:'serial', line}` appends `\n`,
     *  so send one complete line per `>>> ` prompt. */
    private pumpPythonInject(): void {
        if (!this.isMicroPython || !this.pyScript.trim() || !this.w || !this.emu) return;
        const now = Date.now();
        if (now - this.pyLastPumpMs < 40) return;
        this.pyLastPumpMs = now;
        try {
            if (this.pyPromptSeen && this.pyInjectAttempts === 0) {
                this.startPythonInject();
                this.pyInjectAttempts = 1;
            }
            if (this.pyPromptSeen && this.pyPendingLines.length > 0) {
                const nextLine = this.pyPendingLines.shift()!;
                this.pyPromptSeen = false;
                this.pyUartTail = '';
                const msg = JSON.stringify({ t: 'serial', line: nextLine, src: 'uart0' });
                this.withText(msg, (p, n) => this.w.esp32sim_in_text(this.emu, p, n));
            }
        } catch { /* retry next tick */ }
    }

    /** Drain the esp32sim outbox. Every kind-1 message is JSON text; serial
     *  rows are the guest's TX bytes. Other rows (board/stat/emu) are kept as
     *  boot evidence only. */
    private drainOut(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        const dec = new TextDecoder();
        let n = 0;
        try { n = Number(w.esp32sim_out_take(this.emu)) || 0; } catch { return; }
        if (this.bleEnabled && typeof w.esp32sim_ble_virtual_take === 'function' && typeof w.esp32sim_ble_ptr === 'function') {
            try {
                for (;;) {
                    const c = Number(w.esp32sim_ble_virtual_take(this.emu)) || 0;
                    if (!c) break;
                    const bp = Number(w.esp32sim_ble_ptr(this.emu)) || 0;
                    if (!bp) break;
                    const line = dec.decode(new Uint8Array(w.memory.buffer, bp, c));
                    if (this.bleLines.length < 64) this.bleLines.push(line);
                }
                // The virtual peer connects to the guest as soon as it advertises.
                if (this.bleConnectCmd && this.bleConnectRc < 0
                    && this.bleLines.some((l) => l.includes(' advertising '))
                    && typeof w.esp32sim_ble_virtual_command === 'function') {
                    this.bleConnectRc = this.withText(this.bleConnectCmd, (p, k) => Number(w.esp32sim_ble_virtual_command(this.emu, p, k)) || 0) ?? -1;
                    this.publishBleState();
                }
                // Board-only circuits have no component model to publish state
                // through; console lines are the host-truth tap. Log once after
                // the emulator itself reports the connection.
                if (!this.bleConnectedLogged && this.bleConnectRc === 0
                    && this.bleLines.some((l) => l.includes('connected handle='))) {
                    this.bleConnectedLogged = true;
                    console.log('[Esp32ScRunner] BLE host truth', JSON.stringify({
                        elfRc: this.bleElfRc, connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
                        lines: this.bleLines.slice(),
                    }));
                }
            } catch { /* BLE telemetry never breaks the serial drain */ }
        }
        for (let i = 0; i < n; i++) {
            try {
                const kind = Number(w.esp32sim_out_kind(this.emu, i)) || 0;
                const p = Number(w.esp32sim_out_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_out_len(this.emu, i)) || 0;
                if (kind !== 1 || len === 0) continue;
                const raw = dec.decode(new Uint8Array(w.memory.buffer, p, len));
                this.outMessages++;
                let msg: any;
                try { msg = JSON.parse(raw); } catch { continue; }
                if (msg && msg.t === 'serial' && typeof msg.data === 'string') {
                    for (let k = 0; k < msg.data.length; k++) this.txQueue.push(msg.data.charCodeAt(k) & 0xff);
                    if (this.isMicroPython) {
                        this.pyUartTail = (this.pyUartTail + msg.data).slice(-64);
                        if (this.pyUartTail.includes('>>> ')) this.pyPromptSeen = true;
                    }
                } else if (msg && msg.t === 'board') {
                    if (this.boards.length < 4) this.boards.push(msg);
                } else if (msg && msg.t === 'emu' && typeof msg.msg === 'string') {
                    if (this.logs.length < 64) this.logs.push(msg.msg);
                }
            } catch { /* one malformed row never breaks the drain */ }
        }
    }

    private withBytes(buf: Uint8Array, f: (ptr: number, len: number) => any): any {
        const p = Number(this.w.esp32sim_alloc(buf.length)) || 0;
        if (!p) return undefined;
        try {
            new Uint8Array(this.w.memory.buffer, p, buf.length).set(buf);
            return f(p, buf.length);
        } finally {
            try { this.w.esp32sim_free(p, buf.length); } catch { /* ignore */ }
        }
    }

    private withText(s: string, f: (ptr: number, len: number) => any): any {
        return this.withBytes(new TextEncoder().encode(s), f);
    }

    private pinNumber(ref: string): number {
        const m = /^(?:GPIO|GP|D)?(\d{1,2})$/i.exec(String(ref || '').trim());
        return m ? Number(m[1]) : -1;
    }

    /** Chip-specific ADC GPIO set. VP/VN are classic-only legacy aliases;
     *  S3/C3/C6 use the numeric ADC pins from the chip's host-bridge proof. */
    private adcGpio(label: string): number {
        const upper = String(label || '').toUpperCase();
        if (this.chip === 'esp32') {
            if (upper === 'VP') return 36;
            if (upper === 'VN') return 39;
        }
        const m = /^(?:GPIO)?(\d{1,2})$/i.exec(String(label || '').trim());
        if (!m) return -1;
        const n = Number(m[1]);
        return this.cfg.adcPins.includes(n) ? n : -1;
    }

    /** Addresses of wired I2C models. `collectI2CSlaveAddresses` misses models
     *  whose address is implicit (SSD1306/AT24 defaults), so add those. */
    private i2cAddresses(): number[] {
        const out = new Set<number>(collectI2CSlaveAddresses({ instances: this.instances, compAttrById: this.compAttrById } as any));
        try {
            for (const inst of this.instances.values()) {
                const type = `${String((inst as any)?.type || '')} ${String((inst as any)?.id || '')}`.toLowerCase();
                if (type.includes('ssd1306') || type.includes('oled')) out.add(0x3c);
                if (type.includes('mpu6050')) out.add(0x68);
                if (type.includes('eeprom') || type.includes('at24')) out.add(0x50);
            }
        } catch { /* ignore */ }
        return [...out];
    }

    /** Install the shared host bus bridges for the wired component models and
     *  pre-stage neutral reply bytes before the guest's first instruction. */
    private wireBusBridges(): void {
        if (!this.w || !this.emu) return;
        const self = this;
        const ctx: any = {
            boardId: this.boardId,
            onStateUpdate: (msg: any) => { try { this.onStateUpdate(msg); } catch { /* ignore */ } },
            getSimTimeMs: () => { try { return this.getSimulatedTimeMs(); } catch { return 0; } },
            instances: this.instances,
            compAttrById: this.compAttrById,
            pinToNet: (this as any).pinToNet,
            boardPinLevel: (pin: string) => {
                try { const v = (this.pinStates as any)?.[pin]; return typeof v === 'boolean' ? v : null; }
                catch { return null; }
            },
        };
        this.i2cAddrs = this.i2cAddresses();
        const addrs = this.i2cAddrs;
        if (addrs.length) {
            this.i2cBridge = createI2CBridge(ctx);
            for (const a of addrs.slice(0, 8)) {
                // 0xff idle reads until the model supplies real bytes in tickEnd.
                this.withBytes(new Uint8Array(32).fill(0xff), (p, n) => this.w.esp32sim_bridge_i2c_set(this.emu, 0, a & 0x7f, p, n));
            }
        }
        let hasSpi = false;
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onSPIByte === 'function' || typeof (inst as any)?.onSPIByteExchange === 'function') { hasSpi = true; break; }
            }
        } catch { /* ignore */ }
        if (hasSpi) {
            this.spiBridge = createSPIBridge(ctx);
            this.buildSpiDcMap();
            for (const host of [2, 3]) {
                this.withBytes(new Uint8Array(16).fill(0xff), (p, n) => this.w.esp32sim_bridge_spi_set(this.emu, host, p, n));
            }
        }
        void self;
    }

    /** Map SPI slaves that expose a DC pin (ILI9341/ST7789/EPD) to their board
     *  DC and CS GPIO numbers for per-transaction DC replay in tickBridge(). */
    private buildSpiDcMap(): void {
        try {
            const list: Array<{ inst: any; dcGpios: Set<number>; csGpios: Set<number> }> = [];
            const nets = (this as any).pinToNet as Map<string, number> | undefined;
            if (!nets) { this.spiDcEntries = []; return; }
            for (const inst of this.instances.values()) {
                try {
                    const hasByte = typeof (inst as any)?.onSPIByte === 'function';
                    const hasXchg = typeof (inst as any)?.onSPIByteExchange === 'function';
                    if (!hasByte && !hasXchg) continue;
                    if (!(inst as any)?.pins?.['DC']) continue;
                    let csName = 'CS';
                    try {
                        if (typeof (inst as any)?.getCSPinName === 'function') {
                            csName = String((inst as any).getCSPinName()) || 'CS';
                        }
                    } catch { csName = 'CS'; }
                    const dcNet = nets.get(`${(inst as any)?.id}:DC`);
                    if (dcNet === undefined) continue;
                    const csNet = nets.get(`${(inst as any)?.id}:${csName}`);
                    const dcGpios = new Set<number>();
                    const csGpios = new Set<number>();
                    for (const [node, netId] of nets) {
                        const sep = node.indexOf(':');
                        if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
                        const g = this.pinNumber(node.slice(sep + 1));
                        if (g < 0) continue;
                        if (netId === dcNet) dcGpios.add(g);
                        if (csNet !== undefined && netId === csNet) csGpios.add(g);
                    }
                    if (dcGpios.size > 0) list.push({ inst, dcGpios, csGpios });
                } catch { /* one instance never breaks mapping */ }
            }
            this.spiDcEntries = list;
        } catch { /* dc map never breaks boot */ }
    }

    /** Pair stashed GPIO DC/CS edges from this slice with drained SPI
     *  transactions so command bytes (DC=0) and pixel/data bytes (DC=1)
     *  replay with the right DC level instead of the slice-final level. */
    private spiDcPlanForTxns(txns: Uint8Array[]): boolean[] | null {
        try {
            if (this.spiDcEntries.length !== 1 || txns.length === 0) return null;
            const ent = this.spiDcEntries[0];
            let dc = this.spiDcCarry === true;
            const csGroups: boolean[] = [];
            const dcEdges: boolean[] = [];
            for (const e of this.spiEdgeStash) {
                if (ent.dcGpios.has(e.gpio)) {
                    dc = !!e.high;
                    dcEdges.push(dc);
                }
                if (ent.csGpios.has(e.gpio) && !e.high) {
                    csGroups.push(dc);
                }
            }
            this.spiDcCarry = dc;

            if (csGroups.length === txns.length) return csGroups;
            if (dcEdges.length === txns.length) return dcEdges;
            if (csGroups.length > 1) {
                return txns.map((_, i) => !!csGroups[Math.min(i, csGroups.length - 1)]);
            }
            if (dcEdges.length === 0) {
                return new Array(txns.length).fill(dc);
            }
            // CS held low across writeCommand/writeData (e.g. Adafruit_ILI9341):
            // each DC=false pulse precedes a 1-byte command transaction.
            let remainingCmds = dcEdges.filter((d) => !d).length;
            if (remainingCmds > 0) {
                return txns.map((txn) => {
                    if (txn.length === 1 && remainingCmds > 0) {
                        remainingCmds--;
                        return false;
                    }
                    return true;
                });
            }
            return new Array(txns.length).fill(dcEdges[dcEdges.length - 1]);
        } catch { return null; }
    }

    /** Apply one replayed DC level to the mapped SPI slave before a txn. */
    private spiApplyDc(high: boolean): void {
        try {
            if (this.spiDcEntries.length !== 1) return;
            if (this.spiDcApplied === !!high) return;
            this.spiDcApplied = !!high;
            const ent = this.spiDcEntries[0];
            const v = high ? 3.3 : 0;
            try { (ent.inst as any)?.setPinVoltage?.('DC', v); } catch { /* ignore */ }
            try {
                const pins = (ent.inst as any)?.pins;
                if (pins && pins['DC']) { pins['DC'].isHigh = !!high; pins['DC'].voltage = v; }
            } catch { /* ignore */ }
            try { (ent.inst as any)?.onPinStateChange?.('DC', !!high, 0); } catch { /* ignore */ }
        } catch { /* dc never breaks feed */ }
    }

    /** Host component voltage → engine ADC raw count (12-bit, 3.3 V full scale). */
    private driveEsp32Adc(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            for (const [node, netId] of (this as any).pinToNet ?? []) {
                const sep = String(node).indexOf(':');
                if (sep < 0) continue;
                if (String(node).slice(0, sep) !== this.boardId) continue;
                const gpio = this.adcGpio(String(node).slice(sep + 1));
                if (gpio < 0) continue;
                let volts: number | null = null;
                for (const [node2, net2] of (this as any).pinToNet) {
                    if (net2 !== netId) continue;
                    const s2 = String(node2).indexOf(':');
                    if (s2 < 0 || String(node2).slice(0, s2) === this.boardId) continue;
                    const inst = this.instances.get(String(node2).slice(0, s2));
                    const v = Number((inst as any)?.getPinVoltage?.(String(node2).slice(s2 + 1)));
                    if (Number.isFinite(v)) { volts = v; break; }
                }
                if (volts === null) continue;
                const raw = Math.max(0, Math.min(4095, Math.round((volts / 3.3) * 4095)));
                if (w.esp32sim_bridge_adc_set(this.emu, gpio, raw) === 0) this.bridgeStats.adcSets++;
            }
        } catch { /* ADC translator never breaks a tick */ }
    }

    /** Drain host-observed traffic from the WASM bridge into the shared model
     *  bridges, and stage their replies back into WASM for the next slice. */
    private tickBridge(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        // GPIO output edges → host LEDs / protocol models.
        this.spiEdgeStash = [];
        const deferredGpioEdges: Array<{ pin: number; high: boolean; cycles: number }> = [];
        const deferGpioForSpi = !!(this.spiBridge && this.spiDcEntries.length === 0);
        try {
            const p = Number(w.esp32sim_alloc(16 * 128)) || 0;
            if (p) {
                try {
                    for (let iter = 0; iter < 32; iter++) {
                        const n = Number(w.esp32sim_bridge_gpio_take(this.emu, p, 128)) || 0;
                        if (!n) break;
                        const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, 16 * n);
                        const dv = new DataView(buf.buffer, buf.byteOffset);
                        for (let i = 0; i < n; i++) {
                            const pin = buf[i * 16 + 8], high = !!buf[i * 16 + 9];
                            const cycles = Number(dv.getBigUint64(i * 16, true));
                            this.bridgeStats.gpioEdges++;
                            if (this.spiDcEntries.length === 1) {
                                this.spiEdgeStash.push({ gpio: pin, high });
                            }
                            if (deferGpioForSpi) {
                                deferredGpioEdges.push({ pin, high, cycles });
                            } else {
                                // publishGpio owns the dedup state; never pre-set it here.
                                try { this.publishGpio(`GPIO${pin}`, high, undefined, cycles); } catch { /* ignore */ }
                            }
                        }
                        if (n < 128) break;
                    }
                } finally { try { w.esp32sim_free(p, 16 * 128); } catch { /* ignore */ } }
            }
        } catch { /* GPIO tap never breaks a tick */ }
        // I2C: replay the controller's framed transactions into the host model.
        // The ABI reports real START/STOP/RW boundaries, so no display-library
        // byte heuristics are needed: each record is one guest Wire transaction
        // with the exact bytes it wrote or received.
        if (this.i2cBridge) {
            const cap = 32768;
            const p = Number(w.esp32sim_alloc(cap)) || 0;
            if (p) {
                try {
                    const n = Number(w.esp32sim_bridge_i2c_txn_take(this.emu, p, cap)) || 0;
                    if (n) {
                        const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n).slice();
                        const dv = new DataView(buf.buffer, buf.byteOffset);
                        const staged = new Map<number, number[]>();
                        let off = 0;
                        while (off + 9 <= n) {
                            const addr = buf[off + 1] & 0x7f;
                            const flags = buf[off + 2];
                            const len = dv.getUint16(off + 4, true);
                            const end = off + 8 + len + 1;
                            if (end > n) break; // whole records only; the rest waits for the next tick
                            const read = (flags & 1) !== 0;
                            const data = buf.subarray(off + 8, off + 8 + len);
                            this.bridgeStats.i2cTxns++;
                            if (this.i2cAddrs.slice(0, 8).includes(addr)) {
                                try {
                                    // One model transaction per guest transaction: the
                                    // model sees the control byte at its real START and
                                    // commits its frame on its real STOP.
                                    this.i2cBridge.start(addr, read);
                                    for (let i = 0; i < data.length; i++) {
                                        if (read) {
                                            const b = Number(this.i2cBridge.read()) & 0xff;
                                            const queue = staged.get(addr) || [];
                                            queue.push(b);
                                            staged.set(addr, queue);
                                        } else {
                                            this.i2cBridge.write(data[i]);
                                            this.bridgeStats.i2cWrites++;
                                        }
                                    }
                                    try { this.i2cBridge.stop(); } catch { /* ignore */ }
                                } catch { /* model replay never breaks a tick */ }
                            }
                            off = end;
                        }
                        // Reply bytes the host model produced for read-mode
                        // transactions are staged back for the guest's NEXT read.
                        // Driven by real guest read records, not a synthetic poll.
                        for (const [addr, reply] of staged) {
                            if (!reply.length) continue;
                            this.bridgeStats.i2cReadBytes += reply.length;
                            try {
                                this.withBytes(Uint8Array.from(reply), (rp, rn) => w.esp32sim_bridge_i2c_set(this.emu, 0, addr, rp, rn));
                            } catch { /* reply stage never breaks a tick */ }
                        }
                    }
                } catch { /* I2C tap never breaks a tick */ }
                finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
            }
        }
        // SPI: controller-framed transfers into the model, MISO back into WASM.
        if (this.spiBridge) {
            try {
                for (const host of [2, 3]) {
                    const cap = 32768;
                    const p = Number(w.esp32sim_alloc(cap)) || 0;
                    if (!p) continue;
                    try {
                        const txns: Uint8Array[] = [];
                        for (let iter = 0; iter < 16; iter++) {
                            const n = Number(w.esp32sim_bridge_spi_txn_take(this.emu, host, p, cap)) || 0;
                            if (!n) break;
                            const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n).slice();
                            const dv = new DataView(buf.buffer, buf.byteOffset);
                            let off = 0;
                            while (off + 9 <= n) {
                                const len = dv.getUint16(off + 4, true);
                                const end = off + 8 + len + 1;
                                if (end > n) break;
                                txns.push(buf.subarray(off + 8, off + 8 + len));
                                this.bridgeStats.spiTxns++;
                                off = end;
                            }
                            if (n < cap - 64) break;
                        }
                        if (!txns.length) {
                            const rawChunks: number[] = [];
                            const takeRaw = (w as any).esp32sim_bridge_spi_take;
                            if (typeof takeRaw === 'function') {
                                for (let iter = 0; iter < 16; iter++) {
                                    const rawN = Number(takeRaw(this.emu, host, p, cap)) || 0;
                                    if (!rawN) break;
                                    const rawBuf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, rawN);
                                    for (let i = 0; i < rawN; i++) rawChunks.push(rawBuf[i]);
                                    if (rawN < cap - 64) break;
                                }
                            }
                            if (!rawChunks.length) continue;
                            txns.push(Uint8Array.from(rawChunks));
                            this.bridgeStats.spiTxns++;
                        }
                        const dcPlan = this.spiDcPlanForTxns(txns);
                        this.spiDcApplied = null;
                        const reply: number[] = [];
                        let byteIndex = 0;
                        for (let t = 0; t < txns.length; t++) {
                            if (dcPlan) this.spiApplyDc(!!dcPlan[t]);
                            const txn = txns[t];
                            for (let i = 0; i < txn.length; i++) {
                                reply.push(Number(this.spiBridge.exchange(txn[i], byteIndex++)) & 0xff);
                            }
                        }
                        // Single-slave models (MAX7219) commit the frame on CS
                        // deassert; our records carry MOSI boundaries but not the
                        // deassert instant, so synthesize it after the frame.
                        let slaves: any[] = [];
                        try {
                            for (const inst of this.instances.values()) {
                                if (typeof inst?.onSPIByte === 'function' || typeof inst?.onSPIByteExchange === 'function') slaves.push(inst);
                            }
                        } catch { /* ignore */ }
                        if (slaves.length === 1) {
                            try {
                                const inst = slaves[0];
                                if ((inst.csActive ?? inst.state?.csActive) && typeof inst.onPinStateChange === 'function') {
                                    let pin = 'CS';
                                    try { if (typeof inst.getCSPinName === 'function') pin = String(inst.getCSPinName()) || 'CS'; } catch { /* default */ }
                                    try { inst.onPinStateChange(pin, true, 0); } catch { /* ignore */ }
                                    if (Array.isArray(inst._frame)) inst._frame.length = 0;
                                }
                            } catch { /* ignore */ }
                        }
                        this.bridgeStats.spiBytes += reply.length;
                        this.withBytes(Uint8Array.from(reply), (rp, rn) => w.esp32sim_bridge_spi_set(this.emu, host, rp, rn));
                    } finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
                }
            } catch { /* SPI tap never breaks a tick */ }
        }
        this.spiEdgeStash = [];
        for (const e of deferredGpioEdges) {
            try { this.publishGpio(`GPIO${e.pin}`, e.high, undefined, e.cycles); } catch { /* ignore */ }
        }
        this.driveEsp32Adc();
        this.driveEsp32Pwm();
        this.driveEsp32I2s();
    }

    /** Guest I2S TX → host DAC/amplifier models (MAX98357/PCM5102 frames).
     *  The engine's audio capture is cumulative, so only samples beyond the
     *  last published count are decoded into `onI2SFrame` pairs — the same
     *  entry point the esp32-emu I2S pump uses. Chips without TX capture
     *  (C3/C6) simply return zero samples and stay silent. */
    private driveEsp32I2s(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            let hasDac = false;
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2SFrame === 'function') { hasDac = true; break; }
            }
            if (!hasDac) return;
            const cap = 8192;
            const p = Number(w.esp32sim_alloc(cap)) || 0;
            if (!p) return;
            try {
                const n = Number(w.esp32sim_bridge_i2s_take(this.emu, 0, p, cap)) || 0;
                if (n <= this.i2sFed) return;
                const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n * 2).slice();
                const dv = new DataView(buf.buffer, buf.byteOffset);
                for (let i = this.i2sFed; i + 1 < n; i += 2) {
                    const l = dv.getInt16(i * 2, true);
                    const r = dv.getInt16(i * 2 + 2, true);
                    for (const inst of this.instances.values()) {
                        try {
                            if (typeof (inst as any).onI2SFrame !== 'function') continue;
                            (inst as any).onI2SFrame(0, (l << 16) | 0, 16);
                            (inst as any).onI2SFrame(1, (r << 16) | 0, 16);
                            this.bridgeStats.i2sFrames++;
                        } catch { /* one DAC never breaks a tick */ }
                    }
                }
                this.i2sFed = n;
            } finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
        } catch { /* I2S TX tap never breaks a tick */ }
    }

    /** Feed the engine's LEDC snapshot into wired host actuator models. The
     *  shared base only forwards digital edges as `isHigh`, so a duty cycle
     *  (needed for an LED dim / servo pulse) would otherwise be lost. Reads
     *  the same bridge exports the clone component proof stages in WASM. */
    private driveEsp32Pwm(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            for (const [node, netId] of (this as any).pinToNet ?? []) {
                const sep = String(node).indexOf(':');
                if (sep < 0 || String(node).slice(0, sep) !== this.boardId) continue;
                const pin = this.pinNumber(String(node).slice(sep + 1));
                if (pin < 0) continue;
                let hz = 0, raw = -1;
                try {
                    hz = Number(w.esp32sim_bridge_pwm_hz(this.emu, pin)) || 0;
                    raw = Number(w.esp32sim_bridge_pwm_duty(this.emu, pin));
                } catch { continue; }
                if (hz <= 0 || !Number.isFinite(raw) || raw < 0 || raw > 0xffff) continue;
                const duty = raw / 0xffff;
                // LEDC's raw duty is a known fraction of 65535, so the pulse
                // width is exact enough for servos/buzzers; publishing only
                // frequency+duty left PWMProtocol's 4-sample window with an
                // undefined pulseUs and no settled signal.
                const pulseUs = duty > 0 ? (duty / hz) * 1e6 : 0;
                const periodUs = 1e6 / hz;
                for (const [node2, net2] of (this as any).pinToNet) {
                    if (net2 !== netId) continue;
                    const s2 = String(node2).indexOf(':');
                    if (s2 < 0 || String(node2).slice(0, s2) === this.boardId) continue;
                    const inst = this.instances.get(String(node2).slice(0, s2));
                    if (!inst) continue;
                    const pinId = String(node2).slice(s2 + 1);
                    try { (inst as any).state.pwmWidthExact = true; } catch { /* model state optional */ }
                    try { (inst as any).onPWM?.(pinId, { boardPin: `GPIO${pin}`, frequencyHz: hz, dutyCycle: duty, pulseUs, periodUs, isHigh: duty > 0 }); } catch { /* one model never breaks a tick */ }
                    try { (inst as any).onPWMSignal?.(pinId, hz, duty, pulseUs); } catch { /* ditto */ }
                }
            }
        } catch { /* PWM translator never breaks a tick */ }
    }

    private makeEngine() {
        const self = this;
        return {
            async loadFirmware(firmware: string, _boardType: string): Promise<void> {
                // Both fetches are plain public assets, not JS imports: the
                // engine's only runtime module is the WASM itself.
                const cfg = self.cfg;
                const [wasmRes, romRes] = await Promise.all([
                    fetch(WASM_URL),
                    fetch(cfg.romUrl),
                ]);
                if (!wasmRes.ok) throw new Error(`[Esp32ScRunner] WASM ${WASM_URL}: HTTP ${wasmRes.status}`);
                const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
                const dec = new TextDecoder();
                const hostLog = (p: number, n: number) => {
                    try {
                        const line = dec.decode(new Uint8Array(self.w.memory.buffer, p, n));
                        if (self.logs.length < 64) self.logs.push(line);
                    } catch { /* log never breaks boot */ }
                };
                const { instance } = await WebAssembly.instantiate(wasmBytes, {
                    env: { ...self.jit.imports, host_log: hostLog },
                });
                self.w = instance.exports;
                self.jit.attach(self.w);
                // Board arg comes from the chip proof: classic 'esp32',
                // S3 'none' (bare module), C3 'esp32c3', C6 'esp32c6'.
                self.emu = Number(self.withText(cfg.board, (p, n) => self.w.esp32sim_new_bridge(p, n, cfg.flashMb, cfg.psramMb))) || 0;
                if (!self.emu) {
                    console.error('[Esp32ScRunner] esp32sim_new failed:', self.logs.slice(-6));
                    return;
                }
                self.i2sFed = 0;
                try { self.w.esp32sim_set_jit(self.emu, 1); } catch { /* JIT optional */ }
                // Optional console-source choice (both default): stop ROM/USB mirror doubles.
                try {
                    const cAttr = String((self.compAttrById.get(self.boardId) || {}).console || '').trim();
                    const cMode = ({ both: 0, uart0: 1, usb: 2 } as Record<string, number>)[cAttr];
                    if (cMode !== undefined && typeof self.w.esp32sim_set_console === 'function') self.w.esp32sim_set_console(self.emu, cMode);
                } catch { /* console choice never breaks boot */ }
                // Attach host I2C/SPI devices before the first instruction.
                self.wireBusBridges();
                // Opt-in unified gateway: no socket, no poll and no extra
                // WASM call at all when the board attrs do not request it.
                try { self.startGateway(); } catch { /* net never breaks boot */ }
                try { self.startThread(); } catch { /* thread never breaks boot */ }
                // Mask ROM ELF (kind 0).
                if (romRes.ok) {
                    const rom = new Uint8Array(await romRes.arrayBuffer());
                    self.withBytes(rom, (p, n) => self.w.esp32sim_load(self.emu, 0, p, n));
                } else {
                    console.error(`[Esp32ScRunner] ROM ${cfg.romUrl}: HTTP ${romRes.status}`);
                }
                // Whole flash image (kind 5) from the backend's merged bin, or a
                // FIXEDBIN: URL (curated image, same sentinel as the other runners).
                let fw = String(firmware || '').trim();
                let fixedBytes: Uint8Array | null = null;
                if (fw.startsWith('FIXEDBIN:')) {
                    const url = fw.slice('FIXEDBIN:'.length).trim();
                    try {
                        const res = await fetch(url);
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        fixedBytes = new Uint8Array(await res.arrayBuffer());
                    } catch (e) {
                        console.warn('[Esp32ScRunner] FIXEDBIN fetch failed', url, String(e));
                    }
                    fw = '';
                }
                const s = fw;
                self.isMicroPython = false;
                if (s || fixedBytes) {
                    let img: Uint8Array | null = null;
                    if (fixedBytes) {
                        const flashSize = cfg.flashMb * 1024 * 1024;
                        img = new Uint8Array(flashSize).fill(0xff);
                        img.set(fixedBytes.subarray(0, flashSize), 0);
                    } else if (s.startsWith(':')) {
                        img = intelHexToU8(s, cfg.flashMb * 1024 * 1024);
                    } else {
                        const raw = s.startsWith('UF2BASE64:') || s.startsWith('ELFBASE64:')
                            ? s.slice(s.indexOf(':') + 1) : s;
                        try {
                            const bin = b64ToU8(raw);
                            const flashSize = cfg.flashMb * 1024 * 1024;
                            img = new Uint8Array(flashSize).fill(0xff);
                            img.set(bin.subarray(0, flashSize), 0);
                        } catch { /* boot ROM only */ }
                    }
                    if (img) self.withBytes(img, (p, n) => self.w.esp32sim_load(self.emu, 5, p, n));
                } else if (self.pyScript.trim() && self.chip === 'esp32') {
                    try {
                        const mpRes = await fetch(MICROPYTHON_BASE_URL);
                        if (!mpRes.ok) throw new Error(`HTTP ${mpRes.status}`);
                        const mpBytes = new Uint8Array(await mpRes.arrayBuffer());
                        const flashSize = cfg.flashMb * 1024 * 1024;
                        const img = new Uint8Array(flashSize).fill(0xff);
                        img.set(mpBytes.subarray(0, Math.max(0, flashSize - 0x1000)), 0x1000);
                        self.withBytes(img, (p, n) => self.w.esp32sim_load(self.emu, 5, p, n));
                        self.isMicroPython = true;
                        self.pyPromptSeen = false;
                        self.pyUartTail = '';
                        self.pyPendingLines = [];
                        self.pyQueue = '';
                        self.pyQueuePos = 0;
                        self.pyWaitingPrompt = false;
                        self.pyInjectAttempts = 0;
                    } catch (e) {
                        console.warn('[Esp32ScRunner] MicroPython fetch failed', String(e));
                    }
                }
                // BLE hooks must be installed before boot; default-off path adds
                // no fetch and no ABI call at all.
                try { await self.startBle(); } catch (e) { console.warn('[Esp32ScRunner] BLE setup', String(e)); }
                self.bootRc = Number(self.w.esp32sim_boot(self.emu, 0)) || 0;
                self.bootAt = Date.now();
                try { self.insnsAtBoot = Number(self.w.esp32sim_insns(self.emu)) || 0; } catch { self.insnsAtBoot = 0; }
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                console.log(`[Esp32ScRunner] boot rc=${self.bootRc} chip=${JSON.stringify(self.boards)} logs=${JSON.stringify(self.logs.slice(-3))}`);
            },

            stepBudget(budget: number): number {
                const w = self.w;
                if (!w || !self.emu) return 0;
                let want = Math.max(0, Math.min(4_000_000, Math.floor(budget)));
                let ran = 0;
                // Bounded slices: esp32sim_run takes a u32 cycle count and the
                // proven harnesses use 1 M per call (pacing.mjs cap).
                while (want > 0 && !self.runRc) {
                    const maxSlice = self.spiDcEntries.length > 0 ? 8_000 : RUN_SLICE;
                    const slice = Math.min(maxSlice, want);
                    try { self.runRc = Number(w.esp32sim_run(self.emu, slice, Date.now())) || 0; }
                    catch { self.runRc = 1; break; }
                    if (self.spiBridge || self.i2cBridge) self.tickBridge();
                    ran += slice;
                    want -= slice;
                }
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                // Frame relay pump runs only when a gateway was configured.
                if (self.netLink) { try { self.pumpGateway(); } catch { /* net never breaks a tick */ } }
                // H4 packets only exist when forwarding is opt-in; the built-in
                // controller path pays nothing here.
                self.pumpBleHci();
                if (self.threadEnabled) { try { self.pumpThread(); } catch { /* thread never breaks a tick */ } }
                return ran;
            },

            drainUartOut(): number[] {
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                const out = self.txQueue;
                self.txQueue = [];
                return out;
            },

            injectUartByte(value: number, _source?: string): void {
                // Documented esp32sim input path (web-ui.md): UART0 line.
                if (!self.w || !self.emu) return;
                try {
                    const line = JSON.stringify({ t: 'serial', line: String.fromCharCode(value & 0xff), src: 'uart0' });
                    self.withText(line, (p, n) => self.w.esp32sim_in_text(self.emu, p, n));
                } catch { /* input never breaks the tick */ }
            },

            getPc(): number { return 0; },  // esp32sim has no PC export

            /** Firmware-driven GPIO output via esp32sim_bridge_gpio_get:
             *  bit 0 input, 1 output latch, 2 output-enable. */
            sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0 || pin > 255) return null;
                try {
                    const s = Number(self.w.esp32sim_bridge_gpio_get(self.emu, pin));
                    if (s < 0) return null;
                    return { level: (s & 2) !== 0 ? 1 : 0, driving: (s & 4) !== 0 };
                } catch { return null; }
            },

            /** Host component (button/sensor) drives a board input through the bridge. */
            setGpioInput(pinId: string, high: boolean): void {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0 || pin > 255) return;
                // A host I2C slave's SDA/SCL pins are inputs on the host side:
                // their idle 0 V is not a drive. Keep the guest's input HIGH
                // (open-drain pull-up) so the classic I2C controller enables.
                const level = self.i2cBusPins.has(pin) ? true : high;
                try { self.w.esp32sim_bridge_gpio_set(self.emu, pin, level ? 1 : 0); } catch { /* ignore */ }
            },

            /** ADC observation (volts) from the engine's last conversion. */
            readAnalog(ref: string): number {
                const pin = self.adcGpio(ref);
                if (!self.w || !self.emu || pin < 0) return NaN;
                try {
                    const o = Number(self.w.esp32sim_bridge_adc_get(self.emu, pin));
                    return o > 0xffff_ffff_ffff_ffff ? NaN : ((o & 0xffff) / 4095) * 3.3;
                } catch { return NaN; }
            },

            /** Routed PWM snapshot for a host actuator model (Hz, duty 0..65535). */
            pwmSnapshot(pinId: string): { hz: number; duty: number } | null {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0) return null;
                try {
                    const hz = Number(self.w.esp32sim_bridge_pwm_hz(self.emu, pin));
                    const duty = Number(self.w.esp32sim_bridge_pwm_duty(self.emu, pin));
                    return hz >= 0 && duty <= 0xffff ? { hz, duty } : null;
                } catch { return null; }
            },

            /** Stereo i16le PCM frames into an I2S input port. */
            i2sPcm(port: number, frames: Uint8Array): number {
                if (!self.w || !self.emu) return 0;
                let accepted = 0;
                self.withBytes(frames, (p, n) => {
                    const r = Number(self.w.esp32sim_bridge_i2s_pcm(self.emu, port, p, n));
                    if (Number.isFinite(r) && r !== 0xffff_ffff) { accepted = r; self.bridgeStats.pcmFrames += r; }
                });
                return accepted;
            },

            /** Called by ArmRunnerBase after component models update. */
            tickEnd(): void { self.tickBridge(); },

            isHalted(): boolean { return self.runRc !== 0; },

            close(): void {
                self.stopGateway();
                self.stopThread();
                try { self.bleHciRelay(''); } catch { /* ignore */ }
                if (self.w && self.emu) {
                    try { self.w.esp32sim_delete(self.emu); } catch { /* ignore */ }
                }
                self.emu = 0;
                self.w = null;
            },

            resetEngine(): void {
                self.stopGateway();
                self.stopThread();
                // Full reset: delete + recreate the machine with the same ROM
                // and firmware payload is handled by the worker restart path;
                // here report honestly instead of faking a reset vector.
                console.warn('[Esp32ScRunner] resetEngine: engine restart unsupported (reload board to reset)');
            },
        };
    }

    /** Boot diagnostics used by the A/B spec's console log (worker-side read). */
    public diag(): Record<string, any> {
        let cycles = 0, insns = 0;
        try { cycles = Number(this.w?.esp32sim_cycles?.(this.emu)) || 0; } catch { cycles = 0; }
        try { insns = Number(this.w?.esp32sim_insns?.(this.emu)) || 0; } catch { insns = 0; }
        return {
            chip: this.boards[0]?.chip || this.chip,
            bootRc: this.bootRc,
            runRc: this.runRc,
            bootWallMs: this.bootAt ? Date.now() - this.bootAt : null,
            engineChip: this.chip,
            boardArg: this.cfg.board,
            guestMs: cycles / (this.cfg.cpuHz / 1000),
            guestWallRatio: this.bootAt ? (cycles / (this.cfg.cpuHz / 1000)) / Math.max(1, Date.now() - this.bootAt) : null,
            cycles,
            insns,
            insnsAtBoot: this.insnsAtBoot,
            txQueued: this.txQueue.length,
            outMessages: this.outMessages,
            jit: { ...this.jit.stats },
            bridge: { ...this.bridgeStats, i2c: !!this.i2cBridge, spi: !!this.spiBridge },
            gateway: { enabled: !!this.netLink, up: this.netUp, ip: this.netIp, room: this.netRoom,
                       url: this.netLink?.url || '', framesOut: this.netFramesOut, framesIn: this.netFramesIn,
                       apClaim: this.netApClaimToken },
            thread: { enabled: this.threadEnabled, up: this.threadUp, url: this.threadUrl, room: this.threadRoom,
                      framesOut: this.threadOut, framesIn: this.threadIn, rejects: this.threadRejects,
                      pendingSet: this.threadPendingSet, pendingClear: this.threadPendingClear,
                      pendingRejects: this.threadPendingRejects,
                      pendingLastRc: this.threadPendingLastRc,
                      pendingLastAddr: this.threadPendingLastAddr,
                      pendingLastPending: this.threadPendingLastPending },
            ble: { enabled: this.bleEnabled, elfRc: this.bleElfRc, nearbyRc: this.bleNearbyRc,
                   forward: this.bleForward, forwardRc: this.bleForwardRc,
                   connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
                   relay: this.bleRelayState, relayUrl: this.bleRelayUrl,
                   hciTx: this.bleHciTxCount, hciRx: this.bleHciRxCount, hciRejects: this.bleHciRxRejects,
                   lines: this.bleLines.slice(-12) },
            logs: this.logs.slice(-6),
        };
    }
}

// Keep the importEngine resolution point warm for the future npm flip: there
// is no JS glue today (the WASM is fetched directly), but routing the
// stub specifier through importEngine documents the package path the staged
// bytes stand in for. Never used on the boot path.
void importEngine;
