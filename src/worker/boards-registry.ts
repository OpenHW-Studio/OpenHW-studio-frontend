// boards-registry.ts — board capability + limit registry (plan §5.6/§11).
//
// One additive data file answering, per board family: what rail it drives,
// which engine runs it, what capabilities it claims, and what engine limits
// apply. Runners, tests, and the conformance matrix read this; nothing here
// changes simulation behavior.
//
// Rules:
// - Matchers run in order, specific before generic (same discipline as
//   normalizeBoardKind in hardwareUtils.js).
// - Limits are engine facts verified against the packages, not guesses.
//   Unknown boards fall back to the 'unknown' family (safe defaults).
// - Additive only: new families append rows; existing rows are frozen
//   unless an engine fact changes (then note it in the row comment).

export interface BoardLimit {
  /** Stable machine-readable code, e.g. 'no-gpio-output-readback'. */
  code: string;
  /** Human-readable explanation + consequence for tests. */
  detail: string;
}

export interface BoardFamily {
  /** Stable family key, e.g. 'retro_8085'. */
  family: string;
  /** Substring rules evaluated in order; first full-match wins. */
  match: string[];
  /** Logic rail volts used for GPIO fan-out. */
  railVoltage: number;
  /** Engine package behind the runner. */
  engine: string;
  /** Runner file owning the engine adapter. */
  runner: string;
  /** Claimed capabilities (capability vocabulary in getComponentCapabilities). */
  capabilities: string[];
  /** Firmware kinds accepted without backend compile. */
  firmware: string[];
  /** Source language edited by this family. Optional: omitted rows default
    to 'arduino' (see src/utils/boardLanguageUtils.js). */
  language?: 'python' | 'assembly' | 'arduino';
  /** Verified engine limits. */
  limits: BoardLimit[];
  /** Substring rules that veto a match (component shells sharing a
    family token, e.g. openhw-esp32-cam is not an ESP32 board). */
  exclude?: string[];
}

const NO_LIMITS: BoardLimit[] = [];

/**
 * STM32 chips runnable on the stm32f4-emu facade (mirrored engine bytes).
 * Single source for the FE runner's chip/SVD/LED/clock/Serial wiring:
 * `stm32f4-runner.ts` consumes this table instead of its frozen 5-chip
 * substring cascade. Keys are the facade's CHIPS keys (engine
 * `site/stm32f4.js`); values mirror engine `site/boards.js` (clock =
 * silicon maxClockMHz, led = BOARD_LED) and the engine Arduino harness
 * (`site/test_arduino_boards.mjs` uartAddr / board docs) for Serial.
 * stm32f103cb is deliberately absent: the F1 lane (stm32f1-runner, the
 * 'stm32f1'/'103'/'bluepill' families below) owns it in the FE.
 * Keep in sync with the mirrored facade CHIPS set — the opt-in unit
 * test pins table == facade keys minus stm32f103cb and every SVD file.
 */
export interface Stm32F4EmuChip {
  /** Facade chip key, e.g. 'stm32f767zi'. */
  chip: string;
  /** Mirrored SVD filename under the stm32f4-emu vendor dir. */
  svd: string;
  /** Board-type substrings implying this chip (specific first). */
  tokens: string[];
  /** On-board LED (engine BOARD_LED); absent = no canonical LED_BUILTIN. */
  led?: { bank: string; pin: number };
  /** Silicon max clock MHz (engine boards.js). The runner keeps its
    * Arduino-variant overrides for f429 (72) / f411 (96) ahead of this. */
  clockMHz: number;
  /** Arduino `Serial` port: facade slot number + SVD base (uart_addr). */
  serial: { port: number; addr: number };
  /** Ethernet MAC silicon (engine FEATURES matrix row). */
  ethernet?: boolean;
}

export const STM32F4_EMU_CHIPS: Stm32F4EmuChip[] = [
  { chip: 'stm32f401', svd: 'stm32f401.svd', tokens: ['f401'], led: { bank: 'C', pin: 13 }, clockMHz: 84, serial: { port: 1, addr: 0x40011000 } },
  { chip: 'stm32f411', svd: 'stm32f411.svd', tokens: ['f411'], led: { bank: 'C', pin: 13 }, clockMHz: 100, serial: { port: 1, addr: 0x40011000 } },
  // f407ve BEFORE f407: 'f407' is a substring of f407ve/f407ze types.
  { chip: 'stm32f407ve', svd: 'stm32f407.svd', tokens: ['f407ve', 'f407ze'], led: { bank: 'A', pin: 6 }, clockMHz: 168, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32f407', svd: 'stm32f407.svd', tokens: ['f407'], led: { bank: 'D', pin: 12 }, clockMHz: 168, serial: { port: 2, addr: 0x40004400 }, ethernet: true },
  { chip: 'stm32f429', svd: 'stm32f429.svd', tokens: ['f429'], led: { bank: 'G', pin: 13 }, clockMHz: 180, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32f446re', svd: 'stm32f446.svd', tokens: ['f446re', 'f446'], led: { bank: 'A', pin: 5 }, clockMHz: 180, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32f412ce', svd: 'stm32f412.svd', tokens: ['f412ce', 'f412'], led: { bank: 'C', pin: 13 }, clockMHz: 100, serial: { port: 1, addr: 0x40011000 } },
  { chip: 'stm32f417ig', svd: 'stm32f417.svd', tokens: ['f417ig', 'f417'], led: { bank: 'A', pin: 6 }, clockMHz: 168, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32f746', svd: 'stm32f746.svd', tokens: ['f746'], led: { bank: 'B', pin: 0 }, clockMHz: 216, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32wb55', svd: 'stm32wb55xx.svd', tokens: ['wb55'], led: { bank: 'B', pin: 5 }, clockMHz: 64, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32f042', svd: 'stm32f0x2.svd', tokens: ['f042'], led: { bank: 'B', pin: 1 }, clockMHz: 48, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32f072', svd: 'stm32f0x2.svd', tokens: ['f072'], led: { bank: 'A', pin: 5 }, clockMHz: 48, serial: { port: 2, addr: 0x40004400 } },
  // G071 Serial = LPUART1 (addr-driven RX; facade slot 1 is nominal).
  { chip: 'stm32g071', svd: 'stm32g071.svd', tokens: ['g071'], led: { bank: 'A', pin: 5 }, clockMHz: 64, serial: { port: 1, addr: 0x40008000 } },
  { chip: 'stm32wb09ke', svd: 'stm32wb09.svd', tokens: ['wb09ke', 'wb09'], led: { bank: 'B', pin: 1 }, clockMHz: 64, serial: { port: 1, addr: 0x41004000 } },
  // WB05KZ: generic variant, no LED_BUILTIN (engine BOARD_LED has no
  // entry) — led omitted on purpose, not invented.
  { chip: 'stm32wb05kz', svd: 'stm32wb05.svd', tokens: ['wb05kz', 'wb05'], clockMHz: 64, serial: { port: 1, addr: 0x41004000 } },
  { chip: 'stm32f030', svd: 'stm32f0x0.svd', tokens: ['f030'], led: { bank: 'A', pin: 5 }, clockMHz: 48, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32g474re', svd: 'stm32g474.svd', tokens: ['g474re', 'g474'], led: { bank: 'A', pin: 5 }, clockMHz: 170, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32h743zi', svd: 'stm32h743.svd', tokens: ['h743zi', 'h743'], led: { bank: 'B', pin: 0 }, clockMHz: 480, serial: { port: 3, addr: 0x40004800 }, ethernet: true },
  { chip: 'stm32h745zi', svd: 'stm32h745.svd', tokens: ['h745zi', 'h745'], led: { bank: 'B', pin: 0 }, clockMHz: 480, serial: { port: 3, addr: 0x40004800 }, ethernet: true },
  { chip: 'stm32f207', svd: 'stm32f207.svd', tokens: ['f207'], led: { bank: 'D', pin: 12 }, clockMHz: 120, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32u575zi', svd: 'stm32u575.svd', tokens: ['u575zi', 'u575'], led: { bank: 'A', pin: 5 }, clockMHz: 160, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32u585ai', svd: 'stm32u585.svd', tokens: ['u585ai', 'u585'], led: { bank: 'A', pin: 5 }, clockMHz: 160, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32h563zi', svd: 'stm32h563.svd', tokens: ['h563zi', 'h563'], led: { bank: 'A', pin: 5 }, clockMHz: 250, serial: { port: 1, addr: 0x40013800 }, ethernet: true },
  { chip: 'stm32h573', svd: 'stm32h573.svd', tokens: ['h573'], led: { bank: 'A', pin: 5 }, clockMHz: 250, serial: { port: 1, addr: 0x40013800 }, ethernet: true },
  { chip: 'stm32l552ze', svd: 'stm32l552.svd', tokens: ['l552ze', 'l552'], led: { bank: 'A', pin: 5 }, clockMHz: 110, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32l562', svd: 'stm32l562.svd', tokens: ['l562'], led: { bank: 'A', pin: 5 }, clockMHz: 110, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32l476', svd: 'stm32l476.svd', tokens: ['l476'], led: { bank: 'A', pin: 5 }, clockMHz: 80, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32f303', svd: 'stm32f303.svd', tokens: ['f303'], led: { bank: 'A', pin: 5 }, clockMHz: 72, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32f469i', svd: 'stm32f469.svd', tokens: ['f469i', 'f469'], led: { bank: 'G', pin: 6 }, clockMHz: 180, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32f769i', svd: 'stm32f769.svd', tokens: ['f769i', 'f769'], led: { bank: 'J', pin: 13 }, clockMHz: 216, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32h742ii', svd: 'stm32h742.svd', tokens: ['h742ii', 'h742'], led: { bank: 'B', pin: 0 }, clockMHz: 480, serial: { port: 4, addr: 0x40004c00 }, ethernet: true },
  // H750VB led = boards.js PB0 blinky convention (the WeAct Arduino
  // variant's LED_BLUE is PE3 — panel highlight follows boards.js).
  { chip: 'stm32h750vb', svd: 'stm32h750.svd', tokens: ['h750vb', 'h750'], led: { bank: 'B', pin: 0 }, clockMHz: 480, serial: { port: 1, addr: 0x40011000 }, ethernet: true },
  { chip: 'stm32g491re', svd: 'stm32g491.svd', tokens: ['g491re', 'g491'], led: { bank: 'A', pin: 5 }, clockMHz: 170, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32f767zi', svd: 'stm32f767.svd', tokens: ['f767zi', 'f767'], led: { bank: 'B', pin: 0 }, clockMHz: 216, serial: { port: 3, addr: 0x40004800 }, ethernet: true },
  { chip: 'stm32f765ii', svd: 'stm32f765.svd', tokens: ['f765ii', 'f765'], led: { bank: 'B', pin: 0 }, clockMHz: 216, serial: { port: 4, addr: 0x40004c00 }, ethernet: true },
  { chip: 'stm32f413zh', svd: 'stm32f413.svd', tokens: ['f413zh', 'f413'], led: { bank: 'B', pin: 0 }, clockMHz: 100, serial: { port: 3, addr: 0x40004800 } },
  { chip: 'stm32l432kc', svd: 'stm32l432.svd', tokens: ['l432kc', 'l432'], led: { bank: 'B', pin: 3 }, clockMHz: 80, serial: { port: 2, addr: 0x40004400 } },
  { chip: 'stm32g431kb', svd: 'stm32g431.svd', tokens: ['g431kb', 'g431'], led: { bank: 'B', pin: 8 }, clockMHz: 170, serial: { port: 1, addr: 0x40013800 } },
  { chip: 'stm32f405rg', svd: 'stm32f405.svd', tokens: ['f405rg'], led: { bank: 'A', pin: 6 }, clockMHz: 168, serial: { port: 4, addr: 0x40004c00 }, ethernet: true },
  { chip: 'stm32f405vg', svd: 'stm32f405.svd', tokens: ['f405vg'], led: { bank: 'A', pin: 6 }, clockMHz: 168, serial: { port: 4, addr: 0x40004c00 }, ethernet: true },
  { chip: 'stm32f415og', svd: 'stm32f415.svd', tokens: ['f415og', 'f415'], led: { bank: 'A', pin: 6 }, clockMHz: 168, serial: { port: 4, addr: 0x40004c00 }, ethernet: true },
  { chip: 'stm32f756zg', svd: 'stm32f756.svd', tokens: ['f756zg', 'f756'], led: { bank: 'B', pin: 0 }, clockMHz: 216, serial: { port: 3, addr: 0x40004800 }, ethernet: true },
  { chip: 'stm32n657x0', svd: 'stm32n657.svd', tokens: ['n657x0', 'n657'], led: { bank: 'G', pin: 0 }, clockMHz: 800, serial: { port: 1, addr: 0x42001000 }, ethernet: true },
];

/** Table row for a facade chip key, or null (unknown / F1-lane chip). */
export function stm32F4ChipInfo(chip: string): Stm32F4EmuChip | null {
  const k = String(chip || '').toLowerCase();
  return STM32F4_EMU_CHIPS.find((c) => c.chip === k) || null;
}

/**
 * Resolve a board TYPE (or a bare chip attr) to a facade chip key via
 * STM32F4_EMU_CHIPS tokens, specific entries first (f407ve precedes
 * f407). Null when no token hits — callers keep their legacy fallbacks
 * (F1 lane for f103/bluepill types, stm32f407 default for bare
 * 'stm32f4'/'discovery' types).
 */
export function stm32F4ChipForType(boardType: string): string | null {
  const t = String(boardType || '').toLowerCase();
  if (!t) return null;
  const byKey = STM32F4_EMU_CHIPS.find((c) => c.chip === t);
  if (byKey) return byKey.chip;
  for (const c of STM32F4_EMU_CHIPS) {
    if (c.tokens.some((tok) => tok && t.includes(tok))) return c.chip;
  }
  return null;
}

export const BOARD_FAMILIES: BoardFamily[] = [
  {
    family: 'arduino_uno',
    match: ['arduino-uno', 'arduino_nano', 'nano'],
    railVoltage: 5.0,
    engine: 'avr8js',
    runner: 'runners/avr-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'i2c-target', 'spi-target', 'pwm', 'onewire'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  {
    family: 'attiny85',
    match: ['attiny85', 'attiny'],
    railVoltage: 5.0,
    engine: 'avr8js',
    runner: 'runners/avr-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'attiny-path-unverified', detail: 'Routes to AVRRunner by default; no live attiny85 verification yet.' }],
  },
  {
    family: 'arduino_mega',
    match: ['arduino-mega', 'mega'],
    railVoltage: 5.0,
    engine: 'avr8js',
    runner: 'runners/avr-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'i2c-target', 'spi-target', 'pwm', 'onewire'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  // Raspberry Pi 4 B on sbc-emu — a SECOND, OPT-IN Pi 4 mode: a real AArch64
  // Linux guest booted from a 15 MB snapshot in WebAssembly. Distinct from
  // rp4a (the Pyodide peripheral model) below; both remain available.
  // Only the four host hooks sbc-emu exports are bridged (GPIO17 out,
  // GPIO27 in, BME280 I2C, MCP3008 SPI). No Pi 3 / Pi 5 here.
  {
    family: 'rp4b',
    match: ['openhw-rp4b', 'raspberry-pi-4-linux', 'rp4b'],
    railVoltage: 3.3,
    engine: 'sbc-emu',
    runner: 'runners/sbcemu-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'i2c-target'],
    firmware: ['linux-shell'],
    language: 'python',
    limits: [
      { code: 'snapshot-only', detail: 'Boots a 512 MB Pi 4 B machine snapshot with a BusyBox initramfs and IIO modules plus a pinned 32 MiB FAT SD image; no cold boot, no persisted guest filesystem (writes live in sbc-emu\'s in-memory overlay; the C ABI has no save/overlay export).' },
      { code: 'four-hooks-only', detail: 'Only GPIO17 output, GPIO27 input, BME280 I2C and MCP3008 SPI are bridged to host component models. Other peripherals are not exposed to the circuit canvas.' },
      { code: 'no-pi3-pi5', detail: 'sbc-emu Pi 3 / Pi 5 boards are not available in this integration; rp4a Pyodide remains the Pi 3/4/5 peripheral-model family.' },
    ],
  },
  // Raspberry Pi 3 B+ / 4 B (rp4a) / 5 — real CPython in Pyodide driving the
  // deterministic JS peripheral models mirrored under src/engines/pyodide.
  // These are peripheral-programming models, NOT machine emulation: no Linux
  // kernel, no ARM CPU, no boot or device-driver execution (see limits).
  // `openhw-pi4` stays a working backward-compatible alias of `openhw-rp4a`.
  // Matchers are exact family tokens; 'pi3' etc. cannot hit 'pico' boards.
  {
    family: 'pi3',
    match: ['openhw-pi3', 'raspberry-pi-3', 'rpi3'],
    railVoltage: 3.3,
    engine: 'pyodide',
    runner: 'runners/rpi-pyodide-runner.ts',
    // Proved by tests/e2e/rpi-boards.spec.js: GPIO LED, I2C EEPROM/SSD1306,
    // SPI MAX7219, PWM duty/servo, ADC potentiometer roundtrip, UART both
    // directions, 1-Wire DS18B20, DHT22 and NeoPixel host reactions, plus
    // the board_info() clock/temperature/PWM-policy differences.
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'onewire', 'i2c-target', 'spi-target', 'pwm'],
    firmware: ['python-script'],
    language: 'python',
    limits: [
      { code: 'no-linux-arm-emulation', detail: 'Pyodide runs CPython shims over deterministic JS peripheral models. No Linux kernel, ARM CPU, boot firmware, real device tree or C drivers. Peripheral-level API/fidelity only.' },
      { code: 'virtual-time-only', detail: 'time.sleep/monotonic/time advance an in-process virtual millisecond clock instantly; no wall-clock-real-time scheduling, OS threads or hardware interrupts.' },
      { code: 'pi3-pwm-pin-policy', detail: 'BCM2837 PWM is limited to GPIO 12/13/18/19; pwmCreate() on any other GPIO raises. Model clock 1200 MHz, CPU temp baseline 45 C.' },
      { code: 'timed-protocol-model', detail: 'ADC SAR acquisition/conversion, UART 8N1 bit times and FIFOs, DHT22 18 ms/80 us/26-70 us slots and 1-Wire reset/presence/read slots are deterministic virtual-time models, not measured silicon timing.' },
    ],
  },
  {
    family: 'rp4a',
    // rp4a is the canonical name; openhw-pi4 / rpi4 remain aliases so saved
    // circuits and the existing rpi-boards/rpi-protocols specs keep resolving.
    match: ['openhw-rp4a', 'openhw-pi4', 'raspberry-pi-4', 'rpi4'],
    railVoltage: 3.3,
    engine: 'pyodide',
    runner: 'runners/rpi-pyodide-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'onewire', 'i2c-target', 'spi-target', 'pwm'],
    firmware: ['python-script'],
    language: 'python',
    limits: [
      { code: 'no-linux-arm-emulation', detail: 'Pyodide runs CPython shims over deterministic JS peripheral models. No Linux kernel, ARM CPU, boot firmware, real device tree or C drivers. Peripheral-level API/fidelity only.' },
      { code: 'virtual-time-only', detail: 'time.sleep/monotonic/time advance an in-process virtual millisecond clock instantly; no wall-clock-real-time scheduling, OS threads or hardware interrupts.' },
      { code: 'pi4-pwm-pin-policy', detail: 'BCM2711 PWM is limited to GPIO 12/13/18/19; pwmCreate() on any other GPIO raises. Model clock 1500 MHz, CPU temp baseline 50 C.' },
      { code: 'timed-protocol-model', detail: 'ADC SAR acquisition/conversion, UART 8N1 bit times and FIFOs, DHT22 18 ms/80 us/26-70 us slots and 1-Wire reset/presence/read slots are deterministic virtual-time models, not measured silicon timing.' },
    ],
  },
  {
    family: 'pi5',
    match: ['openhw-pi5', 'raspberry-pi-5', 'rpi5'],
    railVoltage: 3.3,
    engine: 'pyodide',
    runner: 'runners/rpi-pyodide-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'onewire', 'i2c-target', 'spi-target', 'pwm'],
    firmware: ['python-script'],
    language: 'python',
    limits: [
      { code: 'no-linux-arm-emulation', detail: 'Pyodide runs CPython shims over deterministic JS peripheral models. No Linux kernel, ARM CPU (BCM2712/RP1), boot firmware, real device tree or C drivers. Peripheral-level API/fidelity only.' },
      { code: 'virtual-time-only', detail: 'time.sleep/monotonic/time advance an in-process virtual millisecond clock instantly; no wall-clock-real-time scheduling, OS threads or hardware interrupts.' },
      { code: 'pi5-rp1-pwm-policy', detail: 'RP1 accepts PWM on any valid header GPIO (no 12/13/18/19 restriction). Model clock 2400 MHz, PWM clock 200 MHz, CPU temp baseline 55 C.' },
      { code: 'timed-protocol-model', detail: 'ADC SAR acquisition/conversion, UART 8N1 bit times and FIFOs, DHT22 18 ms/80 us/26-70 us slots and 1-Wire reset/presence/read slots are deterministic virtual-time models, not measured silicon timing.' },
    ],
  },
  {
    family: 'pico_2_eth',
    match: ['pico-2-eth', 'pico2-eth', '5500_evb_pico2'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'ethernet'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'ethernet-gateway', detail: 'W5500 MACRAW via unified gateway (:5030); sockets 1-7 offload deferred. W6300 carrier: board attr ethChip=w6300 (same room/pool/pump).' }],
  },
  {
    family: 'pico_eth',
    match: ['pico-eth', 'picoeth', '5500_evb_pico', 'w5500'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'ethernet'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'ethernet-gateway', detail: 'W5500 MACRAW via unified gateway (:5030); sockets 1-7 offload deferred. W6300 carrier: board attr ethChip=w6300 (same room/pool/pump).' }],
  },
  {
    family: 'pico_2_w',
    match: ['pico-2-w', 'pico2w', 'rpipico2w'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'wifi'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'wifi-gateway', detail: 'CYW43 via unified gateway (:5030); BLE HCI deferred.' }],
  },
  {
    family: 'pico_w',
    match: ['pico-w', 'picow', 'rpipicow'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'wifi'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'wifi-gateway', detail: 'CYW43 via unified gateway (:5030); BLE HCI deferred.' }],
  },
  {
    family: 'rp2350',
    match: ['pico-2', 'pico2', 'rp2350', '2350'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: NO_LIMITS,
  },
  {
    family: 'rp2040',
    match: ['rp2040', 'pico'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: NO_LIMITS,
  },
  {
    family: 'esp32s3',
    // Specific before the generic `esp32` row: these type tokens contain
    // 'esp32'. The same esp32sim host-bridge runner boots board arg 'none'
    // on the S3 with its own mask ROM and 160/240 MHz chip clock.
    match: ['esp32s3'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      { code: 'no-onewire-rmt-bridge', detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge; esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells stay test.skip, never weakened.' },
      { code: 'no-camera-bridge', detail: 'No camera board model in this family preset; the OV2640 SCCB/DVP model is attached only by the esp32-cam preset (ai-thinker-cam board arg + kind-7 host still).' },
      { code: 'merged-flash-image-only', detail: 'Firmware must be the backend compiled merged .bin or Intel HEX; MicroPython is not bridged.' },
      { code: 'no-wifi-gateway', detail: 'Runner carries the opt-in unified-gateway WiFi relay (board attrs gateway:1/gatewayUrl, off by default); no frontend gateway cell is proven for this chip yet.' },
    ],
  },
  {
    family: 'esp32c3',
    match: ['esp32c3'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      { code: 'no-onewire-rmt-bridge', detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge; esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells stay test.skip, never weakened.' },
      { code: 'no-camera-bridge', detail: 'No camera board model in this family preset; the OV2640 SCCB/DVP model is attached only by the esp32-cam preset (ai-thinker-cam board arg + kind-7 host still).' },
      { code: 'merged-flash-image-only', detail: 'Firmware must be the backend compiled merged .bin or Intel HEX; MicroPython is not bridged.' },
      { code: 'no-wifi-gateway', detail: 'Runner carries the opt-in unified-gateway WiFi relay (board attrs gateway:1/gatewayUrl, off by default); no frontend gateway cell is proven for this chip yet.' },
    ],
  },
  {
    family: 'esp32c6',
    match: ['esp32c6'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      { code: 'no-onewire-rmt-bridge', detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge; esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells stay test.skip, never weakened.' },
      { code: 'no-camera-bridge', detail: 'No camera board model in this family preset; the OV2640 SCCB/DVP model is attached only by the esp32-cam preset (ai-thinker-cam board arg + kind-7 host still).' },
      { code: 'merged-flash-image-only', detail: 'Firmware must be the backend compiled merged .bin or Intel HEX; MicroPython is not bridged.' },
      { code: 'no-wifi-gateway', detail: 'Runner carries the opt-in unified-gateway WiFi relay (board attrs gateway:1/gatewayUrl, off by default); no frontend gateway cell is proven for this chip yet.' },
    ],
  },
  {
    family: 'esp32sc',
    // Specific before the generic `esp32` family below: 'openhw-esp32sc'
    // contains 'esp32', so this row must win. No exclude — the component is
    // its own board shell (openhw-esp32sc), not a peripheral sharing a token.
    match: ['esp32sc'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    // Proved in the browser A/B spec: classic ESP32 boots from the esp32sim
    // mask ROM + merged flash image, streams serial, and the rebuilt bridge
    // exposes GPIO/I2C/SPI/ADC/PWM/I2S to wired host component models.
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      {
        code: 'no-onewire-rmt-bridge',
        detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge (BoardModel::rmt_frame is not exposed to the host); esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells remain test.skip, never weakened.',
      },
      {
        code: 'no-camera-bridge',
        detail: 'OV2640 SCCB/DVP model is attached only by the esp32-cam preset (ai-thinker-cam board arg + kind-7 host still in this runner); the classic DevKit preset has no sensor model. Camera frame cells are on the esp32-cam family.',
      },
      {
        code: 'merged-flash-image-only',
        detail: 'Firmware must be the backend compiled merged .bin (bootloader@0x1000 + ptable@0x8000 + app@0x10000) loaded with esp32sim_load(kind=5), or Intel HEX text. MicroPython images / REPL injection are not bridged.',
      },
      {
        code: 'no-wifi-gateway',
        detail: 'WiFi gateway relay IS wired opt-in (board attrs gateway:1/gatewayUrl, off by default; AP+DHCP+HTTP proven by esp32sc-gateway.spec.js on classic). Guest-AP/STA modes and radio-transport host models beyond the frame relay are not bridged.',
      },
    ],
  },
  {
    family: 'esp32_cam',
    // ESP32-CAM now boots on esp32sim (classic chip, 4MB flash + 4MB PSRAM
    // via the esp32sc runner's cam preset). The engine's ai-thinker-cam
    // board preset attaches the OV2640 SCCB/DVP model and the runner loads
    // a kind-7 host still (see limits); GPIO/ADC/I2C/SPI/PWM/UART run on
    // the same bridge as classic ESP32.
    match: ['esp32-cam', 'esp32_cam', 'esp32cam'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      { code: 'no-onewire-rmt-bridge', detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge; esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells stay test.skip, never weakened.' },
      { code: 'no-camera-bridge', detail: 'AI-Thinker OV2640 SCCB/DVP model runs via the ai-thinker-cam board preset with a kind-7 host still (fixed ~10 FPS, raw RGB565/YUV422 or host baseline JPEG; engine limits). Frame-content cells remain honest skips until asserted against this model, not the retired esp32-emu pattern.' },
      { code: 'merged-flash-image-only', detail: 'Firmware must be the backend compiled merged .bin (bootloader@0x1000 + ptable@0x8000 + app@0x10000) loaded with esp32sim_load(kind=5), or Intel HEX text. MicroPython images / REPL injection are not bridged.' },
      { code: 'no-wifi-gateway', detail: 'Same opt-in gateway relay as esp32sc (attrs gateway:1/gatewayUrl) on the shared runner; a cam-board gateway cell is not yet proven.' },
    ],
  },
  {
    family: 'esp32',
    // Legacy hidden shell (openhw-esp32): kept registered so saved
    // circuits and e2e fixtures still resolve, but boots on esp32sim
    // exactly like openhw-esp32sc. The old esp32-emu engine is retired.
    match: ['esp32'],
    exclude: ['-cam', 'esp32sc', 'esp32s3', 'esp32c3', 'esp32c6'],
    railVoltage: 3.3,
    engine: 'esp32sim',
    runner: 'runners/esp32sc-runner.ts',
    capabilities: ['digital-gpio-input', 'digital-gpio-output', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'i2s'],
    firmware: ['arduino-sketch'],
    limits: [
      { code: 'no-onewire-rmt-bridge', detail: 'No RMT/one-wire transaction capture export in the esp32sim bridge; esp32sim_bridge_gpio_schedule exists but stock-timing DHT22/DS18B20 decode is unproven in-engine. DS18B20, DHT22 and NeoPixel cells stay test.skip, never weakened.' },
      { code: 'no-camera-bridge', detail: 'OV2640 SCCB/DVP model is attached only by the esp32-cam preset (ai-thinker-cam board arg + kind-7 host still); this legacy preset boots the bare classic board. Frame-content cells remain honest skips until asserted against that model.' },
      { code: 'merged-flash-image-only', detail: 'Firmware must be the backend compiled merged .bin (bootloader@0x1000 + ptable@0x8000 + app@0x10000) loaded with esp32sim_load(kind=5), or Intel HEX text. MicroPython images / REPL injection are not bridged.' },
      { code: 'no-wifi-gateway', detail: 'Same opt-in gateway relay as esp32sc (attrs gateway:1/gatewayUrl) on the shared runner.' },
    ],
  },
  // Late-chip opt-ins on stm32f4-emu (engine boards.js/CHIPS records;
  // table-driven from STM32F4_EMU_CHIPS above). Placed before the F1
  // rows so specific chip tokens win over generic 'stm32'/'nucleo'.
  {
    family: 'stm32f446re',
    match: ['f446re', 'f446'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f412ce',
    match: ['f412ce', 'f412'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f417ig',
    match: ['f417ig', 'f417'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f746',
    match: ['f746'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32wb55',
    match: ['wb55'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'cm4-side-only', detail: 'FE runner boots the CM4 side via the facade single-instance create; the CM0+ radio core is not bridged in the FE runner.' }],
  },
  {
    family: 'stm32f042',
    match: ['f042'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f072',
    match: ['f072'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32g071',
    match: ['g071'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32wb09ke',
    match: ['wb09ke', 'wb09'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32wb05kz',
    match: ['wb05kz', 'wb05'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f030',
    match: ['f030'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32g474re',
    match: ['g474re', 'g474'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32h743zi',
    match: ['h743zi', 'h743'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32h745zi',
    match: ['h745zi', 'h745'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }, { code: 'cm7-side-only', detail: 'Dual-core chip: FE runner boots the CM7 side only; the CM4 core2 image (core2Firmware opts) is not wired in the FE runner.' }],
  },
  {
    family: 'stm32f207',
    match: ['f207'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32u575zi',
    match: ['u575zi', 'u575'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32u585ai',
    match: ['u585ai', 'u585'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32h563zi',
    match: ['h563zi', 'h563'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32h573',
    match: ['h573'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32l552ze',
    match: ['l552ze', 'l552'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32l562',
    match: ['l562'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32l476',
    match: ['l476'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f303',
    match: ['f303'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f469i',
    match: ['f469i', 'f469'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f769i',
    match: ['f769i', 'f769'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32h742ii',
    match: ['h742ii', 'h742'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32h750vb',
    match: ['h750vb', 'h750'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32g491re',
    match: ['g491re', 'g491'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f767zi',
    match: ['f767zi', 'f767'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f765ii',
    match: ['f765ii', 'f765'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f413zh',
    match: ['f413zh', 'f413'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32l432kc',
    match: ['l432kc', 'l432'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32g431kb',
    match: ['g431kb', 'g431'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f405rg',
    match: ['f405rg'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f405vg',
    match: ['f405vg'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f415og',
    match: ['f415og', 'f415'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f756zg',
    match: ['f756zg', 'f756'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32n657x0',
    match: ['n657x0', 'n657'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }, { code: 'tz-direct-ns-default', detail: 'TrustZone direct-NS default via facade chip defaults (engine boards.js tzen:false lane); secure-boot/TF-M images needing tzen opts are not wired in the FE runner.' }],
  },
  {
    family: 'stm32_maple_mini',
    match: ['maple'],
    railVoltage: 3.3,
    engine: 'stm32f1-emu',
    runner: 'runners/stm32f1-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  {
    family: 'stm32_nucleo_f103rb',
    match: ['nucleo'],
    railVoltage: 3.3,
    engine: 'stm32f1-emu',
    runner: 'runners/stm32f1-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  {
    family: 'stm32_gd32',
    match: ['gd32'],
    railVoltage: 3.3,
    engine: 'stm32f1-emu',
    runner: 'runners/stm32f1-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  {
    family: 'stm32f1',
    // Bare 'stm32' removed: it shadowed every specific stm32f4/f7/h7/g4/
    // l4/u5/h5/n6 family row below (and the late-chip rows above) —
    // 'openhw-stm32f429' resolved here instead of 'stm32f429'. F1 types
    // still hit via 'stm32f1'/'103'/'bluepill' tokens.
    match: ['stm32f1', 'bluepill', 'blue-pill', '103'],
    railVoltage: 3.3,
    engine: 'stm32f1-emu',
    runner: 'runners/stm32f1-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch'],
    limits: NO_LIMITS,
  },
  {
    family: 'stm32f429',
    match: ['429', 'f429'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f407ve',
    match: ['407ve', '407ze', 'f407ve'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'stm32f401',
    match: ['401', 'f401'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f411',
    match: ['411', 'f411'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }],
  },
  {
    family: 'stm32f4',
    match: ['stm32f4', 'f407', 'discovery', 'f4'],
    railVoltage: 3.3,
    engine: 'stm32f4-emu',
    runner: 'runners/stm32f4-runner.ts',
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'pwm', 'i2c-target', 'spi-target', 'ethernet'],
    firmware: ['arduino-sketch'],
    limits: [{ code: 'uart-tx-global-tap', detail: 'TX capture is global to usart1 regardless of port.' }, { code: 'ethernet-gateway', detail: 'On-chip MAC (F407) via unified gateway (:5030); link driven up at boot.' }],
  },
  {
    family: 'retro_8086',
    match: ['8086', '8088'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: NO_LIMITS,
  },
  {
    family: 'retro_8085',
    match: ['8085'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: NO_LIMITS,
  },
  {
    family: 'retro_8051',
    match: ['8051', 'mcs-51', 'mcs51'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio-sink', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: [{ code: 'quasi-bidirectional-ports', detail: 'P1/P2 HIGH floats (input); only LOW bits actively drive. Sourcing HIGH to light loads is unsupported.' }],
  },
  {
    family: 'retro_6502',
    match: ['6502'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: [{ code: 'via-ddr-gated', detail: 'VIA pins drive only when DDR configures them as outputs.' }],
  },
  {
    family: 'retro_z80',
    match: ['z80', 'z-80'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: [{ code: 'z80-output-latch', detail: 'Kit port is a plain output latch (no direction): HIGH wins, external pull-down of a driven-HIGH line is unsupported.' }],
  },
  {
    family: 'retro_rv32',
    match: ['rv32', 'risc-v', 'riscv'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: [{ code: 'no-gpio-model', detail: 'rv32 exposes no GPIO model; input injection is inert.' }],
  },
  {
    family: 'retro',
    match: ['retro'],
    railVoltage: 5.0,
    engine: '8086emu',
    runner: 'runners/retro-runner.ts',
    capabilities: ['digital-gpio', 'uart-console'],
    firmware: ['asm-source'],
    language: 'assembly',
    limits: NO_LIMITS,
  },
  {
    family: 'microbit_v2',
    match: ['microbit', 'micro-bit', 'nrf52833', 'nrf52'],
    railVoltage: 3.3,
    engine: 'nrf52833-periph-wasm',
    runner: 'runners/microbit-runner.ts',
    // 'analog-adc' is proven: AIN0 (edge pin P0 = P0.02) is sampled by the
    // SAADC and the host injects the wiper voltage of a wired potentiometer
    // (tests/e2e/microbit-saadc.spec.js — MB_SAADC:1877 for a 50 % pot on
    // the 3.3 V rail).
    // 'pwm' is proven: PWM0 duty/frequency are read back from the engine
    // (owner P164 gear) and drive the LED model wired to the PWM pin
    // (tests/e2e/microbit-pwm.spec.js — 25 % duty -> brightness 64,
    // 16000 Hz).
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'i2c-target', 'spi-target', 'pwm'],
    firmware: ['fixed-bin'],
    language: 'python',
    limits: NO_LIMITS,
  },
];

export const UNKNOWN_BOARD_FAMILY: BoardFamily = {
  family: 'unknown',
  match: [],
  railVoltage: 3.3,
  engine: 'unknown',
  runner: 'runners/avr-runner.ts',
  capabilities: [],
  firmware: [],
  limits: [{ code: 'unrecognized-board-type', detail: 'Board type matched no family; treated as capability-less.' }],
};

/** First matching family wins; matchers are ordered specific-before-generic. */
export function matchBoardFamily(boardType: string): BoardFamily {
  const t = String(boardType || '').toLowerCase();
  for (const fam of BOARD_FAMILIES) {
    if (Array.isArray(fam.exclude) && fam.exclude.some((e) => e && t.includes(e))) continue;
    for (const m of fam.match) {
      if (m && t.includes(m)) return fam;
    }
  }
  return UNKNOWN_BOARD_FAMILY;
}

/**
 * Pi board families that expose the right-click Engine selector. rp4b is
 * deliberately absent: it is a different board identity (sbc-emu Linux).
 */
export const PI_ENGINE_FAMILIES: string[] = ['pi3', 'rp4a', 'pi5'];

/**
 * The unkernel option is now genuinely wired: real Debian aarch64 in WASM,
 * with a paravirtual gpiochip bridged to the host component models. It is a
 * generic Linux profile occupying a Pi board slot, NOT an emulated BCM SoC.
 */
export const UNKERNEL_WIRED_REASON =
  'unkernel runs a real Debian aarch64 guest (generic Linux profile in this Pi board slot) with paravirtual GPIO/I2C/SPI/PWM/ADC chardevs bridged to host components; no BCM/RP1 device tree or RPi OS numbering';

/** Kept as an alias for callers that imported the old name. */
export const UNKERNEL_NOT_WIRED_REASON = UNKERNEL_WIRED_REASON;

export interface BoardEngineRequest {
  /** Registry family (pi3 / rp4a / pi5 / rp4b / …). */
  family: string;
  /** Value stored in attrs.engine, or the family's fixed engine. */
  requested: string;
  /** Engine that will ACTUALLY run ('pyodide' or 'unkernel' on Pi slots). */
  engine: string;
  /** Whether the requested engine is a runnable path here. */
  wired: boolean;
  /** Precise reason, shown in the context menu and the canvas banner. */
  reason: string;
}

/**
 * Resolve a board component's engine selection. Only pi3/rp4a/pi5 have a
 * selector; every other family (including rp4b on sbc-emu) keeps its fixed
 * registry engine. An unkernel request now resolves to the unkernel runner
 * (real Linux guest); Pyodide remains the unchanged default.
 */
export function resolveBoardEngineRequest(boardComp: any): BoardEngineRequest {
  const fam = matchBoardFamily(String(boardComp?.type || ''));
  if (!PI_ENGINE_FAMILIES.includes(fam.family)) {
    return {
      family: fam.family,
      requested: fam.engine,
      engine: fam.engine,
      wired: true,
      reason: 'fixed engine for this board family (no selector)',
    };
  }
  const raw = boardComp?.attrs?.engine;
  const value = typeof raw === 'string' ? raw : (raw?.value ?? raw?.default);
  const requested = String(value || '').trim().toLowerCase() === 'unkernel' ? 'unkernel' : 'pyodide';
  if (requested === 'unkernel') {
    return {
      family: fam.family,
      requested,
      engine: 'unkernel',
      wired: true,
      reason: UNKERNEL_WIRED_REASON,
    };
  }
  return {
    family: fam.family,
    requested,
    engine: 'pyodide',
    wired: true,
    reason: 'Pyodide peripheral model (default)',
  };
}

/** Capability predicate used by the conformance matrix. */
export function boardHasCapability(boardType: string, capability: string): boolean {
  return matchBoardFamily(boardType).capabilities.includes(String(capability || ''));
}

/** Limit-code predicate used to mark expected gaps in tests. */
export function boardHasLimit(boardType: string, code: string): boolean {
  return matchBoardFamily(boardType).limits.some((l) => l.code === String(code || ''));
}
