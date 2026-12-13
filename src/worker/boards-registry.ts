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
  /** pico-emu chip variant (`_picoemu_set_chip` id) for Pico families:
    * 0=rp2040, 1=rp2350a (QFN-60, Pico 2 / Pico 2 W / Pico2 eth),
    * 2=rp2350b (QFN-80), 3=rp2354a, 4=rp2354b (QFN-80, 48 GPIO, 2MB
    * stacked flash — Clintech Pico class). Omitted = runner default.
    * A board `chip` attr overrides this per-instance (see pico-runner). */
  chip?: number;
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
    // RP2354B (QFN-80, 48 GPIO, 2MB stacked flash) — the Clintech Pico
    // class board. No radio: CYW43/W5500 stay off unless a board instance
    // defines them (attrs cyw43=1 / ethChip). Must precede the generic
    // rp2350 row ('2354b' has no '2350', but keep chip rows specific-first).
    // Firmware compiles as rpipico2 (no arduino-pico RP2354B entry exists);
    // the runner selects the silicon via _picoemu_set_chip(4).
    family: 'rp2354b',
    match: ['rp2354b', '2354b', 'pico-2354', 'clintech'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    chip: 4,
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [
      { code: 'rp2354b-compile-target', detail: 'RP2354B chip=4 (48 GPIO, 2MB stacked flash) via _picoemu_set_chip(4); sketches compile as rp2040:rp2040:rpipico2 (no arduino-pico RP2354B board entry). Header pin table follows the Pico 2 layout; chip-only GPIOs beyond the header are not wired pins.' },
      { code: 'psram-opt-in', detail: 'QSPI PSRAM off by default (engine default 0). Board attr psram=<MB 2|4|8|16> (BoardConfigModal QSPI PSRAM) calls _picoemu_psram_set_size(mb) after init, before load; XIP window 0x11000000, 16 MiB aperture max.' },
      { code: 'secure-boot-opt-in', detail: 'Secure boot off by default (unsigned images boot as before). Board attrs secureBoot=1 (+ optional secureBootOtpPubkeyHash=<64 hex>) call _picoemu_set_secure_boot at init; the engine load then verifies picobin HASH_DEF/SIGNATURE and refuses unsigned/unverified images.' },
    ],
  },
  {
    family: 'pico_2_eth',
    match: ['pico-2-eth', 'pico2-eth', '5500_evb_pico2'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    chip: 1,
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
    chip: 0,
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'ethernet'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'ethernet-gateway', detail: 'W5500 MACRAW via unified gateway (:5030); sockets 1-7 offload deferred. W6300 carrier: board attr ethChip=w6300 (same room/pool/pump).' }],
  },
  {
    // Distinct board from pico-2 (rp2350 row): RP2350A (chip=1) + CYW43.
    // Onboard LED is CYW43 chip GPIO0 (WL_GPIO0), NOT GP25 — the runner
    // polls _picoemu_cyw43_gpio_out() bit0 for these W boards.
    family: 'pico_2_w',
    match: ['pico-2-w', 'pico2w', 'rpipico2w'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    chip: 1,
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
    chip: 0,
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'wifi'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'wifi-gateway', detail: 'CYW43 via unified gateway (:5030); BLE HCI deferred.' }],
  },
  {
    // Pico 2 = RP2350A (QFN-60, chip=1): an explicit board/RP2350B silicon
    // is selected per-instance via the `chip` attr (see pico-runner).
    family: 'rp2350',
    match: ['pico-2', 'pico2', 'rp2350', '2350'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    chip: 1,
    capabilities: ['digital-gpio', 'analog-adc', 'uart', 'softserial', 'pwm', 'i2c-target', 'spi-target'],
    firmware: ['arduino-sketch', 'micropython-script'],
    limits: [{ code: 'secure-boot-opt-in', detail: 'Secure boot off by default (unsigned images boot as before). Board attrs secureBoot=1 (+ optional secureBootOtpPubkeyHash=<64 hex>) call _picoemu_set_secure_boot at init; the engine load then verifies picobin HASH_DEF/SIGNATURE and refuses unsigned/unverified images. QSPI PSRAM via board attr psram=<MB> (_picoemu_psram_set_size; UI-exposed on RP2354B).' }],
  },
  {
    family: 'rp2040',
    match: ['rp2040', 'pico'],
    railVoltage: 3.3,
    engine: 'pico-emu',
    runner: 'runners/pico-runner.ts',
    chip: 0,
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
    match: ['stm32f1', 'bluepill', 'blue-pill', '103', 'stm32'],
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
 * deliberately absent as a *family*: it is the legacy alias identity of
 * the merged RPi 4B board (canonical type openhw-rp4a, engine=sbc-emu) —
 * saved rp4b projects resolve to the fixed sbc-emu engine below, while
 * rp4a boards select pyodide (default) / unkernel / sbc-emu in the menu.
 */
export const PI_ENGINE_FAMILIES: string[] = ['pi3', 'rp4a', 'pi5'];

/** sbc-emu selector reason (merged RPi 4B, attrs.engine='sbc-emu'). */
export const SBCEMU_WIRED_REASON =
  'sbc-emu runs a real AArch64 Linux guest (snapshot) in WASM with GPIO/I2C/SPI host hooks bridged to components; snapshot-only, no persisted guest filesystem';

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
  const rawNorm = String(value || '').trim().toLowerCase();
  // Merged RPi 4B: attrs.engine='sbc-emu' on rp4a boots the same Linux
  // guest as the legacy fixed rp4b identity. Pi 3 (pi3 family) accepts
  // the same selector value and boots the Pi3 snapshot guest instead.
  if ((fam.family === 'rp4a' || fam.family === 'pi3') && (rawNorm === 'sbc-emu' || rawNorm === 'sbcemu')) {
    return {
      family: fam.family,
      requested: 'sbc-emu',
      engine: 'sbc-emu',
      wired: true,
      reason: SBCEMU_WIRED_REASON,
    };
  }
  const requested = rawNorm === 'unkernel' ? 'unkernel' : 'pyodide';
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
