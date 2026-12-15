// Keep frontend worker board pin defaults in one place.
// These should stay in sync with emulator component runtimeProfile files.

export const UNO_DIGITAL_PINS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'];
export const UNO_ANALOG_PINS = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
export const UNO_POWER_PINS = [
  'vin',
  'VIN',
  'gnd_1',
  'gnd_2',
  'gnd_3',
  'GND',
  '5V',
  '3v3',
  '3V3',
  'rst',
  'RST',
  'ioref',
  'IOREF',
];
export const UNO_BOARD_PINS = [...UNO_DIGITAL_PINS, ...UNO_ANALOG_PINS, ...UNO_POWER_PINS];

export const UNO_UART_PINS = {
  tx: ['1', 'D1', 'TX', 'TX0'],
  rx: ['0', 'D0', 'RX', 'RX0'],
};

export const UNO_SOFTSERIAL_PINS = {
  tx: ['10', 'D10'],
  rx: ['11', 'D11'],
};

// ── Arduino Mega 2560 (ATmega2560) pin tables ──────────────────────────
// Digital 0-53 + analog A0-A15. Digital→port/bit routing lives in
// MEGA_PORT_TABLES (src/worker/runners/avr-runner.ts), verified against
// the ATmega2560 Arduino mapping (e.g. 10→PB4, 11→PB5, 50→PB3/MISO,
// 51→PB2/MOSI, 52→PB1/SCK, 2→PE4/INT0, 8→PH5).
export const MEGA_DIGITAL_PINS = Array.from({ length: 54 }, (_, n) => String(n));
export const MEGA_ANALOG_PINS = Array.from({ length: 16 }, (_, n) => `A${n}`);

// ── Pico (RP2040) pin tables (pico-emu runner) ──────────────────────────
// GPIO0-28 + power rails; UART0 = GP0/GP1 (Arduino Serial1 default).
export const PICO_GPIO_PINS = Array.from({ length: 29 }, (_, idx) => `GP${idx}`);
export const PICO_POWER_PINS = [
  'VBUS', 'VSYS', '3V3', '3V3_EN', 'ADC_VREF', 'RUN', 'AGND',
  'GND', 'GND_1', 'GND_2', 'GND_3', 'GND_4', 'GND_5', 'GND_6',
];
export const PICO_BOARD_PINS = [...PICO_GPIO_PINS, ...PICO_POWER_PINS];

export const PICO_UART_PINS = {
  tx: ['GP0', 'GPIO0', '0', 'D0', 'TX', 'TX0'],
  rx: ['GP1', 'GPIO1', '1', 'D1', 'RX', 'RX0'],
};

export const PICO_SOFTSERIAL_PINS = {
  tx: ['GP10', 'GPIO10', '10', 'D10'],
  rx: ['GP11', 'GPIO11', '11', 'D11'],
};

// ── ESP32 DevKit pin tables (esp32-emu runner) ──────────────────────────
// Hardware UART0: TX0=GPIO1, RX0=GPIO3 (USB serial).
export const ESP32_GPIO_PINS = Array.from({ length: 40 }, (_, idx) => `GPIO${idx}`);
export const ESP32_BOARD_PINS = [...ESP32_GPIO_PINS, 'EN', 'VP', 'VN', '3V3', 'GND', 'VIN'];

export const ESP32_UART_PINS = {
  tx: ['GPIO1', '1', 'D1', 'TX', 'TX0'],
  rx: ['GPIO3', '3', 'D3', 'RX', 'RX0'],
};

export const ESP32_SOFTSERIAL_PINS = {
  tx: ['GPIO17', '17', 'D17'],
  rx: ['GPIO16', '16', 'D16'],
};

// ── STM32F1 Blue Pill pin tables (stm32f1-emu runner) ────────────────────
// USART1: TX=PA9, RX=PA10. LED: PC13.
export const STM32F1_GPIO_PINS = [
  ...Array.from({ length: 16 }, (_, n) => `PA${n}`),
  ...Array.from({ length: 16 }, (_, n) => `PB${n}`),
  'PC13', 'PC14', 'PC15',
];
export const STM32F1_BOARD_PINS = [...STM32F1_GPIO_PINS, '5V', 'GND', '3V3', 'VBAT', 'RESET'];

export const STM32F1_UART_PINS = {
  tx: ['PA9', 'A9', 'TX', 'TX0', 'TX1'],
  rx: ['PA10', 'A10', 'RX', 'RX0', 'RX1'],
};

// ── STM32F4 Discovery pin tables (stm32f4-emu runner) ───────────────────
// USART1: TX=PA9, RX=PA10. LEDs: PD12–PD15.
export const STM32F4_GPIO_PINS = [
  ...Array.from({ length: 16 }, (_, n) => `PA${n}`),
  ...Array.from({ length: 16 }, (_, n) => `PB${n}`),
  ...Array.from({ length: 16 }, (_, n) => `PC${n}`),
  ...Array.from({ length: 16 }, (_, n) => `PD${n}`),
  ...Array.from({ length: 16 }, (_, n) => `PE${n}`),
];
export const STM32F4_BOARD_PINS = [...STM32F4_GPIO_PINS, '5V', 'GND', '3V3', 'RESET'];

export const STM32F4_UART_PINS = {
  tx: ['PA9', 'A9', 'TX', 'TX0', 'TX1'],
  rx: ['PA10', 'A10', 'RX', 'RX0', 'RX1'],
};

// ── Retro 8/16-bit boards (8086emu runner: 8086/8085/8051/6502/Z80/rv32) ──
// Board shells expose L0–L19 (left) + R0–R19 (right); L0 = console TX
// (drain), L1 = console RX (inject). GPIO mapping (matches the
// retro-runner's gpioBit: Ln/Rn → PPA/PPB bit n&7):
//   L2–L9/R2–R9   → PPI PA/PB bits 2–7/0–1 (per-board 8-bit GPIO view)
//   L10–L17/R10–R17 → PPI PC bits 0–7 (upper/lower nibbles)
//   L18/L19, R18/R19 → reserved (USART/SID-SOD serial pair)
// TX/RX aliases cover the classic UART-ish pair so inter-board UART
// wiring resolves.
export const RETRO_GPIO_PINS = [
  ...Array.from({ length: 20 }, (_, n) => `L${n}`),
  ...Array.from({ length: 20 }, (_, n) => `R${n}`),
  ...Array.from({ length: 8 }, (_, n) => `P${n}`),
  ...Array.from({ length: 8 }, (_, n) => `D${n}`),
  'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7',
];
export const RETRO_BOARD_PINS = [...RETRO_GPIO_PINS, '5V', 'GND', '3V3', 'RESET', 'CLK'];

export const RETRO_UART_PINS = {
  tx: ['TX', 'TX0', 'TXD', 'SOUT', '1', 'L0'],
  rx: ['RX', 'RX0', 'RXD', 'SIN', '0', 'L1'],
};

// BBC micro:bit v2 edge connector (nRF52833). P17/P18 absent on the
// edge (P17 reserved, P18 USB); power rails mirror the UNO convention.
export const MICROBIT_EDGE_PINS = [
  'P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10',
  'P11', 'P12', 'P13', 'P14', 'P15', 'P16', 'P19', 'P20',
  '3V3', 'GND',
];

// ── STM32 late-chip canvas shells (feboards follow-up) ─────────────
// Pin universe per board: Arduino core 2.12.0 variant_generic.h for
// the board's variant dir (package pin map; PIN_A* = analog-capable),
// intersected with the existing-shell header pattern
// (openhw-stm32f401/429 manifests), plus the variant's LED_BUILTIN /
// PIN_SERIAL_TX/RX pins when present in that map. LED/Serial facts
// come from the board header (variant_<BOARD>.h) where one exists,
// else variant_generic.h defaults; null = the variant defines none
// (PNUM_NOT_DEFINED) — no pin is invented. fqbn is the boards.txt
// pnum for the chip, or null where core 2.12.0 has no pnum
// (stm32f469i/stm32f769i); fqbnSibling marks a same-die sibling
// pnum (f405vg→F405RGTX, f415og→F415RGTX, engine-proven bins).
// stm32n657x0 has no Arduino variant at all (STM32N6 predates core
// 2.12.0) and stays registry-only: STM32_REGISTRY_ONLY_SHELLS.
export interface Stm32BoardShell {
  chip: string; type: string; label: string;
  fqbn: string | null; fqbnSibling?: boolean;
  variant: string; boardHeader: string | null;
  pins: string[]; analogPins: string[];
  led: string | null; serialTx: string | null; serialRx: string | null;
}
export const STM32_BOARD_SHELLS: Stm32BoardShell[] = [
  { chip: 'stm32f446re', type: 'openhw-stm32f446re', label: 'STM32F446RE Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F446RE',
    variant: 'STM32F4xx/F446R(C-E)T', boardHeader: 'variant_NUCLEO_F446RE.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f412ce', type: 'openhw-stm32f412ce', label: 'STM32F412CE Generic', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F412CEUX',
    variant: 'STM32F4xx/F412C(E-G)U', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1'], led: null, serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f417ig', type: 'openhw-stm32f417ig', label: 'STM32F417IG Generic', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F417IGTX',
    variant: 'STM32F4xx/F407I(E-G)(H-T)_F417I(E-G)(H-T)', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f746', type: 'openhw-stm32f746', label: 'STM32F746ZG Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F746ZG',
    variant: 'STM32F7xx/F745Z(E-G)T_F746Z(E-G)(T-Y)_F750Z8T_F756ZG(T-Y)', boardHeader: 'variant_NUCLEO_F7x6ZG.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32wb55', type: 'openhw-stm32wb55', label: 'STM32WB55RG Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=P_NUCLEO_WB55RG',
    variant: 'STM32WBxx/WB55R(C-E-G)V', boardHeader: 'variant_P_NUCLEO_WB55RG.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PB5'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PC0', 'PC1', 'PA9'], led: 'PB5', serialTx: 'PB6', serialRx: 'PB7' },
  { chip: 'stm32f042', type: 'openhw-stm32f042', label: 'STM32F042F6 Generic (CANtact class)', fqbn: 'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX',
    variant: 'STM32F0xx/F042F(4-6)P', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB1', 'PB8', 'PA9', 'PA10'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB1'], led: null, serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f072', type: 'openhw-stm32f072', label: 'STM32F072RB Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB',
    variant: 'STM32F0xx/F072R8T_F072RB(H-I-T)', boardHeader: 'variant_NUCLEO_F072RB.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32g071', type: 'openhw-stm32g071', label: 'STM32G071RB Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB',
    variant: 'STM32G0xx/G071R(6-8)T_G071RB(I-T)_G081RB(I-T)', boardHeader: 'variant_NUCLEO_G071RB.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB12'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32wb09ke', type: 'openhw-stm32wb09ke', label: 'STM32WB09KE Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE',
    variant: 'STM32WB0x/WB05KZV_WB05TZF_WB09KEV_WB09TEF', boardHeader: 'variant_NUCLEO_WB09KE.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PB0', 'PB1', 'PB6', 'PB7', 'PA9', 'PA10', 'PA11', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA3', 'PB1'], led: 'PB1', serialTx: 'PA1', serialRx: 'PB0' },
  { chip: 'stm32wb05kz', type: 'openhw-stm32wb05kz', label: 'STM32WB05KZ Generic', fqbn: 'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX',
    variant: 'STM32WB0x/WB05KZV_WB05TZF_WB09KEV_WB09TEF', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PB0', 'PB1', 'PB6', 'PB7', 'PA9', 'PA10', 'PA11', 'PB12', 'PB13', 'PB14', 'PB15', 'PA8'],
    analogPins: ['PA3', 'PB1'], led: null, serialTx: 'PA1', serialRx: 'PA8' },
  { chip: 'stm32f030', type: 'openhw-stm32f030', label: 'STM32F030R8 Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8',
    variant: 'STM32F0xx/F030R8T', boardHeader: 'variant_NUCLEO_F030R8.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32g474re', type: 'openhw-stm32g474re', label: 'STM32G474RE Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G474RE',
    variant: 'STM32G4xx/G473R(B-C)T_G473RETx(Z)_G474R(B-C-E)T_G483RET_G484RET', boardHeader: 'variant_NUCLEO_G474RE.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PA9', 'PB12', 'PB13', 'PB14', 'PB15'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32h743zi', type: 'openhw-stm32h743zi', label: 'STM32H743ZI Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI',
    variant: 'STM32H7xx/H742Z(G-I)T_H743Z(G-I)T_H747A(G-I)I_H747I(G-I)T_H750ZBT_H753ZIT_H757AII_H757IIT', boardHeader: 'variant_NUCLEO_H743ZI.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32h745zi', type: 'openhw-stm32h745zi', label: 'STM32H745ZI Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H745ZI_Q',
    variant: 'STM32H7xx/H745Z(G-I)T_H755ZIT', boardHeader: 'variant_NUCLEO_H745ZI_Q.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32f207', type: 'openhw-stm32f207', label: 'STM32F207VE Generic', fqbn: 'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VETX',
    variant: 'STM32F2xx/F207V(C-E-F-G)T_F217V(E-G)T', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32u575zi', type: 'openhw-stm32u575zi', label: 'STM32U575ZI Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q',
    variant: 'STM32U5xx/U575Z(G-I)TxQ_U585ZITxQ', boardHeader: 'variant_NUCLEO_U575ZI_Q.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PD12', 'PD13'], led: 'PC7', serialTx: 'PA9', serialRx: 'PA10' },
  { chip: 'stm32u585ai', type: 'openhw-stm32u585ai', label: 'STM32U585AI Generic', fqbn: 'STMicroelectronics:stm32:GenU5:pnum=GENERIC_U585AIIXQ',
    variant: 'STM32U5xx/U575A(G-I)IxQ_U585AIIxQ', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PD12', 'PD13'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32h563zi', type: 'openhw-stm32h563zi', label: 'STM32H563ZI Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI',
    variant: 'STM32H5xx/H563Z(G-I)T_H573ZIT', boardHeader: 'variant_NUCLEO_H563ZI.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32h573', type: 'openhw-stm32h573', label: 'STM32H573 Generic', fqbn: 'STMicroelectronics:stm32:GenH5:pnum=GENERIC_H573ZITX',
    variant: 'STM32H5xx/H563Z(G-I)T_H573ZIT', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32l552ze', type: 'openhw-stm32l552ze', label: 'STM32L552ZE Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q',
    variant: 'STM32L5xx/L552Z(C-E)TxQ_L562ZETxQ', boardHeader: 'variant_NUCLEO_L552ZE_Q.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB13', 'PB14', 'PB15', 'PG7', 'PG8'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PC7', serialTx: 'PG7', serialRx: 'PG8' },
  { chip: 'stm32l562', type: 'openhw-stm32l562', label: 'STM32L562 Generic', fqbn: 'STMicroelectronics:stm32:GenL5:pnum=GENERIC_L562ZETXQ',
    variant: 'STM32L5xx/L552Z(C-E)TxQ_L562ZETxQ', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32l476', type: 'openhw-stm32l476', label: 'STM32L476RG Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_L476RG',
    variant: 'STM32L4xx/L475R(C-E-G)T_L476R(C-E-G)T_L486RGT', boardHeader: 'variant_NUCLEO_L476RG.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f303', type: 'openhw-stm32f303', label: 'STM32F303RE Nucleo-64', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F303RE',
    variant: 'STM32F3xx/F303R(D-E)T', boardHeader: 'variant_NUCLEO_F303RE.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PB12', 'PB13', 'PB14', 'PB15'], led: 'PA5', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32h742ii', type: 'openhw-stm32h742ii', label: 'STM32H742II Generic', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX',
    variant: 'STM32H7xx/H742I(G-I)(K-T)_H743I(G-I)(K-T)_H750IB(K-T)_H753II(K-T)', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32h750vb', type: 'openhw-stm32h750vb', label: 'STM32H750VB WeAct Mini', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX',
    variant: 'STM32H7xx/H742V(G-I)(H-T)_H743V(G-I)(H-T)_H750VBT_H753VI(H-T)', boardHeader: 'variant_WeActMiniH7xx.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PE3'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PE3', serialTx: 'PA9', serialRx: 'PA10' },
  { chip: 'stm32g491re', type: 'openhw-stm32g491re', label: 'STM32G491RE Generic', fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX',
    variant: 'STM32G4xx/G491RC(I-T)_G491RE(I-T-Y)x(Z)_G4A1RE(I-T-Y)', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PB12', 'PB13', 'PB14', 'PB15'], led: null, serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f767zi', type: 'openhw-stm32f767zi', label: 'STM32F767ZI Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI',
    variant: 'STM32F7xx/F765Z(G-I)T_F767Z(G-I)T_F777ZIT', boardHeader: 'variant_NUCLEO_F767ZI.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32f765ii', type: 'openhw-stm32f765ii', label: 'STM32F765II Generic', fqbn: 'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX',
    variant: 'STM32F7xx/F765I(G-I)(K-T)_F767I(G-I)(K-T)_F777II(K-T)', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f413zh', type: 'openhw-stm32f413zh', label: 'STM32F413ZH Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH',
    variant: 'STM32F4xx/F413Z(G-H)(J-T)_F423ZH(J-T)', boardHeader: 'variant_NUCLEO_F413ZH.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32l432kc', type: 'openhw-stm32l432kc', label: 'STM32L432KC Nucleo-32', fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC',
    variant: 'STM32L4xx/L432K(B-C)U_L442KCU', boardHeader: 'variant_NUCLEO_L432KC.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB3', 'PA15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1'], led: 'PB3', serialTx: 'PA2', serialRx: 'PA15' },
  { chip: 'stm32g431kb', type: 'openhw-stm32g431kb', label: 'STM32G431KB Nucleo-32', fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB',
    variant: 'STM32G4xx/G431K(6-8-B)(T-U)_G441KB(T-U)', boardHeader: 'variant_NUCLEO_G431KB.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB6', 'PB7', 'PB8', 'PA9', 'PA10', 'PA11', 'PA12'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0'], led: 'PB8', serialTx: 'PA2', serialRx: 'PA3' },
  { chip: 'stm32f405rg', type: 'openhw-stm32f405rg', label: 'STM32F405RG Generic', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX',
    variant: 'STM32F4xx/F405RGT_F415RGT', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f756zg', type: 'openhw-stm32f756zg', label: 'STM32F756ZG Nucleo-144', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG',
    variant: 'STM32F7xx/F745Z(E-G)T_F746Z(E-G)(T-Y)_F750Z8T_F756ZG(T-Y)', boardHeader: 'variant_NUCLEO_F7x6ZG.h',
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15', 'PD8', 'PD9'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: 'PB0', serialTx: 'PD8', serialRx: 'PD9' },
  { chip: 'stm32f405vg', type: 'openhw-stm32f405vg', label: 'STM32F405VG Generic', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX', fqbnSibling: true,
    variant: 'STM32F4xx/F405VGT_F415VGT', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f415og', type: 'openhw-stm32f415og', label: 'STM32F415OG Generic', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F415RGTX', fqbnSibling: true,
    variant: 'STM32F4xx/F405RGT_F415RGT', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f469i', type: 'openhw-stm32f469i', label: 'STM32F469I Discovery', fqbn: null,
    variant: 'STM32F4xx/F469I(E-G-I)(H-T)_F479I(G-I)(H-T)', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
  { chip: 'stm32f769i', type: 'openhw-stm32f769i', label: 'STM32F769I Discovery', fqbn: null,
    variant: 'STM32F7xx/F769I(G-I)T_F779IIT', boardHeader: null,
    pins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9', 'PC0', 'PC1', 'PD12', 'PD13', 'PD14', 'PD15', 'PC6', 'PC7', 'PA9', 'PA10', 'PA11', 'PA12', 'PB12', 'PB13', 'PB14', 'PB15'],
    analogPins: ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1'], led: null, serialTx: 'PA0', serialRx: 'PA1' },
];

/**
 * Full pin-id list for a late-chip shell, in manifest order: the
 * existing-shell power rails (5V/GND.1/3V3 … GND.2/3V3.2, f401 pattern)
 * around the variant-derived GPIO pins, plus the SWD trio. Shared by the
 * worker COMPONENT_PINS registry and the page canvas manifest builder so
 * the two can never drift.
 */
export function stm32ShellPinIds(shell: Stm32BoardShell): Array<{ id: string; type: string }> {
  const gpio = shell.pins.map((id) => ({ id, type: 'digital_inout' }));
  const half = Math.ceil(gpio.length / 2);
  const left = [
    { id: '5V', type: 'power' },
    { id: 'GND.1', type: 'power' },
    { id: '3V3', type: 'power' },
    ...gpio.slice(0, half),
    { id: 'GND.2', type: 'power' },
    { id: '3V3.2', type: 'power' },
  ];
  const right = gpio.slice(half);
  return [
    ...left,
    ...right,
    { id: 'SWDIO', type: 'digital_inout' },
    { id: 'SWCLK', type: 'digital_inout' },
    { id: 'SWD_GND', type: 'power' },
  ];
}

/** Chips with a runner/registry opt-in but honestly no canvas shell:
 * no Arduino variant/board data exists in-tree to derive pins from. */
export const STM32_REGISTRY_ONLY_SHELLS: Array<{ chip: string; reason: string }> = [
  { chip: 'stm32n657x0', reason: 'no Arduino-core variant (STM32N6 absent from core 2.12.0) and no board header in-tree; pins not invented — runner boots by type/chip attr' },
];
