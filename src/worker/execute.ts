import { BoardRunner, AVRRunnerOptions } from './registries/component-registry.ts';
import { resolveBoardEngineRequest } from './boards-registry.ts';

// Merge user-selected attrs (chip, arch, board, …) into runner options.
// Attrs arrive as plain strings OR {value}/{default} wrapper objects (the
// shell manifests + SimulatorPage both use wrappers); unwrap defensively.
function attrStr(attrs: any, ...keys: string[]): string {
    for (const key of keys) {
        const raw = (attrs as any)?.[key];
        if (typeof raw === 'string' && raw.trim()) return raw.trim();
        if (raw && typeof raw === 'object') {
            if (typeof raw.value === 'string' && raw.value.trim()) return raw.value.trim();
            if (typeof raw.default === 'string' && raw.default.trim()) return raw.default.trim();
        }
    }
    return '';
}

function deriveOpts(
    comp: any,
    options: AVRRunnerOptions & { pyScript?: string },
): AVRRunnerOptions & { pyScript?: string } {
    const attrs = (comp as any)?.attrs || {};
    const extra: Record<string, unknown> = {};
    const chip = attrStr(attrs, 'chip');
    if (chip) extra.chip = chip;
    const arch = attrStr(attrs, 'arch');
    if (arch) extra.arch = arch;
    const board = attrStr(attrs, 'board');
    if (board) extra.board = board;
    const spi = attrStr(attrs, 'boardSpi', 'board-spi', 'spi');
    if (spi) extra.boardSpi = spi;
    // Ethernet chip select for the Pico Ethernet shells (W5500 default,
    // 'w6300' for the WIZnet W6300 carrier). The chip lives ENGINE-side
    // (pico-emu board attach); the runner only picks the attach call.
    const ethChip = attrStr(attrs, 'ethChip', 'eth-chip', 'ethernetChip');
    if (ethChip) extra.ethChip = ethChip;
    // Pico QSPI PSRAM + secure boot (engine `_picoemu_psram_set_size` /
    // `_picoemu_set_secure_boot`): opt-in board attrs forwarded the same
    // way as chip, so the runner sees them even when its boardId-gated
    // attr lookup misses. Absent attrs forward nothing (engine defaults:
    // no PSRAM, secure boot off).
    const psram = attrStr(attrs, 'psram', 'psramMb');
    if (psram) extra.psram = psram;
    const secureBoot = attrStr(attrs, 'secureBoot', 'secure-boot');
    if (secureBoot) extra.secureBoot = secureBoot;
    const sbHash = attrStr(attrs, 'secureBootOtpPubkeyHash', 'otpPubkeyHash', 'otp-pubkey-hash');
    if (sbHash) extra.secureBootOtpPubkeyHash = sbHash;
    const fixedFirmware = attrStr(attrs, 'firmware', 'fixedFirmware', 'fixed-firmware');
    if (fixedFirmware) extra.fixedFirmware = fixedFirmware;
    // Guest-clock divider (Pico tickMHz + F1/F4 clock attrs share the
    // opt-in shape): without this the runner never sees board attrs for
    // the clock and every divider marker runs at the arch default.
    const tickMHz = attrStr(attrs, 'tickMHz', 'boardTickMHz', 'board-tick-mhz', 'clockMHz', 'clock-mhz');
    if (tickMHz) extra.tickMHz = tickMHz;
    if (Object.keys(extra).length === 0) return options as any;
    return { ...(options as any), ...extra } as any;
}

export async function createRunnerForBoard(
    boardType: string,
    hexData: string,
    componentsDef: any[],
    wiresDef: any[],
    onStateUpdate: (state: any) => void,
    options: AVRRunnerOptions & { pyScript?: string } = {}
): Promise<BoardRunner> {
    const t = String(boardType || '').toLowerCase();
    const comp = (componentsDef || []).find((c: any) => String(c?.id) === String((options as any)?.boardId))
        || (componentsDef || []).find((c: any) => String(c?.type || '').toLowerCase() === t)
        || (componentsDef || [])[0];
    const merged = deriveOpts(comp, options);
    // Raspberry Pi 4 B on sbc-emu (rp4b): a real Linux guest, not the Pyodide
    // peripheral model. Checked first so the rp4a/pi4 branch below never
    // catches it; no Pi 3 / Pi 5 sbc-emu boards exist.
    if (t.includes('openhw-rp4b') || t.includes('raspberry-pi-4-linux') || t === 'rp4b') {
        const { SbcEmuRunner } = await import('./runners/sbcemu-runner.ts');
        return new SbcEmuRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // Raspberry Pi 3 B+ / 4 B (rp4a, openhw-pi4 alias) / 5: CPython in Pyodide
    // over the deterministic JS peripheral models. Must precede the generic
    // pico branch (both use short 'pi' tokens, though the exact families do
    // not overlap).
    if (t.includes('openhw-rp4a') || t.includes('openhw-pi3') || t.includes('openhw-pi4') || t.includes('openhw-pi5')
        || t.includes('raspberry-pi-3') || t.includes('raspberry-pi-4') || t.includes('raspberry-pi-5')
        || t === 'pi3' || t === 'pi4' || t === 'pi5') {
        // attrs.engine is a user-visible selector on these boards. All
        // values are RUNNABLE now: pyodide is the unchanged peripheral model
        // (default), unkernel boots a real Debian aarch64 guest in WASM,
        // and sbc-emu (rp4a only) boots the snapshot Linux guest — the
        // merged RPi 4B identity; legacy rp4b types are caught above.
        const engine = resolveBoardEngineRequest(comp);
        if (engine.engine === 'sbc-emu' && engine.wired) {
            if (engine.family === 'pi3') {
                const { Pi3SbcEmuRunner } = await import('./runners/sbcemu-pi3-runner.ts');
                return new Pi3SbcEmuRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType, requestedEngine: engine.requested } as any);
            }
            const { SbcEmuRunner } = await import('./runners/sbcemu-runner.ts');
            return new SbcEmuRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType, requestedEngine: engine.requested } as any);
        }
        if (engine.engine === 'unkernel' && engine.wired) {
            const { UnkernelRunner } = await import('./runners/unkernel-runner.ts');
            return new UnkernelRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType, requestedEngine: engine.requested } as any);
        }
        const { RpiPyodideRunner } = await import('./runners/rpi-pyodide-runner.ts');
        return new RpiPyodideRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType, requestedEngine: engine.requested } as any);
    }
    // Pico (RP2040) + Pico 2 (RP2350) + RP2354B (Clintech Pico class)
    // over pico-emu. Matches openhw-pico, openhw-pico-2/-w/2-w/-eth/-2-eth,
    // openhw-pico-2354b/openhw-rp2354b + wokwi aliases. boardType flows into
    // options so the runner picks arch (M0 vs M33/RV32) and chip variant
    // (_picoemu_set_chip) without extra plumbing.
    if (t.includes('pico') || t.includes('rp2040') || t.includes('rp2350') || t.includes('2350') || t.includes('2354') || t.includes('clintech')) {
        const { PicoRunner } = await import('./runners/pico-runner.ts');
        return new PicoRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // ALL ESP32 boards over esp32sim (sperte/esp32sim bridge): S3 / C3 / C6,
    // classic esp32sc, the legacy hidden openhw-esp32 shell, and ESP32-CAM.
    // The old esp32-emu JS engine (esp32-runner.ts) is retired — its
    // registry families now alias to the esp32s* families below, so saved
    // circuits and e2e fixtures using the old types boot on esp32sim.
    // CAM note: the OV2640 camera / SCCB / DVP delivery has no esp32sim
    // bridge (registry limit `no-camera-bridge`); camera cells skip
    // honestly instead of faking frames. The board type flows into the
    // runner options so it picks the chip boot arg, ROM, clock and pin
    // map; an explicit board `chip` attr (if present) wins via deriveOpts().
    if (t.includes('esp32')) {
        const { Esp32ScRunner } = await import('./runners/esp32sc-runner.ts');
        return new Esp32ScRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // STM32F1 Blue Pill + variants over stm32f1-emu (chip opt: c8/cb/rc,
    // maple_mini, nucleo_f103rb, gd32_*). maple/nucleo/gd32 aliases included.
    if (t.includes('stm32') && (t.includes('f1') || t.includes('bluepill') || t.includes('blue-pill') || t.includes('103') || t.includes('maple') || t.includes('nucleo') || t.includes('gd32'))) {
        const { Stm32f1Runner } = await import('./runners/stm32f1-runner.ts');
        return new Stm32f1Runner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // STM32F4 Discovery + STM32WB55 / Flipper Zero + variants over stm32f4-emu.
    if (t.includes('stm32') || t.includes('wb55') || t.includes('flipper') || t.includes('f4') || t.includes('407') || t.includes('401') || t.includes('411') || t.includes('429') || t.includes('discovery')) {
        const { Stm32f4Runner } = await import('./runners/stm32f4-runner.ts');
        return new Stm32f4Runner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // BBC micro:bit v2 (nRF52833) over nrf52833-periph-wasm. Fixed .bin
    // firmware via the board `firmware` attr (no backend core) — same
    // pattern as PicoRV32. Must precede the retro catch-alls below.
    if (t.includes('microbit') || t.includes('micro-bit') || t.includes('nrf52') || t.includes('nrf52833')) {
        const { MicrobitRunner } = await import('./runners/microbit-runner.ts');
        return new MicrobitRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // Retro 8/16-bit boards over 8086emu (ISA opt/attr: 8086/8088/8085/8051/
    // 6502/Z80/rv32; board TYPE implies it). ASM-first: no compiler needed.
    if (t.includes('8086') || t.includes('8088') || t.includes('8085') || t.includes('8051') || t.includes('mcs-51') || t.includes('mcs51') || t.includes('6502') || t.includes('z80') || t.includes('z-80') || t.includes('rv32') || t.includes('risc') || t.includes('retro')) {
        const { RetroRunner } = await import('./runners/retro-runner.ts');
        return new RetroRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    // Arduino UNO R4 (RA4M1) Minima + WiFi over @danish9661/uno-r4-emulator:
    // dual-worker session (RA4M1 + ESP32-S3 coprocessor for WiFi).
    if (t.includes('uno-r4') || t.includes('uno_r4') || t.includes('unor4') || t.includes('ra4m1')) {
        const { UnoR4Runner } = await import('./runners/uno-r4-runner.ts');
        return new UnoR4Runner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
    }
    const { AVRRunner } = await import('./runners/avr-runner.ts');
    return new AVRRunner(hexData, componentsDef, wiresDef, onStateUpdate, { ...merged, boardType } as any);
}

// 100% backward compatibility re-exports
export * from './fs/fs-builders.ts';
export * from './registries/component-registry.ts';
export * from './protocol-handlers/gates.ts';
export * from './protocol-handlers/keypad.ts';
export * from './protocol-handlers/sd-card.ts';
export * from './protocol-handlers/simulation-monitor.ts';
