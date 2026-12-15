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
 * `chip` option selects a facade CHIPS entry (default stm32f407
 *   Discovery; board TYPE implies the chip when the opt is absent).
 *   The runnable set is the STM32F4_EMU_CHIPS table in boards-registry.ts
 *   (43 chips: the original F401/F411/F407/F407VE/F429 plus every late
 *   chip — F446RE/F412CE/F417IG/F746/WB55/F0/G0/WB0/G4/H7/F207/M33/L4/
 *   F303/F469I/F769I/F7/F413/L432/G431/F405/F415/N657X0; stm32f103cb
 *   stays with the F1 lane). Per-chip LED/clock/Serial defaults come
 *   from that table (engine boards.js BOARD_LED + maxClockMHz, engine
 *   Arduino harness uartAddr); per-chip SVD is fetched from
 *   public/vendor (41 files mirrored).
 *
 * UART: TX capture is GLOBAL in the package (get_uart_output → usart1._emit
 * regardless of port — verified: usart2.onData never fires, usart1.onData
 * carries Disco USART2 bytes). RX inject targets the board's own port
 * (usart2.send on Disco F407, usart1.send elsewhere) via uart_addr.
 * GPIO: `gpio.pin()`.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { stm32F4ChipForType, stm32F4ChipInfo } from '../boards-registry.ts';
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
// USART3/UART4 Serial candidates for the late chips whose Arduino
// Serial is not USART1/2 (Nucleo-144 VCP = USART3 PB10/PB11 or PD8/PD9;
// generic UART4 = PC10/PC11 on F4-class). Candidate-only: the monitor
// pin matcher intersects with the shell's actual pins, and shells for
// these boards are a separate FE lane (see boards-registry table note).
const F4_UART3_TX = ['PB10', 'B10', 'PD8', 'D8', 'TX3'];
const F4_UART3_RX = ['PB11', 'B11', 'PD9', 'D9', 'RX3'];
const F4_UART4_TX = ['PC10', 'C10', 'TX4'];
const F4_UART4_RX = ['PC11', 'C11', 'RX4'];

// Board LED map (package site/boards.js BOARD_LED — matches emulator shells):
//   stm32f401/stm32f411 → PC13, stm32f407 → PD12, stm32f407ve → PA6,
//   stm32f429 → PG13.
function f4SerialPort(chip: string): { port: number; addr: number } {
    // Late-chip table first (engine Arduino harness Serial per chip);
    // legacy fallback: only plain-Discovery F407 uses USART2, every
    // other board USART1 at the F4-layout base.
    const info = stm32F4ChipInfo(chip);
    if (info) return info.serial;
    return String(chip || '').toLowerCase() === 'stm32f407'
        ? { port: 2, addr: 0x40004400 }
        : { port: 1, addr: 0x40011000 };
}

function f4SerialUsart(chip: string): number {
    return f4SerialPort(chip).port;
}

function f4LedFor(chip: string): { bank: string; pin: number } {
    // Engine BOARD_LED via the registry table (all late chips); the
    // substring cascade below remains the fallback for unknown chips.
    const info = stm32F4ChipInfo(chip);
    if (info?.led) return { bank: info.led.bank, pin: info.led.pin };
    const c = String(chip || '').toLowerCase();
    if (c.includes('429')) return { bank: 'G', pin: 13 };
    if (c.includes('407ve') || c.includes('407ze')) return { bank: 'A', pin: 6 };
    if (c.includes('401') || c.includes('411')) return { bank: 'C', pin: 13 };
    return { bank: 'D', pin: 12 };
}

// Board type → package chip key (explicit `chip` opt/attr always wins).
// Matches the 4 new emulator shells + legacy openhw-stm32f4 (F407 default).
function f4ChipForType(boardType: string): string {
    // Late-chip table first (specific tokens incl. f407ve→f407 order);
    // the cascade below is the legacy fallback (bare stm32f4/discovery
    // types resolve to stm32f407 there, unchanged).
    const hit = stm32F4ChipForType(boardType);
    if (hit) return hit;
    const t = String(boardType || '').toLowerCase();
    if (t.includes('429')) return 'stm32f429';
    if (t.includes('407ve') || t.includes('407ze') || t.includes('f407ve')) return 'stm32f407ve';
    if (t.includes('401')) return 'stm32f401';
    if (t.includes('411')) return 'stm32f411';
    if (t.includes('407')) return 'stm32f407';
    return 'stm32f407';
}

// Package SVD asset per chip (vendored under public/vendor + public root).
function f4SvdFor(chip: string): string {
    // Registry table first (mirrors the facade CHIPS svd per chip);
    // legacy substring cascade below for unknown chips.
    const info = stm32F4ChipInfo(chip);
    if (info) return info.svd;
    const c = String(chip || '').toLowerCase();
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

export class Stm32f4Runner extends ArmRunnerBase {
    // UART pin candidates depend on the board's Serial USART: Disco F407
    // wires PA2/PA3 (USART2) as the monitor pair, all other F4 boards use
    // PA9/PA10 (USART1). Set per instance in the constructor below.
    protected uartTxPins: string[] = F4_UART_TX;
    protected uartRxPins: string[] = F4_UART_RX;
    protected engine = this.makeEngine();
    private mcu: any = null;
    private chip = 'stm32f407';
    // Unified-gateway Ethernet state (F407/F429): TX frames tapped at
    // create-time onTx queue here; RX frames from the link queue for
    // per-drain ethInject. Teardown rides close().
    private netSessionId = '';
    private netGatewayUrl = '';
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
        // Default-bus seating per Arduino variant pins (STM32 core 2.12):
        // DISCO_F429ZI routes the global SPI to PF7/PF8/PF9 = SPI5 and the
        // global Wire to PA8/PC9 = I2C3; every other F4 variant here uses
        // PA5/6/7 = SPI1 and PB6/PB7 = I2C1. Tapping SPI1/I2C1 only left the
        // F429 bus cell dead (MAX7219 scrolls 0 bytes, SD reads FF — engine
        // SPI5 tap proven innocent node-side). Tap specs seat on BOTH buses
        // when they differ (per-peripheral event streams are disjoint, so
        // no double delivery); model-owned devices (SD/regfile) seat on the
        // default bus only, matching Arduino `SPI`/`Wire` semantics.
        const f4ChipStr = String((this as any).chip || '');
        const spiDefault = /429/.test(f4ChipStr) ? 'SPI5' : 'SPI1';
        const i2cDefault = /429/.test(f4ChipStr) ? 'I2C3' : 'I2C1';
        try { (this as any).f4SpiDefault = spiDefault; (this as any).f4I2cDefault = i2cDefault; } catch { /* ignore */ }
        const i2cPeris = i2cDefault === 'I2C1' ? ['I2C1'] : ['I2C1', i2cDefault];
        const spiPeris = spiDefault === 'SPI1' ? ['SPI1'] : ['SPI1', spiDefault];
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
                    // DS1307RTCLogic exposes onI2CWriteRegister (register
                    // writes) but NOT onI2CStart — gating the exclusion on
                    // onI2CStart alone missed it, so a tap spec shadowed
                    // the engine regfile and reads drained the empty tap
                    // queue (0xFF: V407 combo RTC:165:165:165). Accept
                    // either surface; the regfile is the ride for both.
                    if ((t === 'openhw-ds1307-rtc' || t === 'wokwi-ds1307-rtc')
                        && (typeof (inst as any)?.onI2CStart === 'function'
                            || typeof (inst as any)?.onI2CWriteRegister === 'function')) {
                        const v = this.busAddrOf(inst);
                        if (v >= 0) rtcAddrs.add(v & 0x7f);
                    }
                }
            } catch { /* never breaks boot */ }
            // FT5336 touch (openhw-ili9341-touch at 0x38): same shadow
            // hazard as RTC — the tap spec would serve FT6206-format
            // bytes one transfer late while the regfile sits behind it.
            // The regfile is the read path; drainFt5336 mirrors the
            // component touch state into it (FT5336 register format).
            let ftAddrs: Set<number> = new Set();
            try {
                for (const inst of this.instances.values()) {
                    const t = String((inst as any)?.type || '').toLowerCase();
                    if (t === 'openhw-ili9341-touch'
                        && typeof (inst as any)?.ft5336Register === 'function') {
                        const v = this.busAddrOf(inst);
                        if (v >= 0) ftAddrs.add(v & 0x7f);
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
            withAssets.i2c = addrs.slice(0, 8).filter((a) => !rtcAddrs.has(a & 0x7f) && !ftAddrs.has(a & 0x7f)).flatMap((a) => i2cPeris.map((peri) => ({
                peripheral: peri,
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
            })));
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
                    ext.regfile = sinks.slice(0, 8).flatMap((address) => i2cPeris.map((peripheral) => ({
                        peripheral, address, size: 256, init: [],
                    })));
                }
                withAssets.ext_devices = ext;
            } catch { /* devices never break boot */ }
        }
        let hasSpi = false;
        try {
            for (const inst of this.instances.values()) {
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
                // EXCEPTION (shared-bus shadowing, node-proven): on SPI1 a
                // cs-less device is ALWAYS selected by the engine
                // (peripherals/spi.rs sel_state: cs=None counts as asserted
                // and SD entries precede regfiles/taps in
                // find_spi_devices), so cs:null SD starves every NRF24/
                // MFRC522 regfile AND tap peer on the bus (spi3-readback:
                // MFRC_VER:FF NRF_STATUS:FF). When a regfile peer shares
                // SPI1, register SD with its discovered CS pin instead
                // (node probe: CMD0 answers identically, R1 after idle
                // polling, with cs:'PC6'). SD-only boards keep cs:null.
                let hasRfPeer = false;
                try {
                    for (const peer of this.instances.values()) {
                        const pt = String((peer as any)?.type || '').toLowerCase();
                        if (pt === 'openhw-nrf24l01' || pt === 'openhw-mfrc522' || pt === 'wokwi-mfrc522') { hasRfPeer = true; break; }
                    }
                } catch { /* peer scan never breaks boot */ }
                if (!ext.spi_sd) ext.spi_sd = [{ peripheral: spiDefault, blocks: 8192, cs: hasRfPeer && sdCs ? sdCs : null }];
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
        // NRF24L01 / MFRC522 register files (engine synchronous SPI
        // devices, ext_devices.spiRegfiles): the JS tap round-trip is
        // one transfer late for register readbacks inside one coarse
        // step, so wire answers come from the model (same pattern as
        // spi_sd above). CS pin resolved per instance from its net
        // (MFRC522 CS is named SDA — getCSPinName(); NRF24 CSN).
        // Peripheral is SPI1: the runner taps SPI1 only, devices are
        // separated by CS pin (components spi3-readback wiring:
        // MFRC PA4, NRF PB13).
        let rfCsPins: Set<string> = new Set();
        try { (this as any).f4RfCsPins = rfCsPins; } catch { /* ignore */ }
        // NRF24 air peers (this boot): one entry per attached nrf24
        // regfile {peri, cs, cePin, prev} for the CE-edge flush poll
        // (nrfCePoll). Fresh array per buildBusSpecs like rfCsPins —
        // loadFirmware's per-boot reset block must NOT delete it
        // (buildBusSpecs already stored this boot's set by then).
        const nrfPeers: any[] = [];
        try { (this as any).f4NrfPeers = nrfPeers; } catch { /* ignore */ }
        try {
            const rfInitMfrc = new Array(128).fill(0); rfInitMfrc[0x37] = 0x92; // VersionReg v2
            const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
            for (const inst of this.instances.values()) {
                const t = String((inst as any)?.type || '').toLowerCase();
                const isNrf = t === 'openhw-nrf24l01';
                const isMfrc = t === 'openhw-mfrc522' || t === 'wokwi-mfrc522';
                if (!isNrf && !isMfrc) continue;
                let rfCs: string | null = null;
                try {
                    const pins: string[] = [];
                    try {
                        const p = (inst as any)?.pins;
                        if (p && typeof p === 'object') pins.push(...Object.keys(p));
                    } catch { /* ignore */ }
                    const cands = pins.filter((p) => isMfrc
                        ? /^(SDA|CS|CSN|NSS|SS|STE)$/i.test(String(p || '').trim())
                        : /^(CSN|CS|NSS|SS|STE)$/i.test(String(p || '').trim()));
                    for (const cp of [...cands, isMfrc ? 'SDA' : 'CSN']) {
                        try {
                            const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:${cp}`);
                            if (net === undefined) continue;
                            for (const [node, netId] of (this as any).pinToNet) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                rfCs = node.slice(sep + 1).toUpperCase();
                                break;
                            }
                        } catch { /* ignore */ }
                        if (rfCs) break;
                    }
                } catch { /* discovery never breaks boot */ }
                // No resolved CS pin -> do not attach: a cs:null regfile
                // is always-selected in the engine (sel_state) and would
                // shadow tap peers on SPI1 (same shadowing as spi_sd
                // above), while reply suppression below is scoped by
                // rfCsPins and could never engage. Unresolved falls back
                // to the legacy JS tap path for this instance.
                if (!rfCs) continue;
                const ext = (withAssets.ext_devices && typeof withAssets.ext_devices === 'object')
                    ? withAssets.ext_devices : {};
                ext.spiRegfiles = [...(ext.spiRegfiles || []), isNrf
                    ? { peripheral: spiDefault, cs: rfCs, size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' }
                    : { peripheral: spiDefault, cs: rfCs, size: 128, init: rfInitMfrc, status: 0, framing: 0 }];
                withAssets.ext_devices = ext;
                rfCsPins.add(rfCs);
                (this as any).f4RfWanted = true;
                if (isNrf) {
                    // Air pair: every nrf24 regfile links with every
                    // other at engine registration (Rust
                    // link_spi_regfile_air_peers), so two RF modules
                    // on this bus exchange payloads with no further
                    // wiring; record the CE board pin so the runner
                    // can re-attempt a MAX_RT-retained head on a
                    // guest CE rising edge (nrfCePoll) — the modeled
                    // CE pulse spi_regfile_air_flush exists for.
                    let cePin: string | null = null;
                    try {
                        const net = (this as any).pinToNet?.get?.(`${(inst as any)?.id}:CE`);
                        if (net !== undefined) {
                            for (const [node, netId] of (this as any).pinToNet) {
                                if (netId !== net) continue;
                                const sep = node.indexOf(':');
                                if (sep < 0) continue;
                                if (node.slice(0, sep) !== this.boardId) continue;
                                cePin = node.slice(sep + 1).toUpperCase();
                                break;
                            }
                        }
                    } catch { /* CE discovery never breaks boot */ }
                    nrfPeers.push({ peri: spiDefault, cs: rfCs, cePin, prev: false });
                }
            }
        } catch { /* rf attach never breaks boot */ }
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
            withAssets.spi = (csPins.length ? csPins.slice(0, 8) : [null]).flatMap((csPin) => spiPeris.map((peri) => ({
                peripheral: peri,
                ...(csPin ? { cs: csPin } : {}),
                onTransfer: spiHandlers.onTransfer,
                // B7 adaptation vs patch text: `this` not `self` — buildBusSpecs
                // is a class method with no `self` binding (verbatim self would
                // ReferenceError outside the try on every byte).
                onByte: (ch: string, byte: number, respond: (b: number) => void) => {
                    // Register-file-owned CS window (NRF24/MFRC522):
                    // the engine device answers synchronously
                    // in-transfer; a JS respond() would land one
                    // transfer late and poison the next readback
                    // (spi_sd pattern). Gated on confirmed attach
                    // (f4RfLive) + a discovered regfile CS pin —
                    // unconfirmed keeps the legacy JS path.
                    if ((this as any).f4RfLive === true && (this as any).f4RfWanted === true
                        && csPin && rfCsPins.has(csPin)) {
                        try { br.exchange(Number(byte) & 0xff, 0); } catch { /* ignore */ }
                        try { (this as any).f4SpiHot = 4; } catch { /* ignore */ }
                        return;
                    }
                    spiHandlers.onByte(ch, byte, respond);
                },
            })));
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
            // DISCO_F429ZI Arduino default clock is 72MHz, NOT the 180MHz
            // silicon max: variant SystemClock_Config uses HSE (8MHz
            // HSE_VALUE default) PLLM=4 PLLN=72 PLLP=2 -> SYSCLK 72MHz
            // (guest SystemCoreClock probe = 72000000, delay(1) = ~72K
            // inst). At 180 every us-scaled one-wire model (DHT22 wake
            // threshold, HC-SR04 echo, DS18B20 slots) was 2.5x off.
            if (c.includes('429')) return 72;
            if (c.includes('401')) return 84;
            // BLACKPILL_F411CE Arduino variant: HSE 25MHz, PLLM=25
            // PLLN=192 PLLP=2 -> 96MHz (core 2.12.0
            // variant_BLACKPILL_F411CE.cpp), NOT the 100MHz silicon max
            // (100 is the Nucleo F411RE HSE-bypass config; the catalog
            // maps stm32f411 to Blackpill). Same class of error as the
            // F429 180->72 fix above.
            if (c.includes('411')) return 96;
            // Late chips: engine boards.js silicon clock (registry
            // table). The legacy Arduino-variant overrides above stay
            // ahead of the table for f429/f411.
            const info = stm32F4ChipInfo(c);
            if (info) return info.clockMHz;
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
    private stepDhtFine(budget: number, slice = 512): number {
        const mcu = (this as any).mcu;
        if (!mcu) return 0;
        let remaining = Math.max(1, Math.floor(budget));
        let guard = 0;
        const maxSlices = 4096;
        while (remaining > 0 && guard++ < maxSlices) {
            const s = Math.min(slice, remaining);
            let r: any = null;
            try { r = mcu.execute(s); } catch { break; }
            // Delta discipline (see f4Delta): instCount is cumulative —
            // adding it raw per slice would inflate simCycleCount
            // quadratically and break every step-domain delay.
            const d = this.f4Delta(Number(r?.instCount), s);
            try { (this as any).simCycleCount += d; } catch { /* ignore */ }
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
        let slice = 200000;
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
                    slice = Math.min(262144, Math.max(8192, Math.min(want, even)));
                }
            }
        } catch { /* default slice stands */ }
        // I2C tap reads need small budgets (see buildBusSpecs): fills land
        // per execute() call, so coarse slices shift every read by one
        // transaction. 4096 keeps SysTick delivery (engine accumulates
        // instCount across calls) at ~40% facade overhead worst-case,
        // paid only on boots with tap-served I2C devices.
        try { if ((this as any).f4I2cFine) slice = Math.min(slice, 4096); } catch { /* ignore */ }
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
            try { this.nrfCePoll(); } catch { /* poll never breaks stepping */ }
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
        try { this.nrfCePoll(); } catch { /* poll never breaks the tick */ }
    }

    /** GPIO MODER bit for a board pin (RM0090 §GPIO_MODER): true when
     * the firmware drives the pin as an output (field != 00). Null when
     * unreadable — callers treat null as unknown. */
    private gpioPinIsOutput(pinId: string): boolean | null {
        try {
            const raw = String(pinId || '').toUpperCase();
            const m = raw.match(/^P?([A-K])(\d{1,2})$/);
            if (!m) return null;
            const port = m[1], n = Number(m[2]);
            const emu = (this as any).mcu;
            if (!emu || typeof emu.periphRead !== 'function') return null;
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
                    // MODER == 00 (input) → firmware released the bus.
                    let inputMode = false;
                    try {
                        const emu = (this as any).mcu;
                        if (emu && typeof emu.periphRead === 'function') {
                            const base = 0x40020000 + (mm[1].charCodeAt(0) - 65) * 0x400;
                            const moder = emu.periphRead(base + 0x00, 4) >>> 0;
                            inputMode = (((moder >>> (Number(mm[2]) * 2)) & 0x3) === 0);
                        }
                    } catch { continue; }
                    if (!inputMode) {
                        // OUTPUT: firmware drives the bus (e.g. the DHT
                        // WAKE LOW). The engine gpio hooks are one-shot
                        // (fire once per pin, then die), so poll ODR and
                        // feed the model directly — otherwise WAKE never
                        // arrives and reads stay NaN. Change-fed only.
                        try {
                            const emu = (this as any).mcu;
                            if (emu && typeof emu.periphRead === 'function') {
                                const base = 0x40020000 + (mm[1].charCodeAt(0) - 65) * 0x400;
                                const odr = emu.periphRead(base + 0x14, 4) >>> 0;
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

    /** NRF24 CE-edge air flush: on a guest CE rising edge for an
     *  attached nrf24 peer, re-attempt over-air transmission of its TX
     *  FIFO head (the modeled CE pulse — spi_regfile_air_flush via the
     *  facade's spi.nrfAirFlush). Commit-time attempts already deliver
     *  the common case inside the engine; this covers the retained
     *  MAX_RT head a guest retries by re-pulsing CE after the peer
     *  joins the channel. CE is a guest OUTPUT, sampled from ODR (the
     *  dhtPollInput OUTPUT-branch pattern); edges are deduped per peer.
     *  Idle cost when no NRF24 is attached: one property read +
     *  length check. Feature-detected: older engine bundles without
     *  spi.nrfAirFlush keep commit-time delivery only. */
    private nrfCePoll(): void {
        let peers: any[] | null = null;
        try { peers = (this as any).f4NrfPeers; } catch { return; }
        if (!peers || peers.length === 0) return;
        const emu = (this as any).mcu;
        if (!emu || typeof emu.periphRead !== 'function') return;
        const spiApi = (emu as any)?.spi;
        if (!spiApi || typeof spiApi.nrfAirFlush !== 'function') return;
        for (const peer of peers) {
            try {
                const cePin = String(peer?.cePin || '').toUpperCase();
                const m = cePin.match(/^P?([A-K])(\d{1,2})$/);
                if (!m) continue;
                const base = 0x40020000 + (m[1].charCodeAt(0) - 65) * 0x400;
                const odr = emu.periphRead(base + 0x14, 4) >>> 0;
                const hi = ((odr >>> Number(m[2])) & 1) === 1;
                if (hi && !peer.prev) {
                    try { spiApi.nrfAirFlush(peer.peri, peer.cs); } catch { /* flush never breaks stepping */ }
                }
                peer.prev = hi;
            } catch { /* one peer never breaks the poll */ }
        }
    }

    /** F4 delta contract: the facade reports CUMULATIVE instCount (zeroed
     *  only on reset), so every execute() return must be differenced before
     *  it reaches the base simCycleCount — otherwise the pace pill climbs
     *  without bound. Same discipline as F1 retiredDelta. */
    private f4LastAbs = -1;
    private f4LastCycleAbs = -1;
    private f4Delta(abs: number, fallback: number): number {
        const fb = Math.max(1, Math.floor(Number(fallback)) || 1);
        // Cycle-domain preference (v129 ART): the engine's shared clock
        // (instruction_count()) counts executed instructions PLUS ART
        // fetch-stall cycles — the same domain the guest's DWT CYCCNT /
        // SysTick / micros() run in. The facade's instCount counts
        // instructions only. Crediting simCycleCount in the instruction
        // domain while the guest measures time in the cycle domain
        // collapses DHT22 wakeUs (guest delayMicroseconds(1100) exits
        // after ~33-41K instructions on V407/F401 at LATENCY=5, measured
        // 198-317us against the model's >=500us wake threshold → NaN;
        // F429@72MHz passes only because its stall ratio is ~1).
        // Components stamp/schedule in simCycleCount units, so credit
        // that domain from instruction_count() when the bundle offers
        // it; older bundles fall through to the instruction delta.
        try {
            const cycleNow = (this as any).f4CycleNowFn;
            if (typeof cycleNow === 'function') {
                const now = Number(cycleNow());
                if (Number.isFinite(now) && now >= 0) {
                    const last = this.f4LastCycleAbs;
                    this.f4LastCycleAbs = now;
                    if (last >= 0 && now >= last) return Math.max(1, now - last);
                }
            }
        } catch { /* fall through to the instruction delta */ }
        const a = Math.floor(Number(abs));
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
            // F429 default Wire = I2C3: if the guest wrote there, the I2C1
            // regfile stays all-zero — fall back to the default-bus regfile.
            try {
                const alt = String((this as any).f4I2cDefault || '');
                if (alt && alt !== 'I2C1' && regs.every((v) => v === 0)) {
                    const altRegs: number[] = [];
                    for (let o = 0; o < 7; o++) altRegs.push(Number(rg.call(mcu, alt, o)) & 0xff);
                    if (altRegs.some((v) => v !== 0)) { regs.length = 0; regs.push(...altRegs); }
                }
            } catch { /* mirror fallback never breaks the drain */ }
            const key = regs.join(',');
            if ((this as any).f4RtcKey === key) return;
            (this as any).f4RtcKey = key;
            try { inst.onI2CWriteRegister(0, regs); } catch { /* ignore */ }
        } catch { /* mirror never breaks the drain */ }
    }

    /** JS→native FT5336 touch mirror (see buildBusSpecs ftAddrs):
     *  the guest reads the engine regfile at 0x38 synchronously, so
     *  push the component touch image (TD_STATUS 0x02, TOUCH1
     *  XH/XL/YH/YL 0x03..0x06 — FocalTech FT5336 register map) into
     *  regs 0x02..0x06 whenever it changes. Idle cost: one property
     *  read when no touch instance is cached. */
    private drainFt5336(): void {
        try {
            const inst = (this as any).f4FtTouch;
            if (!inst || typeof inst.ft5336Register !== 'function') return;
            const mcu = (this as any).mcu;
            if (!mcu || typeof mcu.regfileSet !== 'function') return;
            const vals: number[] = [];
            for (let r = 0x02; r <= 0x06; r++) {
                vals.push(Number(inst.ft5336Register(r)) & 0xff);
            }
            const key = vals.join(',');
            if ((this as any).f4FtKey === key) return;
            (this as any).f4FtKey = key;
            for (let i = 0; i < vals.length; i++) {
                try { mcu.regfileSet('I2C1', 0x02 + i, vals[i]); } catch { /* ignore */ }
                try {
                    const alt = String((this as any).f4I2cDefault || '');
                    if (alt && alt !== 'I2C1') mcu.regfileSet(alt, 0x02 + i, vals[i]);
                } catch { /* ignore */ }
            }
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
        // Chip map: STM32F4_EMU_CHIPS table (default stm32f407 Discovery).
        // Attr / option wins; board TYPE implies the chip when absent
        // (openhw-stm32f429 → stm32f429, openhw-nucleo-f767zi → …767zi).
        // A bare token chip attr ('F767ZI', 'nucleo_f767zi') normalizes
        // through the same table — the facade only accepts exact keys.
        const optChip = String((options as any)?.chip || '');
        const typeStr = String((options as any)?.boardType || '');
        if (/^[a-z0-9_+-]+$/i.test(optChip) && optChip) {
            const raw = optChip.toLowerCase();
            this.chip = stm32F4ChipInfo(raw) ? raw : (stm32F4ChipForType(raw) || raw);
        } else {
            this.chip = f4ChipForType(typeStr);
        }
        const sport = f4SerialPort(this.chip).port;
        if (sport === 2) {
            this.uartTxPins = [...F4_UART2_TX, ...F4_UART_TX];
            this.uartRxPins = [...F4_UART2_RX, ...F4_UART_RX];
        } else if (sport === 3) {
            this.uartTxPins = [...F4_UART3_TX, ...F4_UART_TX];
            this.uartRxPins = [...F4_UART3_RX, ...F4_UART_RX];
        } else if (sport === 4) {
            this.uartTxPins = [...F4_UART4_TX, ...F4_UART_TX];
            this.uartRxPins = [...F4_UART4_RX, ...F4_UART_RX];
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

    /** True when this chip has Ethernet silicon (registry table
     *  `ethernet` flag — engine FEATURES matrix — or the legacy
     *  F407/F429 substring for unknown chips). */
    private get f4EthCapable(): boolean {
        const c = String(this.chip || '').toLowerCase();
        if (stm32F4ChipInfo(c)?.ethernet) return true;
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
                try {
                    (self as any).f4RfLive =
                        typeof (bindingsMod as any)?.add_spi_regfile === 'function';
                } catch { try { (self as any).f4RfLive = false; } catch { /* ignore */ } }
                // Cycle-domain clock for f4Delta (see its comment): the
                // bindings' instruction_count() is the engine's shared
                // instr+ART-stall clock. Absent on older bundles → the
                // instruction delta stands. Cursor reseeded per boot.
                try {
                    (self as any).f4CycleNowFn =
                        typeof (bindingsMod as any)?.instruction_count === 'function'
                            ? () => Number((bindingsMod as any).instruction_count())
                            : null;
                    (self as any).f4LastCycleAbs = -1;
                } catch { try { (self as any).f4CycleNowFn = null; } catch { /* ignore */ } }
                if (!STM32F4) {
                    console.warn('[Stm32f4Runner] engine unavailable (test env?) — idle.');
                    return;
                }
                // Fetch SVD + wasm bytes from public/ so the facade never
                // touches the filesystem. SVD is per-chip via the
                // registry table (41 files mirrored; f407ve shares the
                // f407 SVD); the root copy is the F407 fallback when the
                // per-chip asset is missing.
                let svdXml: string | undefined;
                let wasmBytes: Uint8Array | undefined;
                const svdName = f4SvdFor(self.chip);
                try {
                    const [svdRes, wasmRes] = await Promise.all([
                        fetch(`/vendor/board-engines/stm32f4-emu/site/vendor/${svdName}`).catch(() => null),
                        fetch('/wasm/stm32_periph_wasm_bg.wasm').catch(() => null),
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
                const withAssets: any = {
                    chip: self.chip, bindings,
                    // Per-chip Serial base from the registry table (engine
                    // harness uartAddr; SVD-verified there). Legacy chips
                    // resolve identically (f407 → USART2, else USART1).
                    uart_addr: f4SerialPort(self.chip).addr,
                    enable_irqs: true,
                };
                // Translated-block execution: the owner build's general
                // speed win (loop regions run as compiled WASM instead of
                // interpreted; page MIPS ~95 -> ~170 with the 600 gate).
                // Default ON; board attr `tb=off` is an escape hatch for
                // presets that need the interpreter-only path.
                try {
                    const battrs = self.compAttrById?.get?.(self.boardId) || {};
                    const tbAttr = String((battrs as any)?.tb ?? '').toLowerCase();
                    const tbOff = tbAttr === 'off' || tbAttr === '0' || tbAttr === 'false';
                    if (!tbOff) {
                        withAssets.tb = true;
                        withAssets.tbMinRun = 600;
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
                    if (wantIrq && self.f4EthCapable) {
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
                    delete (self as any).f4FtTouch; delete (self as any).f4FtKey;
                    delete (self as any).f4RfLive; delete (self as any).f4RfWanted; // f4RfCsPins intentionally NOT deleted here: buildBusSpecs (above) already stored this boot's fresh set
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
                        let ltdcSink: any = null, usbSink: any = null, rtcMirror: any = null, ftTouch: any = null;
                        const pwmInsts: any[] = [];
                        let dhtPresent = false;
                        // Unified fine-stepping presence (see f4FineEngaged):
                        // any timing-sensitive model class on the board.
                        let finePresent = false;
                        let neoPresent = false;
                        for (const inst of self.instances.values()) {
                            try {
                                const t = String((inst as any)?.type || '').toLowerCase();
                                if (t === 'openhw-ltdc-display' && !ltdcSink) ltdcSink = inst;
                                else if (t === 'openhw-usb-device' && !usbSink) usbSink = inst;
                                else if ((t === 'openhw-ds1307-rtc' || t === 'wokwi-ds1307-rtc') && !rtcMirror
                                    && typeof (inst as any)?.onI2CWriteRegister === 'function') rtcMirror = inst;
                                // FT5336 touch instance (regfile mirror source).
                                // B7 adaptation vs patch text: folded into this
                                // self.instances loop (patch's `this.instances`
                                // here would be the engine object, not the runner).
                                else if (t === 'openhw-ili9341-touch' && !ftTouch
                                    && typeof (inst as any)?.ft5336Register === 'function') ftTouch = inst;
                                try {
                                    if (typeof (inst as any)?.onPWM === 'function'
                                        && typeof (inst as any)?.getPWMPinNames !== 'function') pwmInsts.push(inst);
                                } catch { /* ignore */ }
                                try {
                                    if (typeof (inst as any)?.isTransactionActive === 'function') dhtPresent = true;
                                } catch { /* ignore */ }
                                try {
                                    const anyFn = (...ns: string[]) => ns.some((n) => typeof (inst as any)?.[n] === 'function');
                                    if (anyFn('getPWMPinNames', 'onOneWireReset', 'onNeoPixelFrame', 'onI2CStart', 'onSPIByte', 'onSPIByteExchange')) finePresent = true;
                                    if (typeof (inst as any)?.onNeoPixelFrame === 'function') neoPresent = true;
                                    if (t.includes('usb-device')) finePresent = true;
                                    // Pin-timing parts with no protocol hooks:
                                    // HC-SR04 echo widths, TM1637 half-bits and
                                    // the HP4067 mux SIG path all alias away
                                    // at coarse slice granularity.
                                    if (t.includes('hc-sr04') || t.includes('tm1637') || t.includes('hp4067')) finePresent = true;
                                } catch { /* ignore */ }
                            } catch { /* ignore */ }
                        }
                        (self as any).f4Sinks = { ltdc: ltdcSink, usb: usbSink };
                        (self as any).f4FtTouch = ftTouch || null;
                        try { delete (self as any).f4FtKey; } catch { /* ignore */ }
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
                        if (r && r.ok) fw = { kind: 'bin', data: new Uint8Array(await r.arrayBuffer()) };
                    } catch { /* falls through to empty boot */ }
                }
                if (!fw) {
                    self.mcu = await STM32F4._create(withAssets);
                } else if (fw.kind === 'elf') {
                    self.mcu = await STM32F4.fromELF(fw.data as Uint8Array, withAssets);
                } else if (fw.kind === 'hex') {
                    self.mcu = await STM32F4.fromHex(fw.data as string, withAssets);
                } else {
                    self.mcu = await STM32F4.fromBin(fw.data as Uint8Array, withAssets);
                }
                try { self.mcu.usart1.onData = (b: number) => { txQueue.push(b & 0xff); }; } catch { /* ignore */ }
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
            },
            stepBudget(budget: number): number {
                if (!self.mcu) return 0;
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
                        if ((self as any).f4I2cBusy) return (self as any).stepDhtFine(total, 64);
                    } catch { /* gate never breaks stepping */ }
                    // Unified fine gate (see f4FineEngaged): presence-cached
                    // timing-sensitive models slice at 512 (64 for NeoPixel).
                    try {
                        if ((self as any).f4FineEngaged?.()) {
                            const sl = (self as any).f4NeoPresent ? 16 : 512;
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
                        let coarseDone = 0;
                        let remaining = total;
                        while (remaining > 0) {
                            const c = Math.min(20000, remaining);
                            let r: any = null;
                            try { r = self.mcu.execute(c); } catch { break; }
                            const chunkDelta = self.f4Delta(Number(r?.instCount), c);
                            coarseDone += chunkDelta;
                            // Credit simCycleCount BEFORE the poll below:
                            // dhtPollInput stamps edges with simCycleCount,
                            // and the base runLoop only credits the wrapper
                            // return after stepBudget finishes — without
                            // this, every coarse poll in the tick stamps
                            // tick-start time and the DHT model's wakeUs
                            // collapses (V407 measured 198us for a nominal
                            // 1100us delayMicroseconds(1100) LOW; F401 317us;
                            // F429 passed only because its stale delta
                            // happened to exceed 500us at 72MHz). Returning
                            // 0 below keeps the base +1 floor, matching the
                            // stepDhtFine discipline (no double count).
                            try { (self as any).simCycleCount += chunkDelta; } catch { /* ignore */ }
                            remaining -= c;
                            if (r?.stopped) break;
                            // Mid-chunk DHT poll: the engine gpio hooks are
                            // one-shot, so a per-tick poll aliases the 2ms
                            // WAKE LOW away (8ms wall ≈ 50ms guest). Polling
                            // per 20K chunk (120us guest) catches WAKE +
                            // release inside firmware timeouts; engagement
                            // then flips to 512-instr fine slicing below.
                            try { (self as any).pollGpioBidirectional(); } catch { /* poll never breaks stepping */ }
                            try {
                                if (remaining > 0 && (self as any).dhtFineEngaged?.()) {
                                    try { (self as any).stepDhtFine(remaining); } catch { /* ignore */ }
                                    remaining = 0;
                                    break;
                                }
                            } catch { /* gate never breaks stepping */ }
                        }
                        // Chunks already credited simCycleCount above (and
                        // stepDhtFine credits its own slices): return 0 so
                        // the base adds only its +1 floor — returning
                        // coarseDone would double-count every chunk.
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
                try { (self as any).drainFt5336(); } catch { /* mirror never breaks the drain */ }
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
                    const duty = Number(buzz?.duty) || 0;
                    const freq = Number(buzz?.freq) || 0;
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
                        // Host kind from the board firmware attr (engine
                        // usbhost.js opts.kind parity): FIXEDBIN images for
                        // usb_hid_test/usb_msc_test select the HID/MSC class
                        // scripts; everything else is CDC. Resolved once.
                        if (!st.kind) {
                            try {
                                const fwAttr = String(((self.compAttrById?.get?.(self.boardId) || {}) as any)?.firmware || '');
                                st.kind = fwAttr.includes('usb_hid_test') ? 'hid' : fwAttr.includes('usb_msc_test') ? 'msc' : 'cdc';
                            } catch { st.kind = 'cdc'; }
                        }
                        const cbwBytes = (tag: number, flags: number, xferLen: number, cdb: number[]): number[] => {
                            const b = new Array(31).fill(0);
                            b[0] = 0x55; b[1] = 0x53; b[2] = 0x42; b[3] = 0x43;
                            b[4] = tag & 0xff; b[5] = (tag >> 8) & 0xff; b[6] = (tag >> 16) & 0xff; b[7] = (tag >> 24) & 0xff;
                            b[8] = xferLen & 0xff; b[9] = (xferLen >> 8) & 0xff; b[10] = (xferLen >> 16) & 0xff; b[11] = (xferLen >> 24) & 0xff;
                            b[12] = flags; b[14] = 16;
                            for (let i = 0; i < cdb.length; i++) b[15 + i] = cdb[i] & 0xff;
                            return b;
                        };
                        try {
                            let chunk = '';
                            const qlen = Math.min(txQueue.length, 1024);
                            for (let i = 0; i < qlen; i++) chunk += String.fromCharCode(txQueue[i] & 0xff);
                            if (chunk) st.uart = (String(st.uart || '') + chunk).slice(-8000);
                        } catch { /* markers are best-effort */ }
                        const uart: string = String(st.uart || '');
                        // Source 'uart0' (not 'usbhost'): the page serial
                        // ingress arbitrates ONE active source per board and
                        // drops other-source chunks within 240ms of the guest
                        // stream (RP2040 mirror dedup) — interleaved host
                        // proof lines were silently eaten (USB_ECHO missing
                        // while guest echo + sink state were perfect).
                        const say = (line: string) => {
                            try {
                                const tag = line + '\n';
                                for (let i = 0; i < tag.length; i++) {
                                    try { (self as any).emitTxByte(tag.charCodeAt(i), 'uart0'); } catch { break; }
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
                        let justOut = false;
                        const outZlp = (ep: number) => { justOut = true; try { mcu.usbInjectOut(ep, []); } catch { /* ignore */ } };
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
                        // Drain loop (port of engine usbhost fix 707bdc8): keep
                        // advancing phases that are immediately satisfiable in
                        // this drain instead of one phase per drain — the guest
                        // poll budgets (~14M inst/gate) expire under per-drain
                        // latency. Stop at a blocking phase, after a status OUT
                        // (guest rx_drain must consume it first), or at dead/done.
                        for (let drain = 0; drain < 24; drain++) {
                        const beforePhase = st.phase; justOut = false;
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
                                    st.phase = 'waitEnum'; st.waits = 0;
                                } else if (bump()) fail('no USBRST');
                                break;
                            case 'waitEnum':
                                // Engine usbhost gate ({waitUart:'ENUMDNE'}): the
                                // guest must consume ENUMDNE (and print it) before
                                // the first SETUP lands — injecting in the same
                                // drain as usbEnumerated() loses the latch before
                                // the guest's WAIT polls it (guest: USB FAIL
                                // enumdne while host-side GINTSTS reads 0x2038).
                                if (uart.includes('ENUMDNE')) { st.phase = 'setupDev'; st.waits = 0; }
                                else if (bump()) fail('no ENUMDNE print');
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
                                    const exp = st.kind === 'hid' ? [34, 1] : st.kind === 'msc' ? [32, 1] : [67, 2];
                                    if (r[1] !== 2 || total !== exp[0] || r.length !== exp[0] || r[4] !== exp[1]) fail('bad config desc');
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
                                    else { outZlp(0); st.phase = st.kind === 'cdc' ? 'setupStall' : 'setupStr2'; st.waits = 0; }
                                } else if (bump()) fail('lang string timeout');
                                break;
                            }
                            case 'setupStr2':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x02, 0x03, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'takeStr2'; st.waits = 0;
                                break;
                            case 'takeStr2': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on string2');
                                else if (Array.isArray(r)) { outZlp(0); st.phase = 'setupAddr'; st.waits = 0; }
                                else if (bump()) fail('string2 timeout');
                                break;
                            }
                            case 'setupStall':
                                try { mcu.usbInjectSetup([0x80, 0x06, 0x09, 0x03, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'waitStall'; st.waits = 0;
                                break;
                            case 'waitStall': {
                                let s0 = 0;
                                try { s0 = Number(mcu.usbInStatus(0)) || 0; } catch { s0 = 0; }
                                if (s0 === 2 || uart.includes('USB stall set')) { st.phase = 'waitStallClear'; st.waits = 0; }
                                else if (bump()) fail('no STALL on missing string');
                                break;
                            }
                            case 'waitStallClear': {
                                let si = 0, so = 0;
                                try { si = Number(mcu.usbInStatus(0)) || 0; so = Number(mcu.usbOutStatus(0)) || 0; } catch { /* ignore */ }
                                if (uart.includes('USB stall clear') && si !== 2 && so !== 2) { st.phase = st.kind === 'hid' ? 'hidRep3' : 'setupAddr'; st.waits = 0; }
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
                                    else { st.phase = st.kind === 'hid' ? 'hidWaitEnum' : st.kind === 'msc' ? 'mscWaitEnum' : 'setupLine'; st.waits = 0; }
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
                            // HID class script (engine usbhost.js kind=hid
                            // parity): interrupt-IN reports on EP1, report
                            // descriptor fetch, SET/GET_PROTOCOL +
                            // SET/GET_IDLE, SET_REPORT data stage, then the
                            // shared STALL probe (setupStall phases) and a
                            // third report. PKTSTS complete words (4/3) are
                            // guest-consumed from GRXSTSP — the host never
                            // pops RX status words, so no host-side handling
                            // is needed for them.
                            case 'hidWaitEnum':
                                if (uart.includes('USB enum done')) { st.phase = 'hidRep1'; st.waits = 0; }
                                else if (bump()) fail('no HID enum done');
                                break;
                            case 'hidRep1': case 'hidRep2': case 'hidRep3': {
                                const r = takeIn(1);
                                if (r === 'STALL') fail('STALL on HID EP1');
                                else if (Array.isArray(r)) {
                                    st.rx = Number(st.rx || 0) + r.length; st.echo = 'HID report';
                                    st.phase = st.phase === 'hidRep1' ? 'hidRepDescSetup' : st.phase === 'hidRep2' ? 'setupStall' : 'hidWaitDone';
                                    st.waits = 0;
                                } else if (bump()) fail('HID report timeout');
                                break;
                            }
                            case 'hidRepDescSetup':
                                try { mcu.usbInjectSetup([0x81, 0x06, 0x00, 0x22, 0x00, 0x00, 0xFF, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidRepDescTake'; st.waits = 0;
                                break;
                            case 'hidRepDescTake': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on report desc');
                                else if (Array.isArray(r)) { outZlp(0); st.phase = 'hidSetProtoSetup'; st.waits = 0; }
                                else if (bump()) fail('report desc timeout');
                                break;
                            }
                            case 'hidSetProtoSetup':
                                try { mcu.usbInjectSetup([0x21, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidSetProtoTake'; st.waits = 0;
                                break;
                            case 'hidSetProtoTake': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) { if (r.length !== 0) fail('SET_PROTOCOL should ZLP'); else { st.phase = 'hidGetProtoSetup'; st.waits = 0; } }
                                else if (bump()) fail('SET_PROTOCOL timeout');
                                break;
                            }
                            case 'hidGetProtoSetup':
                                try { mcu.usbInjectSetup([0xA1, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidGetProtoTake'; st.waits = 0;
                                break;
                            case 'hidGetProtoTake': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on GET_PROTOCOL');
                                else if (Array.isArray(r)) { outZlp(0); st.phase = 'hidSetIdleSetup'; st.waits = 0; }
                                else if (bump()) fail('GET_PROTOCOL timeout');
                                break;
                            }
                            case 'hidSetIdleSetup':
                                try { mcu.usbInjectSetup([0x21, 0x0A, 0x00, 0x7D, 0x00, 0x00, 0x00, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidSetIdleTake'; st.waits = 0;
                                break;
                            case 'hidSetIdleTake': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) { if (r.length !== 0) fail('SET_IDLE should ZLP'); else { st.phase = 'hidGetIdleSetup'; st.waits = 0; } }
                                else if (bump()) fail('SET_IDLE timeout');
                                break;
                            }
                            case 'hidGetIdleSetup':
                                try { mcu.usbInjectSetup([0xA1, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidGetIdleTake'; st.waits = 0;
                                break;
                            case 'hidGetIdleTake': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on GET_IDLE');
                                else if (Array.isArray(r)) { outZlp(0); st.phase = 'hidSetReportSetup'; st.waits = 0; }
                                else if (bump()) fail('GET_IDLE timeout');
                                break;
                            }
                            case 'hidSetReportSetup':
                                try { mcu.usbInjectSetup([0x21, 0x09, 0x00, 0x02, 0x00, 0x00, 0x01, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'hidSetReportOut'; st.waits = 0;
                                break;
                            case 'hidSetReportOut':
                                justOut = true;
                                try { mcu.usbInjectOut(0, [0x02]); } catch { fail('set report inject'); break; }
                                st.phase = 'hidSetReportTake'; st.waits = 0;
                                break;
                            case 'hidSetReportTake': {
                                const r = takeIn(0);
                                if (Array.isArray(r)) { if (r.length !== 0) fail('SET_REPORT status should ZLP'); else { st.phase = 'hidRep2'; st.waits = 0; } }
                                else if (bump()) fail('SET_REPORT timeout');
                                break;
                            }
                            case 'hidWaitDone':
                                if (uart.includes('USB hid done')) { say('USB_HOST:PASS'); st.echo = 'HID reports'; st.phase = 'done'; }
                                else if (bump()) fail('no USB hid done');
                                break;
                            // MSC bulk-only transport (engine usbhost.js
                            // kind=msc parity): GET_MAX_LUN, then CBW EP1 OUT
                            // / data+CSW EP1 IN rounds (TEST UNIT READY,
                            // INQUIRY, REQUEST SENSE, READ CAPACITY(10),
                            // READ(10) 1024B). OUT cases set justOut so the
                            // drain loop stops until the guest consumes.
                            case 'mscWaitEnum':
                                if (uart.includes('USB enum done')) { st.phase = 'mscMaxLunSetup'; st.waits = 0; }
                                else if (bump()) fail('no MSC enum done');
                                break;
                            case 'mscMaxLunSetup':
                                try { mcu.usbInjectSetup([0xA1, 0xFE, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]); } catch { fail('setup inject'); break; }
                                st.phase = 'mscMaxLunTake'; st.waits = 0;
                                break;
                            case 'mscMaxLunTake': {
                                const r = takeIn(0);
                                if (r === 'STALL') fail('STALL on GET_MAX_LUN');
                                else if (Array.isArray(r)) { outZlp(0); st.phase = 'mscTurOut'; st.waits = 0; }
                                else if (bump()) fail('GET_MAX_LUN timeout');
                                break;
                            }
                            case 'mscTurOut':
                                justOut = true;
                                try { mcu.usbInjectOut(1, cbwBytes(0x11111111, 0x00, 0, [0x00])); } catch { fail('bulk inject'); break; }
                                st.phase = 'mscTurTake'; st.waits = 0;
                                break;
                            case 'mscTurTake': {
                                const r = takeIn(1);
                                if (r === 'STALL') fail('STALL on TUR CSW');
                                else if (Array.isArray(r)) { st.rx = Number(st.rx || 0) + r.length; st.phase = 'mscInqOut'; st.waits = 0; }
                                else if (bump()) fail('TUR CSW timeout');
                                break;
                            }
                            case 'mscInqOut':
                                justOut = true;
                                try { mcu.usbInjectOut(1, cbwBytes(0x22222222, 0x80, 36, [0x12, 0, 0, 0, 36])); } catch { fail('bulk inject'); break; }
                                st.phase = 'mscInqTake1'; st.waits = 0;
                                break;
                            case 'mscInqTake1': case 'mscInqTake2': case 'mscSenseTake1': case 'mscSenseTake2':
                            case 'mscCapTake1': case 'mscCapTake2': case 'mscReadTake1': case 'mscReadTake2': {
                                const r = takeIn(1);
                                if (r === 'STALL') fail('STALL on MSC EP1');
                                else if (Array.isArray(r)) {
                                    st.rx = Number(st.rx || 0) + r.length;
                                    const nxt: Record<string, string> = {
                                        mscInqTake1: 'mscInqTake2', mscInqTake2: 'mscSenseOut',
                                        mscSenseTake1: 'mscSenseTake2', mscSenseTake2: 'mscCapOut',
                                        mscCapTake1: 'mscCapTake2', mscCapTake2: 'mscReadOut',
                                        mscReadTake1: 'mscReadTake2', mscReadTake2: 'mscWaitDone',
                                    };
                                    st.phase = nxt[st.phase] || 'mscWaitDone'; st.waits = 0;
                                } else if (bump()) fail('MSC EP1 timeout');
                                break;
                            }
                            case 'mscSenseOut':
                                justOut = true;
                                try { mcu.usbInjectOut(1, cbwBytes(0x33333333, 0x80, 18, [0x03, 0, 0, 0, 18])); } catch { fail('bulk inject'); break; }
                                st.phase = 'mscSenseTake1'; st.waits = 0;
                                break;
                            case 'mscCapOut':
                                justOut = true;
                                try { mcu.usbInjectOut(1, cbwBytes(0x44444444, 0x80, 8, [0x25])); } catch { fail('bulk inject'); break; }
                                st.phase = 'mscCapTake1'; st.waits = 0;
                                break;
                            case 'mscReadOut':
                                justOut = true;
                                try { mcu.usbInjectOut(1, cbwBytes(0x01020304, 0x80, 1024, [0x28, 0, 0, 0, 0, 2, 0, 0, 2, 0])); } catch { fail('bulk inject'); break; }
                                st.phase = 'mscReadTake1'; st.waits = 0;
                                break;
                            case 'mscWaitDone':
                                if (uart.includes('USB msc done')) { say('USB_HOST:PASS'); st.echo = 'MSC BOT'; st.phase = 'done'; }
                                else if (bump()) fail('no USB msc done');
                                break;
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
                        if (st.phase === beforePhase || st.phase === 'dead' || justOut) break;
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
                                try { (self as any).emitTxByte(tag.charCodeAt(i), 'uart0'); } catch { break; }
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
                // RX goes to the board's own Serial port. Preferred path:
                // the emulator's uart_addr injection (per-chip Serial
                // base from the registry table — correct on every family
                // layout: USART3/UART4/LPUART1/plain-USART bases differ
                // from the facade's fixed F4-layout USART_BASE slots).
                // Equivalent for the legacy chips (their uart_addr IS
                // their slot base). Fallback: the facade slot object.
                try {
                    const emu = (self.mcu as any)?._emu;
                    if (typeof emu?.sendUartByte === 'function') { emu.sendUartByte(value & 0xff); return; }
                } catch { /* ignore */ }
                const ch = String.fromCharCode(value & 0xff);
                try {
                    const port = f4SerialUsart(self.chip);
                    const u = (self.mcu as any)?.[`usart${port}`] || self.mcu?.usart1;
                    u?.send?.(ch);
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
                    // Guest-output pins are driven by the firmware (ODR);
                    // the harness must never force input_state on them.
                    // Engine CS selection reads input_state|output_state
                    // (gpio.rs read_port), so a net-idle HIGH mirrored
                    // here permanently deselects SPI regfiles whose CSN
                    // the guest pulls LOW (NRF24 STATUS:FF, node-proven
                    // via gpio.pin.setInput(true)). Regfile CS pins are
                    // skipped+cleared outright (boot pre-poll latches
                    // input_state while MODER is still input-at-reset,
                    // before any mode guard could engage); other output
                    // pins (MODER!=00) keep input_state cleared.
                    try {
                        const pinKey = `P${m[1]}${Number(m[2])}`;
                        const rfSet = (self as any).f4RfCsPins;
                        if (rfSet && typeof rfSet.has === 'function' && rfSet.has(pinKey)) {
                            try { self.mcu?.gpio?.pin?.(m[1], Number(m[2]))?.setInput?.(false); } catch { /* ignore */ }
                            return;
                        }
                        const emu0 = (self.mcu as any)?._emu;
                        if (emu0 && typeof emu0.periphRead === 'function') {
                            const moderAddr = 0x40020000 + (m[1].charCodeAt(0) - 65) * 0x400;
                            const mode = (Number(emu0.periphRead(moderAddr, 4)) >>> (Number(m[2]) * 2)) & 3;
                            if (mode !== 0) {
                                try { self.mcu?.gpio?.pin?.(m[1], Number(m[2]))?.setInput?.(false); } catch { /* ignore */ }
                                return;
                            }
                        }
                    } catch { /* mode probe never blocks injection */ }
                    self.mcu?.gpio?.pin?.(m[1], Number(m[2]))?.setInput?.(!!high);
                    // IDR is what digitalRead() samples. The engine only
                    // refreshes it on an observed edge, so a level static from
                    // reset reads 0 forever. Mirror it directly (GPIO base
                    // 0x40020000, IDR +0x10, 0x400 stride; F4 register map).
                    try {
                        const emu = (self.mcu as any)?._emu;
                        if (emu && typeof emu.periphRead === 'function' && typeof emu.periphWrite === 'function') {
                            const idrAddr = 0x40020010 + (m[1].charCodeAt(0) - 65) * 0x400;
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
            const gwUrl = resolveGatewayUrl(battrs?.gatewayUrl, isPrivate, this.netGatewayUrl || GATEWAY_DEFAULT_URL);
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
                                    room: s.room || '',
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
        // LEDs outside the A–E subset (F429 PG13, F469I PG6, F769I PJ13,
        // N657X0 PG0) — watch the LED pin explicitly, whatever bank.
        if (!['A', 'B', 'C', 'D', 'E'].includes(led.bank)) {
            try {
                const h = this.mcu.gpio.pin(led.bank, led.pin);
                const label = `P${led.bank}${led.pin}`;
                const u = h.on('change', (high: boolean) => {
                    this.publishGpio(label, !!high);
                    try { (this.instances.get(this.boardId) as any)?.setState?.({ builtInLed: !!high }); } catch { /* ignore */ }
                });
                if (typeof u === 'function') unsubs.push(u);
            } catch { /* skip missing pin (bank absent on this chip) */ }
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
        const steady = Math.max(0, deltaMs) * 500000 * speed;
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
        // USB-host cadence: the runner drains the USB host once per tick
        // (in drainUartOut), but the guest firmware's WAIT budgets are
        // 3M polls (~15M inst) per gate (USBRST/ENUMDNE/RX). At the 60M
        // cap the guest burns a whole gate budget between drains (FAIL
        // enumdne/rx while host-side GINTSTS already shows the latch —
        // the engine usbhost comment's per-burst failure). Cap ticks at
        // 2M inst when a USB device sink is on the board so every latch
        // lands ~7x inside its budget (engine harness drains per 20K
        // step; 2M/tick at 2ms ticks still allows 1G inst/s ceiling).
        try { if ((this as any).f4Sinks?.usb) return 2_000_000; } catch { /* ignore */ }
        // 8M (1.2M -> 4M -> 6M -> 8M): bounds a stalled tab while letting
        // 10M (1.2M -> 4M -> 6M -> 8M -> 10M): bounds a stalled tab while
        // letting each tick cover ~60 guest-ms at the rate above. The
        // governor still holds sustained guest time to speed x wall.
        return 60_000_000;
    }
}
