/**
 * blocklyBoardSupport.js — board/component-specific Blockly blocks and code
 * generators for OpenHW Studio.
 *
 * Why this file exists
 * --------------------
 * BlocklyEditor.jsx historically shipped ONE generator (`Arduino`) and a
 * single set of board families (ESP32 / ESP32-CAM / Pico). Every other board —
 * Raspberry Pi 3/4/5, micro:bit v2, the retro ISA boards, STM32 F1/F4 — and
 * every newer peripheral component had no dedicated block at all: a user had
 * to drop generic blocks and hand-edit the generated source.
 *
 * This module is the DATA + GENERATOR half of the fix. It deliberately uses
 * `resolveBoardLanguage()` from `src/utils/boardLanguageUtils.js` as the only
 * source of truth for "which language does this board edit", so the generated
 * code lands in the board's real main file (.py / .asm / .ino) and targets the
 * API the runner actually executes:
 *
 *   python     RPi.GPIO (Pi), micro:bit (micro:bit v2), smbus2/spidev + the
 *              Pyodide device shims (peripherals)
 *   assembly   per-ISA syntax proven in hardwareUtils.js / retro-boards.spec.js
 *   arduino    Arduino C++ core APIs (+ Arduino library names for peripherals)
 *
 * Nothing here changes simulation behaviour. It only makes blocks exist and
 * emit source that the existing compile/run paths accept.
 */
import { resolveBoardLanguage } from '../utils/boardLanguageUtils.js'

// ─── Palette ───────────────────────────────────────────────────────────────────
const PI = '#b23a48'
const MB = '#f1c40f'
const RETRO = '#8d6e63'
const STM = '#2c7da0'
const ESPV = '#e74c3c'
const PICOV = '#c51a4a'
const PERIPH = '#16a085'
const MPY = '#0f9d58'
const SHELL = '#607d8b'

// ─── JSON block helpers ────────────────────────────────────────────────────────
const mk = (type, message0, args0, colour, tooltip, extra = {}) => ({
  type, message0, args0, colour, tooltip, helpUrl: '', ...extra,
})
const hat = (type, message0, args0, colour, tooltip) =>
  mk(type, message0, args0, colour, tooltip)
const stmt = (type, message0, args0, colour, tooltip) =>
  mk(type, message0, args0, colour, tooltip, { previousStatement: null, nextStatement: null })
const value = (type, message0, args0, colour, tooltip) =>
  mk(type, message0, args0, colour, tooltip, { output: null })

const DD = (name, options) => ({ type: 'field_dropdown', name, options })
const NUM = (name, value_, min = 0, max = 9999) =>
  ({ type: 'field_number', name, value: value_, min, max, precision: 1 })
const TXT = (name, value_) => ({ type: 'field_input', name, text: value_ })

const PIN_OPTIONS = [
  // GPIO 17 is the default used by the Pi examples (LED on pin 17).
  ['GPIO 17', '17'], ['GPIO 2', '2'], ['GPIO 3', '3'], ['GPIO 4', '4'],
  ['GPIO 18', '18'], ['GPIO 22', '22'], ['GPIO 23', '23'], ['GPIO 24', '24'],
  ['GPIO 25', '25'], ['GPIO 27', '27'],
]
const MB_PIN_OPTIONS = [['P0', 'P0'], ['P1', 'P1'], ['P2', 'P2'], ['P8', 'P8'], ['P16', 'P16']]
// Pico / ESP32 MicroPython edge pins (the GP number is also the Pin() argument).
const MP_PIN_OPTIONS = [
  // GP25 is the Pico onboard LED — the most useful default for a first block.
  ['GP25 (LED)', '25'], ['GP0', '0'], ['GP1', '1'], ['GP2', '2'], ['GP3', '3'],
  ['GP4', '4'], ['GP5', '5'], ['GP6', '6'], ['GP7', '7'], ['GP8', '8'],
  ['GP9', '9'], ['GP10', '10'], ['GP11', '11'], ['GP12', '12'], ['GP13', '13'],
  ['GP14', '14'], ['GP15', '15'], ['GP16', '16'], ['GP17', '17'],
  ['GP18', '18'], ['GP19', '19'], ['GP20', '20'], ['GP21', '21'],
  ['GP22', '22'], ['GP26', '26'], ['GP27', '27'], ['GP28', '28'],
]

// ─── Categories ────────────────────────────────────────────────────────────────
export const BOARD_CATEGORIES = Object.freeze([
  { id: 'pi', label: 'Raspberry Pi', color: PI },
  { id: 'microbit', label: 'micro:bit V2', color: MB },
  { id: 'retro', label: 'Retro ASM', color: RETRO },
  { id: 'stm32', label: 'STM32', color: STM },
  { id: 'esp32v', label: 'ESP32 Variants', color: ESPV },
  { id: 'picov', label: 'Pico Variants', color: PICOV },
  { id: 'mpy', label: 'MicroPython (machine)', color: MPY },
  { id: 'pi_shell', label: 'Pi Linux Shell', color: SHELL },
  { id: 'peripherals', label: 'Peripherals', color: PERIPH },
])

export const BOARD_SUB_CATEGORIES = Object.freeze({
  peripherals: [
    { id: 'periph_i2c', label: 'I²C Sensors' },
    { id: 'periph_spi', label: 'SPI / Display' },
    { id: 'periph_motor', label: 'Motor & Stepper' },
    { id: 'periph_logic', label: 'Touch & Logic' },
  ],
})

export const BOARD_CATEGORY_BLOCKS = Object.freeze({
  pi: [
    { type: 'pi_setup', label: 'Raspberry Pi setup' },
    { type: 'pi_pin_mode', label: 'set GPIO mode' },
    { type: 'pi_digital_write', label: 'GPIO write' },
    { type: 'pi_digital_read', label: 'GPIO read' },
    { type: 'pi_pwm', label: 'GPIO PWM duty' },
    { type: 'pi_sleep', label: 'sleep seconds' },
    { type: 'pi_print', label: 'print' },
  ],
  microbit: [
    { type: 'mb_setup', label: 'micro:bit on start' },
    { type: 'mb_display_icon', label: 'show icon' },
    { type: 'mb_display_text', label: 'scroll text' },
    { type: 'mb_pin_write', label: 'write edge pin' },
    { type: 'mb_pin_read', label: 'read edge pin' },
    { type: 'mb_button', label: 'button pressed?' },
    { type: 'mb_accel', label: 'acceleration' },
    { type: 'mb_sleep', label: 'sleep ms' },
  ],
  retro: [
    { type: 'retro_print', label: 'print text (UART)' },
    { type: 'retro_out', label: 'output byte' },
    { type: 'retro_halt', label: 'halt / exit' },
  ],
  stm32: [
    { type: 'stm32_setup', label: 'STM32 setup' },
    { type: 'stm32_pin_mode', label: 'set pin mode' },
    { type: 'stm32_digital_write', label: 'digital write' },
    { type: 'stm32_digital_read', label: 'digital read' },
    { type: 'stm32_usart_print', label: 'Serial print' },
    { type: 'stm32_analog_write', label: 'analog write' },
  ],
  esp32v: [
    { type: 'esp32v_setup', label: 'ESP32 variant setup' },
    { type: 'esp32v_chip_info', label: 'print chip model' },
    { type: 'esp32v_gpio', label: 'GPIO write' },
  ],
  picov: [
    { type: 'picov_setup', label: 'Pico variant setup' },
    { type: 'picov_chip_info', label: 'print chip ID' },
    { type: 'picov_gpio', label: 'GP write' },
  ],
  mpy: [
    { type: 'mp_pin_out', label: 'Pin output' },
    { type: 'mp_pin_in', label: 'Pin read' },
    { type: 'mp_pin_toggle', label: 'toggle Pin' },
    { type: 'mp_print', label: 'print' },
    { type: 'mp_sleep', label: 'sleep seconds' },
  ],
  // rp4b runs a real Linux guest (sbc-emu). Its "source" is typed into the
  // guest UART, so these blocks emit BusyBox shell / sysfs / guestbus lines.
  pi_shell: [
    { type: 'pi_shell_cmd', label: 'shell command' },
    { type: 'pi_shell_print', label: 'echo to UART' },
    { type: 'pi_gpio_write', label: 'GPIO write (sysfs)' },
    { type: 'pi_gpio_read', label: 'GPIO read (sysfs)' },
    { type: 'pi_i2c_write', label: 'I2C write (guestbus)' },
    { type: 'pi_i2c_read', label: 'I2C read (guestbus)' },
    { type: 'pi_spi_write', label: 'SPI write (guestbus)' },
  ],
  periph_i2c: [
    { type: 'ads1115_read', label: 'ADS1115 read channel' },
    { type: 'sht31_read', label: 'SHT31 temperature' },
    { type: 'sht31_humidity', label: 'SHT31 humidity' },
    { type: 'bh1750_read', label: 'BH1750 lux' },
    { type: 'ina219_read', label: 'INA219 bus voltage' },
    { type: 'ds3231_read', label: 'DS3231 time' },
    { type: 'mcp23017_write', label: 'MCP23017 write port' },
    { type: 'pcf8574_write', label: 'PCF8574 write port' },
  ],
  periph_spi: [
    { type: 'mcp3008_read', label: 'MCP3008 read channel' },
    { type: 'st7735_init', label: 'ST7735 init' },
    { type: 'st7735_text', label: 'ST7735 draw text' },
  ],
  periph_motor: [
    { type: 'uln2003_step', label: 'ULN2003 step' },
    { type: 'tb6612fng_drive', label: 'TB6612FNG drive' },
  ],
  periph_logic: [
    { type: 'ttp223_touched', label: 'TTP223 touched?' },
    { type: 'hc138_decode', label: '74HC138 decode' },
  ],
})

// ─── Block definitions ─────────────────────────────────────────────────────────
export const BOARD_BLOCK_DEFS = Object.freeze([
  // Raspberry Pi (Python / RPi.GPIO)
  hat('pi_setup', 'Raspberry Pi setup %1 %2', [
    DD('MODE', [['BCM', 'BCM'], ['BOARD', 'BOARD']]),
    { type: 'input_statement', name: 'DO' },
  ], PI, 'Select RPi.GPIO numbering mode and run setup code.'),
  stmt('pi_pin_mode', 'GPIO %1 as %2 (pull %3)', [
    DD('PIN', PIN_OPTIONS),
    DD('DIR', [['OUTPUT', 'OUT'], ['INPUT', 'IN']]),
    DD('PULL', [['OFF', 'OFF'], ['UP', 'UP'], ['DOWN', 'DOWN']]),
  ], PI, 'GPIO.setup(pin, direction, pull_up_down).'),
  stmt('pi_digital_write', 'GPIO %1 <- %2', [
    DD('PIN', PIN_OPTIONS), DD('STATE', [['HIGH', 'HIGH'], ['LOW', 'LOW']]),
  ], PI, 'GPIO.output(pin, GPIO.HIGH/LOW).'),
  value('pi_digital_read', 'GPIO %1 read', [DD('PIN', PIN_OPTIONS)], PI,
    'GPIO.input(pin).'),
  stmt('pi_pwm', 'PWM GPIO %1 duty %2 %', [
    DD('PIN', [['GPIO 12', '12'], ['GPIO 13', '13'], ['GPIO 18', '18'], ['GPIO 19', '19']]),
    NUM('DUTY', 50, 0, 100),
  ], PI, 'GPIO.PWM(pin, 1000).start(duty).'),
  stmt('pi_sleep', 'sleep %1 seconds', [NUM('SEC', 1, 0, 3600)], PI,
    'time.sleep(seconds).'),
  stmt('pi_print', 'print %1', [TXT('TEXT', 'PI_BLOCK_OK')], PI,
    'Print a line to the Pi console.'),

  // micro:bit V2 (MicroPython)
  hat('mb_setup', 'micro:bit on start %1', [
    { type: 'input_statement', name: 'DO' },
  ], MB, 'Run once when the micro:bit starts.'),
  stmt('mb_display_icon', 'show icon %1', [
    DD('ICON', [['HAPPY', 'HAPPY'], ['SAD', 'SAD'], ['HEART', 'HEART'],
      ['ARROW_N', 'ARROW_N'], ['ARROW_S', 'ARROW_S'], ['DIAMOND', 'DIAMOND']]),
  ], MB, 'display.show(Image.<icon>).'),
  stmt('mb_display_text', 'scroll text %1', [TXT('TEXT', 'HELLO')], MB,
    'display.scroll(text).'),
  stmt('mb_pin_write', 'write pin %1 %2', [
    DD('PIN', MB_PIN_OPTIONS), DD('STATE', [['HIGH', '1'], ['LOW', '0']]),
  ], MB, 'pin.write_digital(value).'),
  value('mb_pin_read', 'read pin %1', [DD('PIN', MB_PIN_OPTIONS)], MB,
    'pin.read_digital().'),
  value('mb_button', 'button %1 pressed?', [
    DD('BTN', [['A', 'A'], ['B', 'B']]),
  ], MB, 'button_a.is_pressed().'),
  value('mb_accel', 'acceleration %1', [
    DD('AXIS', [['X', 'get_x'], ['Y', 'get_y'], ['Z', 'get_z']]),
  ], MB, 'accelerometer.get_x()/get_y()/get_z().'),
  stmt('mb_sleep', 'sleep %1 ms', [NUM('MS', 500, 0, 60000)], MB,
    'sleep(ms).'),

  // Retro ISA boards (per-ISA assembly)
  stmt('retro_print', 'print text %1', [TXT('TEXT', 'BLOCKLY_OK')], RETRO,
    'Emit a NUL/$ terminated string through the board UART.'),
  stmt('retro_out', 'output byte %1 to port %2', [
    NUM('VALUE', 65, 0, 255), NUM('PORT', 1, 0, 255),
  ], RETRO, 'Write one byte to the kit port / console.'),
  stmt('retro_halt', 'halt / exit', [], RETRO, 'Stop the program (ISA-specific).'),

  // STM32 F1 / F4 (Arduino C++ core)
  hat('stm32_setup', 'STM32 setup %1', [
    { type: 'input_statement', name: 'DO' },
  ], STM, 'Arduino setup() for STM32 boards.'),
  stmt('stm32_pin_mode', 'pin %1 mode %2', [
    NUM('PIN', 13, 0, 100),
    DD('MODE', [['OUTPUT', 'OUTPUT'], ['INPUT', 'INPUT'], ['INPUT_PULLUP', 'INPUT_PULLUP']]),
  ], STM, 'pinMode(pin, mode).'),
  stmt('stm32_digital_write', 'pin %1 <- %2', [
    NUM('PIN', 13, 0, 100), DD('STATE', [['HIGH', 'HIGH'], ['LOW', 'LOW']]),
  ], STM, 'digitalWrite(pin, state).'),
  value('stm32_digital_read', 'pin %1 read', [NUM('PIN', 13, 0, 100)], STM,
    'digitalRead(pin).'),
  stmt('stm32_usart_print', 'Serial print %1', [TXT('TEXT', 'STM32_BLOCK_OK')], STM,
    'Serial.println(text) on the board UART.'),
  stmt('stm32_analog_write', 'pin %1 analog %2', [
    NUM('PIN', 13, 0, 100), NUM('VALUE', 128, 0, 255),
  ], STM, 'analogWrite(pin, value).'),

  // ESP32 S3 / C3 / C6 / SC (Arduino C++)
  hat('esp32v_setup', 'ESP32 variant setup %1', [
    { type: 'input_statement', name: 'DO' },
  ], ESPV, 'Board-specific Arduino setup for ESP32-S3/C3/C6/SC.'),
  stmt('esp32v_chip_info', 'print chip model + revision', [], ESPV,
    'Serial.println(ESP.getChipModel()) + getChipRevision().'),
  stmt('esp32v_gpio', 'GPIO %1 <- %2', [
    NUM('PIN', 2, 0, 48), DD('STATE', [['HIGH', 'HIGH'], ['LOW', 'LOW']]),
  ], ESPV, 'digitalWrite(pin, state) with the variant GPIO range.'),

  // Pico W / RP2350 (incl. RV32 attr) (Arduino C++)
  hat('picov_setup', 'Pico variant setup %1', [
    { type: 'input_statement', name: 'DO' },
  ], PICOV, 'Board-specific Arduino setup for Pico W / RP2350 / RV32.'),
  stmt('picov_chip_info', 'print chip ID', [], PICOV,
    'Serial.println(String(rp2040.getChipID(), HEX)).'),
  stmt('picov_gpio', 'GP %1 <- %2', [
    NUM('PIN', 25, 0, 48), DD('STATE', [['HIGH', 'HIGH'], ['LOW', 'LOW']]),
  ], PICOV, 'digitalWrite(GP pin, state).'),

  // New peripheral components
  value('ads1115_read', 'ADS1115 channel %1', [
    DD('CH', [['AIN0', '0'], ['AIN1', '1'], ['AIN2', '2'], ['AIN3', '3']]),
  ], PERIPH, 'Read an ADS1115 input channel (I2C 0x48).'),
  value('sht31_read', 'SHT31 temperature (°C)', [], PERIPH,
    'SHT31D.temperature over I2C.'),
  value('sht31_humidity', 'SHT31 humidity (%)', [], PERIPH,
    'SHT31D.relative_humidity over I2C.'),
  value('bh1750_read', 'BH1750 lux', [], PERIPH, 'BH1750.lux over I2C.'),
  value('ina219_read', 'INA219 bus voltage', [], PERIPH,
    'INA219.bus_voltage over I2C.'),
  value('ds3231_read', 'DS3231 time', [], PERIPH, 'Read RTC date/time (I2C 0x68).'),
  stmt('mcp23017_write', 'MCP23017 port %1 <- %2', [
    DD('PORT', [['A', '0x12'], ['B', '0x13']]), NUM('VALUE', 0, 0, 255),
  ], PERIPH, 'Write GPIOA/GPIOB on the MCP23017 expander.'),
  stmt('pcf8574_write', 'PCF8574 port <- %1', [NUM('VALUE', 255, 0, 255)], PERIPH,
    'Write the PCF8574 8-bit port.'),
  value('mcp3008_read', 'MCP3008 channel %1', [
    DD('CH', ['0', '1', '2', '3', '4', '5', '6', '7'].map(v => [`CH${v}`, v])),
  ], PERIPH, 'Read a single-ended MCP3008 SPI channel.'),
  stmt('st7735_init', 'ST7735 init', [], PERIPH,
    'Initialise the ST7735 SPI TFT.'),
  stmt('st7735_text', 'ST7735 draw %1', [TXT('TEXT', 'HI')], PERIPH,
    'Draw text on the ST7735 (ASCII bytes over SPI).'),
  stmt('uln2003_step', 'ULN2003 step %1 (%2)', [
    NUM('STEPS', 1, 1, 4096),
    DD('DIR', [['FORWARD', '1'], ['REVERSE', '-1']]),
  ], PERIPH, 'Step a ULN2003-driven 4-phase stepper.'),
  stmt('tb6612fng_drive', 'TB6612FNG motor %1 speed %2', [
    DD('MOTOR', [['A', 'A'], ['B', 'B']]), NUM('SPEED', 128, 0, 255),
  ], PERIPH, 'Drive one TB6612FNG channel (IN1/IN2 + PWM).'),
  value('ttp223_touched', 'TTP223 touched on pin %1', [NUM('PIN', 2, 0, 100)], PERIPH,
    'Read the TTP223 capacitive touch OUT pin.'),
  stmt('hc138_decode', '74HC138 decode %1 on A/B/C pins %2 %3 %4', [
    NUM('VALUE', 0, 0, 7), NUM('PIN_A', 2, 0, 100), NUM('PIN_B', 3, 0, 100),
    NUM('PIN_C', 4, 0, 100),
  ], PERIPH, 'Drive the 74HC138 3-to-8 decoder address inputs.'),

  // MicroPython `machine.Pin` blocks (Pico / ESP32 with env=micropython).
  stmt('mp_pin_out', 'Pin GP%1 as output %2', [
    DD('PIN', MP_PIN_OPTIONS), DD('STATE', [['HIGH', '1'], ['LOW', '0']]),
  ], MPY, 'Pin(GP, Pin.OUT).value(state) in MicroPython.'),
  value('mp_pin_in', 'Pin GP%1 read', [DD('PIN', MP_PIN_OPTIONS)], MPY,
    'Pin(GP, Pin.IN).value() in MicroPython.'),
  stmt('mp_pin_toggle', 'toggle Pin GP%1', [DD('PIN', MP_PIN_OPTIONS)], MPY,
    'Toggle a MicroPython machine.Pin output.'),
  stmt('mp_print', 'print %1', [TXT('TEXT', 'MPY_BLOCK_OK')], MPY,
    'print(text) on the MicroPython console.'),
  stmt('mp_sleep', 'sleep %1 seconds', [NUM('SEC', 1, 0, 3600)], MPY,
    'time.sleep(seconds).'),

  // Raspberry Pi 4 B Linux (rp4b / sbc-emu) shell blocks. rp4b has no Python
  // in the pinned guest: its code is typed into the UART, so these emit the
  // exact BusyBox / sysfs / guestbus commands the sbc-emu runner executes.
  stmt('pi_shell_cmd', 'shell command %1', [TXT('CMD', 'echo SHELL_OK > /dev/ttyAMA0')],
    SHELL, 'Run one raw shell command in the rp4b Linux guest.'),
  stmt('pi_shell_print', 'echo %1 to UART', [TXT('TEXT', 'BLOCKLY_SHELL_OK')],
    SHELL, 'echo TEXT > /dev/ttyAMA0.'),
  stmt('pi_gpio_write', 'GPIO %1 <- %2 (sysfs)', [
    // GPIO 21 (sysfs 533) is the relay cell in sbcemu-components.spec.js.
    NUM('PIN', 21, 0, 64), DD('STATE', [['LOW', '0'], ['HIGH', '1']]),
  ], SHELL, 'sysfs GPIO: echo to /sys/class/gpio/gpio(512+BCM)/value.'),
  value('pi_gpio_read', 'GPIO %1 read (sysfs)', [NUM('PIN', 21, 0, 64)], SHELL,
    'sysfs GPIO: $(cat /sys/class/gpio/gpio(512+BCM)/value).'),
  stmt('pi_i2c_write', 'I2C %1 write bytes %2', [
    TXT('ADDR', '3c'), TXT('BYTES', '00 ae af'),
  ], SHELL, '/bin/guestbus i2cw ADDR BYTES...'),
  stmt('pi_i2c_read', 'I2C %1 read reg %2 len %3', [
    TXT('ADDR', '68'), TXT('REG', '00'), NUM('LEN', 2, 1, 32),
  ], SHELL, '/bin/guestbus i2cr ADDR REG LEN'),
  stmt('pi_spi_write', 'SPI write bytes %1', [TXT('BYTES', '81 00 ff')], SHELL,
    '/bin/guestbus spiw BYTES...'),
])

export const BOARD_HAT_TYPES = new Set([
  'pi_setup', 'mb_setup', 'stm32_setup', 'esp32v_setup', 'picov_setup',
])
export const BOARD_VALUE_TYPES = new Set(BOARD_BLOCK_DEFS
  .filter(d => d.output !== undefined).map(d => d.type))
/** Statement blocks that may legitimately run as a standalone top block when
 * the user clicks them in the sidebar (Blockly's disableOrphans would
 * otherwise mute them until they are manually snapped into a hat). */
export const BOARD_STATEMENT_TYPES = new Set(BOARD_BLOCK_DEFS
  .filter(d => Object.prototype.hasOwnProperty.call(d, 'previousStatement'))
  .map(d => d.type))

// ─── Board → profile ───────────────────────────────────────────────────────────
/** Which board-specific categories make sense for a board. */
export function getBoardBlockProfile(boardKind, options = {}) {
  // The board→language mapping is the single source of truth. The optional
  // MicroPython/CircuitPython env reaches us either through `options` (unit
  // tests / direct callers) or through the editor's live global; without it
  // an env=micropython Pico/ESP32 is indistinguishable from an Arduino one.
  const attrEnv = options?.attrs?.env
  const envValue = options?.env
    ?? (attrEnv && typeof attrEnv === 'object' ? (attrEnv.value ?? attrEnv.default ?? '') : attrEnv)
    ?? (typeof window !== 'undefined' ? (window.BLOCKLY_BOARD_ENV || '') : '')
  const env = String(envValue || '').toLowerCase()
  const def = resolveBoardLanguage(boardKind, { ...options, env })
  const family = String(def.family?.family || '')
  const raw = String(boardKind || '').toLowerCase()
  // Merged RPi 4B: attrs.engine='sbc-emu' (or a legacy rp4b type) runs
  // the Linux guest, so its blocks are the Pi shell set, not Pyodide.
  const engineAttrRaw = options?.attrs?.engine
  const engineAttr = String(
    (engineAttrRaw && typeof engineAttrRaw === 'object' ? (engineAttrRaw.value ?? engineAttrRaw.default ?? '') : engineAttrRaw) || '',
  ).toLowerCase()
  const isSbcEmu = family === 'rp4b' || engineAttr === 'sbc-emu' || engineAttr === 'sbcemu' || /rp4b|raspberry-pi-4-linux/.test(raw)
  const categories = ['peripherals']
  const isMcu = /pico|rp2040|rp2350|rp2354|2354|clintech|esp32/.test(`${family} ${raw}`)

  if (def.language === 'python') {
    if (isSbcEmu) {
      // sbc-emu Pi 4 B: a real Linux guest with BusyBox, no RPi.GPIO/Python.
      categories.unshift('pi_shell')
    } else if (/^pi[345]$/.test(family) || family === 'rp4a' || /openhw-pi[345]|rp4a/.test(raw)) {
      categories.unshift('pi')
    } else if (family === 'microbit_v2' || raw.includes('microbit')) {
      categories.unshift('microbit')
    } else if (isMcu) {
      // env=micropython/circuitpython on Pico/ESP32 → machine.Pin blocks.
      categories.unshift('mpy')
    }
  } else if (def.language === 'assembly') {
    categories.unshift('retro')
  } else {
    if (/stm32/.test(family) || raw.includes('stm32')) categories.unshift('stm32')
    if (/esp32/.test(family) || raw.includes('esp32')) categories.unshift('esp32v')
    if (/pico|rp2040|rp2350|rp2354|2354|clintech/.test(family) || raw.includes('pico') || raw.includes('rp2')) {
      categories.unshift('picov')
    }
  }

  return {
    boardKind: String(boardKind || ''),
    language: def.language,
    family,
    extension: def.extension,
    categories,
    env,
    shell: isSbcEmu,
    label: { python: 'Python', assembly: 'Assembly', arduino: 'Arduino C++' }[def.language],
  }
}

// ─── Generator state ───────────────────────────────────────────────────────────
export function resetBoardGenState(gen) {
  gen._boardIncludes = new Set()
  gen._boardGlobals = new Set()
  gen._boardSetup = new Set()
  gen._boardImports = new Set()
  gen._boardPyGlobals = new Set()
  gen._boardData = []
  gen._labelSeq = 0
}

function commentFor(language, text) {
  if (language === 'python') return `# ${text}\n`
  if (language === 'assembly') return `; ${text}\n`
  return `// ${text}\n`
}

function makeCtx(gen, language) {
  const ctx = {
    language,
    vc: (b, name, fallback = '0') => gen.valueToCode(b, name, gen.ORDER_ATOMIC) || fallback,
    sc: (b, name) => gen.statementToCode(b, name),
    dedent: (code) => String(code || '')
      .split('\n').map(line => line.replace(/^ {4}/, '')).join('\n'),
    include: (line) => { gen._boardIncludes?.add(line); return '' },
    global: (line) => {
      (language === 'python' ? gen._boardPyGlobals : gen._boardGlobals)?.add(line)
      return ''
    },
    setup: (line) => { gen._boardSetup?.add(line); return '' },
    import: (line) => { gen._boardImports?.add(line); return '' },
    data: (line) => { gen._boardData?.push(line); return '' },
    label: (prefix = 'BLK') => `${prefix}_${++gen._labelSeq}`,
    comment: (text) => commentFor(language, text),
  }
  return ctx
}

// ─── Assembly control flow ─────────────────────────────────────────────────────
// The bundled 8086emu assembler is the real toolchain for retro boards. Every
// instruction below is accepted by it (probed per ISA live); the 8086 path is
// additionally proven end-to-end in tests/e2e/blockly-boards.spec.js.
const ASM_HEX = (n) => `${(Number(n) & 0xff).toString(16).toUpperCase().padStart(2, '0')}h`

/** Parse the token produced by the assembly math_compare / logic_boolean
 * generators into a compare descriptor. Constants are the normal case for
 * block control flow; non-numeric values are treated as false (precise). */
function asmCond(cond) {
  const s = String(cond || '').trim()
  const m = /^(-?\d+(?:\.\d+)?)\s+(EQ|NEQ|LT|LTE|GT|GTE)\s+(-?\d+(?:\.\d+)?)$/.exec(s)
  if (m) return { a: m[1], op: m[2], b: m[3] }
  if (s === 'TRUE') return { a: '1', op: 'EQ', b: '1' }
  if (s === 'FALSE') return { a: '0', op: 'EQ', b: '1' }
  return { a: /^-?\d/.test(s) ? s : '0', op: 'EQ', b: '1' }
}

/** Setup + false-branch for an `if` condition. `label` is jumped to when the
 * condition is false. EQ/NEQ are supported on every retro ISA; the four
 * relational ops are encoded where the assembler has a branch for them and
 * fall back to a precise comment elsewhere. */
function asmFalseBranch(fam, cond, label, x) {
  const { a, op, b } = asmCond(cond)
  const jump = (mn) => `    ${mn} ${label}\n`
  const relNote = () => op === 'EQ' || op === 'NEQ'
    ? '' : `    ; ${op} branch precise on 8086/6502/Z80/rv32 only; equality used here\n`
  // Mnemonic that jumps when `a <op> b` is FALSE (flags set by a CMP of a,b).
  const FALSE_BRANCH = { EQ: 'NE', NEQ: 'E', LT: 'GE', LTE: 'G', GT: 'LE', GTE: 'L' }
  const suffix = FALSE_BRANCH[op] || 'NE'
  const jx = (prefix) => `${prefix}${suffix}`
  if (fam === 'retro_8086' || fam === 'retro_8088' || fam === 'retro') {
    return `${relNote()}    MOV AX, ${a}\n    CMP AX, ${b}\n${jump(jx('J'))}`
  }
  if (fam === 'retro_8085') {
    const mn = op === 'NEQ' ? 'JZ' : 'JNZ'
    return `${relNote()}    MVI A, ${ASM_HEX(a)}\n    CPI ${ASM_HEX(b)}\n${jump(mn)}`
  }
  if (fam === 'retro_8051') {
    const skip = x.label('CMP')
    if (op === 'NEQ') {
      return `${relNote()}    MOV A, #${ASM_HEX(a)}\n    CJNE A, #${ASM_HEX(b)}, ${skip}\n${jump(label)}${skip}:\n`
    }
    return `${relNote()}    MOV A, #${ASM_HEX(a)}\n    CJNE A, #${ASM_HEX(b)}, ${label}\n`
  }
  if (fam === 'retro_6502') {
    const mn = op === 'NEQ' ? 'BEQ' : 'BNE'
    return `${relNote()}    LDA #${ASM_HEX(a)}\n    CMP #${ASM_HEX(b)}\n${jump(mn)}`
  }
  if (fam === 'retro_z80') {
    const mn = op === 'NEQ' ? 'Z' : 'NZ'
    return `${relNote()}    LD A, ${ASM_HEX(a)}\n    CP A, ${ASM_HEX(b)}\n${jump(`JR ${mn},`)}`
  }
  if (fam === 'retro_rv32') {
    const mn = op === 'NEQ' ? 'BEQ' : 'BNE'
    return `${relNote()}    ADDI t0, x0, ${a}\n    ADDI t1, x0, ${b}\n${jump(`${mn} t0, t1,`)}`
  }
  return `${x.comment(`if not encoded on ${fam}; equality used`)}    MOV AX, ${a}\n    CMP AX, ${b}\n${jump('JNE')}`
}

/** Unconditional jump, per ISA. */
function asmJump(fam, label) {
  if (fam === 'retro_8051') return `    SJMP ${label}\n`
  if (fam === 'retro_6502') return `    JMP ${label}\n`
  if (fam === 'retro_z80') return `    JP ${label}\n`
  if (fam === 'retro_rv32') return `    BEQ x0, x0, ${label}\n` // always-taken branch
  return `    JMP ${label}\n`
}

/** Counted loop with the ISA's real decrement + branch instructions. */
function asmCountedLoop(count, body, fam, x) {
  const n = Math.floor(Number(count))
  if (!Number.isFinite(n) || n <= 0) {
    return n === 0 ? '' : `${x.comment('loop count is not a constant; body emitted once')}${body}`
  }
  const label = x.label('LOOP')
  if (fam === 'retro_8086' || fam === 'retro_8088' || fam === 'retro') {
    return `    MOV CX, ${n}\n${label}:\n${body}    DEC CX\n    JNZ ${label}\n`
  }
  if (fam === 'retro_8085') {
    return `    MVI C, ${ASM_HEX(n)}\n${label}:\n${body}    DCR C\n    JNZ ${label}\n`
  }
  if (fam === 'retro_8051') {
    return `    MOV R1, #${ASM_HEX(n)}\n${label}:\n${body}    DJNZ R1, ${label}\n`
  }
  if (fam === 'retro_6502') {
    return `    LDX #${ASM_HEX(n)}\n${label}:\n${body}    DEX\n    BNE ${label}\n`
  }
  if (fam === 'retro_z80') {
    return `    LD B, ${n}\n${label}:\n${body}    DJNZ ${label}\n`
  }
  if (fam === 'retro_rv32') {
    return `    ADDI t2, x0, ${n}\n${label}:\n${body}    ADDI t2, t2, -1\n    BNE x0, t2, ${label}\n`
  }
  return `${x.comment(`counted loop not encoded on ${fam}`)}${body}`
}

// ─── Common generators for the non-Arduino languages ──────────────────────────
function registerCommonGenerators(gen, language) {
  const x = makeCtx(gen, language)
  const isPy = language === 'python'
  const pyImportTime = () => { if (isPy) x.import('import time') }

  gen.forBlock['setup_runs_once'] = b => x.dedent(x.sc(b, 'DO'))
  gen.forBlock['on_start'] = b => x.dedent(x.sc(b, 'DO'))

  const famOf = () => gen._profileFamily || 'retro_8086'

  gen.forBlock['forever'] = b => {
    if (isPy) return `while True:\n${x.sc(b, 'DO')}`
    const label = x.label('LOOP')
    return `${label}:\n${x.sc(b, 'DO')}${asmJump(famOf(), label)}`
  }
  gen.forBlock['repeat_times'] = b =>
    isPy
      ? `for _i in range(${x.vc(b, 'TIMES', '1')}):\n${x.sc(b, 'DO')}`
      : asmCountedLoop(x.vc(b, 'TIMES', '1'), x.sc(b, 'DO'), famOf(), x)
  gen.forBlock['repeat_while'] = b => {
    if (isPy) return `while ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}`
    const top = x.label('WHILE')
    const done = x.label('WDONE')
    const body = x.sc(b, 'DO')
    return `${top}:\n${asmFalseBranch(famOf(), x.vc(b, 'COND', 'False'), done, x)}${body}${asmJump(famOf(), top)}${done}:\n`
  }
  gen.forBlock['if_then'] = b => {
    if (isPy) return `if ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}`
    const done = x.label('ENDIF')
    return `${asmFalseBranch(famOf(), x.vc(b, 'COND', 'False'), done, x)}${x.sc(b, 'DO')}${done}:\n`
  }
  gen.forBlock['if_then_else'] = b => {
    if (isPy) return `if ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}else:\n${x.sc(b, 'ELSE')}`
    const els = x.label('ELSE')
    const done = x.label('ENDIF')
    return `${asmFalseBranch(famOf(), x.vc(b, 'COND', 'False'), els, x)}${x.sc(b, 'DO')}${asmJump(famOf(), done)}${els}:\n${x.sc(b, 'ELSE')}${done}:\n`
  }
  gen.forBlock['loop_with_for'] = b => {
    if (isPy) {
      const name = String(b.getFieldValue('VAR') || 'i').replace(/[^A-Za-z0-9_]/g, '_')
      const from = x.vc(b, 'FROM', '1')
      const to = x.vc(b, 'TO', '10')
      const by = b.getFieldValue('BY') || '1'
      return `for ${name} in range(${from}, ${to} + 1, ${by}):\n${x.sc(b, 'DO')}`
    }
    // Block bounds are generation-time constants: fold them into a counted
    // loop so the generated listing has a real decrement + branch.
    const from = Number(x.vc(b, 'FROM', '1')) || 1
    const to = Number(x.vc(b, 'TO', '10')) || 10
    const by = Number(b.getFieldValue('BY')) || 1
    const count = by > 0 ? Math.floor((to - from) / by) + 1 : Math.floor((from - to) / -by) + 1
    return asmCountedLoop(count, x.sc(b, 'DO'), famOf(), x)
  }
  gen.forBlock['wait_secs'] = b => {
    const secs = Number(b.getFieldValue('VAL')) || 0
    const amount = b.getFieldValue('UNIT') === 'SEC' ? secs : secs / 1000
    if (isPy) { pyImportTime(); return `time.sleep(${amount})\n` }
    return x.comment(`delay ${amount}s (no timer model in this ISA)`)
  }
  gen.forBlock['setup_time'] = () => ''
  gen.forBlock['set_duration'] = b => {
    if (!isPy) return ''
    pyImportTime()
    return `time.sleep(${Number(b.getFieldValue('TIME')) || 0})\n`
  }
  gen.forBlock['wait_for_time'] = gen.forBlock['set_duration']
  gen.forBlock['seconds_arduino_on'] = () => [isPy ? 'time.monotonic()' : '0', gen.ORDER_ATOMIC]

  gen.forBlock['math_number'] = b => [String(Number(b.getFieldValue('NUM')) || 0), gen.ORDER_ATOMIC]
  const OPS = { ADD: '+', MINUS: '-', MULTIPLY: '*', DIVIDE: '/', POWER: '**' }
  gen.forBlock['math_arithmetic_openhw'] = b => {
    if (!isPy) {
      // Assembly has no expression syntax: fold constant arithmetic so the
      // emitted operand stays a single immediate.
      const a = Number(x.vc(b, 'A', '0'))
      const c = Number(x.vc(b, 'B', '0'))
      const op = b.getFieldValue('OP') || 'ADD'
      const val = op === 'ADD' ? a + c : op === 'MINUS' ? a - c
        : op === 'MULTIPLY' ? a * c : op === 'DIVIDE' ? a / c : a ** c
      return [String(Number.isFinite(val) ? val : 0), gen.ORDER_ATOMIC]
    }
    return [`(${x.vc(b, 'A', '0')} ${OPS[b.getFieldValue('OP')] || '+'} ${x.vc(b, 'B', '0')})`, gen.ORDER_ADDITION]
  }
  const CMP = { EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' }
  const ASM_CMP = { EQ: 'EQ', NEQ: 'NEQ', LT: 'LT', LTE: 'LTE', GT: 'GT', GTE: 'GTE' }
  gen.forBlock['math_compare'] = b => {
    const op = b.getFieldValue('OP') || 'EQ'
    if (!isPy) return [`${x.vc(b, 'A', '0')} ${ASM_CMP[op] || 'EQ'} ${x.vc(b, 'B', '0')}`, gen.ORDER_RELATIONAL]
    return [`(${x.vc(b, 'A', '0')} ${CMP[op] || '=='} ${x.vc(b, 'B', '0')})`, gen.ORDER_RELATIONAL]
  }
  gen.forBlock['logic_boolean'] = b => {
    const v = b.getFieldValue('BOOL') === 'TRUE'
    return [isPy ? (v ? 'True' : 'False') : (v ? 'TRUE' : 'FALSE'), gen.ORDER_ATOMIC]
  }
  gen.forBlock['logic_negate'] = b => [`not (${x.vc(b, 'BOOL', 'False')})`, gen.ORDER_LOGICAL_NOT]
  gen.forBlock['logic_operation'] = b => [
    `(${x.vc(b, 'A', 'False')} ${b.getFieldValue('OP') === 'OR' ? 'or' : 'and'} ${x.vc(b, 'B', 'False')})`,
    gen.ORDER_LOGICAL_AND,
  ]
  gen.forBlock['state_dropdown'] = b => [b.getFieldValue('STATE') || 'HIGH', gen.ORDER_ATOMIC]
  gen.forBlock['pick_random'] = b => [
    `${x.vc(b, 'MIN', '0')} + 0`,
    gen.ORDER_ATOMIC,
  ]
  gen.forBlock['text'] = b => {
    const s = String(b.getFieldValue('TEXT') || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    return [`'${s}'`, gen.ORDER_ATOMIC]
  }
  gen.forBlock['text_join'] = b => [
    `str(${x.vc(b, 'A', "''")}) + str(${x.vc(b, 'B', "''")})`, gen.ORDER_ADDITION,
  ]
  gen.forBlock['variables_get'] = b => [
    String(b.getFieldValue('VAR') || 'v').replace(/[^A-Za-z0-9_]/g, '_'), gen.ORDER_ATOMIC,
  ]
  gen.forBlock['variables_set'] = b => {
    const n = String(b.getFieldValue('VAR') || 'v').replace(/[^A-Za-z0-9_]/g, '_')
    return `${n} = ${x.vc(b, 'VALUE', '0')}\n`
  }
  gen.forBlock['math_change'] = b => {
    const n = String(b.getFieldValue('VAR') || 'v').replace(/[^A-Za-z0-9_]/g, '_')
    return `${n} += ${x.vc(b, 'DELTA', '0')}\n`
  }
  for (const t of ['variables_get_number', 'variables_get_string', 'variables_get_boolean']) {
    gen.forBlock[t] = gen.forBlock['variables_get']
  }
  for (const t of ['variables_set_number', 'variables_set_string', 'variables_set_boolean']) {
    gen.forBlock[t] = gen.forBlock['variables_set']
  }
}

// ─── Legacy board blocks on Python-resolved boards ────────────────────────────
// Before this module the micro:bit / ESP32 / Pico blocks existed ONLY in the
// Arduino generator in BlocklyEditor.jsx. When one of those blocks landed on a
// Python board (micro:bit v2, env=micropython Pico/ESP32) its generator was
// missing and Blockly silently emitted an empty string. These generators make
// the same blocks produce the API the Python runner actually executes:
//   micro:bit v2 → `microbit` module; Pico/ESP32 MicroPython → machine/esp32/
//   network modules. Arduino-only features get a precise, honest skip.
function registerLegacyPythonGenerators(gen, profile) {
  const x = makeCtx(gen, 'python')
  const fam = String(profile?.family || '')
  const isMB = fam === 'microbit_v2' || /microbit/.test(String(profile?.boardKind || ''))
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? String(Number(v)) : String(d))
  const mbNum = (pin) => `pin${String(pin || 'P0').replace(/^P/i, '').toLowerCase()}`
  const wlan = () => {
    x.import('import network')
    x.global('_blockly_wlan = network.WLAN(network.STA_IF)')
    x.setup('_blockly_wlan.active(True)')
    return '_blockly_wlan'
  }
  const ap = () => {
    x.import('import network')
    x.global('_blockly_ap = network.WLAN(network.AP_IF)')
    x.setup('_blockly_ap.active(True)')
    return '_blockly_ap'
  }

  const LEGACY = {
    // -- micro:bit V2 ---------------------------------------------------------
    clear_screen: () => { x.import('from microbit import *'); return 'display.clear()\n' },
    show_icon: (b) => { x.import('from microbit import *'); return `display.show(Image.${b.getFieldValue('ICON') || 'HAPPY'})\n` },
    show_leds: (b) => {
      x.import('from microbit import *')
      const rows = Array.from({ length: 5 }, (_, r) =>
        Array.from({ length: 5 }, (_, c) => b.getFieldValue(`L${r * 5 + c}`) === 'TRUE' ? '9' : '0').join(''))
      return `display.show(Image('${rows.join(':')}'))\n`
    },
    show_number: (b) => { x.import('from microbit import *'); return `display.scroll(str(${x.vc(b, 'NUM', '0')}))\n` },
    show_string: (b) => { x.import('from microbit import *'); return `display.scroll('${esc(b.getFieldValue('TEXT'))}')\n` },
    plot_bar_graph: (b) => {
      x.import('from microbit import *')
      return `display.plot_bar_graph(${x.vc(b, 'VAL', '0')}, ${x.vc(b, 'MAX', '9')})\n`
    },
    radio_set_group: (b) => { x.import('from microbit import *'); return `radio.config(group=${num(b.getFieldValue('GROUP'), 1)})\n` },
    radio_send_number: (b) => { x.import('from microbit import *'); return `radio.send(str(${x.vc(b, 'NUM', '0')}))\n` },
    radio_send_string: (b) => { x.import('from microbit import *'); return `radio.send('${esc(b.getFieldValue('TEXT'))}')\n` },
    radio_send_value: (b) => {
      x.import('from microbit import *')
      return `radio.send('${esc(b.getFieldValue('KEY'))}=${x.vc(b, 'VAL', '0')}')\n`
    },
    on_radio_number: (b) => {
      x.import('from microbit import *')
      return `def onRadioNumber(message):\n    value = int(message)\n${x.sc(b, 'DO')}`
    },
    on_radio_string: (b) => {
      x.import('from microbit import *')
      return `def onRadioString(message):\n${x.sc(b, 'DO')}`
    },
    on_radio_key_value: (b) => {
      x.import('from microbit import *')
      return `def onRadioKeyValue(message):\n    key, value = message.split('=', 1)\n${x.sc(b, 'DO')}`
    },
    on_shake: (b) => {
      x.import('from microbit import *')
      return `def onShake():\n${x.sc(b, 'DO')}`
    },
    gesture_is: (b) => {
      x.import('from microbit import *')
      return [`accelerometer.is_gesture('${String(b.getFieldValue('GESTURE') || 'shake').toLowerCase()}')`, gen.ORDER_ATOMIC]
    },
    acceleration: (b) => {
      x.import('from microbit import *')
      const axis = String(b.getFieldValue('AXIS') || 'X').toLowerCase()
      const fn = axis === 'strength' ? 'get_strength' : `get_${axis}`
      return [`accelerometer.${fn}()`, gen.ORDER_ATOMIC]
    },
    rotation: (b) => {
      x.import('from microbit import *')
      const axis = String(b.getFieldValue('AXIS') || 'X').toLowerCase()
      // micro:bit MicroPython exposes no heading() for rotation; the raw
      // accelerometer axis is the closest honest equivalent.
      return [`accelerometer.get_${axis}()`, gen.ORDER_ATOMIC]
    },
    light_level: () => { x.import('from microbit import *'); return ['display.read_light_level()', gen.ORDER_ATOMIC] },
    temperature: () => { x.import('from microbit import *'); return ['temperature()', gen.ORDER_ATOMIC] },
    compass_heading: () => { x.import('from microbit import *'); return ['compass.heading()', gen.ORDER_ATOMIC] },
    button_pressed_bool: (b) => {
      x.import('from microbit import *')
      return [`button_${String(b.getFieldValue('BTN') || 'A').toLowerCase()}.is_pressed()`, gen.ORDER_ATOMIC]
    },
    digital_pin_is: (b) => {
      x.import('from microbit import *')
      const state = b.getFieldValue('STATE') === 'HIGH' || b.getFieldValue('STATE') === '1' ? 1 : 0
      return [`(${mbNum(b.getFieldValue('PIN'))}.read_digital() == ${state})`, gen.ORDER_EQUALITY]
    },
    set_accel_range: (b) => { x.import('from microbit import *'); return `accelerometer.set_range(${num(b.getFieldValue('RANGE'), 2)})\n` },
    on_button_pressed: (b) => {
      x.import('from microbit import *')
      const btn = String(b.getFieldValue('BTN') || 'A').toLowerCase().replace('+', '_and_')
      return `def onButton${btn}():\n${x.sc(b, 'DO')}`
    },
    on_pin_pressed: (b) => {
      x.import('from microbit import *')
      return `def onPin${mbNum(b.getFieldValue('PIN')).replace('pin', 'Pin')}():\n${x.sc(b, 'DO')}`
    },
    on_pin_changed: (b) => {
      x.import('from microbit import *')
      return `def onPin${mbNum(b.getFieldValue('PIN')).replace('pin', 'Pin')}Changed():\n${x.sc(b, 'DO')}`
    },

    // -- ESP32 (MicroPython) ---------------------------------------------------
    esp32_setup: (b) => x.dedent(x.sc(b, 'DO')),
    esp32_restart: () => { x.import('import machine'); return 'machine.reset()\n' },
    esp32_cpu_freq: (b) => { x.import('import machine'); return `machine.freq(${num(b.getFieldValue('FREQ'), 240)}000000)\n` },
    esp32_deep_sleep: (b) => { x.import('import machine'); return `machine.deepsleep(${num(b.getFieldValue('SEC'), 10)}000)\n` },
    esp32_light_sleep: (b) => { x.import('import machine'); return `machine.lightsleep(${num(b.getFieldValue('SEC'), 5)}000)\n` },
    esp32_ext0_wakeup: (b) => {
      x.import('import esp32'); x.import('from machine import Pin')
      return `esp32.wake_on_ext0(Pin(${num(b.getFieldValue('PIN'), 0)}), ${b.getFieldValue('LEVEL') || '0'})\n`
    },
    esp32_touch_wakeup: () => { x.import('import esp32'); return 'esp32.wake_on_touch(True)\n' },
    esp32_get_free_heap: () => { x.import('import gc'); return ['gc.mem_free()', gen.ORDER_ATOMIC] },
    esp32_get_chip_model: () => {
      x.import('import machine')
      return ['machine.unique_id().hex()', gen.ORDER_ATOMIC]
    },
    esp32_wifi_connect: (b) => {
      const w = wlan()
      const ssid = String(b.getFieldValue('SSID') || 'Wokwi-GUEST').replace(/["']/g, '')
      const pass = String(b.getFieldValue('PASS') || '').replace(/["']/g, '')
      return `${w}.connect('${esc(ssid)}', '${esc(pass)}')\n`
    },
    esp32_wifi_soft_ap: (b) => {
      const a = ap()
      const ssid = String(b.getFieldValue('SSID') || 'ESP32_AP').replace(/["']/g, '')
      const pass = String(b.getFieldValue('PASS') || '').replace(/["']/g, '')
      return `${a}.config(essid='${esc(ssid)}', password='${esc(pass)}')\n`
    },
    esp32_wifi_is_connected: () => [`${wlan()}.isconnected()`, gen.ORDER_ATOMIC],
    esp32_wifi_local_ip: () => [`${wlan()}.ifconfig()[0]`, gen.ORDER_ATOMIC],
    esp32_wifi_soft_ap_ip: () => [`${ap()}.ifconfig()[0]`, gen.ORDER_ATOMIC],
    esp32_wifi_rssi: () => [`${wlan()}.status('rssi')`, gen.ORDER_ATOMIC],
    esp32_wifi_mac_address: () => [`${wlan()}.config('mac').hex()`, gen.ORDER_ATOMIC],
    esp32_wifi_disconnect: () => `${wlan()}.disconnect()\n`,
    esp32_touch_read: (b) => {
      x.import('from machine import touchPad, Pin')
      const pin = num(b.getFieldValue('PIN'), 4)
      const name = `_blockly_touch_${pin}`
      x.global(`${name} = touchPad(Pin(${pin}))`)
      return [`${name}.read()`, gen.ORDER_ATOMIC]
    },
    esp32_dac_write: (b) => {
      x.import('from machine import DAC, Pin')
      const pin = num(b.getFieldValue('PIN'), 25)
      const name = `_blockly_dac_${pin}`
      x.global(`${name} = DAC(Pin(${pin}))`)
      return `${name}.write(${x.vc(b, 'VAL', '0')})\n`
    },
    esp32_hall_read: () => { x.import('import esp32'); return ['esp32.hall_sensor()', gen.ORDER_ATOMIC] },
    esp32_temp_read: () => { x.import('import esp32'); return ['esp32.raw_temperature()', gen.ORDER_ATOMIC] },
    esp32_adc_resolution: (b) => {
      x.import('from machine import ADC')
      return `ADC(0).width(ADC.WIDTH_${num(b.getFieldValue('BITS'), 10)}BIT)\n`
    },
    esp32_adc_attenuation: (b) => {
      x.import('from machine import ADC')
      const attn = String(b.getFieldValue('ATTEN') || 'ADC_11db').replace('ADC_', 'ATTN_')
      return `ADC(0).atten(ADC.${attn})\n`
    },
    esp32_ledc_setup: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 18)
      const name = `_blockly_pwm_${pin}`
      x.global(`${name} = PWM(Pin(${pin}), freq=${x.vc(b, 'FREQ', '5000')}, duty=0)`)
      return ''
    },
    esp32_ledc_attach: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 18)
      x.global(`_blockly_pwm_${pin} = PWM(Pin(${pin}))`)
      return ''
    },
    esp32_ledc_write: (b) => {
      x.import('from machine import PWM, Pin')
      const ch = num(b.getFieldValue('CHANNEL'), 0)
      const name = `_blockly_pwm_ch${ch}`
      x.global(`${name} = PWM(Pin(18))`)
      return `${name}.duty(${x.vc(b, 'DUTY', '0')})\n`
    },
    esp32_ledc_tone: (b) => {
      x.import('from machine import PWM, Pin')
      const ch = num(b.getFieldValue('CHANNEL'), 0)
      const name = `_blockly_pwm_ch${ch}`
      x.global(`${name} = PWM(Pin(18))`)
      return `${name}.freq(${x.vc(b, 'FREQ', '440')})\n`
    },

    // -- ESP32-CAM (MicroPython has no camera driver in the pinned firmware) ---
    ...Object.fromEntries([
      'esp32cam_init', 'esp32cam_capture', 'esp32cam_return_fb', 'esp32cam_flash_led',
      'esp32cam_flash_brightness', 'esp32cam_status_led', 'esp32cam_set_brightness',
      'esp32cam_set_contrast', 'esp32cam_set_effect', 'esp32cam_flip', 'esp32cam_sd_init',
      'esp32cam_sd_save_photo',
    ].map(t => [t, (b) => x.comment(`${t} is Arduino-ESP32 camera API (no MicroPython camera driver)`)])),
    ...Object.fromEntries([
      ['esp32cam_init_status', 'False'], ['esp32cam_has_frame', 'False'],
      ['esp32cam_frame_length', '0'], ['esp32cam_frame_width', '0'],
      ['esp32cam_frame_height', '0'], ['esp32cam_sd_card_size', '0'],
    ].map(([t, v]) => [t, () => [v, gen.ORDER_ATOMIC]])),

    // -- Pico / RP2 (MicroPython) ---------------------------------------------
    pico_setup: (b) => x.dedent(x.sc(b, 'DO')),
    pico_cpu_freq: (b) => { x.import('import machine'); return `machine.freq(${num(b.getFieldValue('FREQ'), 133)}000000)\n` },
    pico_get_temp: () => {
      x.import('from machine import ADC')
      x.global(`def _blockly_pico_temp():\n    return ((ADC(4).read_u16() * 3.3 / 65535) - 0.706) / 0.001721`)
      return ['_blockly_pico_temp()', gen.ORDER_ATOMIC]
    },
    pico_reboot: () => { x.import('import machine'); return 'machine.reset()\n' },
    pico_get_free_ram: () => { x.import('import gc'); return ['gc.mem_free()', gen.ORDER_ATOMIC] },
    pico_get_chip_id: () => { x.import('import machine'); return ['machine.unique_id().hex()', gen.ORDER_ATOMIC] },
    pico_led_builtin: (b) => {
      x.import('from machine import Pin')
      x.global('_blockly_pico_led = Pin(25, Pin.OUT)')
      const state = b.getFieldValue('STATE') === 'LOW' || b.getFieldValue('STATE') === '0' ? 0 : 1
      return `_blockly_pico_led.value(${state})\n`
    },
    pico_led_toggle: () => {
      x.import('from machine import Pin')
      x.global('_blockly_pico_led = Pin(25, Pin.OUT)')
      return '_blockly_pico_led.value(not _blockly_pico_led.value())\n'
    },
    pico_analog_read: (b) => {
      x.import('from machine import ADC')
      return [`ADC(${num(b.getFieldValue('PIN'), 26)}).read_u16()`, gen.ORDER_ATOMIC]
    },
    pico_analog_read_voltage: (b) => {
      x.import('from machine import ADC')
      return [`ADC(${num(b.getFieldValue('PIN'), 26)}).read_u16() * 3.3 / 65535`, gen.ORDER_ATOMIC]
    },
    pico_adc_resolution: (b) => x.comment(`MicroPython RP2 ADC is fixed 16-bit (requested ${num(b.getFieldValue('BITS'), 16)} is ignored)`),
    pico_pwm_write: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 25)
      const name = `_blockly_rp_pwm_${pin}`
      x.global(`${name} = PWM(Pin(${pin}))`)
      return `${name}.duty_u16(${x.vc(b, 'VAL', '0')} * 257)\n`
    },
    pico_pwm_freq: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 25)
      const name = `_blockly_rp_pwm_${pin}`
      x.global(`${name} = PWM(Pin(${pin}))`)
      return `${name}.freq(${x.vc(b, 'FREQ', '1000')})\n`
    },
    pico_pwm_range: () => x.comment('MicroPython PWM duty_u16 is fixed 16-bit (no setRange equivalent)'),
    pico_tone: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 25)
      const name = `_blockly_rp_pwm_${pin}`
      x.global(`${name} = PWM(Pin(${pin}))`)
      return `${name}.freq(${x.vc(b, 'FREQ', '440')})\n${name}.duty_u16(32768)\n`
    },
    pico_no_tone: (b) => {
      x.import('from machine import PWM, Pin')
      const pin = num(b.getFieldValue('PIN'), 25)
      const name = `_blockly_rp_pwm_${pin}`
      x.global(`${name} = PWM(Pin(${pin}))`)
      return `${name}.duty_u16(0)\n`
    },
    pico_core1_setup: (b) => {
      x.import('_thread')
      return `def core1_setup():\n${x.sc(b, 'DO')}_thread.start_new_thread(core1_setup, ())\n`
    },
    pico_core1_loop: (b) => {
      x.import('_thread')
      return `def core1_loop():\n    while True:\n${String(x.sc(b, 'DO')).split('\n').map(l => l ? `    ${l}` : l).join('\n')}_thread.start_new_thread(core1_loop, ())\n`
    },
    pico_fifo_push: (b) => {
      x.global('_blockly_core_fifo = []')
      return `_blockly_core_fifo.append(${x.vc(b, 'VAL', '0')})\n`
    },
    pico_fifo_pop: () => {
      x.global('_blockly_core_fifo = []')
      return ['(_blockly_core_fifo.pop(0) if _blockly_core_fifo else 0)', gen.ORDER_ATOMIC]
    },
    pico_fifo_available: () => {
      x.global('_blockly_core_fifo = []')
      return ['len(_blockly_core_fifo)', gen.ORDER_ATOMIC]
    },
    pico_wifi_connect: (b) => {
      const w = wlan()
      const ssid = String(b.getFieldValue('SSID') || 'Wokwi-GUEST').replace(/["']/g, '')
      const pass = String(b.getFieldValue('PASS') || '').replace(/["']/g, '')
      return `${w}.connect('${esc(ssid)}', '${esc(pass)}')\n`
    },
    pico_wifi_soft_ap: (b) => {
      const a = ap()
      const ssid = String(b.getFieldValue('SSID') || 'PICO_AP').replace(/["']/g, '')
      const pass = String(b.getFieldValue('PASS') || '').replace(/["']/g, '')
      return `${a}.config(essid='${esc(ssid)}', password='${esc(pass)}')\n`
    },
    pico_wifi_is_connected: () => [`${wlan()}.isconnected()`, gen.ORDER_ATOMIC],
    pico_wifi_local_ip: () => [`${wlan()}.ifconfig()[0]`, gen.ORDER_ATOMIC],
    pico_wifi_soft_ap_ip: () => [`${ap()}.ifconfig()[0]`, gen.ORDER_ATOMIC],
    pico_wifi_rssi: () => [`${wlan()}.status('rssi')`, gen.ORDER_ATOMIC],
    pico_wifi_mac_address: () => [`${wlan()}.config('mac').hex()`, gen.ORDER_ATOMIC],
    pico_wifi_disconnect: () => `${wlan()}.disconnect()\n`,
  }

  // micro:bit-only blocks must not silently emit micro:bit code on a Pico/ESP32
  // Python board (and vice versa for Pico-only blocks).
  const MB_ONLY = new Set(['clear_screen', 'show_icon', 'show_leds', 'show_number',
    'show_string', 'plot_bar_graph', 'radio_set_group', 'radio_send_number',
    'radio_send_string', 'radio_send_value', 'on_radio_number', 'on_radio_string',
    'on_radio_key_value', 'on_shake', 'gesture_is', 'acceleration', 'rotation',
    'light_level', 'temperature', 'compass_heading', 'button_pressed_bool',
    'digital_pin_is', 'set_accel_range', 'on_button_pressed', 'on_pin_pressed',
    'on_pin_changed'])
  for (const [type, fn] of Object.entries(LEGACY)) {
    gen.forBlock[type] = (b) => {
      if (MB_ONLY.has(type) && !isMB) return x.comment(`${type} is a micro:bit block`)
      return fn(b)
    }
  }
}

// ─── Board/component generators, keyed by block type and language ─────────────
// Each generator returns a source string (statements) or a [code, order] pair
// (reporters), matching Blockly's generator contract.
const BOARD_GENERATORS = {
  // -- Raspberry Pi -----------------------------------------------------------
  pi_setup: {
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      x.import('import time')
      return `${x.setup(`GPIO.setmode(GPIO.${b.getFieldValue('MODE') || 'BCM'})`)}${x.dedent(x.sc(b, 'DO'))}`
    },
    arduino: (b, g, x) => x.comment('Raspberry Pi blocks require a Pi board (Python main file).'),
    assembly: (b, g, x) => x.comment('Raspberry Pi blocks require a Pi board (Python main file).'),
  },
  pi_pin_mode: {
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const pull = b.getFieldValue('PULL') || 'OFF'
      return `GPIO.setup(${b.getFieldValue('PIN')}, GPIO.${b.getFieldValue('DIR') || 'OUT'}, GPIO.PUD_${pull})\n`
    },
    arduino: (b, g, x) => x.comment('GPIO numbering (RPi.GPIO) is Pi-only.'),
    assembly: (b, g, x) => x.comment('GPIO numbering (RPi.GPIO) is Pi-only.'),
  },
  pi_digital_write: {
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const pin = b.getFieldValue('PIN')
      x.setup(`GPIO.setup(${pin}, GPIO.OUT, GPIO.PUD_OFF)`)
      return `GPIO.output(${pin}, GPIO.${b.getFieldValue('STATE') || 'HIGH'})\n`
    },
    arduino: (b, g, x) => x.comment('GPIO.output is RPi.GPIO (Pi Python only).'),
    assembly: (b, g, x) => x.comment('GPIO.output is RPi.GPIO (Pi Python only).'),
  },
  pi_digital_read: {
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const pin = b.getFieldValue('PIN')
      x.setup(`GPIO.setup(${pin}, GPIO.IN, GPIO.PUD_OFF)`)
      return [`GPIO.input(${pin})`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`0 ${x.comment('GPIO.input is Pi-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('GPIO.input is Pi-only')}`, g.ORDER_ATOMIC],
  },
  pi_pwm: {
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const pin = b.getFieldValue('PIN')
      const duty = Number(b.getFieldValue('DUTY')) || 0
      // GPIO.PWM needs setmode() first, so construct it in the setup section
      // (emitted after imports/setmode), not at module global scope.
      x.setup(`_pwm_${pin} = GPIO.PWM(${pin}, 1000)`)
      x.setup(`_pwm_${pin}.start(${duty})`)
      return `_pwm_${pin}.ChangeDutyCycle(${duty})\n`
    },
    arduino: (b, g, x) => `analogWrite(${b.getFieldValue('PIN')}, ${Math.round((Number(b.getFieldValue('DUTY')) || 0) * 255 / 100)});\n`,
    assembly: (b, g, x) => x.comment('PWM has no portable ISA encoding; use a timer block.'),
  },
  pi_sleep: {
    python: (b, g, x) => { x.import('import time'); return `time.sleep(${Number(b.getFieldValue('SEC')) || 0})\n` },
    arduino: (b, g, x) => `delay(${Math.round((Number(b.getFieldValue('SEC')) || 0) * 1000)});\n`,
    assembly: (b, g, x) => x.comment('delay: no portable ISA timer model'),
  },
  pi_print: {
    python: (b, g, x) => `print('${String(b.getFieldValue('TEXT') || '').replace(/'/g, "\\'")}')\n`,
    arduino: (b, g, x) => `Serial.println("${b.getFieldValue('TEXT') || ''}");\n`,
    assembly: (b, g, x) => `${x.data(`${x.label('TXT')}: DB '${b.getFieldValue('TEXT') || ''}$'`)}\n`,
  },

  // -- micro:bit V2 -----------------------------------------------------------
  mb_setup: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      return x.dedent(x.sc(b, 'DO'))
    },
    arduino: (b, g, x) => x.comment('micro:bit blocks require a micro:bit v2 board (Python).'),
    assembly: (b, g, x) => x.comment('micro:bit blocks require a micro:bit v2 board (Python).'),
  },
  mb_display_icon: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      return `display.show(Image.${b.getFieldValue('ICON') || 'HAPPY'})\n`
    },
    arduino: (b, g, x) => x.comment('display.show(Image.*) is micro:bit MicroPython.'),
    assembly: (b, g, x) => x.comment('display.show(Image.*) is micro:bit MicroPython.'),
  },
  mb_display_text: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      return `display.scroll('${String(b.getFieldValue('TEXT') || '').replace(/'/g, "\\'")}')\n`
    },
    arduino: (b, g, x) => x.comment('display.scroll is micro:bit MicroPython.'),
    assembly: (b, g, x) => x.comment('display.scroll is micro:bit MicroPython.'),
  },
  mb_pin_write: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      const pin = String(b.getFieldValue('PIN') || 'P0').toLowerCase()
      return `${pin}.write_digital(${b.getFieldValue('STATE') || '1'})\n`
    },
    arduino: (b, g, x) => x.comment('write_digital is micro:bit MicroPython.'),
    assembly: (b, g, x) => x.comment('write_digital is micro:bit MicroPython.'),
  },
  mb_pin_read: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      const pin = String(b.getFieldValue('PIN') || 'P0').toLowerCase()
      return [`${pin}.read_digital()`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`0 ${x.comment('read_digital is micro:bit-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('read_digital is micro:bit-only')}`, g.ORDER_ATOMIC],
  },
  mb_button: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      return [`button_${String(b.getFieldValue('BTN') || 'A').toLowerCase()}.is_pressed()`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`false ${x.comment('button_a is micro:bit-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('button_a is micro:bit-only')}`, g.ORDER_ATOMIC],
  },
  mb_accel: {
    python: (b, g, x) => {
      x.import('from microbit import *')
      return [`accelerometer.${b.getFieldValue('AXIS') || 'get_x'}()`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`0 ${x.comment('accelerometer is micro:bit-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('accelerometer is micro:bit-only')}`, g.ORDER_ATOMIC],
  },
  mb_sleep: {
    python: (b, g, x) => { x.import('from microbit import *'); return `sleep(${Number(b.getFieldValue('MS')) || 0})\n` },
    arduino: (b, g, x) => `delay(${Number(b.getFieldValue('MS')) || 0});\n`,
    assembly: (b, g, x) => x.comment('sleep(ms): no portable ISA timer model'),
  },

  // -- Retro assembly ---------------------------------------------------------
  retro_print: {
    python: (b, g, x) => `print('${String(b.getFieldValue('TEXT') || '').replace(/'/g, "\\'")}')\n`,
    arduino: (b, g, x) => `Serial.println("${b.getFieldValue('TEXT') || ''}");\n`,
    assembly: (b, g, x) => {
      const fam = g._profileFamily || 'retro_8086'
      const text = String(b.getFieldValue('TEXT') || '').replace(/'/g, '')
      const label = x.label('BLKSTR')
      if (fam === 'retro_8085') {
        const done = x.label('DONE')
        x.data(`${label}: DB '${text}', '$'`)
        return `    LXI H, ${label}\n${label}_L:\n    MOV A, M\n    CPI '$'\n    JZ ${done}\n    OUT 01h\n    INX H\n    JMP ${label}_L\n${done}:\n`
      }
      if (fam === 'retro_8051') {
        const done = x.label('DONE')
        x.data(`${label}: DB '${text}', 0`)
        return `    MOV DPTR, #${label}\n    MOV R1, #00h\n${label}_L:\n    MOV A, R1\n    MOVC A, @A+DPTR\n    JZ ${done}\n    MOV SBUF, A\n    INC R1\n    SJMP ${label}_L\n${done}:\n`
      }
      if (fam === 'retro_6502') {
        const done = x.label('DONE')
        const rows = [...text].map(ch => `    DB '${ch}'`).join('\n    ')
        x.data(`${label}: ${rows}\n    DB 0`)
        return `    LDX #0\n${label}_L:\n    LDA ${label},X\n    BEQ ${done}\n    STA $01\n    INX\n    JMP ${label}_L\n${done}:\n`
      }
      if (fam === 'retro_z80') {
        // The bundled Z80 assembler has no forward label refs: unroll OUT.
        return [...text].map(ch => `    LD A, '${ch}'\n    OUT (1), A\n`).join('')
      }
      if (fam === 'retro_rv32') {
        // Precise skip: the rv32 console is the ECALL write semihosting path
        // (a7=64), not a GPIO/UART model — there is no OUT port to target, so
        // keep the honest comment instead of emitting an unassemblable string.
        return x.comment(`rv32 print '${text}' needs ECALL write semihosting (a7=64); no GPIO UART model`)
      }
      x.data(`${label}: DB '${text}$'`)
      return `    MOV AH, 09h\n    MOV DX, OFFSET ${label}\n    INT 21h\n`
    },
  },
  retro_out: {
    python: (b, g, x) => `print(chr(${Number(b.getFieldValue('VALUE')) || 0}), end='')\n`,
    arduino: (b, g, x) => `Serial.write(${Number(b.getFieldValue('VALUE')) || 0});\n`,
    assembly: (b, g, x) => {
      const fam = g._profileFamily || 'retro_8086'
      const val = Number(b.getFieldValue('VALUE')) || 0
      const port = Number(b.getFieldValue('PORT')) || 1
      // The bundled 8085 assembler expects two hex digits (e.g. 01h).
      const hx = (n) => `${n.toString(16).toUpperCase().padStart(2, '0')}h`
      if (fam === 'retro_8085') return `    MVI A, ${hx(val)}\n    OUT ${hx(port)}\n`
      if (fam === 'retro_8051') return `    MOV A, #${hx(val)}\n    MOV SBUF, A\n`
      if (fam === 'retro_6502') return `    LDA #${hx(val)}\n    STA $${port.toString(16).padStart(2, '0')}\n`
      if (fam === 'retro_z80') return `    LD A, ${hx(val)}\n    OUT (${port}), A\n`
      if (fam === 'retro_rv32') return `    ADDI a0, x0, ${val}\n    ADDI a7, x0, 64\n    ECALL\n`
      return `    MOV DX, ${port}\n    MOV AL, ${val}\n    OUT DX, AL\n`
    },
  },
  retro_halt: {
    python: (b, g, x) => 'raise SystemExit(0)\n',
    arduino: (b, g, x) => 'while (true) {}\n',
    assembly: (b, g, x) => {
      const fam = g._profileFamily || 'retro_8086'
      if (fam === 'retro_8085') return '    HLT\n'
      if (fam === 'retro_8051') return '    SJMP $\n'
      if (fam === 'retro_6502') return '    BRK\n'
      if (fam === 'retro_z80') return '    HALT\n'
      if (fam === 'retro_rv32') return '    ADDI a7, x0, 93\n    ECALL\n'
      return '    MOV AH, 4Ch\n    INT 21h\n'
    },
  },

  // -- STM32 ------------------------------------------------------------------
  stm32_setup: {
    arduino: (b, g, x) => `Serial.begin(115200);\n${x.sc(b, 'DO')}`,
    python: (b, g, x) => x.dedent(x.sc(b, 'DO')),
    assembly: (b, g, x) => x.dedent(x.sc(b, 'DO')),
  },
  stm32_pin_mode: {
    arduino: (b, g, x) => `pinMode(${b.getFieldValue('PIN')}, ${b.getFieldValue('MODE')});\n`,
    python: (b, g, x) => x.comment('Use machine.Pin on MicroPython boards.'),
    assembly: (b, g, x) => x.comment('Use the STM32 register helper.'),
  },
  stm32_digital_write: {
    arduino: (b, g, x) => `digitalWrite(${b.getFieldValue('PIN')}, ${b.getFieldValue('STATE')});\n`,
    python: (b, g, x) => x.comment('Use machine.Pin.value().'),
    assembly: (b, g, x) => x.comment('Use the STM32 ODR register.'),
  },
  stm32_digital_read: {
    arduino: (b, g, x) => [`digitalRead(${b.getFieldValue('PIN')})`, g.ORDER_ATOMIC],
    python: (b, g, x) => [`0 ${x.comment('Use machine.Pin.value()')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('Use the STM32 IDR register')}`, g.ORDER_ATOMIC],
  },
  stm32_usart_print: {
    arduino: (b, g, x) => `Serial.println("${String(b.getFieldValue('TEXT') || '').replace(/"/g, '\\"')}");\n`,
    python: (b, g, x) => `print('${b.getFieldValue('TEXT') || ''}')\n`,
    assembly: (b, g, x) => x.comment('UART print needs a board-specific routine.'),
  },
  stm32_analog_write: {
    arduino: (b, g, x) => `analogWrite(${b.getFieldValue('PIN')}, ${b.getFieldValue('VALUE')});\n`,
    python: (b, g, x) => x.comment('Use machine.PWM on MicroPython boards.'),
    assembly: (b, g, x) => x.comment('Use the STM32 timer registers.'),
  },

  // -- ESP32 variants / Pico variants ----------------------------------------
  esp32v_setup: {
    arduino: (b, g, x) => `Serial.begin(115200);\n${x.sc(b, 'DO')}`,
    python: (b, g, x) => x.dedent(x.sc(b, 'DO')),
    assembly: (b, g, x) => x.dedent(x.sc(b, 'DO')),
  },
  esp32v_chip_info: {
    arduino: (b, g, x) => 'Serial.print("CHIP:");\nSerial.print(ESP.getChipModel());\nSerial.print(" REV:");\nSerial.println(ESP.getChipRevision());\n',
    python: (b, g, x) => x.comment('ESP.getChipModel is Arduino-ESP32.'),
    assembly: (b, g, x) => x.comment('ESP.getChipModel is Arduino-ESP32.'),
  },
  esp32v_gpio: {
    arduino: (b, g, x) => `pinMode(${b.getFieldValue('PIN')}, OUTPUT);\ndigitalWrite(${b.getFieldValue('PIN')}, ${b.getFieldValue('STATE')});\n`,
    python: (b, g, x) => x.comment('Use machine.Pin on MicroPython boards.'),
    assembly: (b, g, x) => x.comment('Use the ESP32 GPIO registers.'),
  },
  picov_setup: {
    arduino: (b, g, x) => `Serial.begin(115200);\n${x.sc(b, 'DO')}`,
    python: (b, g, x) => x.dedent(x.sc(b, 'DO')),
    assembly: (b, g, x) => x.dedent(x.sc(b, 'DO')),
  },
  picov_chip_info: {
    arduino: (b, g, x) => 'Serial.print("CHIP_ID:");\nSerial.println(String(rp2040.getChipID(), HEX));\n',
    python: (b, g, x) => x.comment('rp2040.getChipID is arduino-pico.'),
    assembly: (b, g, x) => x.comment('rp2040.getChipID is arduino-pico.'),
  },
  picov_gpio: {
    arduino: (b, g, x) => `pinMode(${b.getFieldValue('PIN')}, OUTPUT);\ndigitalWrite(${b.getFieldValue('PIN')}, ${b.getFieldValue('STATE')});\n`,
    python: (b, g, x) => x.comment('Use machine.Pin on MicroPython boards.'),
    assembly: (b, g, x) => x.comment('Use the RP2040 SIO registers.'),
  },

  // -- I2C peripherals --------------------------------------------------------
  ads1115_read: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <Adafruit_ADS1X15.h>')
      const ch = b.getFieldValue('CH') || '0'
      x.global('Adafruit_ADS1115 ads;')
      x.setup('ads.begin();')
      return [`ads.readADC_SingleEnded(${ch})`, g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from smbus2 import SMBus')
      x.global('_ads1115_i2c = SMBus(1)')
      return [`_ads1115_i2c.read_byte_data(0x48, 0x00) << 8 | _ads1115_i2c.read_byte_data(0x48, 0x01)`, g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('ADS1115 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  sht31_read: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <Adafruit_SHT31.h>')
      x.global('Adafruit_SHT31 sht31;')
      x.setup('sht31.begin(0x44);')
      return ['sht31.readTemperature()', g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from adafruit_sht31d import SHT31D')
      x.global('_sht31 = SHT31D(address=0x44)')
      return ['_sht31.temperature', g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('SHT31 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  sht31_humidity: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <Adafruit_SHT31.h>')
      x.global('Adafruit_SHT31 sht31;')
      x.setup('sht31.begin(0x44);')
      return ['sht31.readHumidity()', g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from adafruit_sht31d import SHT31D')
      x.global('_sht31 = SHT31D(address=0x44)')
      return ['_sht31.relative_humidity', g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('SHT31 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  bh1750_read: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <BH1750.h>')
      x.global('BH1750 lightMeter;')
      x.setup('lightMeter.begin();')
      return ['lightMeter.readLightLevel()', g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from bh1750 import BH1750')
      x.global('_bh1750 = BH1750(address=0x23)')
      return ['_bh1750.lux', g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('BH1750 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  ina219_read: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <Adafruit_INA219.h>')
      x.global('Adafruit_INA219 ina219;')
      x.setup('ina219.begin();')
      return ['ina219.getBusVoltage_V()', g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from ina219 import INA219')
      x.global('_ina219 = INA219(addr=0x40)')
      return ['_ina219.bus_voltage', g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('INA219 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  ds3231_read: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      x.include('#include <RTClib.h>')
      x.global('RTC_DS3231 rtc;')
      x.setup('rtc.begin();')
      return ['rtc.now().unixtime()', g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('from DS1307 import DS1307')
      x.global('_ds3231 = DS1307(address=0x68)')
      return ['_ds3231.read_datetime()', g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('DS3231 needs an I2C host bridge')}`, g.ORDER_ATOMIC],
  },
  mcp23017_write: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      const reg = b.getFieldValue('PORT') || '0x12'
      return `Wire.beginTransmission(0x20);\nWire.write(${reg});\nWire.write(${b.getFieldValue('VALUE')});\nWire.endTransmission();\n`
    },
    python: (b, g, x) => {
      x.import('from smbus2 import SMBus')
      x.global('_mcp23017_i2c = SMBus(1)')
      return `_mcp23017_i2c.write_byte_data(0x20, ${b.getFieldValue('PORT') || '0x12'}, ${b.getFieldValue('VALUE')})\n`
    },
    assembly: (b, g, x) => x.comment('MCP23017 needs an I2C host bridge.'),
  },
  pcf8574_write: {
    arduino: (b, g, x) => {
      x.include('#include <Wire.h>')
      return `Wire.beginTransmission(0x20);\nWire.write(${b.getFieldValue('VALUE')});\nWire.endTransmission();\n`
    },
    python: (b, g, x) => {
      x.import('from smbus2 import SMBus')
      x.global('_pcf8574_i2c = SMBus(1)')
      return `_pcf8574_i2c.write_byte(0x20, ${b.getFieldValue('VALUE')})\n`
    },
    assembly: (b, g, x) => x.comment('PCF8574 needs an I2C host bridge.'),
  },

  // -- SPI peripherals --------------------------------------------------------
  mcp3008_read: {
    arduino: (b, g, x) => {
      x.include('#include <SPI.h>')
      x.global(`static int _mcp3008_read(int ch) {
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  SPI.transfer(0x01);
  int hi = SPI.transfer(0x80 | (ch << 4));
  int lo = SPI.transfer(0x00);
  SPI.endTransaction();
  return ((hi & 0x03) << 8) | lo;
}`)
      x.setup('SPI.begin();')
      return [`_mcp3008_read(${Number(b.getFieldValue('CH')) || 0})`, g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('import spidev')
      x.global('_mcp3008_spi = spidev.SpiDev(); _mcp3008_spi.open(0, 0)')
      x.global(`def _mcp3008_read(ch):
    r = _mcp3008_spi.xfer2([0x01, 0x80 | (ch << 4), 0x00])
    return ((r[1] & 0x03) << 8) | r[2]`)
      return [`_mcp3008_read(${Number(b.getFieldValue('CH')) || 0})`, g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('MCP3008 needs an SPI host bridge')}`, g.ORDER_ATOMIC],
  },
  st7735_init: {
    arduino: (b, g, x) => {
      x.include('#include <Adafruit_GFX.h>')
      x.include('#include <Adafruit_ST7735.h>')
      x.global('Adafruit_ST7735 tft = Adafruit_ST7735(10, 9, 8);')
      return 'tft.initR(INITR_BLACKTAB);\ntft.fillScreen(ST77XX_BLACK);\n'
    },
    python: (b, g, x) => {
      x.import('import spidev')
      x.global('_st7735_spi = spidev.SpiDev(); _st7735_spi.open(0, 0)')
      return '_st7735_spi.xfer2([0x11])\n' // SLPOUT
    },
    assembly: (b, g, x) => x.comment('ST7735 needs an SPI host bridge.'),
  },
  st7735_text: {
    arduino: (b, g, x) => {
      x.include('#include <Adafruit_GFX.h>')
      x.include('#include <Adafruit_ST7735.h>')
      x.global('Adafruit_ST7735 tft = Adafruit_ST7735(10, 9, 8);')
      return `tft.print("${String(b.getFieldValue('TEXT') || '').replace(/"/g, '\\"')}");\n`
    },
    python: (b, g, x) => {
      x.import('import spidev')
      x.global('_st7735_spi = spidev.SpiDev(); _st7735_spi.open(0, 0)')
      const bytes = [...String(b.getFieldValue('TEXT') || '')].map(c => `0x${c.charCodeAt(0).toString(16).toUpperCase()}`).join(', ')
      return `_st7735_spi.xfer2([0x02, 0x00, 0x00]);\n_st7735_spi.xfer2([${bytes || '0x20'}])\n`
    },
    assembly: (b, g, x) => x.comment('ST7735 needs an SPI host bridge.'),
  },

  // -- Motor / logic peripherals ---------------------------------------------
  uln2003_step: {
    arduino: (b, g, x) => {
      const steps = Number(b.getFieldValue('STEPS')) || 1
      const dir = Number(b.getFieldValue('DIR')) || 1
      const pins = [8, 9, 10, 11]
      const seq = [[1, 0, 0, 0], [1, 1, 0, 0], [0, 1, 0, 0], [0, 1, 1, 0],
        [0, 0, 1, 0], [0, 0, 1, 1], [0, 0, 0, 1], [1, 0, 0, 1]]
      x.global('int _uln2003_phase = 0;')
      return `for (int _s = 0; _s < ${steps}; _s++) {\n  _uln2003_phase = (_uln2003_phase + ${dir} + 8) % 8;\n  static const int _seq[8][4] = {${seq.map(s => `{${s.join(',')}}`).join(',')}};\n  for (int _p = 0; _p < 4; _p++) digitalWrite(${pins[_p]}, _seq[_uln2003_phase][_p]);\n  delay(2);\n}\n`
    },
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      x.import('import time')
      const steps = Number(b.getFieldValue('STEPS')) || 1
      const dir = Number(b.getFieldValue('DIR')) || 1
      x.global('_uln2003_phase = 0')
      for (const p of [8, 9, 10, 11]) x.setup(`GPIO.setup(${p}, GPIO.OUT)`)
      return `global _uln2003_phase\nfor _s in range(${steps}):\n    _uln2003_phase = (_uln2003_phase + ${dir}) % 8\n    _seq = [(1,0,0,0),(1,1,0,0),(0,1,0,0),(0,1,1,0),(0,0,1,0),(0,0,1,1),(0,0,0,1),(1,0,0,1)]\n    for _p, _pin in enumerate((8, 9, 10, 11)):\n        GPIO.output(_pin, GPIO.HIGH if _seq[_uln2003_phase][_p] else GPIO.LOW)\n    time.sleep(0.002)\n`
    },
    assembly: (b, g, x) => x.comment('ULN2003 stepping needs GPIO driver routines.'),
  },
  tb6612fng_drive: {
    arduino: (b, g, x) => {
      const motor = b.getFieldValue('MOTOR') === 'B'
      const in1 = motor ? 7 : 4
      const in2 = motor ? 6 : 5
      const pwm = motor ? 3 : 9
      return `digitalWrite(8, HIGH);  // STBY\ndigitalWrite(${in1}, HIGH);\ndigitalWrite(${in2}, LOW);\nanalogWrite(${pwm}, ${b.getFieldValue('SPEED')});\n`
    },
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const motor = b.getFieldValue('MOTOR') === 'B'
      const in1 = motor ? 20 : 19
      const in2 = motor ? 21 : 26
      const pwm = motor ? 13 : 18
      for (const pin of [in1, in2, pwm, 8]) x.setup(`GPIO.setup(${pin}, GPIO.OUT)`)
      x.setup(`GPIO.output(8, GPIO.HIGH)  # STBY`)
      x.setup(`_tb_pwm_${motor ? 'b' : 'a'} = GPIO.PWM(${pwm}, 1000)`)
      x.setup(`_tb_pwm_${motor ? 'b' : 'a'}.start(${b.getFieldValue('SPEED')} / 255 * 100)`)
      return `GPIO.output(${in1}, GPIO.HIGH)\nGPIO.output(${in2}, GPIO.LOW)\n`
    },
    assembly: (b, g, x) => x.comment('TB6612FNG needs GPIO/PWM driver routines.'),
  },
  ttp223_touched: {
    arduino: (b, g, x) => {
      const pin = b.getFieldValue('PIN')
      x.setup(`pinMode(${pin}, INPUT);`)
      return [`digitalRead(${pin})`, g.ORDER_ATOMIC]
    },
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const pin = b.getFieldValue('PIN')
      x.setup(`GPIO.setup(${pin}, GPIO.IN, GPIO.PUD_DOWN)`)
      return [`GPIO.input(${pin})`, g.ORDER_ATOMIC]
    },
    assembly: (b, g, x) => [`0 ${x.comment('TTP223 needs a GPIO input routine')}`, g.ORDER_ATOMIC],
  },
  hc138_decode: {
    arduino: (b, g, x) => {
      const v = Number(b.getFieldValue('VALUE')) || 0
      const pins = [b.getFieldValue('PIN_A'), b.getFieldValue('PIN_B'), b.getFieldValue('PIN_C')]
      for (const p of pins) x.setup(`pinMode(${p}, OUTPUT);`)
      return [0, 1, 2].map((bit, i) => `digitalWrite(${pins[i]}, ${(v >> bit) & 1});\n`).join('')
    },
    python: (b, g, x) => {
      x.import('import RPi.GPIO as GPIO')
      const v = Number(b.getFieldValue('VALUE')) || 0
      const pins = [b.getFieldValue('PIN_A'), b.getFieldValue('PIN_B'), b.getFieldValue('PIN_C')]
      for (const p of pins) x.setup(`GPIO.setup(${p}, GPIO.OUT)`)
      return [0, 1, 2].map((bit, i) =>
        `GPIO.output(${pins[i]}, GPIO.HIGH if ${(v >> bit) & 1} else GPIO.LOW)\n`).join('')
    },
    assembly: (b, g, x) => x.comment('74HC138 needs GPIO output routines.'),
  },

  // -- MicroPython machine.Pin (Pico / ESP32 env=micropython) -----------------
  mp_pin_out: {
    python: (b, g, x) => {
      x.import('from machine import Pin')
      const pin = String(b.getFieldValue('PIN') || '25')
      const name = `_mp_pin_${pin}`
      x.global(`${name} = Pin(${pin}, Pin.OUT)`)
      return `${name}.value(${b.getFieldValue('STATE') || '1'})\n`
    },
    arduino: (b, g, x) => x.comment('machine.Pin is MicroPython-only (use env=micropython).'),
    assembly: (b, g, x) => x.comment('machine.Pin is MicroPython-only.'),
  },
  mp_pin_in: {
    python: (b, g, x) => {
      x.import('from machine import Pin')
      const pin = String(b.getFieldValue('PIN') || '25')
      const name = `_mp_pin_${pin}_in`
      x.global(`${name} = Pin(${pin}, Pin.IN)`)
      return [`${name}.value()`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`0 ${x.comment('machine.Pin is MicroPython-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('machine.Pin is MicroPython-only')}`, g.ORDER_ATOMIC],
  },
  mp_pin_toggle: {
    python: (b, g, x) => {
      x.import('from machine import Pin')
      const pin = String(b.getFieldValue('PIN') || '25')
      const name = `_mp_pin_${pin}`
      x.global(`${name} = Pin(${pin}, Pin.OUT)`)
      return `${name}.value(not ${name}.value())\n`
    },
    arduino: (b, g, x) => x.comment('machine.Pin is MicroPython-only.'),
    assembly: (b, g, x) => x.comment('machine.Pin is MicroPython-only.'),
  },
  mp_print: {
    python: (b, g, x) => `print('${String(b.getFieldValue('TEXT') || '').replace(/'/g, "\\'")}')\n`,
    arduino: (b, g, x) => `Serial.println("${b.getFieldValue('TEXT') || ''}");\n`,
    assembly: (b, g, x) => x.comment('Use retro_print for assembly.'),
  },
  mp_sleep: {
    python: (b, g, x) => { x.import('import time'); return `time.sleep(${Number(b.getFieldValue('SEC')) || 0})\n` },
    arduino: (b, g, x) => `delay(${Math.round((Number(b.getFieldValue('SEC')) || 0) * 1000)});\n`,
    assembly: (b, g, x) => x.comment('delay: no portable ISA timer model'),
  },

  // -- Pi Linux shell (rp4b / sbc-emu) --------------------------------------
  // rp4b's "code" is typed into the guest UART: these emit BusyBox commands
  // matching tests/e2e/sbcemu-components.spec.js (GPIO base 512 + BCM).
  pi_shell_cmd: {
    python: (b, g, x) => `${String(b.getFieldValue('CMD') || '').trim()}\n`,
    arduino: (b, g, x) => x.comment('Pi shell blocks require an rp4b Linux board.'),
    assembly: (b, g, x) => x.comment('Pi shell blocks require an rp4b Linux board.'),
  },
  pi_shell_print: {
    python: (b, g, x) => `echo ${String(b.getFieldValue('TEXT') || '').replace(/'/g, '')} > /dev/ttyAMA0\n`,
    arduino: (b, g, x) => x.comment('Pi shell blocks require an rp4b Linux board.'),
    assembly: (b, g, x) => x.comment('Pi shell blocks require an rp4b Linux board.'),
  },
  pi_gpio_write: {
    python: (b, g, x) => {
      const gpio = 512 + (Number(b.getFieldValue('PIN')) || 0)
      const base = `/sys/class/gpio/gpio${gpio}`
      x.setup(`echo ${gpio} > /sys/class/gpio/export 2>/dev/null`)
      x.setup(`echo out > ${base}/direction`)
      return `echo ${b.getFieldValue('STATE') || '1'} > ${base}/value\n`
    },
    arduino: (b, g, x) => x.comment('sysfs GPIO is Linux-only (rp4b).'),
    assembly: (b, g, x) => x.comment('sysfs GPIO is Linux-only (rp4b).'),
  },
  pi_gpio_read: {
    python: (b, g, x) => {
      const gpio = 512 + (Number(b.getFieldValue('PIN')) || 0)
      const base = `/sys/class/gpio/gpio${gpio}`
      x.setup(`echo ${gpio} > /sys/class/gpio/export 2>/dev/null`)
      x.setup(`echo in > ${base}/direction`)
      return [`$(cat ${base}/value)`, g.ORDER_ATOMIC]
    },
    arduino: (b, g, x) => [`0 ${x.comment('sysfs GPIO is Linux-only')}`, g.ORDER_ATOMIC],
    assembly: (b, g, x) => [`0 ${x.comment('sysfs GPIO is Linux-only')}`, g.ORDER_ATOMIC],
  },
  pi_i2c_write: {
    python: (b, g, x) => {
      const addr = String(b.getFieldValue('ADDR') || '').replace(/[^0-9a-fA-F]/g, '')
      const bytes = String(b.getFieldValue('BYTES') || '').replace(/[^0-9a-fA-F\s]/g, '').trim()
      return `/bin/guestbus i2cw ${addr || '3c'}${bytes ? ` ${bytes}` : ''}\n`
    },
    arduino: (b, g, x) => x.comment('guestbus is the rp4b Linux I2C helper.'),
    assembly: (b, g, x) => x.comment('guestbus is the rp4b Linux I2C helper.'),
  },
  pi_i2c_read: {
    python: (b, g, x) => {
      const addr = String(b.getFieldValue('ADDR') || '').replace(/[^0-9a-fA-F]/g, '')
      const reg = String(b.getFieldValue('REG') || '').replace(/[^0-9a-fA-F]/g, '')
      const len = Number(b.getFieldValue('LEN')) || 1
      return `/bin/guestbus i2cr ${addr || '68'} ${reg || '00'} ${len}\n`
    },
    arduino: (b, g, x) => x.comment('guestbus is the rp4b Linux I2C helper.'),
    assembly: (b, g, x) => x.comment('guestbus is the rp4b Linux I2C helper.'),
  },
  pi_spi_write: {
    python: (b, g, x) => {
      const bytes = String(b.getFieldValue('BYTES') || '').replace(/[^0-9a-fA-F\s]/g, '').trim()
      return `/bin/guestbus spiw ${bytes || '00'}\n`
    },
    arduino: (b, g, x) => x.comment('guestbus is the rp4b Linux SPI helper.'),
    assembly: (b, g, x) => x.comment('guestbus is the rp4b Linux SPI helper.'),
  },
}

/** Attach board/component generators to an existing generator instance. */
export function registerBoardGenerators(gen, language, profile = {}) {
  gen._profileFamily = profile.family || ''
  if (!gen._boardIncludes) resetBoardGenState(gen)
  const x = makeCtx(gen, language)
  for (const [type, impls] of Object.entries(BOARD_GENERATORS)) {
    const fn = impls[language] || impls.arduino
    gen.forBlock[type] = b => fn(b, gen, x)
  }
}

/** Build a fresh generator for a Python or assembly board. */
export function buildBoardGenerator(B, language, profile = {}) {
  const gen = new B.Generator(language === 'python' ? 'Python' : 'Assembly')
  gen.ORDER_ATOMIC = 0; gen.ORDER_ADDITION = 11; gen.ORDER_RELATIONAL = 9
  gen.ORDER_EQUALITY = 8; gen.ORDER_LOGICAL_NOT = 6
  gen.ORDER_LOGICAL_AND = 5; gen.ORDER_LOGICAL_OR = 4; gen.ORDER_NONE = 99
  gen.INDENT = '    '
  gen.usedPins = new Map()
  gen.scrub_ = (block, code, opt) => {
    const nxt = block.nextConnection && block.nextConnection.targetBlock()
    return nxt && !opt ? code + gen.blockToCode(nxt) : code
  }
  resetBoardGenState(gen)
  registerCommonGenerators(gen, language)
  if (language === 'python') registerLegacyPythonGenerators(gen, profile)
  registerBoardGenerators(gen, language, profile)
  return gen
}

// ─── Code assemblers ───────────────────────────────────────────────────────────
const PY_SETUP_BLOCKS = new Set([
  'on_start', 'setup_runs_once', 'pi_setup', 'mb_setup', 'stm32_setup',
  'esp32v_setup', 'picov_setup',
])

function topLevelBlocks(ws) {
  const setup = [], loop = [], extras = []
  ws.getTopBlocks(true).forEach(b => {
    if (PY_SETUP_BLOCKS.has(b.type)) setup.push(b)
    else if (b.type === 'forever') loop.push(b)
    else extras.push(b)
  })
  return { setup, loop, extras }
}

function assemblePython(gen, profile, blocks) {
  const emit = (list) => list.map(b => {
    try {
      const code = gen.blockToCode(b)
      return Array.isArray(code) ? '' : (code || '')
    } catch (err) {
      console.warn('[Blockly] python generator failed for', b.type, err)
      return `# generator error: ${b.type}\n`
    }
  }).join('')
  const body = emit(blocks.setup) + emit(blocks.loop) + emit(blocks.extras)
  const imports = [...gen._boardImports || []].join('\n')
  const globals = [...gen._boardPyGlobals || []].join('\n')
  const setupLines = [...gen._boardSetup || []].join('\n')
  const head = profile.shell
    ? `#!/bin/sh\n# Generated by OpenHW Studio Block Editor — Pi Linux shell (rp4b)\n`
    : `# Generated by OpenHW Studio Block Editor — Python (${profile.family || profile.boardKind})\n`
  const parts = [head]
  if (imports) parts.push(imports + '\n')
  if (globals) parts.push(globals + '\n')
  if (setupLines) parts.push(setupLines + '\n')
  parts.push(body || 'pass\n')
  return parts.join('\n')
}

function asmPrologue(family) {
  if (family === 'retro_8086' || family === 'retro_8088' || family === 'retro') return '    ORG 100h\n'
  return '    ORG 0\n'
}
function asmEpilogue(family) {
  if (family === 'retro_6502') return '    END\n'
  return '    END\n'
}

function assembleAssembly(gen, profile, blocks) {
  const emit = (list) => list.map(b => {
    try {
      const code = gen.blockToCode(b)
      return Array.isArray(code) ? '' : (code || '')
    } catch (err) {
      console.warn('[Blockly] asm generator failed for', b.type, err)
      return `; generator error: ${b.type}\n`
    }
  }).join('')
  const body = emit(blocks.setup) + emit(blocks.loop) + emit(blocks.extras)
  const data = (gen._boardData || []).join('\n')
  const head = `; Generated by OpenHW Studio Block Editor — Assembly (${profile.family || 'retro'})\n`
  return `${head}${asmPrologue(profile.family)}${body}${data ? `\n${data}\n` : ''}${asmEpilogue(profile.family)}`
}

/** Generate source for a Python or assembly board from the live workspace. */
export function generateBoardCode(gen, ws, profile) {
  if (!ws || (ws.getAllBlocks && ws.getAllBlocks(false).length === 0)) return ''
  if (typeof gen.init === 'function') gen.init(ws)
  resetBoardGenState(gen)
  gen._profileFamily = profile.family || ''
  const blocks = topLevelBlocks(ws)
  return profile.language === 'python'
    ? assemblePython(gen, profile, blocks)
    : assembleAssembly(gen, profile, blocks)
}

/** Categories that should be visible for a board (additive to the core set). */
export function boardCategoriesFor(profile) {
  return BOARD_CATEGORIES.filter(c => profile.categories.includes(c.id))
}

export default {
  BOARD_CATEGORIES,
  BOARD_SUB_CATEGORIES,
  BOARD_CATEGORY_BLOCKS,
  BOARD_BLOCK_DEFS,
  BOARD_HAT_TYPES,
  BOARD_VALUE_TYPES,
  getBoardBlockProfile,
  registerBoardGenerators,
  buildBoardGenerator,
  generateBoardCode,
  resetBoardGenState,
  boardCategoriesFor,
}
