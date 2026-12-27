/* @ts-self-types="./uno_r4_minima_wasm.d.ts" */

export class UnoR4Minima {
    static __wrap(ptr) {
        const obj = Object.create(UnoR4Minima.prototype);
        obj.__wbg_ptr = ptr;
        UnoR4MinimaFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        UnoR4MinimaFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_unor4minima_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    fault_len() {
        const ret = wasm.unor4minima_fault_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    fault_op1() {
        const ret = wasm.unor4minima_fault_op1(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    fault_op2() {
        const ret = wasm.unor4minima_fault_op2(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    fault_pc() {
        const ret = wasm.unor4minima_fault_pc(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_ipsr() {
        const ret = wasm.unor4minima_get_ipsr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_pc() {
        const ret = wasm.unor4minima_get_pc(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_primask() {
        const ret = wasm.unor4minima_get_primask(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get_regs() {
        const ret = wasm.unor4minima_get_regs(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get_sp() {
        const ret = wasm.unor4minima_get_sp(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_xpsr() {
        const ret = wasm.unor4minima_get_xpsr(this.__wbg_ptr);
        return ret >>> 0;
    }
    static init_system() {
        wasm.unor4minima_init_system();
    }
    /**
     * Load an Arduino app image at APP_BASE=0x4000 (bootloader offset).
     * Pass explicit bases via `load_firmware_at` for EK/zero-boot images.
     * @param {Uint8Array} data
     */
    load_firmware(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.unor4minima_load_firmware(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Load firmware bytes at an explicit base (EK images use 0x00000000).
     * @param {Uint8Array} data
     * @param {number} base
     */
    load_firmware_at(data, base) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.unor4minima_load_firmware_at(this.__wbg_ptr, ptr0, len0, base);
    }
    /**
     * @returns {number}
     */
    mem_fault() {
        const ret = wasm.unor4minima_mem_fault(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} addr
     * @param {number} len
     * @returns {Uint8Array}
     */
    mem_read(addr, len) {
        const ret = wasm.unor4minima_mem_read(this.__wbg_ptr, addr, len);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} addr
     * @param {Uint8Array} data
     */
    mem_write(addr, data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.unor4minima_mem_write(this.__wbg_ptr, addr, ptr0, len0);
    }
    /**
     * @param {number} sp
     * @param {number} pc
     */
    constructor(sp, pc) {
        const ret = wasm.unor4minima_new(sp, pc);
        this.__wbg_ptr = ret;
        UnoR4MinimaFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * EK-RA4M1 constructor: same silicon, zero-boot (no APP_BASE).
     * @param {number} sp
     * @param {number} pc
     * @returns {UnoR4Minima}
     */
    static new_ek_ra4m1(sp, pc) {
        const ret = wasm.unor4minima_new_ek_ra4m1(sp, pc);
        return UnoR4Minima.__wrap(ret);
    }
    /**
     * @param {number} addr
     * @returns {number}
     */
    read32(addr) {
        const ret = wasm.unor4minima_read32(this.__wbg_ptr, addr);
        return ret >>> 0;
    }
    /**
     * @param {number} addr
     * @returns {number}
     */
    read8(addr) {
        const ret = wasm.unor4minima_read8(this.__wbg_ptr, addr);
        return ret;
    }
    /**
     * @param {number} sp
     * @param {number} pc
     */
    reset_cpu(sp, pc) {
        wasm.unor4minima_reset_cpu(this.__wbg_ptr, sp, pc);
    }
    /**
     * @param {boolean} v
     */
    set_deliver_irqs(v) {
        wasm.unor4minima_set_deliver_irqs(this.__wbg_ptr, v);
    }
    /**
     * @returns {boolean}
     */
    sleeping() {
        const ret = wasm.unor4minima_sleeping(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {number} budget
     * @returns {number}
     */
    step(budget) {
        const ret = wasm.unor4minima_step(this.__wbg_ptr, budget);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    take_trace() {
        const ret = wasm.unor4minima_take_trace(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    trace_start() {
        wasm.unor4minima_trace_start(this.__wbg_ptr);
    }
    trace_stop() {
        wasm.unor4minima_trace_stop(this.__wbg_ptr);
    }
    wake() {
        wasm.unor4minima_wake(this.__wbg_ptr);
    }
    /**
     * @param {number} addr
     * @param {number} v
     */
    write32(addr, v) {
        wasm.unor4minima_write32(this.__wbg_ptr, addr, v);
    }
    /**
     * @param {number} addr
     * @param {number} v
     */
    write8(addr, v) {
        wasm.unor4minima_write8(this.__wbg_ptr, addr, v);
    }
}
if (Symbol.dispose) UnoR4Minima.prototype[Symbol.dispose] = UnoR4Minima.prototype.free;

export class WasmCpu {
    static __wrap(ptr) {
        const obj = Object.create(WasmCpu.prototype);
        obj.__wbg_ptr = ptr;
        WasmCpuFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmCpuFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmcpu_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    fault_len() {
        const ret = wasm.wasmcpu_fault_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    fault_op1() {
        const ret = wasm.wasmcpu_fault_op1(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    fault_op2() {
        const ret = wasm.wasmcpu_fault_op2(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fault program counter, or 0xFFFF_FFFF when running clean.
     * @returns {number}
     */
    fault_pc() {
        const ret = wasm.wasmcpu_fault_pc(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_fpscr() {
        const ret = wasm.wasmcpu_get_fpscr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_ipsr() {
        const ret = wasm.wasmcpu_get_ipsr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_pc() {
        const ret = wasm.wasmcpu_get_pc(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get_primask() {
        const ret = wasm.wasmcpu_get_primask(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get_regs() {
        const ret = wasm.wasmcpu_get_regs(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get_sp() {
        const ret = wasm.wasmcpu_get_sp(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get_sregs() {
        const ret = wasm.wasmcpu_get_sregs(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get_xpsr() {
        const ret = wasm.wasmcpu_get_xpsr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Load firmware bytes (writes through flash protection).
     * @param {Uint8Array} data
     * @param {number} base
     */
    load_firmware(data, base) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.wasmcpu_load_firmware(this.__wbg_ptr, ptr0, len0, base);
    }
    /**
     * Last unmapped-memory access address, or 0xFFFF_FFFF when none.
     * @returns {number}
     */
    mem_fault() {
        const ret = wasm.wasmcpu_mem_fault(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} addr
     * @param {number} len
     * @returns {Uint8Array}
     */
    mem_read(addr, len) {
        const ret = wasm.wasmcpu_mem_read(this.__wbg_ptr, addr, len);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} addr
     * @param {Uint8Array} data
     */
    mem_write(addr, data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.wasmcpu_mem_write(this.__wbg_ptr, addr, ptr0, len0);
    }
    /**
     * EK-RA4M1 CPU+memory: same RA4M1 map as Minima (256KB flash at
     * 0x00000000, 32KB SRAM at 0x20000000). Boot from the zero vector
     * table (no APP_BASE offset); LED1 is P106.
     * @param {number} sp
     * @param {number} pc
     * @returns {WasmCpu}
     */
    static new_ek_ra4m1(sp, pc) {
        const ret = wasm.wasmcpu_new_ek_ra4m1(sp, pc);
        return WasmCpu.__wrap(ret);
    }
    /**
     * RA4M1 CPU+memory: 256KB flash at 0x00000000, 32KB SRAM at 0x20000000.
     * @param {number} sp
     * @param {number} pc
     */
    constructor(sp, pc) {
        const ret = wasm.wasmcpu_new_ra4m1(sp, pc);
        this.__wbg_ptr = ret;
        WasmCpuFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {number} addr
     * @returns {number}
     */
    read32(addr) {
        const ret = wasm.wasmcpu_read32(this.__wbg_ptr, addr);
        return ret >>> 0;
    }
    /**
     * @param {number} addr
     * @returns {number}
     */
    read8(addr) {
        const ret = wasm.wasmcpu_read8(this.__wbg_ptr, addr);
        return ret;
    }
    /**
     * @param {number} sp
     * @param {number} pc
     */
    reset_cpu(sp, pc) {
        wasm.wasmcpu_reset_cpu(this.__wbg_ptr, sp, pc);
    }
    /**
     * Enable/disable inline guest exception delivery. Off by default.
     * @param {boolean} v
     */
    set_deliver_irqs(v) {
        wasm.wasmcpu_set_deliver_irqs(this.__wbg_ptr, v);
    }
    /**
     * @returns {boolean}
     */
    sleeping() {
        const ret = wasm.wasmcpu_sleeping(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {number} budget
     * @returns {number}
     */
    step(budget) {
        const ret = wasm.wasmcpu_step(this.__wbg_ptr, budget);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    take_trace() {
        const ret = wasm.wasmcpu_take_trace(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * PC-trace control for differential debugging (see cpu::trace_*).
     */
    trace_start() {
        wasm.wasmcpu_trace_start(this.__wbg_ptr);
    }
    trace_stop() {
        wasm.wasmcpu_trace_stop(this.__wbg_ptr);
    }
    wake() {
        wasm.wasmcpu_wake(this.__wbg_ptr);
    }
    /**
     * @param {number} addr
     * @param {number} v
     */
    write32(addr, v) {
        wasm.wasmcpu_write32(this.__wbg_ptr, addr, v);
    }
    /**
     * @param {number} addr
     * @param {number} v
     */
    write8(addr, v) {
        wasm.wasmcpu_write8(this.__wbg_ptr, addr, v);
    }
}
if (Symbol.dispose) WasmCpu.prototype[Symbol.dispose] = WasmCpu.prototype.free;

/**
 * Remove a channel override.
 * @param {number} channel
 */
export function adc_clear_channel_value(channel) {
    wasm.adc_clear_channel_value(channel);
}

/**
 * Force an ADC channel to read `value` (14-bit) instead of the default.
 * @param {number} channel
 * @param {number} value
 */
export function adc_set_channel_value(channel, value) {
    wasm.adc_set_channel_value(channel, value);
}

/**
 * Arduino pin number -> packed (port << 8 | bit), or -1 when unmapped.
 * Covers D0-D13 + A0-A5 (14-19); TX/RX LEDs and SWD pins are not
 * Arduino-numbered and return -1.
 * @param {number} pin
 * @returns {number}
 */
export function arduino_pin_to_port_bit(pin) {
    const ret = wasm.arduino_pin_to_port_bit(pin);
    return ret;
}

/**
 * Board identity for component runners (OpenHW-style platforms poll
 * this once instead of hardcoding silicon constants).
 * Layout: [chip_id, flash_bytes, ram_bytes, dataflash_bytes,
 * app_base, fcpu_hz, board_kind] where chip_id 0x4D31 = "M1" (RA4M1)
 * and board_kind 0 = Minima, 1 = EK-RA4M1.
 * @returns {Uint32Array}
 */
export function board_info() {
    const ret = wasm.board_info();
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Test-jig CAN error injection: stuff `rx` receive / `tx` transmit
 * errors into CAN0's counters (EWF/EPF/BOEF + ERI event per EIER).
 * @param {number} rx
 * @param {number} tx
 */
export function can_inject_errors(rx, tx) {
    wasm.can_inject_errors(rx, tx);
}

/**
 * CAN mailbox exchange for bus components (Wokwi-style `onCanFrame`).
 * Programs MB`mbox` as TX with standard `id` + up to 8 `data` bytes,
 * arms self-test loopback + a RECREQ receiver, ticks once, and returns
 * the received frame `[id_hi, id_lo, dlc, d0..d7]` (empty when the TX
 * never completed or no receiver matched — same verdict the
 * `ra4m1_map_can_loopback` proof asserts via MMIO).
 * Requires operation mode setup by the guest (CTLR CANM); this only
 * stages one frame on the virtual wire.
 * @param {number} mbox
 * @param {number} id
 * @param {Uint8Array} data
 * @returns {Uint32Array}
 */
export function can_send_frame(mbox, id, data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.can_send_frame(mbox, id, ptr0, len0);
    var v2 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v2;
}

/**
 * Drain CAN RX FIFO heads for bus components. Returns the queued
 * frames back-to-back as `[id, dlc, d0..d7]` 10-word groups (empty
 * when the FIFO is empty). Mirrors the MB24 + RFPCR=0xFF pop the
 * `ra4m1_map_can_fifo` proof performs via MMIO.
 * @returns {Uint32Array}
 */
export function can_take_rx_fifo() {
    const ret = wasm.can_take_rx_fifo();
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Remove a CTSU channel override.
 * @param {number} channel
 */
export function ctsu_clear_channel_value(channel) {
    wasm.ctsu_clear_channel_value(channel);
}

/**
 * Force a CTSU channel to read `value` (16-bit, saturating) instead of
 * the default touch count.
 * @param {number} channel
 * @param {number} value
 */
export function ctsu_set_channel_value(channel, value) {
    wasm.ctsu_set_channel_value(channel, value);
}

/**
 * DAC12 analog-output poll for the DAC-equipped pins (A0 = ch0,
 * A1 = ch1): `[value12, enabled]` (enabled = DACR DAOE bit). The
 * Renesas core routes `analogWrite(A0/A1)` to DAC12, not GPT PWM.
 * Empty vector when the DAC model is absent.
 * @param {number} channel
 * @returns {Uint32Array}
 */
export function dac_poll(channel) {
    const ret = wasm.dac_poll(channel);
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Consume a completed-DMA latch (true once per completion). Same bit
 * the guest DMAC completion service raises via the sync path.
 * @param {number} stream_idx
 * @returns {boolean}
 */
export function dma_check_completion(stream_idx) {
    const ret = wasm.dma_check_completion(stream_idx);
    return ret !== 0;
}

/**
 * DMA queue depth for bus/scheduler components (how many staged
 * transfers — memcopy units + DMAC_EV event units — are still waiting
 * in the sync path). Nonzero while event-driven DMA is in flight.
 * @returns {number}
 */
export function dma_pending_count() {
    const ret = wasm.dma_pending_count();
    return ret >>> 0;
}

/**
 * Mark a DMA stream completed from the component side (same latch the
 * sync path sets when a unit executes). `dma_check_completion` then
 * reports it once. Same name as the snapshot core's legacy helper so
 * runners use one spelling on both cores.
 * @param {number} stream_idx
 * @param {boolean} success
 */
export function dma_set_completed(stream_idx, success) {
    wasm.dma_set_completed(stream_idx, success);
}

/**
 * Take one queued DMA transfer descriptor without executing it, as
 * `[dir, stream, src, dst, size, peri_addr, peripheral, pinc, psize]`
 * (same layout as `DmaTransfer::to_u32_vec`; dir 0=Read 1=Write
 * 2=MemCopy). Empty when the queue is empty or `index` is out of
 * range. Drains oldest-first like the sync path; the CPU-side drain
 * is unaffected (it takes only due memcopy units).
 * @param {number} index
 * @returns {Uint32Array}
 */
export function dma_take_pending(index) {
    const ret = wasm.dma_take_pending(index);
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * DTC engine state for timer/scheduler components: is any DTC
 * activation still staged (waiting for the sync path to fire it)?
 * @returns {boolean}
 */
export function dtc_has_pending() {
    const ret = wasm.dtc_has_pending();
    return ret !== 0;
}

/**
 * @returns {number}
 */
export function get_next_pending_interrupt() {
    const ret = wasm.get_next_pending_interrupt();
    return ret;
}

/**
 * Collect UART output since last call.
 * @returns {string}
 */
export function get_uart_output() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.get_uart_output();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Inject an external edge on an Arduino pin's IRQ line and report the
 * D13 LED level after it (convenience for button components: edge +
 * verdict in one call). `line` is the ICU IRQ line (e.g. 0 for D2),
 * `falling` the edge direction. Returns the PODR bit of P111 (1 = LED
 * on). Prefer `icu_pin_edge` + `gpio_read_pin(13)` when the runner
 * needs the steps separated.
 * @param {number} line
 * @param {boolean} falling
 * @returns {number}
 */
export function gpio_button_press(line, falling) {
    const ret = wasm.gpio_button_press(line, falling);
    return ret;
}

/**
 * Read one Arduino pin's live output level (PODR bit). Returns 0/1,
 * or -1 for an unmapped pin number. This is the component-facing
 * GPIO read: direction-agnostic, no model side effects (plain MMIO
 * word read, PODR = high half of the settled PCNTR1 layout).
 * @param {number} pin
 * @returns {number}
 */
export function gpio_read_pin(pin) {
    const ret = wasm.gpio_read_pin(pin);
    return ret;
}

/**
 * Drive one Arduino pin's input level (PIDR bit) from a virtual
 * component (button, jumper, wired peer). Returns false for an
 * unmapped pin. Direction-agnostic like the `set_input` hook the
 * SoftwareSerial wire uses; firmware observes it via `digitalRead`
 * (PIDR path) or `icu_pin_edge` (IRQ path).
 * @param {number} pin
 * @param {boolean} level
 * @returns {boolean}
 */
export function gpio_set_pin_input(pin, level) {
    const ret = wasm.gpio_set_pin_input(pin, level);
    return ret !== 0;
}

/**
 * Check if any interrupt is pending (non-consuming).
 * @returns {boolean}
 */
export function has_pending_interrupt() {
    const ret = wasm.has_pending_interrupt();
    return ret !== 0;
}

/**
 * I2C bus exchange for attached I2C components (Wokwi-style
 * `onI2CWrite/onI2CRead`). `addr` is the 7-bit slave address, `write`
 * the bytes the external master sends after the address, `read_len`
 * how many bytes it then clocks back. Returns the virtual-EEPROM
 * reply bytes (empty when the address NACKs — only 0x50 answers on
 * the jig path; shared-bus SAR slaves answer via the fabric when a
 * guest slave offers the address). Does not disturb guest-master
 * state: it runs purely on the EEPROM backing + fabric match.
 * @param {number} addr
 * @param {Uint8Array} write
 * @param {number} read_len
 * @returns {Uint8Array}
 */
export function i2c_exchange(addr, write, read_len) {
    const ptr0 = passArray8ToWasm0(write, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.i2c_exchange(addr, ptr0, len0, read_len);
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * Inject an external-pin edge on ICU IRQ line (virtual button press
 * for `attachInterrupt` sketches). Returns whether the line fired.
 * @param {number} line
 * @param {boolean} falling
 * @returns {boolean}
 */
export function icu_pin_edge(line, falling) {
    const ret = wasm.icu_pin_edge(line, falling);
    return ret !== 0;
}

/**
 * Initialize the emulator with the EK-RA4M1 target (same RA4M1 silicon
 * and peripheral map as Minima; board conventions differ: flash boots
 * at 0x00000000 with no Arduino bootloader, user LED1 is on P106).
 */
export function init_ek_ra4m1() {
    wasm.init_ek_ra4m1();
}

/**
 * Initialize the emulator with the RA4M1 (UNO R4) peripheral map.
 */
export function init_ra4m1() {
    wasm.init_ra4m1();
}

/**
 * @returns {boolean}
 */
export function is_watchdog_reset_requested() {
    const ret = wasm.is_watchdog_reset_requested();
    return ret !== 0;
}

/**
 * Inject a key press on KINT KR `key` (virtual key matrix for the
 * key-return controller). Returns whether it fired (controller enabled).
 * @param {number} key
 * @returns {boolean}
 */
export function kint_key_press(key) {
    const ret = wasm.kint_key_press(key);
    return ret !== 0;
}

/**
 * Drain the LED-matrix GPIO trace (one 12-port snapshot per PORT/PFS
 * write, oldest first). Used by the Matrix demo to reconstruct the
 * charlieplex frame without sampling luck.
 * @returns {Uint32Array}
 */
export function matrix_trace_take() {
    const ret = wasm.matrix_trace_take();
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Peek UART output WITHOUT consuming it (demo polling: the Rust proofs
 * use `.contains("got=A5")` on the live buffer; draining here would
 * eat the verdict before the check sees it).
 * @returns {string}
 */
export function peek_uart_output() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.peek_uart_output();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * @param {number} addr
 * @param {number} width
 * @returns {number}
 */
export function periph_read(addr, width) {
    const ret = wasm.periph_read(addr, width);
    return ret >>> 0;
}

/**
 * @param {number} addr
 * @param {number} width
 * @param {number} value
 */
export function periph_write(addr, width, value) {
    wasm.periph_write(addr, width, value);
}

/**
 * Clear all process-lifetime globals so a NEW emulator instance starts
 * clean. Must be called before creating that instance.
 */
export function reset_state() {
    wasm.reset_state();
}

/**
 * RTC calendar poll for clock/date components (no BCD decode needed).
 * Returns `[sec, min, hour, day, mon, year_lo, year_hi]` as raw BCD
 * bytes straight from the counters (same values the RTC tab renders).
 * @returns {Uint32Array}
 */
export function rtc_read_bcd() {
    const ret = wasm.rtc_read_bcd();
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * SCI UART status poll for serial components (no MMIO decode needed).
 * Returns `[tx_ready, rx_ready, rx_byte]`: `tx_ready` = TDRE&&TEND
 * (firmware may write TDR), `rx_ready` = RDRF (a byte waits in RDR),
 * `rx_byte` = the staged RDR value (peeked, NOT consumed — the guest
 * still drains it via its own RDR read, like the SPI peek contract).
 * `base` is the channel base (SCI0 0x40070000 + ch*0x20).
 * @param {number} base
 * @returns {Uint32Array}
 */
export function sci_poll(base) {
    const ret = wasm.sci_poll(base);
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Inject a received byte into the SCI UART at the given base address.
 * Drain one SCI channel's TX bytes since last call (byte-exact,
 * including >=0x80; the legacy string console mangles those and
 * mixes channels). `base` = SCI0 0x40070000 + ch*0x20; the WiFi
 * variant's ESP32-S3 modem link is SCI1 = 0x40070020.
 * @param {number} base
 * @returns {Uint8Array}
 */
export function sci_take_tx(base) {
    const ret = wasm.sci_take_tx(base);
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * Copy out one 512B virtual-SD block (empty when out of range).
 * @param {number} block
 * @returns {Uint8Array}
 */
export function sd_read_block(block) {
    const ret = wasm.sd_read_block(block);
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * Wire a TX pin to an RX pin for the SoftwareSerial loopback demo
 * (TX PODR changes mirror into RX PIDR + edge IRQ). Must be called
 * after `init_ra4m1()` and before booting the `r4sser` firmware:
 * `soft_wire(1, 4, 1, 5, 0)` = P104 (D3 TX) -> P105 (D2 RX, IRQ0).
 * @param {number} tx_port
 * @param {number} tx_bit
 * @param {number} rx_port
 * @param {number} rx_bit
 * @param {number} irq_line
 */
export function soft_wire(tx_port, tx_bit, rx_port, rx_bit, irq_line) {
    wasm.soft_wire(tx_port, tx_bit, rx_port, rx_bit, irq_line);
}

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
 * @param {number} base
 * @param {number} mosi
 * @returns {Uint32Array}
 */
export function spi_exchange(base, mosi) {
    const ret = wasm.spi_exchange(base, mosi);
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * Tie an SCI channel's MOSI to MISO (SPI loopback jig) or not.
 * Off by default: idle MISO reads pulled-up 0xFF.
 * @param {number} addr
 * @param {boolean} on
 */
export function spi_set_loopback(addr, on) {
    wasm.spi_set_loopback(addr, on);
}

/**
 * Arm the virtual SD card (SPI mode) on an RSPI channel base, or not.
 * When armed, the channel's master MOSI stream feeds the SD engine.
 * Off by default.
 * @param {number} addr
 * @param {boolean} on
 */
export function spi_set_sd_card(addr, on) {
    wasm.spi_set_sd_card(addr, on);
}

/**
 * SSI audio sample bridge for speaker/mic components (Wokwi-style
 * `onI2SData`). Pushes guest TX-drained words into the returned tail
 * and feeds `rx` samples into the RX FIFO (pattern counter continues
 * after them). Layout: `[tx_drained..., 0xFFFF_FFFF, rx_depth]` —
 * the sentinel splits the two halves; empty halves are legal.
 * TX drains only while TEN runs and RX only fills while REN runs
 * (same gates the `ra4m1_map_ssi` proof drives via MMIO).
 * @param {Uint32Array} rx
 * @returns {Uint32Array}
 */
export function ssi_exchange(rx) {
    const ptr0 = passArray32ToWasm0(rx, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.ssi_exchange(ptr0, len0);
    var v2 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v2;
}

/**
 * Advance the instruction clock by `delta` and tick peripherals once.
 * @param {number} delta
 */
export function tick_n(delta) {
    wasm.tick_n(delta);
}

/**
 * Run one peripheral-model tick WITHOUT advancing the instruction clock.
 */
export function tick_peripherals() {
    wasm.tick_peripherals();
}

/**
 * @param {number} addr
 * @param {number} byte
 * @returns {boolean}
 */
export function uart_rx_byte(addr, byte) {
    const ret = wasm.uart_rx_byte(addr, byte);
    return ret !== 0;
}

/**
 * Virtual-host: attach with VBUS.
 */
export function usb_host_attach() {
    wasm.usb_host_attach();
}

/**
 * Virtual-host: bus reset (DVST + DVSQ=DEF).
 */
export function usb_host_reset() {
    wasm.usb_host_reset();
}

/**
 * Virtual-host: bus activity again (RESM latches, DVSQ restored).
 */
export function usb_host_resume() {
    wasm.usb_host_resume();
}

/**
 * Virtual-host: deliver a SETUP packet (CTRT + stage=RDATA).
 * @param {number} req
 * @param {number} val
 * @param {number} idx
 * @param {number} len
 */
export function usb_host_setup(req, val, idx, len) {
    wasm.usb_host_setup(req, val, idx, len);
}

/**
 * Virtual-host: status-stage completion (CTRT + stage idle).
 */
export function usb_host_status_done() {
    wasm.usb_host_status_done();
}

/**
 * Virtual-host: 3ms bus idle (DVSQ -> SUSPx, TinyUSB suspend path).
 */
export function usb_host_suspend() {
    wasm.usb_host_suspend();
}

/**
 * Virtual-host: queue received bytes on a pipe (Serial.read path).
 * @param {number} pipe
 * @param {Uint8Array} data
 */
export function usb_rx_inject(pipe, data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    wasm.usb_rx_inject(pipe, ptr0, len0);
}

/**
 * Drain captured USB TX bytes (virtual-host sink) since last call.
 * @returns {Uint8Array}
 */
export function usb_take_tx() {
    const ret = wasm.usb_take_tx();
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * WDT/IWDT countdown poll for reset/scheduler components. Returns
 * `[down, reload]`: ticks remaining and the TOPS-programmed period
 * (64/256/1024/4096; FSP default TOPS=3 = 4096). `base` is
 * 0x40044200 (WDT) or 0x40044400 (IWDT). A latched expiry also raises
 * the shared watchdog flag (`is_watchdog_reset_requested`).
 * @param {number} base
 * @returns {Uint32Array}
 */
export function wdt_poll(base) {
    const ret = wasm.wdt_poll(base);
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_5d9e815e6fdf150f: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_error_757e9472f8410341: function(arg0, arg1) {
            let deferred0_0;
            let deferred0_1;
            try {
                deferred0_0 = arg0;
                deferred0_1 = arg1;
                console.error(getStringFromWasm0(arg0, arg1));
            } finally {
                wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
            }
        },
        __wbg_new_227d7c05414eb861: function() {
            const ret = new Error();
            return ret;
        },
        __wbg_stack_3b0d974bbf31e44f: function(arg0, arg1) {
            const ret = arg1.stack;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./uno_r4_minima_wasm_bg.js": import0,
    };
}

const UnoR4MinimaFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_unor4minima_free(ptr, 1));
const WasmCpuFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmcpu_free(ptr, 1));

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('uno_r4_minima_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
