/**
 * flipper-peers.ts — Hardware peer models & in-memory crypto_mutex patch for
 * Flipper Zero (STM32WB55RG CM4) on stm32f4-emu.
 *
 * Ported from /home/danish1075/Documents/stm32 F4/site/flipper.js:
 *   - BQ27220 stateful fuel gauge @0x55 (I2C1)
 *   - BQ25896 charger @0x6A (I2C1)
 *   - CC1101 SpiRegFile (size 64, SPI1/CS=PD0) + GDO0=PA1 dynamic drive
 *   - ST756x LCD tap config (SPI2, CS=PC11, DC=PB1)
 *   - Active-low/active-high button pin map (UP/DOWN/LEFT/RIGHT/OK/BACK)
 *   - Core2-absent enclave_verify_key in-memory patch (Official 1.5.1, Momentum, Unleashed, RogueMaster)
 */

export const FLIPPER_KEYPINS: Record<string, [string, number, boolean]> = {
    UP: ['B', 10, true],
    DOWN: ['C', 6, true],
    LEFT: ['B', 11, true],
    RIGHT: ['B', 12, true],
    OK: ['H', 3, false],
    BACK: ['C', 13, true],
};

/**
 * Flipper Zero 1.4/1.5-family firmwares (CM4-only, no Core2 M0+ firmware):
 * furi_hal_crypto_store_load_key leaks crypto_mutex when furi_hal_bt_is_alive() is 0,
 * causing DesktopSrv's startup call to furi_hal_crypto_enclave_verify_key to self-deadlock
 * before view_dispatcher_run(). Patch enclave_verify_key -> `movs r0, #0; bx lr` in memory.
 */
export function patchFlipperCryptoVerify(firmware: Uint8Array): Uint8Array {
    if (!(firmware instanceof Uint8Array) || firmware.length <= 0x05000) return firmware;
    const loadSig = [0x06, 0x46, 0x30, 0xb3, 0x16, 0x4b, 0x1c, 0x70, 0x16, 0x4c, 0x23, 0x68, 0x23, 0xf0, 0x01, 0x03];
    const verifySig = [0x2d, 0xe9, 0xf0, 0x4f, 0x0e, 0x46, 0x85, 0xb0, 0x07, 0x46, 0x18, 0xb9, 0x4f, 0xf0];
    const findSig = (sig: number[], start: number, end: number): number => {
        const lim = Math.min(end, firmware.length - sig.length);
        outer: for (let i = start; i <= lim; i++) {
            for (let j = 0; j < sig.length; j++) {
                if (firmware[i + j] !== sig[j]) continue outer;
            }
            return i;
        }
        return -1;
    };
    const loadOff = findSig(loadSig, 0x03000, 0x09000);
    if (loadOff < 0) return firmware;
    const verifyOff = findSig(verifySig, loadOff, loadOff + 0x400);
    if (verifyOff < 0) return firmware;
    const patched = firmware.slice();
    patched[verifyOff] = 0x00;
    patched[verifyOff + 1] = 0x20; // movs r0, #0
    patched[verifyOff + 2] = 0x70;
    patched[verifyOff + 3] = 0x47; // bx lr
    return patched;
}

export function createFlipperExtDevices(bindings: any) {
    // ── BQ27220 stateful gauge peer @0x55 ──
    const gs = {
        sec: 3,
        initcomp: false,
        cfgupdate: false,
        battIdByte: 0x04,
        lastControl: 0,
        unsealStage: 0,
        fullKeyCount: 0,
        dfAddr: 0,
        dfSelected: false,
        pendingWrite: null as { addr: number; data: number[]; cksum: number; len: number } | null,
        df: new Uint8Array(0x10000).fill(0xff),
        ptr: 0,
    };
    const gaugeRegs = new Uint8Array(128);
    const set16 = (r: number, v: number) => {
        gaugeRegs[r] = v & 0xff;
        gaugeRegs[r + 1] = (v >> 8) & 0xff;
    };
    set16(0x06, 2981);
    set16(0x08, 3840);
    set16(0x0a, 0x0028);
    set16(0x0c, 0);
    set16(0x10, 1300);
    set16(0x12, 1300);
    set16(0x3c, 1300);
    set16(0x2a, 12);
    set16(0x2c, 75);
    set16(0x2e, 100);

    const opStatus = () => ((gs.sec & 3) << 1) | (gs.initcomp ? 0x20 : 0) | (gs.cfgupdate ? 0x0400 : 0);
    const macDataByte = (off: number) => {
        if (gs.lastControl === 0x0001) return [0x20, 0x02][off] ?? 0xff;
        if (gs.dfSelected) return gs.df[(gs.dfAddr + off) & 0xffff];
        return 0xff;
    };
    const gaugeReadByteAt = (p: number) => {
        if (p === 0x3a) return opStatus() & 0xff;
        if (p === 0x3b) return (opStatus() >> 8) & 0xff;
        if (p === 0x00) return gs.battIdByte;
        if (p === 0x01) return 0;
        if (p >= 0x40 && p < 0x60) return macDataByte(p - 0x40);
        if (p === 0x60) return gs.pendingWrite ? gs.pendingWrite.cksum : 0xff;
        if (p === 0x61) return gs.pendingWrite ? gs.pendingWrite.len : 0xff;
        return gaugeRegs[p];
    };
    const gaugeOnControl = (v: number) => {
        gs.lastControl = v;
        if (v !== 0xffff) gs.fullKeyCount = 0;
        switch (v) {
            case 0x0001: break;
            case 0x0041:
                gs.initcomp = true;
                gs.battIdByte = 0;
                gs.dfSelected = false;
                break;
            case 0x0030: gs.sec = 3; break;
            case 0x0091: gs.cfgupdate = false; break;
            case 0x0414: gs.unsealStage = 1; break;
            case 0x3672:
                if (gs.unsealStage === 1) gs.sec = 2;
                gs.unsealStage = 0;
                break;
            case 0xffff:
                gs.fullKeyCount++;
                if (gs.fullKeyCount >= 2) gs.sec = 1;
                break;
            default: break;
        }
    };
    const gaugeOnWriteBytes = (startReg: number, bytes: number[]) => {
        if (startReg === 0x00 && bytes.length >= 2) {
            gaugeOnControl(bytes[0] | (bytes[1] << 8));
            return;
        }
        if (startReg >= 0x3e && startReg < 0x40) {
            const stream: number[] = [];
            for (let r = 0x3e; r < startReg; r++) stream.push(gaugeRegs[r]);
            stream.push(...bytes);
            const addr = stream[0] | ((stream[1] ?? 0) << 8);
            if (stream.length === 2 && addr === 0x0090 && !gs.cfgupdate) {
                gs.cfgupdate = true;
                return;
            }
            if (stream.length === 2) {
                gs.dfAddr = addr;
                gs.dfSelected = true;
                return;
            }
            if (stream.length > 2) {
                const data = stream.slice(2);
                const sum = stream.reduce((a, b) => (a + b) & 0xff, 0);
                gs.pendingWrite = { addr, data, cksum: (0xff - sum) & 0xff, len: stream.length + 2 };
            }
            return;
        }
        if (startReg === 0x60) {
            const pw = gs.pendingWrite;
            if (pw) {
                pw.data.forEach((b, i) => { gs.df[(pw.addr + i) & 0xffff] = b; });
                gs.pendingWrite = null;
            }
            return;
        }
        bytes.forEach((b, i) => { gaugeRegs[(startReg + i) & 0x7f] = b; });
    };

    let gaugeTxn: { bytes: number[] } | null = null;
    const gauge = {
        peripheral: 'I2C1',
        address: 0x55,
        handler(events: Iterable<number>, pushRx: (out: number[], addr: number) => void) {
            for (const ev of events) {
                if ((ev & 0x80000000) && (ev & 0x40000000)) { gaugeTxn = { bytes: [] }; continue; }
                if (ev & 0x80000000) {
                    if (gaugeTxn && gaugeTxn.bytes.length) {
                        const first = gaugeTxn.bytes[0];
                        gs.ptr = first % 128;
                        if (gaugeTxn.bytes.length > 1) gaugeOnWriteBytes(first % 128, gaugeTxn.bytes.slice(1));
                    }
                    gaugeTxn = null;
                    continue;
                }
                if (ev & 0x40000000) {
                    const out: number[] = [];
                    for (let i = 0; i < 32; i++) out.push(gaugeReadByteAt((gs.ptr + i) % 128));
                    pushRx(out, 0x55);
                    continue;
                }
                if (gaugeTxn) gaugeTxn.bytes.push(ev & 0xff);
            }
        },
    };

    // ── BQ25896 charger peer @0x6A ──
    const chgRegs = new Uint8Array(32);
    let chgPtr = 0;
    let chgTxn: number[] | null = null;
    const charger = {
        peripheral: 'I2C1',
        address: 0x6a,
        handler(events: Iterable<number>, pushRx: (out: number[], addr: number) => void) {
            for (const ev of events) {
                if ((ev & 0x80000000) && (ev & 0x40000000)) { chgTxn = []; continue; }
                if (ev & 0x80000000) {
                    if (chgTxn && chgTxn.length) {
                        chgPtr = chgTxn[0] % 32;
                        for (let i = 1; i < chgTxn.length; i++) chgRegs[(chgPtr + i - 1) % 32] = chgTxn[i];
                    }
                    chgTxn = null;
                    continue;
                }
                if (ev & 0x40000000) {
                    pushRx(Array.from({ length: 32 }, (_, i) => chgRegs[(chgPtr + i) % 32]), 0x6a);
                    continue;
                }
                if (chgTxn) chgTxn.push(ev & 0xff);
            }
        },
    };

    // ── CC1101 on SPI1 (CS=PD0) + GDO0=PA1 dynamic drive ──
    const ccInit = new Uint8Array(64);
    ccInit[0x30] = 0x00;
    ccInit[0x31] = 0x04;
    ccInit[0x35] = 0x01;
    const spiRegfiles = [{ peripheral: 'SPI1', cs: 'PD0', size: 64, init: ccInit, status: 0x00, framing: 0 }];

    let gdoDriven = false;
    let spiPrevByte = -1;
    const spi1Tap = {
        peripheral: 'SPI1',
        handler(events: Iterable<number>) {
            for (const ev of events) {
                if (ev & 0x80000000) continue;
                const b = ev & 0xff;
                if (!gdoDriven && spiPrevByte === 0x02 && b === 0x6f) {
                    try {
                        bindings?.gpio_set_input?.(0, 1, true);
                        gdoDriven = true;
                    } catch { /* ignore */ }
                }
                spiPrevByte = b;
            }
        },
    };

    return {
        i2cDevices: [gauge, charger],
        st756x: { spi: 'SPI2', cs: 'PC11', dc: 'PB1' },
        spiRegfiles,
        spiDevices: [spi1Tap],
    };
}

