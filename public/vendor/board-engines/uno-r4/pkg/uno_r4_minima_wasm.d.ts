/* tslint:disable */
/* eslint-disable */

export class UnoR4Minima {
    free(): void;
    [Symbol.dispose](): void;
    fault_len(): number;
    fault_op1(): number;
    fault_op2(): number;
    fault_pc(): number;
    get_ipsr(): number;
    get_pc(): number;
    get_primask(): number;
    get_regs(): Uint32Array;
    get_sp(): number;
    get_xpsr(): number;
    static init_system(): void;
    /**
     * Load an Arduino app image at APP_BASE=0x4000 (bootloader offset).
     * Pass explicit bases via `load_firmware_at` for EK/zero-boot images.
     */
    load_firmware(data: Uint8Array): void;
    /**
     * Load firmware bytes at an explicit base (EK images use 0x00000000).
     */
    load_firmware_at(data: Uint8Array, base: number): void;
    mem_fault(): number;
    mem_read(addr: number, len: number): Uint8Array;
    mem_write(addr: number, data: Uint8Array): void;
    constructor(sp: number, pc: number);
    /**
     * EK-RA4M1 constructor: same silicon, zero-boot (no APP_BASE).
     */
    static new_ek_ra4m1(sp: number, pc: number): UnoR4Minima;
    read32(addr: number): number;
    read8(addr: number): number;
    reset_cpu(sp: number, pc: number): void;
    set_deliver_irqs(v: boolean): void;
    sleeping(): boolean;
    step(budget: number): number;
    take_trace(): Uint32Array;
    trace_start(): void;
    trace_stop(): void;
    wake(): void;
    write32(addr: number, v: number): void;
    write8(addr: number, v: number): void;
}

export class WasmCpu {
    free(): void;
    [Symbol.dispose](): void;
    fault_len(): number;
    fault_op1(): number;
    fault_op2(): number;
    /**
     * Fault program counter, or 0xFFFF_FFFF when running clean.
     */
    fault_pc(): number;
    get_fpscr(): number;
    get_ipsr(): number;
    get_pc(): number;
    get_primask(): number;
    get_regs(): Uint32Array;
    get_sp(): number;
    get_sregs(): Uint32Array;
    get_xpsr(): number;
    /**
     * Load firmware bytes (writes through flash protection).
     */
    load_firmware(data: Uint8Array, base: number): void;
    /**
     * Last unmapped-memory access address, or 0xFFFF_FFFF when none.
     */
    mem_fault(): number;
    mem_read(addr: number, len: number): Uint8Array;
    mem_write(addr: number, data: Uint8Array): void;
    /**
     * EK-RA4M1 CPU+memory: same RA4M1 map as Minima (256KB flash at
     * 0x00000000, 32KB SRAM at 0x20000000). Boot from the zero vector
     * table (no APP_BASE offset); LED1 is P106.
     */
    static new_ek_ra4m1(sp: number, pc: number): WasmCpu;
    /**
     * RA4M1 CPU+memory: 256KB flash at 0x00000000, 32KB SRAM at 0x20000000.
     */
    constructor(sp: number, pc: number);
    read32(addr: number): number;
    read8(addr: number): number;
    reset_cpu(sp: number, pc: number): void;
    /**
     * Enable/disable inline guest exception delivery. Off by default.
     */
    set_deliver_irqs(v: boolean): void;
    sleeping(): boolean;
    step(budget: number): number;
    take_trace(): Uint32Array;
    /**
     * PC-trace control for differential debugging (see cpu::trace_*).
     */
    trace_start(): void;
    trace_stop(): void;
    wake(): void;
    write32(addr: number, v: number): void;
    write8(addr: number, v: number): void;
}

/**
 * Remove a channel override.
 */
export function adc_clear_channel_value(channel: number): void;

/**
 * Force an ADC channel to read `value` (14-bit) instead of the default.
 */
export function adc_set_channel_value(channel: number, value: number): void;

/**
 * Arduino pin number -> packed (port << 8 | bit), or -1 when unmapped.
 * Covers D0-D13 + A0-A5 (14-19); TX/RX LEDs and SWD pins are not
 * Arduino-numbered and return -1.
 */
export function arduino_pin_to_port_bit(pin: number): number;

/**
 * Board identity for component runners (OpenHW-style platforms poll
 * this once instead of hardcoding silicon constants).
 * Layout: [chip_id, flash_bytes, ram_bytes, dataflash_bytes,
 * app_base, fcpu_hz, board_kind] where chip_id 0x4D31 = "M1" (RA4M1)
 * and board_kind 0 = Minima, 1 = EK-RA4M1.
 */
export function board_info(): Uint32Array;

/**
 * Test-jig CAN error injection: stuff `rx` receive / `tx` transmit
 * errors into CAN0's counters (EWF/EPF/BOEF + ERI event per EIER).
 */
export function can_inject_errors(rx: number, tx: number): void;

/**
 * CAN mailbox exchange for bus components (Wokwi-style `onCanFrame`).
 * Programs MB`mbox` as TX with standard `id` + up to 8 `data` bytes,
 * arms self-test loopback + a RECREQ receiver, ticks once, and returns
 * the received frame `[id_hi, id_lo, dlc, d0..d7]` (empty when the TX
 * never completed or no receiver matched — same verdict the
 * `ra4m1_map_can_loopback` proof asserts via MMIO).
 * Requires operation mode setup by the guest (CTLR CANM); this only
 * stages one frame on the virtual wire.
 */
export function can_send_frame(mbox: number, id: number, data: Uint8Array): Uint32Array;

/**
 * Drain CAN RX FIFO heads for bus components. Returns the queued
 * frames back-to-back as `[id, dlc, d0..d7]` 10-word groups (empty
 * when the FIFO is empty). Mirrors the MB24 + RFPCR=0xFF pop the
 * `ra4m1_map_can_fifo` proof performs via MMIO.
 */
export function can_take_rx_fifo(): Uint32Array;

/**
 * Remove a CTSU channel override.
 */
export function ctsu_clear_channel_value(channel: number): void;

/**
 * Force a CTSU channel to read `value` (16-bit, saturating) instead of
 * the default touch count.
 */
export function ctsu_set_channel_value(channel: number, value: number): void;

/**
 * DAC12 analog-output poll for the DAC-equipped pins (A0 = ch0,
 * A1 = ch1): `[value12, enabled]` (enabled = DACR DAOE bit). The
 * Renesas core routes `analogWrite(A0/A1)` to DAC12, not GPT PWM.
 * Empty vector when the DAC model is absent.
 */
export function dac_poll(channel: number): Uint32Array;

/**
 * Consume a completed-DMA latch (true once per completion). Same bit
 * the guest DMAC completion service raises via the sync path.
 */
export function dma_check_completion(stream_idx: number): boolean;

/**
 * DMA queue depth for bus/scheduler components (how many staged
 * transfers — memcopy units + DMAC_EV event units — are still waiting
 * in the sync path). Nonzero while event-driven DMA is in flight.
 */
export function dma_pending_count(): number;

/**
 * Mark a DMA stream completed from the component side (same latch the
 * sync path sets when a unit executes). `dma_check_completion` then
 * reports it once. Same name as the snapshot core's legacy helper so
 * runners use one spelling on both cores.
 */
export function dma_set_completed(stream_idx: number, success: boolean): void;

/**
 * Take one queued DMA transfer descriptor without executing it, as
 * `[dir, stream, src, dst, size, peri_addr, peripheral, pinc, psize]`
 * (same layout as `DmaTransfer::to_u32_vec`; dir 0=Read 1=Write
 * 2=MemCopy). Empty when the queue is empty or `index` is out of
 * range. Drains oldest-first like the sync path; the CPU-side drain
 * is unaffected (it takes only due memcopy units).
 */
export function dma_take_pending(index: number): Uint32Array;

/**
 * DTC engine state for timer/scheduler components: is any DTC
 * activation still staged (waiting for the sync path to fire it)?
 */
export function dtc_has_pending(): boolean;

export function get_next_pending_interrupt(): number;

/**
 * Collect UART output since last call.
 */
export function get_uart_output(): string;

/**
 * Inject an external edge on an Arduino pin's IRQ line and report the
 * D13 LED level after it (convenience for button components: edge +
 * verdict in one call). `line` is the ICU IRQ line (e.g. 0 for D2),
 * `falling` the edge direction. Returns the PODR bit of P111 (1 = LED
 * on). Prefer `icu_pin_edge` + `gpio_read_pin(13)` when the runner
 * needs the steps separated.
 */
export function gpio_button_press(line: number, falling: boolean): number;

/**
 * Read one Arduino pin's live output level (PODR bit). Returns 0/1,
 * or -1 for an unmapped pin number. This is the component-facing
 * GPIO read: direction-agnostic, no model side effects (plain MMIO
 * word read, PODR = high half of the settled PCNTR1 layout).
 */
export function gpio_read_pin(pin: number): number;

/**
 * Drive one Arduino pin's input level (PIDR bit) from a virtual
 * component (button, jumper, wired peer). Returns false for an
 * unmapped pin. Direction-agnostic like the `set_input` hook the
 * SoftwareSerial wire uses; firmware observes it via `digitalRead`
 * (PIDR path) or `icu_pin_edge` (IRQ path).
 */
export function gpio_set_pin_input(pin: number, level: boolean): boolean;

/**
 * Check if any interrupt is pending (non-consuming).
 */
export function has_pending_interrupt(): boolean;

/**
 * I2C bus exchange for attached I2C components (Wokwi-style
 * `onI2CWrite/onI2CRead`). `addr` is the 7-bit slave address, `write`
 * the bytes the external master sends after the address, `read_len`
 * how many bytes it then clocks back. Returns the virtual-EEPROM
 * reply bytes (empty when the address NACKs — only 0x50 answers on
 * the jig path; shared-bus SAR slaves answer via the fabric when a
 * guest slave offers the address). Does not disturb guest-master
 * state: it runs purely on the EEPROM backing + fabric match.
 */
export function i2c_exchange(addr: number, write: Uint8Array, read_len: number): Uint8Array;

/**
 * Inject an external-pin edge on ICU IRQ line (virtual button press
 * for `attachInterrupt` sketches). Returns whether the line fired.
 */
export function icu_pin_edge(line: number, falling: boolean): boolean;

/**
 * Initialize the emulator with the EK-RA4M1 target (same RA4M1 silicon
 * and peripheral map as Minima; board conventions differ: flash boots
 * at 0x00000000 with no Arduino bootloader, user LED1 is on P106).
 */
export function init_ek_ra4m1(): void;

/**
 * Initialize the emulator with the RA4M1 (UNO R4) peripheral map.
 */
export function init_ra4m1(): void;

export function is_watchdog_reset_requested(): boolean;

/**
 * Inject a key press on KINT KR `key` (virtual key matrix for the
 * key-return controller). Returns whether it fired (controller enabled).
 */
export function kint_key_press(key: number): boolean;

/**
 * Drain the LED-matrix GPIO trace (one 12-port snapshot per PORT/PFS
 * write, oldest first). Used by the Matrix demo to reconstruct the
 * charlieplex frame without sampling luck.
 */
export function matrix_trace_take(): Uint32Array;

/**
 * Peek UART output WITHOUT consuming it (demo polling: the Rust proofs
 * use `.contains("got=A5")` on the live buffer; draining here would
 * eat the verdict before the check sees it).
 */
export function peek_uart_output(): string;

export function periph_read(addr: number, width: number): number;

export function periph_write(addr: number, width: number, value: number): void;

/**
 * Clear all process-lifetime globals so a NEW emulator instance starts
 * clean. Must be called before creating that instance.
 */
export function reset_state(): void;

/**
 * RTC calendar poll for clock/date components (no BCD decode needed).
 * Returns `[sec, min, hour, day, mon, year_lo, year_hi]` as raw BCD
 * bytes straight from the counters (same values the RTC tab renders).
 */
export function rtc_read_bcd(): Uint32Array;

/**
 * SCI UART status poll for serial components (no MMIO decode needed).
 * Returns `[tx_ready, rx_ready, rx_byte]`: `tx_ready` = TDRE&&TEND
 * (firmware may write TDR), `rx_ready` = RDRF (a byte waits in RDR),
 * `rx_byte` = the staged RDR value (peeked, NOT consumed — the guest
 * still drains it via its own RDR read, like the SPI peek contract).
 * `base` is the channel base (SCI0 0x40070000 + ch*0x20).
 */
export function sci_poll(base: number): Uint32Array;

/**
 * Inject a received byte into the SCI UART at the given base address.
 * Drain one SCI channel's TX bytes since last call (byte-exact,
 * including >=0x80; the legacy string console mangles those and
 * mixes channels). `base` = SCI0 0x40070000 + ch*0x20; the WiFi
 * variant's ESP32-S3 modem link is SCI1 = 0x40070020.
 */
export function sci_take_tx(base: number): Uint8Array;

/**
 * Copy out one 512B virtual-SD block (empty when out of range).
 */
export function sd_read_block(block: number): Uint8Array;

/**
 * Wire a TX pin to an RX pin for the SoftwareSerial loopback demo
 * (TX PODR changes mirror into RX PIDR + edge IRQ). Must be called
 * after `init_ra4m1()` and before booting the `r4sser` firmware:
 * `soft_wire(1, 4, 1, 5, 0)` = P104 (D3 TX) -> P105 (D2 RX, IRQ0).
 */
export function soft_wire(tx_port: number, tx_bit: number, rx_port: number, rx_bit: number, irq_line: number): void;

/**
 * RSPI byte exchange for attached SPI components (Wokwi-style
 * `onSPIByte`). Clocks one MOSI byte through the channel at `base`
 * (0x40072000 SPI0 / 0x40072100 SPI1): when the channel is a staged
 * slave (MSTR=0) the byte lands in its RDR and the staged reply
 * shifts out; when it is a master the normal SD/slave/jig/0xFF MISO
 * path answers. Returns `[miso, spsr]` where SPSR packs live
 * SPRF(b7)+SPTEF(b5, always set)+OVRF(b0) — same bits the MMIO proof
 * reads at SPDR+0x03. Side-effect profile matches a bus clock edge
 * (RDR/SPRF/OVRF move like HW); polled firmware still reads its byte
 * via the normal SPDR data read.
 */
export function spi_exchange(base: number, mosi: number): Uint32Array;

/**
 * Tie an SCI channel's MOSI to MISO (SPI loopback jig) or not.
 * Off by default: idle MISO reads pulled-up 0xFF.
 */
export function spi_set_loopback(addr: number, on: boolean): void;

/**
 * Arm the virtual SD card (SPI mode) on an RSPI channel base, or not.
 * When armed, the channel's master MOSI stream feeds the SD engine.
 * Off by default.
 */
export function spi_set_sd_card(addr: number, on: boolean): void;

/**
 * SSI audio sample bridge for speaker/mic components (Wokwi-style
 * `onI2SData`). Pushes guest TX-drained words into the returned tail
 * and feeds `rx` samples into the RX FIFO (pattern counter continues
 * after them). Layout: `[tx_drained..., 0xFFFF_FFFF, rx_depth]` —
 * the sentinel splits the two halves; empty halves are legal.
 * TX drains only while TEN runs and RX only fills while REN runs
 * (same gates the `ra4m1_map_ssi` proof drives via MMIO).
 */
export function ssi_exchange(rx: Uint32Array): Uint32Array;

/**
 * Advance the instruction clock by `delta` and tick peripherals once.
 */
export function tick_n(delta: number): void;

/**
 * Run one peripheral-model tick WITHOUT advancing the instruction clock.
 */
export function tick_peripherals(): void;

export function uart_rx_byte(addr: number, byte: number): boolean;

/**
 * Virtual-host: attach with VBUS.
 */
export function usb_host_attach(): void;

/**
 * Virtual-host: bus reset (DVST + DVSQ=DEF).
 */
export function usb_host_reset(): void;

/**
 * Virtual-host: bus activity again (RESM latches, DVSQ restored).
 */
export function usb_host_resume(): void;

/**
 * Virtual-host: deliver a SETUP packet (CTRT + stage=RDATA).
 */
export function usb_host_setup(req: number, val: number, idx: number, len: number): void;

/**
 * Virtual-host: status-stage completion (CTRT + stage idle).
 */
export function usb_host_status_done(): void;

/**
 * Virtual-host: 3ms bus idle (DVSQ -> SUSPx, TinyUSB suspend path).
 */
export function usb_host_suspend(): void;

/**
 * Virtual-host: queue received bytes on a pipe (Serial.read path).
 */
export function usb_rx_inject(pipe: number, data: Uint8Array): void;

/**
 * Drain captured USB TX bytes (virtual-host sink) since last call.
 */
export function usb_take_tx(): Uint8Array;

/**
 * WDT/IWDT countdown poll for reset/scheduler components. Returns
 * `[down, reload]`: ticks remaining and the TOPS-programmed period
 * (64/256/1024/4096; FSP default TOPS=3 = 4096). `base` is
 * 0x40044200 (WDT) or 0x40044400 (IWDT). A latched expiry also raises
 * the shared watchdog flag (`is_watchdog_reset_requested`).
 */
export function wdt_poll(base: number): Uint32Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_unor4minima_free: (a: number, b: number) => void;
    readonly __wbg_wasmcpu_free: (a: number, b: number) => void;
    readonly adc_clear_channel_value: (a: number) => void;
    readonly adc_set_channel_value: (a: number, b: number) => void;
    readonly arduino_pin_to_port_bit: (a: number) => number;
    readonly board_info: () => [number, number];
    readonly can_inject_errors: (a: number, b: number) => void;
    readonly can_send_frame: (a: number, b: number, c: number, d: number) => [number, number];
    readonly can_take_rx_fifo: () => [number, number];
    readonly ctsu_clear_channel_value: (a: number) => void;
    readonly ctsu_set_channel_value: (a: number, b: number) => void;
    readonly dac_poll: (a: number) => [number, number];
    readonly dma_check_completion: (a: number) => number;
    readonly dma_pending_count: () => number;
    readonly dma_set_completed: (a: number, b: number) => void;
    readonly dma_take_pending: (a: number) => [number, number];
    readonly dtc_has_pending: () => number;
    readonly get_next_pending_interrupt: () => number;
    readonly get_uart_output: () => [number, number];
    readonly gpio_button_press: (a: number, b: number) => number;
    readonly gpio_read_pin: (a: number) => number;
    readonly gpio_set_pin_input: (a: number, b: number) => number;
    readonly has_pending_interrupt: () => number;
    readonly i2c_exchange: (a: number, b: number, c: number, d: number) => [number, number];
    readonly icu_pin_edge: (a: number, b: number) => number;
    readonly init_ek_ra4m1: () => void;
    readonly init_ra4m1: () => void;
    readonly is_watchdog_reset_requested: () => number;
    readonly kint_key_press: (a: number) => number;
    readonly matrix_trace_take: () => [number, number];
    readonly peek_uart_output: () => [number, number];
    readonly periph_read: (a: number, b: number) => number;
    readonly periph_write: (a: number, b: number, c: number) => void;
    readonly reset_state: () => void;
    readonly rtc_read_bcd: () => [number, number];
    readonly sci_poll: (a: number) => [number, number];
    readonly sci_take_tx: (a: number) => [number, number];
    readonly sd_read_block: (a: number) => [number, number];
    readonly soft_wire: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spi_exchange: (a: number, b: number) => [number, number];
    readonly spi_set_loopback: (a: number, b: number) => void;
    readonly spi_set_sd_card: (a: number, b: number) => void;
    readonly ssi_exchange: (a: number, b: number) => [number, number];
    readonly tick_n: (a: number) => void;
    readonly tick_peripherals: () => void;
    readonly uart_rx_byte: (a: number, b: number) => number;
    readonly unor4minima_fault_len: (a: number) => number;
    readonly unor4minima_fault_op1: (a: number) => number;
    readonly unor4minima_fault_op2: (a: number) => number;
    readonly unor4minima_fault_pc: (a: number) => number;
    readonly unor4minima_get_ipsr: (a: number) => number;
    readonly unor4minima_get_pc: (a: number) => number;
    readonly unor4minima_get_primask: (a: number) => number;
    readonly unor4minima_get_regs: (a: number) => [number, number];
    readonly unor4minima_get_sp: (a: number) => number;
    readonly unor4minima_get_xpsr: (a: number) => number;
    readonly unor4minima_init_system: () => void;
    readonly unor4minima_load_firmware: (a: number, b: number, c: number) => void;
    readonly unor4minima_load_firmware_at: (a: number, b: number, c: number, d: number) => void;
    readonly unor4minima_mem_fault: (a: number) => number;
    readonly unor4minima_mem_read: (a: number, b: number, c: number) => [number, number];
    readonly unor4minima_mem_write: (a: number, b: number, c: number, d: number) => void;
    readonly unor4minima_new: (a: number, b: number) => number;
    readonly unor4minima_new_ek_ra4m1: (a: number, b: number) => number;
    readonly unor4minima_read32: (a: number, b: number) => number;
    readonly unor4minima_read8: (a: number, b: number) => number;
    readonly unor4minima_reset_cpu: (a: number, b: number, c: number) => void;
    readonly unor4minima_set_deliver_irqs: (a: number, b: number) => void;
    readonly unor4minima_sleeping: (a: number) => number;
    readonly unor4minima_step: (a: number, b: number) => number;
    readonly unor4minima_take_trace: (a: number) => [number, number];
    readonly unor4minima_trace_start: (a: number) => void;
    readonly unor4minima_trace_stop: (a: number) => void;
    readonly unor4minima_wake: (a: number) => void;
    readonly unor4minima_write32: (a: number, b: number, c: number) => void;
    readonly unor4minima_write8: (a: number, b: number, c: number) => void;
    readonly usb_host_attach: () => void;
    readonly usb_host_reset: () => void;
    readonly usb_host_resume: () => void;
    readonly usb_host_setup: (a: number, b: number, c: number, d: number) => void;
    readonly usb_host_status_done: () => void;
    readonly usb_host_suspend: () => void;
    readonly usb_rx_inject: (a: number, b: number, c: number) => void;
    readonly usb_take_tx: () => [number, number];
    readonly wasmcpu_fault_len: (a: number) => number;
    readonly wasmcpu_fault_op1: (a: number) => number;
    readonly wasmcpu_fault_op2: (a: number) => number;
    readonly wasmcpu_fault_pc: (a: number) => number;
    readonly wasmcpu_get_fpscr: (a: number) => number;
    readonly wasmcpu_get_ipsr: (a: number) => number;
    readonly wasmcpu_get_pc: (a: number) => number;
    readonly wasmcpu_get_primask: (a: number) => number;
    readonly wasmcpu_get_regs: (a: number) => [number, number];
    readonly wasmcpu_get_sp: (a: number) => number;
    readonly wasmcpu_get_sregs: (a: number) => [number, number];
    readonly wasmcpu_get_xpsr: (a: number) => number;
    readonly wasmcpu_load_firmware: (a: number, b: number, c: number, d: number) => void;
    readonly wasmcpu_mem_fault: (a: number) => number;
    readonly wasmcpu_mem_read: (a: number, b: number, c: number) => [number, number];
    readonly wasmcpu_mem_write: (a: number, b: number, c: number, d: number) => void;
    readonly wasmcpu_new_ek_ra4m1: (a: number, b: number) => number;
    readonly wasmcpu_new_ra4m1: (a: number, b: number) => number;
    readonly wasmcpu_read32: (a: number, b: number) => number;
    readonly wasmcpu_read8: (a: number, b: number) => number;
    readonly wasmcpu_reset_cpu: (a: number, b: number, c: number) => void;
    readonly wasmcpu_set_deliver_irqs: (a: number, b: number) => void;
    readonly wasmcpu_sleeping: (a: number) => number;
    readonly wasmcpu_step: (a: number, b: number) => number;
    readonly wasmcpu_take_trace: (a: number) => [number, number];
    readonly wasmcpu_trace_start: (a: number) => void;
    readonly wasmcpu_trace_stop: (a: number) => void;
    readonly wasmcpu_wake: (a: number) => void;
    readonly wasmcpu_write32: (a: number, b: number, c: number) => void;
    readonly wasmcpu_write8: (a: number, b: number, c: number) => void;
    readonly wdt_poll: (a: number) => [number, number];
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
