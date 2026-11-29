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

// ─── Categories ────────────────────────────────────────────────────────────────
export const BOARD_CATEGORIES = Object.freeze([
  { id: 'pi', label: 'Raspberry Pi', color: PI },
  { id: 'microbit', label: 'micro:bit V2', color: MB },
  { id: 'retro', label: 'Retro ASM', color: RETRO },
  { id: 'stm32', label: 'STM32', color: STM },
  { id: 'esp32v', label: 'ESP32 Variants', color: ESPV },
  { id: 'picov', label: 'Pico Variants', color: PICOV },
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
  const def = resolveBoardLanguage(boardKind, options)
  const family = String(def.family?.family || '')
  const raw = String(boardKind || '').toLowerCase()
  const categories = ['peripherals']

  if (def.language === 'python') {
    if (family.startsWith('pi') || /^pi[345]$/.test(family) || /pi3|pi4|pi5|rp4a|rp4b/.test(raw)) {
      categories.unshift('pi')
    } else if (family === 'microbit_v2' || raw.includes('microbit')) {
      categories.unshift('microbit')
    }
  } else if (def.language === 'assembly') {
    categories.unshift('retro')
  } else {
    if (/stm32/.test(family) || raw.includes('stm32')) categories.unshift('stm32')
    if (/esp32/.test(family) || raw.includes('esp32')) categories.unshift('esp32v')
    if (/pico|rp2040|rp2350/.test(family) || raw.includes('pico') || raw.includes('rp2')) {
      categories.unshift('picov')
    }
  }

  return {
    boardKind: String(boardKind || ''),
    language: def.language,
    family,
    extension: def.extension,
    categories,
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

// ─── Common generators for the non-Arduino languages ──────────────────────────
function registerCommonGenerators(gen, language) {
  const x = makeCtx(gen, language)
  const isPy = language === 'python'
  const pyImportTime = () => { if (isPy) x.import('import time') }

  gen.forBlock['setup_runs_once'] = b => x.dedent(x.sc(b, 'DO'))
  gen.forBlock['on_start'] = b => x.dedent(x.sc(b, 'DO'))

  gen.forBlock['forever'] = b => {
    if (isPy) return `while True:\n${x.sc(b, 'DO')}`
    const label = x.label('LOOP')
    return `${label}:\n${x.sc(b, 'DO')}    JMP ${label}\n`
  }
  gen.forBlock['repeat_times'] = b =>
    isPy
      ? `for _i in range(${x.vc(b, 'TIMES', '1')}):\n${x.sc(b, 'DO')}`
      : `${x.sc(b, 'DO')}`
  gen.forBlock['repeat_while'] = b =>
    isPy
      ? `while ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}`
      : `${x.sc(b, 'DO')}`
  gen.forBlock['if_then'] = b =>
    isPy
      ? `if ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}`
      : `${x.comment('if not translatable to this ISA; body emitted')}${x.sc(b, 'DO')}`
  gen.forBlock['if_then_else'] = b =>
    isPy
      ? `if ${x.vc(b, 'COND', 'False')}:\n${x.sc(b, 'DO')}else:\n${x.sc(b, 'ELSE')}`
      : `${x.comment('if/else not translatable to this ISA; both bodies emitted')}${x.sc(b, 'DO')}${x.sc(b, 'ELSE')}`
  gen.forBlock['loop_with_for'] = b => {
    if (!isPy) return x.sc(b, 'DO')
    const name = String(b.getFieldValue('VAR') || 'i').replace(/[^A-Za-z0-9_]/g, '_')
    const from = x.vc(b, 'FROM', '1')
    const to = x.vc(b, 'TO', '10')
    const by = b.getFieldValue('BY') || '1'
    return `for ${name} in range(${from}, ${to} + 1, ${by}):\n${x.sc(b, 'DO')}`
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
  gen.forBlock['math_arithmetic_openhw'] = b =>
    [`(${x.vc(b, 'A', '0')} ${OPS[b.getFieldValue('OP')] || '+'} ${x.vc(b, 'B', '0')})`, gen.ORDER_ADDITION]
  const CMP = { EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' }
  gen.forBlock['math_compare'] = b =>
    [`(${x.vc(b, 'A', '0')} ${CMP[b.getFieldValue('OP')] || '=='} ${x.vc(b, 'B', '0')})`, gen.ORDER_RELATIONAL]
  gen.forBlock['logic_boolean'] = b => [b.getFieldValue('BOOL') === 'TRUE' ? 'True' : 'False', gen.ORDER_ATOMIC]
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
        return x.comment(`print '${text}' via semihosting (rv32 GPIO model absent)`)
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
  const head = `# Generated by OpenHW Studio Block Editor — Python (${profile.family || profile.boardKind})\n`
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
