import { API_BASE_URL } from '../../../services/simulatorService';

export const BOARD_BAUD_PRESETS = {
  arduino_uno: ['300', '1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200', '921600'],
  arduino_nano: ['300', '1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200', '921600'],
  rp2040: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  rp2350: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  rp2354b: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32s3: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32c3: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32c6: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32c61: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32c5: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32s31: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32mosaico: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32p4: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  esp32h2: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  stm32f1: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  stm32f4: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  stm32wb55: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  uno_r4_minima: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  uno_r4_wifi: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
  retro_8086: ['9600', '19200', '38400', '57600', '115200'],
  retro_8085: ['9600', '19200', '38400', '57600', '115200'],
  retro_8051: ['9600', '19200', '38400', '57600', '115200'],
  retro_6502: ['9600', '19200', '38400', '57600', '115200'],
  retro_z80: ['9600', '19200', '38400', '57600', '115200'],
  retro_rv32: ['9600', '19200', '38400', '57600', '115200'],
};

export const BOARD_DEFAULT_BAUD = {
  arduino_uno: '9600',
  arduino_nano: '9600',
  rp2040: '115200',
  rp2350: '115200',
  rp2354b: '115200',
  esp32: '115200',
  esp32s3: '115200',
  esp32c3: '115200',
  esp32c6: '115200',
  esp32c61: '115200',
  esp32c5: '115200',
  esp32s31: '115200',
  esp32mosaico: '115200',
  esp32p4: '115200',
  esp32h2: '115200',
  stm32f1: '115200',
  stm32f4: '115200',
  stm32wb55: '115200',
  uno_r4_minima: '115200',
  uno_r4_wifi: '115200',
  retro_8086: '9600',
  retro_8085: '9600',
  retro_8051: '9600',
  retro_6502: '9600',
  retro_z80: '9600',
  retro_rv32: '9600',
};

export const SERIAL_LINE_ENDINGS = {
  none: '',
  nl: '\n',
  crlf: '\r\n',
  cr: '\r',
};

export const BOARD_FQBN = {
  arduino_uno: 'arduino:avr:uno',
  arduino_nano: 'arduino:avr:nano:cpu=atmega328old',
  arduino_mega: 'arduino:avr:mega:cpu=atmega2560',
  rp2040: 'rp2040:rp2040:rpipico',
  rp2350: 'rp2040:rp2040:rpipico2',
  // RP2354B (Clintech Pico class, chip=4): no arduino-pico board entry —
  // compiles as rpipico2; the runner selects RP2354B silicon engine-side.
  rp2354b: 'rp2040:rp2040:rpipico2',
  // RP2350 RISC-V (Hazard3): arduino-pico riscv menu (toolchain present).
  // Selected per-board via attrs arch=rv32 (see resolveBoardFqbnForComponent).
  pico_2_rv32: 'rp2040:rp2040:rpipico2:arch=riscv',
  // Pico W / Pico 2 W (CYW43) — arduino-pico board entries.
  pico_w: 'rp2040:rp2040:rpipicow',
  pico_2_w: 'rp2040:rp2040:rpipico2w',
  // W5500-EVB-Pico carriers (pico-emu pico-eth / pico-eth2 boards).
  pico_eth: 'rp2040:rp2040:wiznet_5500_evb_pico',
  pico_2_eth: 'rp2040:rp2040:wiznet_5500_evb_pico2',
  // W6300-EVB-Pico carriers (pico-emu pico-w6300 / pico-w6300-2 boards).
  // Selected by the Ethernet-shell attr ethChip='w6300' (the chip itself
  // is engine-side; the FQBN only picks the compile target + the core's
  // bundled lwIP_w6300 library).
  pico_w6300: 'rp2040:rp2040:wiznet_6300_evb_pico',
  pico_w6300_2: 'rp2040:rp2040:wiznet_6300_evb_pico2',
  esp32: 'esp32:esp32:esp32',
  // esp32sim host-bridge boards: compile merged .bin with the matching
  // arduino-esp32 part so the ROM/bootloader pair matches the engine chip.
  esp32s3: 'esp32:esp32:esp32s3',
  uno_r4_minima: 'arduino:renesas_uno:minima',
  uno_r4_wifi: 'arduino:renesas_uno:unor4wifi',
  esp32c3: 'esp32:esp32:esp32c3',
  esp32c6: 'esp32:esp32:esp32c6',
  // esp32c61: intentionally NO BOARD_FQBN entry — arduino-esp32 core
  // 3.3.10 boards.txt DOES carry esp32c61 (:991 name, :992 hide=true;
  // re-probed 2026-12-15, backend job 1e32f705-... failed 400), but the
  // matching esp32c61-libs tool package (bootloader_qio_80m.elf) is
  // absent from 3.3.10 and from every later published index checked
  // (3.3.11/3.3.12/3.3.13/4.0.0, stable+dev — no esp32c61-libs tool or
  // platform dep), so backend compile is unavailable (S31 precedent).
  // resolveBoardFqbnForComponent returns an explicit unsupported
  // sentinel for this kind instead of the Uno fallback (hardwareUtils).
  // Boot is ROM-only (rev100 mask ROM banner to SPI_FAST_FLASH_BOOT on
  // repin-20+; loops in SPI_init without a valid bootloader flash) via
  // the esp32sc runner; see boards-registry esp32c61.
  // esp32c5: board exists in arduino-esp32 core 3.3.10 (backend compile
  // probed clean 2026-12-14, merged.bin 4 MiB). On pin f09555bf the
  // rev100/eco2 ROM boots ROM-to-app (ESP-ROM:esp32c5-eco2-20250121);
  // compiled sketches execute — see boards-registry esp32c5.
  esp32c5: 'esp32:esp32:esp32c5',
  // esp32s31: intentionally NO BOARD_FQBN entry — arduino-esp32 core
  // 3.3.10 has no esp32s31 board (backend compile unavailable). Boot is
  // FIXEDBIN merged flash only (board `firmware` attr); see boards-registry.
  // esp32mosaico: same S31 silicon, intentionally NO BOARD_FQBN entry
  // either (FIXEDBIN only, sized to the 16 MiB GD25Q128 preset flash);
  // resolveBoardFqbnForComponent returns an explicit unsupported sentinel
  // for this kind (hardwareUtils). See boards-registry esp32mosaico.
  // esp32p4: arduino-esp32 core 3.3.10 ships esp32p4 (boards.txt:380
  // `esp32p4.name=ESP32P4 Dev Module`, :413 default flash_size=4MB,
  // :538-545 FlashSize menu incl. 2M) — but FlashSize=2M ALONE is not
  // enough: PartitionScheme.default (first menu, boards.txt:473-474)
  // still wins build.partitions=default, yielding a 2 MiB merged.bin
  // whose default.csv app1@0x150000+0x140000 fails in-engine with
  // "partition 3 invalid - offset 0x150000 size 0x140000 exceeds flash
  // chip size 0x200000" (Node-probed 2026-12-14 against the pinned
  // wasm, flashMb=2). Pairing BOTH menu options below selects
  // minimal.csv (app0@0x10000+0x140000, spiffs to 0x1F0000, coredump
  // ending exactly 0x200000) + flash_size=2MB: merged.bin is exactly
  // 2097152 bytes and boots on the registered flashMb=2 (local
  // arduino-cli + backend :5000 compile + Node boot probed
  // 2026-12-14; browser cells in esp32sim-chips.spec.js P4 describe).
  // Same 2 MiB machine sizing as the FIXEDBIN hello — one flashMb for
  // both load modes, no per-mode split.
  esp32p4: 'esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal',
  // esp32h2: board EXISTS in arduino-esp32 core 3.3.10 (boards.txt:586
  // esp32h2.name=ESP32H2 Dev Module), so the FQBN is registered. The
  // esp32h2 engine crate has landed and the pinned bridge (b63954ad,
  // repin-23) constructs H2 @96 MHz; Arduino boot + GPIO/I2C/SPI + BLE
  // cells pass (esp32sim-chips.spec.js H2 section,
  // esp32sim-h2-ble.spec.js). H2 silicon has no Wi-Fi radio.
  esp32h2: 'esp32:esp32:esp32h2',
  stm32f1: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  // STM32F1 variants (GenF1 pnum menu — probed via arduino-cli board details).
  stm32f103cb: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
  stm32_maple_mini: 'STMicroelectronics:stm32:GenF1:pnum=MAPLEMINI_F103CB',
  stm32_nucleo_f103rb: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F103RB',
  stm32f103rc: 'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103RCTX',
  // GD32F103 has no arduino-core board entry (probed: no gd32 match in
  // listall) — compile as the closest STM32F103 part; the runner still
  // applies the GD32 IDCODE via the chip opt. Owner gap: gapStm32f1.md.
  stm32_gd32f103c8: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  stm32_gd32f103cb: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
  stm32_gd32f103rb: 'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103RBTX',
  stm32f4: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG',
  // STM32F4 variants.
  stm32f401: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE',
  stm32f411: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE',
  stm32f407ve: 'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE',
  stm32f429: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI',
  // STM32WB55RG (Flipper Zero MCU — P_NUCLEO_WB55RG uses USART1 on PB6/PB7).
  stm32wb55: 'STMicroelectronics:stm32:Nucleo_64:pnum=P_NUCLEO_WB55RG',
  // Retro 8/16-bit boards (8086emu, in-WASM assembler — no arduino FQBN;
  // the runner assembles .asm source locally; backend `asm` passthrough).
  retro_8086: 'retro:8086',
  retro_8085: 'retro:8085',
  retro_8051: 'retro:8051',
  retro_6502: 'retro:6502',
  retro_z80: 'retro:z80',
  retro_rv32: 'retro:rv32',
};

export const BOARD_DISPLAY_NAME = {
  arduino_uno: 'Arduino Uno',
  arduino_nano: 'Arduino Nano (Old Bootloader)',
  arduino_mega: 'Arduino Mega 2560',
  rp2040: 'Raspberry Pi Pico',
  pi3: 'Raspberry Pi 3 B+ (Pyodide)',
  pi4: 'Raspberry Pi 4 B (Pyodide)',
  pi5: 'Raspberry Pi 5 (Pyodide)',
  rp2350: 'Raspberry Pi Pico 2',
  rp2354b: 'Clintech Pico (RP2354B)',
  pico_w: 'Raspberry Pi Pico W',
  pico_2_w: 'Raspberry Pi Pico 2 W',
  pico_eth: 'WIZnet W5500-EVB-Pico',
  pico_2_eth: 'WIZnet W5500-EVB-Pico2',
  esp32: 'ESP32 DevKit',
  esp32s3: 'ESP32-S3 (esp32sim)',
  uno_r4_minima: 'Arduino UNO R4 Minima',
  uno_r4_wifi: 'Arduino UNO R4 WiFi',
  esp32c3: 'ESP32-C3 (esp32sim)',
  esp32c6: 'ESP32-C6 (esp32sim)',
  esp32c61: 'ESP32-C61 (esp32sim)',
  esp32c5: 'ESP32-C5 (esp32sim)',
  esp32s31: 'ESP32-S31 (esp32sim)',
  esp32mosaico: 'ESP32-Mosaico (esp32sim)',
  esp32p4: 'ESP32-P4 (esp32sim)',
  esp32h2: 'ESP32-H2 (esp32sim)',
  stm32f1: 'STM32F1 Blue Pill',
  stm32f103cb: 'STM32F103CB Blue Pill (128K)',
  stm32_maple_mini: 'Maple Mini (F103CB)',
  stm32_nucleo_f103rb: 'Nucleo-F103RB',
  stm32f103rc: 'STM32F103RC (256K)',
  stm32_gd32f103c8: 'GD32F103C8 Blue Pill',
  stm32_gd32f103cb: 'GD32F103CB (128K)',
  stm32_gd32f103rb: 'GD32F103RB (128K)',
  stm32f4: 'STM32F4 Discovery',
  stm32f401: 'STM32F401 BlackPill',
  stm32f411: 'STM32F411 BlackPill',
  stm32f407ve: 'STM32F407VE Black Board',
  stm32f429: 'STM32F429 Discovery',
  stm32wb55: 'STM32WB55RG (Flipper Zero)',
  retro_8086: 'Intel 8086 (16-bit)',
  retro_8085: 'Intel 8085 (8-bit)',
  retro_8051: 'Intel 8051 (MCS-51)',
  retro_6502: 'MOS 6502 (8-bit)',
  retro_z80: 'Zilog Z80 (8-bit)',
  retro_rv32: 'RISC-V rv32i (32-bit)',
};

export const UF2_PAYLOAD_PREFIX = 'UF2BASE64:';
export const DEFAULT_PICO_MICROPYTHON_UF2_URL = `${API_BASE_URL}/compile/pico/micropython-uf2`;
export const DEFAULT_PICO_CIRCUITPYTHON_UF2_URL = `${API_BASE_URL}/compile/pico/circuitpython-uf2`;
export const DEFAULT_PICO_CIRCUITPYTHON_VERSION = '8.2.7';
export const DISABLED_FILE_SUFFIX = '.disabled';

export const ARDUINO_CODE_EXTENSIONS = new Set(['.ino', '.h', '.hpp', '.c', '.cpp']);
export const ROOT_UPLOADABLE_EXTENSIONS = new Set(['.ino', '.cpp', '.h', '.hpp', '.c', '.asm', '.s', '.a51', '.txt', '.json', '.xml', '.py', '.uf2']);
export const RP2040_NATIVE_ALLOWED_EXTENSIONS = new Set(['.ino', '.h', '.hpp', '.c', '.cpp', '.txt', '.json', '.xml', '.uf2']);
export const RP2040_MICROPYTHON_ALLOWED_EXTENSIONS = new Set(['.py', '.txt', '.json', '.xml', '.uf2']);

export const GROUP_MAPPING = {
  'Basic': 'basic',
  'Passives': 'basic',
  'Power': 'basic',
  'Outputs': 'output',
  'Inputs': 'input',
  'Sensors': 'sensor',
  'Displays': 'display',
  'Memory': 'misc',
  'Logic': 'logic'
};
