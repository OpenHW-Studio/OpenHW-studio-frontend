/**
 * Component Visibility & Status Configuration
 *
 * Use this configuration file to control component visibility in the palette
 * and display "Not Working / Warning" status indicators.
 *
 * Supported configuration properties per component type:
 * - hide: boolean (if true, component is hidden from Palette Panel and Quick Add search)
 * - warning: string | boolean (custom warning message or true for default warning)
 * - notWorking: boolean (alternative flag to indicate component is currently non-functional)
 *
 * Example:
 * export const COMPONENT_STATUS_CONFIG = {
 *   'wokwi-some-hidden-comp': {
 *     hide: true
 *   },
 *   'wokwi-broken-comp': {
 *     warning: 'This component is currently not working in simulation.'
 *   }
 * };
 */

export const COMPONENT_STATUS_CONFIG = {
  // Boards
  'openhw-arduino-uno': {
    status: 'verified',
    summary: 'ATmega328P 8-bit AVR Microcontroller @ 16 MHz',
    working: [
      'Digital GPIO (Pins 0–13)',
      'Hardware PWM (Pins 3, 5, 6, 9, 10, 11)',
      'Analog ADC Inputs (A0–A5)',
      'UART Serial Monitor & Plotter',
      'Hardware SPI & Wire (I2C)',
      'EEPROM Read/Write',
      'External Interrupts (INT0, INT1)',
      'Pin Change Interrupts (PCINT)'
    ],
    inProgress: [],
    limitations: ['Single core, 32KB flash limit'],
    notes: 'Cycle-accurate AVR simulation powered by avr8js. Standard reference board.'
  },

  // Board UI stays visible while execution is AVR-only: the svg/manifest/ui
  // artwork returns from the emulator shells; CPU/runner logic for these
  // boards returns from scratch later (pico-emu / esp32-emu / stm32f1-emu).
  'openhw-raspberry-pi-pico': {
    status: 'verified',
    summary: 'Dual-core ARM Cortex-M0+ RP2040 @ 133 MHz',
    working: [
      'Dual-Core Execution',
      'Digital GPIO (Pins 0–28)',
      'Hardware PWM (16 PWM Channels)',
      'ADC Inputs (Pins 26–28)',
      'Hardware UART0 & UART1',
      'Hardware I2C0, I2C1, SPI0, SPI1',
      'Programmable I/O (PIO) Core Simulation',
      'MicroPython & C/C++ SDK Runtime'
    ],
    inProgress: [],
    limitations: ['USB HID device emulation in progress'],
    notes: 'Powered by rp2040js engine with PIO support.'
  },

  'openhw-pico-2354b': {
    status: 'beta',
    summary: 'Clintech Pico class board on RP2354B (QFN-80, 48 GPIO, 2MB stacked flash, no radio) via pico-emu chip=4',
    working: [
      'Dual-Core Cortex-M33 / RP2350-family execution (chip variant _picoemu_set_chip(4))',
      'Digital GPIO (Pico 2 header layout), Hardware PWM, ADC, UART, I2C, SPI, PIO',
      'Opt-in QSPI PSRAM (Board options: 2/4/8/16 MB, off by default) and RP2350 secure-boot verification (off by default; unsigned images boot unchanged)',
      'MicroPython & C/C++ (arduino-pico rpipico2 compile target)'
    ],
    inProgress: [],
    limitations: ['No radio (CYW43/W5500 off unless defined by board attrs)', 'Sketches compile as rpipico2 — no arduino-pico RP2354B board entry'],
    notes: 'RP2354B silicon via pico-emu; see boards-registry family rp2354b.'
  },

  'openhw-pi3': {
    status: 'beta',
    summary: 'Raspberry Pi 3 B+ on the Pyodide board-level simulator (BCM2837, 1.2 GHz, 540 MHz PWM, 1.8k pulls)',
    working: ['Python scripts in the browser', 'GPIO / I2C / SPI / PWM / ADC / UART / 1-Wire / DHT / camera cells', 'SPICE-like analogue solver'],
    inProgress: [],
    limitations: ['No Linux / ARM CPU / boot / device drivers', 'Virtual time only', 'Deterministic circuit and sensor models'],
    notes: 'Board-level Python simulation, not instruction-level emulation.'
  },

  // DEPRECATED palette entry. `openhw-pi4` is kept as a runtime alias so
  // saved circuits and e2e fixtures using the old type still boot, but it is
  // hidden from the Boards palette / Quick Add: `openhw-rp4a` is the single
  // visible Pyodide Pi 4 tile. (componentVisibilityConfig hide pattern.)
  'openhw-pi4': {
    hide: true,
    status: 'beta',
    summary: 'Raspberry Pi 4 B on the Pyodide board-level simulator (BCM2711, 1.5 GHz, 540 MHz PWM, 1.8k pulls)',
    working: ['Python scripts in the browser', 'GPIO / I2C / SPI / PWM / ADC / UART / 1-Wire / DHT / camera cells', 'SPICE-like analogue solver'],
    inProgress: [],
    limitations: ['No Linux / ARM CPU / boot / device drivers', 'Virtual time only', 'Deterministic circuit and sensor models'],
    notes: 'Backward-compatible runtime alias for openhw-rp4a; hidden from the palette (use the rp4a tile).'
  },

  'openhw-rp4a': {
    status: 'beta',
    summary: 'Raspberry Pi 4 B — one board, selectable engine: Pyodide peripheral model (default) or sbc-emu Linux guest',
    tooltip: 'Raspberry Pi 4 B (merged rp4a/rp4b) — right-click Engine selector:\nPyodide = CPython peripheral model (default, virtual time, no Linux).\nsbc-emu = real AArch64 Linux guest from snapshot (shell + GPIO/I2C/SPI hooks).\nunkernel = experimental Debian guest. Legacy openhw-pi4/rp4b types keep working.',
    working: ['Python scripts in the browser', 'GPIO / I2C / SPI / PWM / ADC / UART / 1-Wire / DHT / camera cells', 'SPICE-like analogue solver'],
    inProgress: [],
    limitations: ['No Linux / ARM CPU / boot / device drivers', 'Virtual time only', 'Deterministic circuit and sensor models'],
    notes: 'Canonical name for the merged RPi 4 B: the single visible Pi 4 palette tile (pyodide default; unkernel/sbc-emu via the Engine menu). openhw-pi4 and openhw-rp4b are hidden backward-compatible aliases.'
  },

  // DEPRECATED palette entry. `openhw-rp4b` is the legacy sbc-emu identity
  // of the merged RPi 4B board: kept registered so saved circuits and e2e
  // fixtures using the old type still boot (resolveBoardEngineRequest maps
  // it to sbc-emu — the migration shim), but hidden from the Boards
  // palette / Quick Add / ComponentSheet: `openhw-rp4a` is the single
  // visible RPi 4 B tile, with pyodide (default) / unkernel / sbc-emu
  // selectable in its right-click Engine menu. Same hide pattern as the
  // legacy `openhw-pi4` alias above. Palette tiles are builtins from the
  // @openhw/emulator catalog (emulatorLoader.buildCatalog), NOT fetched
  // from the :5000 backend (backend sync injects only non-builtin user
  // components and refuses builtin types) — this visibility config is
  // therefore the owning layer for tile unification.
  'openhw-rp4b': {
    hide: true,
    status: 'experimental',
    summary: 'Raspberry Pi 4 B (rp4b) — real Linux on sbc-emu WASM, booted from a 15 MB snapshot',
    tooltip: 'Raspberry Pi 4 B — real Linux guest on sbc-emu WASM (rp4b).\nBoots AArch64 Linux from a snapshot; UART shell + GPIO/IIO host hooks.\nLegacy identity of the merged RPi 4 B board — hidden from the palette; use the single openhw-rp4a tile and select sbc-emu in its Engine menu.',
    working: ['Linux guest boot + UART console', 'GPIO17 LED', 'GPIO27 button', 'BME280 IIO', 'MCP3008 IIO'],
    inProgress: ['Other board peripherals', 'Persistent guest filesystem'],
    limitations: ['Snapshot-only (no SD image)', 'Four host hooks only', 'No Pi 3 / Pi 5 sbc-emu modes'],
    notes: 'Legacy alias of the merged RPi 4B board, hidden from the palette (use the rp4a tile): saved rp4b projects resolve to sbc-emu via the migration shim in boards-registry resolveBoardEngineRequest.'
  },

  'openhw-pi5': {
    status: 'beta',
    summary: 'Raspberry Pi 5 on the Pyodide board-level simulator (BCM2712 + RP1, 2.4 GHz, 200 MHz PWM, 50k pulls)',
    working: ['Python scripts in the browser', 'GPIO / I2C / SPI / PWM / ADC / UART / 1-Wire / DHT / camera cells', 'SPICE-like analogue solver'],
    inProgress: [],
    limitations: ['No Linux / ARM CPU / boot / device drivers', 'Virtual time only', 'Deterministic circuit and sensor models'],
    notes: 'Board-level Python simulation, not instruction-level emulation.'
  },

  'openhw-esp32sc': {
    status: 'verified',
    summary: 'Classic ESP32 (Xtensa LX6 @ 240 MHz) on the esp32sim engine',
    working: [
      'Merged-bin boot from the esp32sim mask ROM',
      'UART Serial Communication & millis()/delay() pacing',
      'Digital GPIO LED & Pushbutton, ADC, SPI, I2C (SSD1306, LCD1602)',
      'LEDC PWM + L298N Motor Driver',
      'Deep Sleep timer wakeup (DEEPSLEEP_RESET)',
      'WiFi STA/DHCP/DNS/HTTP/WebServer via Unified Gateway'
    ],
    inProgress: ['Standard DHT.h bit-bang timing & same-board GPIO interrupt loopback'],
    limitations: [
      'Bit-banged 1-wire/DHT.h microsecond loops cannot cross worker boundary yet'
    ],
    notes: 'Primary classic ESP32 board powered by esp32sim.'
  },

  'openhw-uno-r4-minima': {
    status: 'beta',
    summary: 'Arduino UNO R4 Minima (RA4M1 Cortex-M4F) dual-worker engine (@danish9661/uno-r4-emulator)',
    working: ['Blink/Serial/USB-CDC, ADC/DAC (A0/A1), PWM/tone, I2C/SPI/UART, CAN, RTC, LED-matrix decode'],
    inProgress: ['Full component sweep cells'],
    limitations: ['CAN FD not modelled (classic 2.0B only)'],
    notes: 'RA4M1-only session; app image at 0x4000 (Renesas core).'
  },

  'openhw-uno-r4-wifi': {
    status: 'beta',
    summary: 'Arduino UNO R4 WiFi (RA4M1 + ESP32-S3 coprocessor, quantum-synced workers)',
    working: ['RA4M1 peripherals as Minima', 'WiFi scan/connect + TCP (HTTP GET proven) via WiFiS3 modem RPC', 'UDP client surface'],
    inProgress: ['BLE advertisement/GATT cells', 'TLS/server sockets'],
    limitations: ['No coprocessor firmware image in pinned esp32sim 0.4.0 — modem endpoint is the package model next to a live esp32sim S3 instance', 'CAN FD not modelled'],
    notes: 'User sketches target RA4M1 only; S3 side is transparent.'
  },

  'openhw-esp32s3': {
    status: 'beta',
    summary: 'ESP32-S3 (Xtensa LX7 @ 240 MHz) on the esp32sim host-bridge engine',
    working: ['Merged-bin boot with the S3 mask ROM', 'UART Serial Communication', 'GPIO LED / button, I2C SSD1306 + EEPROM, SPI MAX7219, LEDC PWM, ADC potentiometer host cells'],
    inProgress: ['Radio host cells (WiFi/BLE are proven in the clone, not in this frontend)'],
    limitations: ['No one-wire/RMT, camera or MicroPython bridge', 'Merged Arduino .bin only'],
    notes: "Board arg 'none' (bare S3 module), S3 GPIO pin map; same runner as classic esp32sc."
  },

  'openhw-esp32c3': {
    status: 'beta',
    summary: 'ESP32-C3 (RISC-V @ 160 MHz) on the esp32sim host-bridge engine',
    working: ['Merged-bin boot with the C3 mask ROM', 'UART Serial Communication', 'GPIO LED / button, I2C SSD1306 + EEPROM, SPI MAX7219, LEDC PWM, ADC potentiometer host cells'],
    inProgress: ['Radio host cells (WiFi/BLE are proven in the clone, not in this frontend)'],
    limitations: ['No one-wire/RMT, camera or MicroPython bridge', 'Merged Arduino .bin only'],
    notes: "Board arg 'esp32c3'; C3 GPIO pin map with bridge-mapped SPI pins 12–15."
  },

  'openhw-esp32c6': {
    status: 'beta',
    summary: 'ESP32-C6 (RISC-V @ 160 MHz, Wi-Fi 6 / 802.15.4) on the esp32sim host-bridge engine',
    working: ['Merged-bin boot with the C6 mask ROM', 'UART Serial Communication', 'GPIO LED / button, I2C SSD1306 + EEPROM, SPI MAX7219, LEDC PWM, ADC potentiometer host cells'],
    inProgress: ['Radio host cells (WiFi/BLE/802.15.4 are proven in the clone, not in this frontend)'],
    limitations: ['No one-wire/RMT, camera or MicroPython bridge', 'Merged Arduino .bin only'],
    notes: "Board arg 'esp32c6'; C6 GPIO pin map."
  },

  'openhw-esp32c61': {
    status: 'beta',
    summary: 'ESP32-C61 (RISC-V @ 160 MHz) on esp32sim (host-bridge construct + ROM-banner boot on current pin b63954ad/repin-23: factory arms since repin-15, SPI strap fix since repin-20)',
    working: ['Mask-ROM banner boot to `boot:0xf (SPI_FAST_FLASH_BOOT)` (ESP-ROM:esp32c61-eco3-20250228, rev100 ROM) on repin-20+ pins (engine f7561a04 strap fix; factory arms since repin-15)', 'Bridge construct @160 MHz + probe/GPIO host-seam cells (esp32sim-c61-boot.spec.js, esp32sim-c61-chips.spec.js; guest app cells stay compile-gated)'],
    inProgress: ['App boot past SPI_init (blocked upstream: no valid C61 bootloader flash for the Arduino path — esp32c61-libs unpublished thru 4.0.0)', 'Arduino compile (esp32c61 board is hidden in core 3.3.10 and esp32c61-libs is unpublished in every published core thru 4.0.0 — no BOARD_FQBN entry)'],
    limitations: ['ROM takes SPI_FAST_FLASH_BOOT then loops in SPI_init without a valid bootloader flash; no guest app runs yet', 'No one-wire/RMT, camera or MicroPython bridge', 'Construct requires repin-15+ (3887ce52, C61 factory arms; current pin b63954ad/repin-23 constructs); pre-factory pins (58194aba and earlier) return null at both factories'],
    notes: "Board arg 'esp32c61'; own mask ROM esp32c61_rev100_rom.elf (sha256 c4ee94d3...); 4 MiB flash, 160 MHz, no PSRAM (mirrors C6 sizing in the runner CHIP_CONFIG)."
  },

  'openhw-esp32h2': {
    status: 'beta',
    summary: 'ESP32-H2 (RISC-V @ 96 MHz, BLE + IEEE 802.15.4, no Wi-Fi) on the esp32sim host-bridge engine (bridge constructs @96 MHz on pin b63954ad/repin-23)',
    working: ['Arduino compile boot to serial (FQBN esp32:esp32:esp32h2)', 'GPIO LED, I2C DS3231 and SPI MCP3008 host cells (esp32sim-chips.spec.js H2 section)', 'BLE GATT server + virtual peer connects (esp32sim-h2-ble.spec.js)'],
    inProgress: ['IEEE 802.15.4/Thread frontend relay cells beyond the BLE virtual-controller cell (silicon present)'],
    limitations: ['No Wi-Fi radio in H2 silicon (no wifi-gateway/esp-now claim)', 'No one-wire/RMT host decode, camera or MicroPython bridge'],
    notes: "Board arg 'esp32h2'; own mask ROM esp32h2_rev0_rom.elf (esp-rom-elfs 20241011); 4 MiB flash, 96 MHz, no PSRAM."
  },

  'openhw-esp32c5': {
    status: 'beta',
    summary: 'ESP32-C5 (RISC-V @ 240 MHz, Wi-Fi 6 / 802.15.4 / BLE 5) on the esp32sim host-bridge engine',
    working: ['Mask-ROM banner boot to UART/USB console (ESP-ROM:esp32c5-eco2-20250121, rev100 ROM)', 'Backend Arduino compile (esp32:esp32:esp32c5 FQBN, core 3.3.10)', 'ROM-to-app boot to guest sketch + wired GPIO5 LED host cell (pin f09555bf)'],
    inProgress: ['Host I2C/SPI/UART master cells beyond GPIO (construct-time bridge_i2c_set rc=0 only so far)'],
    limitations: ['C5 LEDC guest->bridge pwm_output not yet observed on f09555bf pin (buzzer host cell BLOCKED in esp32sim-chips.spec.js)', 'No one-wire/RMT, camera or MicroPython bridge'],
    notes: "Board arg 'esp32c5'; runner skips the ROM .eh_frame PT_LOAD at vaddr 0 before kind-0 load (see esp32sc-runner skipC5EhFrameLoad)."
  },

  'openhw-esp32s31': {
    status: 'beta',
    summary: 'ESP32-S31 (RISC-V RV32IMAFC dual-core @ 320 MHz) on the esp32sim host-bridge engine (bridge constructs @320 MHz on pin b63954ad/repin-23)',
    working: ['Mask-ROM boot with the committed hello flash image (FIXEDBIN) to UART/USB console', 'FIXEDBIN host cells: GPIO/I2C (esp32sim-chips.spec.js), temp/ADC (esp32sim-s31-fixtures4.spec.js), RMT/PCNT/MCPWM (fixtures5), I2S (fixtures6)', 'BLE GATT virtual peer (esp32sim-s31-ble.spec.js) + Ethernet GMAC via gateway relay (esp32sim-ethernet-s31.spec.js)'],
    inProgress: ['Camera frame capture (CAM_RECV blocked-engine in esp32sim-s31-fixtures7.spec.js; no camera board model in this preset)'],
    limitations: ['No Arduino compile (no esp32s31 board in arduino-esp32 core)', 'No one-wire host decode or MicroPython bridge'],
    notes: "Board arg 'esp32s31'; hello flash layout bootloader@0x2000 + ptable@0x8000 + app@0x10000 (2 MiB)."
  },

  'openhw-esp32mosaico': {
    status: 'beta',
    summary: 'ESP-Mosaico (ESP32-S31 preset: GD25Q128E 16 MiB flash + 16 MiB in-package PSRAM, engine BoardInputs::mosaico_gd25q128) on the esp32sim host-bridge engine',
    working: ['FIXEDBIN boot on the mosaico preset applied by board TYPE (no s31Board attr needed): camcap2 PSRAM-pool + DVP frame cell (esp32sim-mosaico.spec.js)', 'Bare openhw-esp32s31 + attrs s31Board:mosaico keeps the same preset (esp32sim-s31-fixtures7.spec.js camcap2)'],
    inProgress: ['Wired host-component cells on this board type (same bridge/chip as openhw-esp32s31; not yet re-proven under the new type)'],
    limitations: ['No Arduino compile (no esp32s31 board in arduino-esp32 core)', 'No OV2640 camera board model (camcap2 frame is the engine DVP synthetic source)', 'No one-wire host decode or MicroPython bridge'],
    notes: "Board type 'openhw-esp32mosaico' -> chip esp32s31 @320 MHz; engine board arg 'mosaico' (16 MiB flash + 16 MiB PSRAM) selected by type in the runner; FIXEDBIN merged flash only (bootloader@0x2000 + ptable@0x8000 + app@0x10000)."
  },

  'openhw-esp32p4': {
    status: 'beta',
    summary: 'ESP32-P4 (RISC-V @ 360 MHz, no Wi-Fi silicon) on the esp32sim host-bridge engine (bridge constructs @360 MHz on pin b63954ad/repin-23; rev3 preset opt-in)',
    working: ['Mask-ROM boot with the committed hello flash image (FIXEDBIN) to UART/USB console (ESP-ROM:esp32p4-20230811, Hello world!)', 'Backend Arduino compile + boot (FQBN esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal, core 3.3.10; exactly-2 MiB merged.bin on the flashMb=2 machine)', 'Host cells: wired GPIO, I2C DS3231, SPI MCP3008, ADC stimulus (esp32sim-chips.spec.js P4 section)', 'Ethernet GMAC via gateway relay on the rev3 preset (esp32sim-ethernet-chips.spec.js, p4Board:rev3 + rev300 ROM)'],
    inProgress: ['USB host enumeration vs virtual CDC gadget (BLOCKED in-engine DWC2 stall, esp32sim-chips.spec.js P4 test.skip)'],
    limitations: ['No Wi-Fi radio in P4 silicon (Ethernet-via-gateway proven; no Wi-Fi gateway claim)', 'No one-wire/RMT host decode, camera board model or MicroPython in this preset'],
    notes: "Board arg 'esp32p4' (rev < 3 default; p4Board:'rev3' opt-in); hello flash layout bootloader@0x2000 + ptable@0x8000 + app@0x10000 (2 MiB), rev0 ROM needs no eh_frame skip."
  },

  // DEPRECATED palette entry. `openhw-esp32` (esp32-emu DevKit shell) is
  // superseded by `openhw-esp32sc` (esp32sim): classic ESP32 now boots on
  // the esp32sc runner/engine. Kept registered so saved circuits and e2e
  // fixtures using the old type still resolve, but hidden from the Boards
  // palette / Quick Add. Runtime family resolution for the legacy type
  // lives in boards-registry ('esp32' family, esp32-emu).
  'openhw-esp32': {
    hide: true,
    status: 'beta',
    summary: 'Classic ESP32 (Xtensa LX6 @ 240 MHz) on esp32-emu',
    working: [
      'Digital GPIO Input & Output',
      'LEDC Hardware PWM Channels',
      'ADC1 Analog Read',
      'Hardware I2C / Wire Bus',
      'Hardware SPI Bus',
      'UART Serial Communication'
    ],
    inProgress: [
      'FreeRTOS Multi-Tasking Scheduler Timing',
      'Deep Sleep & Wakeup Triggers'
    ],
    limitations: [
      'Bluetooth BLE Subsystem (Planned)',
      'WiFi / Ethernet (removed pending engine reimplementation)'
    ],
    notes: 'Legacy shell, hidden from palette. Use openhw-esp32sc (esp32sim) for classic ESP32. Kept registered so saved circuits/fixtures still resolve.'
  },

  'openhw-esp32-cam': {
    status: 'in-development',
    summary: 'ESP32 with OV2640 Camera Module & MicroSD Card Socket',
    working: [
      'ESP32 GPIO & Flash Memory',
      'Onboard Flashlight LED'
    ],
    inProgress: [
      'OV2640 Camera Framebuffer Emulation',
      'MicroSD Card SPI Storage Interface'
    ],
    limitations: [],
    notes: 'Camera sensor frame emulation under active development.'
  },




  'openhw-arduino-nano': {
    status: 'in-development',
    summary: 'ATmega328P Compact Breadboard-Friendly Board',
    working: ['Core AVR Simulation (AVR8js)'],
    inProgress: ['Canvas UI & Pin Routing Optimization'],
    limitations: [],
    notes: 'Core logic ready; canvas UI pin rendering being finalized.'
  },

  'openhw-arduino-mega': {
    status: 'in-development',
    summary: 'ATmega2560 High-I/O Board (54 Digital I/O, 16 Analog Inputs)',
    working: ['AVR2560 Memory Model'],
    inProgress: ['54-Pin Canvas Layout & Routing Matrix'],
    limitations: [],
    notes: 'High-density pin canvas rendering in active development.'
  },

  'openhw-attiny85': {
    status: 'in-development',
    summary: '8-pin Low-Power AVR Microcontroller',
    working: ['AVR Tiny Core Execution'],
    inProgress: ['Canvas Pinout & Palette Integration'],
    limitations: ['8-pin footprint constraint'],
    notes: 'Minimalist AVR board model undergoing palette integration.'
  },

  // Audio Components
  'openhw-sph0645': {
    status: 'in-development',
    summary: 'I2S MEMS Microphone Breakout',
    working: [],
    inProgress: ['I2S Bus Audio Streaming', 'Web Audio API Microphone Emulation'],
    limitations: [],
    notes: 'Web Audio API backend audio pipeline integration in progress.'
  },

  'openhw-pcm5102': {
    status: 'in-development',
    summary: 'High-Quality Stereo I2S DAC Module',
    working: [],
    inProgress: ['I2S DAC Digital-to-Analog Audio Synthesis'],
    limitations: [],
    notes: 'Audio synthesizer driver integration in development.'
  },

  'openhw-max98357': {
    status: 'in-development',
    summary: 'I2S Class-D Mono Amplifier',
    working: [],
    inProgress: ['I2S Audio Pipeline Streaming'],
    limitations: [],
    notes: 'Audio amplifier emulation undergoing development.'
  },

  'openhw-inmp441': {
    status: 'in-development',
    summary: 'Omnidirectional I2S Microphone with Bottom Port',
    working: [],
    inProgress: ['I2S Audio Sampling Integration'],
    limitations: [],
    notes: 'Audio driver pipeline in progress.'
  },

  'openhw-5w-speaker': {
    status: 'in-development',
    summary: '4 Ohm 5W Dynamic Audio Speaker',
    working: [],
    inProgress: ['Synthesized Audio Output via Browser AudioContext'],
    limitations: [],
    notes: 'Browser Web Audio playback engine integration in progress.'
  },
};

/**
 * Returns raw configuration object for a component type.
 * @param {string} type 
 * @returns {object}
 */
export function getComponentStatus(type) {
  if (!type) return {};
  return COMPONENT_STATUS_CONFIG[type] || {};
}

/**
 * Palette/Quick-Add tooltip for a component. Most tiles keep their manifest
 * label; board types with a `tooltip` override get an explicit engine note
 * (e.g. rp4a = Pyodide/Python, rp4b = real Linux on sbc-emu) so two boards
 * with the same silhouette can never be confused in the UI.
 * @param {string} type
 * @param {object} [item] - catalog item (label/description)
 * @returns {string|undefined}
 */
export function getComponentTooltip(type, item = {}) {
  const config = type ? (COMPONENT_STATUS_CONFIG[type] || {}) : {};
  const warning = getComponentWarning(type);
  // The emulator manifests ship the authoritative tooltip for the two Pi 4
  // variants; the local config is the fallback for custom/user comps.
  const tooltip = item.tooltip || config.tooltip;
  if (tooltip) {
    return warning ? `${tooltip}\n⚠️ ${warning}` : tooltip;
  }
  const label = item.label || item.name || type || '';
  return warning ? `${label}\n⚠️ ${warning}` : label || undefined;
}

const RPI_BOARD_TYPES = new Set([
  'openhw-pi3',
  'openhw-rp4a',
  'openhw-rp4b',
  'openhw-pi5',
]);
const SHOW_RPI_KEY = 'openhw.boards.showRpi';

export function getShowRpiBoards() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SHOW_RPI_KEY) : null;
    if (raw === 'true' || raw === '1') return true;
  } catch { /* ignore */ }
  return false;
}

export function setShowRpiBoards(enabled) {
  const next = !!enabled;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SHOW_RPI_KEY, next ? 'true' : 'false');
    }
  } catch { /* ignore */ }
  return next;
}

/**
 * Checks if a component should be hidden from Palette Panel & Quick Add search.
 * @param {string} type 
 * @returns {boolean}
 */
export function isComponentHidden(type) {
  if (!type) return false;
  if (COMPONENT_STATUS_CONFIG[type]?.hide) return true;
  if (RPI_BOARD_TYPES.has(type) && !getShowRpiBoards()) return true;
  return false;
}

/**
 * Returns warning message string if component is marked with warning/not-working, else null.
 * @param {string} type 
 * @returns {string|null}
 */
export function getComponentWarning(type) {
  if (!type) return null;
  const config = COMPONENT_STATUS_CONFIG[type];
  if (!config) return null;

  if (typeof config.warning === 'string' && config.warning.trim().length > 0) {
    return config.warning;
  }
  if (config.warning === true || config.notWorking === true) {
    return 'Warning: This component is currently not working properly in simulation.';
  }
  if (config.warning && typeof config.warning === 'object' && config.warning.message) {
    return config.warning.message;
  }
  return null;
}

/**
 * Resolves component status and details following the 3-tier hierarchy:
 * Priority 1: componentVisibilityConfig.js override
 * Priority 2: manifest.json
 * Priority 3: Smart fallback based on visibility & category
 *
 * @param {string} type - e.g. "openhw-arduino-uno"
 * @param {object} [manifest] - Component manifest from componentRegistry
 * @returns {object} { status: 'verified'|'beta'|'in-development', summary, working, inProgress, limitations, notes, docSlug }
 */
export function resolveComponentDetails(type, manifest = {}) {
  const override = COMPONENT_STATUS_CONFIG[type] || {};

  // 1. Determine status
  let status = 'verified';
  if (override.status) {
    status = override.status;
  } else if (manifest.status) {
    status = manifest.status;
  } else if (override.hide || override.notWorking) {
    status = 'in-development';
  } else if (override.warning) {
    status = 'beta';
  }

  // 2. Determine working features
  let working = override.working || manifest.working || null;
  if (!working || working.length === 0) {
    if (status === 'verified') {
      working = [
        'Simulation model implemented and verified',
        'Interactive real-time electrical simulation',
        'Tested with Arduino C++ / MicroPython sketches',
        'Full circuit diagram & pin connection routing'
      ];
    } else if (status === 'beta') {
      working = [
        'Core visual and electrical model operational',
        'Basic input/output and GPIO interactivity'
      ];
    } else {
      working = [
        'Visual component schematic model in place'
      ];
    }
  }

  // 3. In progress and limitations
  const inProgress = override.inProgress || manifest.inProgress || (status === 'in-development' ? ['Full simulation engine driver implementation'] : []);
  const limitations = override.limitations || manifest.limitations || [];

  // 4. Notes
  const notes = override.notes || manifest.notes || override.warning || (status === 'in-development' ? 'Simulation model is currently under active development by the OpenHW-Studio team.' : 'Fully supported in simulation.');

  // 5. Documentation slug (maps to openhw-studio-docs/components/)
  const docSlug = override.docSlug || manifest.docSlug || type;

  return {
    status,
    summary: override.summary || manifest.summary || manifest.description || '',
    working,
    inProgress,
    limitations,
    notes,
    docSlug,
    hidden: !!(override.hide || manifest.hide)
  };
}

