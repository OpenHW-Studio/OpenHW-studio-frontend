import { describe, it, expect } from 'vitest';
import {
  BOARD_CATEGORIES,
  BOARD_CATEGORY_BLOCKS,
  BOARD_SUB_CATEGORIES,
  BOARD_BLOCK_DEFS,
  BOARD_HAT_TYPES,
  BOARD_VALUE_TYPES,
  BOARD_STATEMENT_TYPES,
  getBoardBlockProfile,
  buildBoardGenerator,
  generateBoardCode,
  resetBoardGenState,
  boardCategoriesFor,
} from '../../../src/components/blocklyBoardSupport.js';
import { buildGenerator } from '../../../src/components/BlocklyEditor.jsx';

// Mirrors Blockly.Generator's contract closely enough to exercise the real
// generator functions without a browser or CDN scripts.
class MockGenerator {
  constructor(name) {
    this.name = name;
    this.forBlock = {};
    this.INDENT = '    ';
    this.ORDER_ATOMIC = 0;
    this.ORDER_ADDITION = 11;
    this.ORDER_RELATIONAL = 9;
    this.ORDER_EQUALITY = 8;
    this.ORDER_LOGICAL_NOT = 6;
    this.ORDER_LOGICAL_AND = 5;
    this.ORDER_LOGICAL_OR = 4;
    this.ORDER_NONE = 99;
    this.usedPins = new Map();
  }
  valueToCode(block, name) {
    const val = block._values?.[name];
    return val !== undefined ? String(val) : '';
  }
  statementToCode(block, name) {
    return block._statements?.[name] || '';
  }
  scrub_(block, code, opt) {
    const nxt = block.nextConnection?.targetBlock?.();
    return nxt && !opt ? code + this.blockToCode(nxt) : code;
  }
  blockToCode(block) {
    const fn = this.forBlock[block.type];
    if (!fn) return '';
    const code = fn.call(this, block);
    return this.scrub_(block, code);
  }
}

const block = (type, fields = {}, statements = {}, next = null, values = {}) => ({
  type,
  _values: values,
  _statements: statements,
  getFieldValue: (n) => fields[n],
  getInput: (n) => (n in statements ? {} : null),
  nextConnection: { targetBlock: () => next },
});

const ws = (blocks) => ({
  getAllBlocks: () => blocks,
  getTopBlocks: () => blocks,
  getAllVariables: () => [],
});

describe('Board/component-specific Blockly definitions', () => {
  it('defines well-formed JSON for every new block', () => {
    const types = new Set();
    for (const def of BOARD_BLOCK_DEFS) {
      expect(types.has(def.type), `duplicate type ${def.type}`).toBe(false);
      types.add(def.type);
      expect(def.message0, `${def.type} needs message0`).toBeTruthy();
      expect(Array.isArray(def.args0), `${def.type} needs args0`).toBe(true);
      expect(def.colour, `${def.type} needs colour`).toBeTruthy();
      expect(def.tooltip, `${def.type} needs tooltip`).toBeTruthy();
      for (const arg of def.args0) {
        expect(arg.name, `${def.type} arg needs name`).toBeTruthy();
        if (arg.type === 'field_dropdown') {
          expect(Array.isArray(arg.options), `${def.type} dropdown options`).toBe(true);
          for (const option of arg.options) expect(option).toHaveLength(2);
        }
      }
    }
  });

  it('categorises hats, reporters and statement blocks correctly', () => {
    for (const t of ['pi_setup', 'mb_setup', 'stm32_setup', 'esp32v_setup', 'picov_setup']) {
      expect(BOARD_HAT_TYPES.has(t)).toBe(true);
    }
    for (const t of ['pi_digital_read', 'sht31_read', 'mcp3008_read', 'ttp223_touched']) {
      expect(BOARD_VALUE_TYPES.has(t)).toBe(true);
    }
    for (const t of ['pi_digital_write', 'retro_print', 'tb6612fng_drive', 'hc138_decode']) {
      expect(BOARD_STATEMENT_TYPES.has(t)).toBe(true);
    }
    for (const cat of BOARD_CATEGORIES) {
      if (BOARD_SUB_CATEGORIES[cat.id]) {
        for (const sub of BOARD_SUB_CATEGORIES[cat.id]) {
          expect(BOARD_CATEGORY_BLOCKS[sub.id], `${sub.id} has blocks`).toBeTruthy();
          expect(BOARD_CATEGORY_BLOCKS[sub.id].length).toBeGreaterThan(0);
        }
      } else {
        expect(BOARD_CATEGORY_BLOCKS[cat.id], `${cat.id} has blocks`).toBeTruthy();
        expect(BOARD_CATEGORY_BLOCKS[cat.id].length).toBeGreaterThan(0);
      }
    }
  });

  it('resolves each board family to the right language via the shared mapping', () => {
    const cases = [
      ['openhw-pi3', 'python'], ['openhw-rp4a', 'python'],
      ['openhw-rp4b', 'python'], ['openhw-pi5', 'python'],
      ['openhw-microbit-v2', 'python'],
      ['retro_8086', 'assembly'], ['retro_8051', 'assembly'], ['retro_rv32', 'assembly'],
      ['openhw-esp32sc', 'arduino'], ['openhw-esp32s3', 'arduino'],
      ['openhw-esp32c3', 'arduino'], ['openhw-esp32c6', 'arduino'],
      ['openhw-pico-w', 'arduino'], ['rp2350', 'arduino'],
      ['openhw-stm32f1', 'arduino'], ['openhw-stm32f4', 'arduino'],
    ];
    for (const [type, language] of cases) {
      expect(getBoardBlockProfile(type).language, type).toBe(language);
    }
    expect(boardCategoriesFor(getBoardBlockProfile('openhw-pi3')).map(c => c.id))
      .toContain('pi');
    expect(boardCategoriesFor(getBoardBlockProfile('retro_8086')).map(c => c.id))
      .toContain('retro');
    expect(boardCategoriesFor(getBoardBlockProfile('openhw-stm32f4')).map(c => c.id))
      .toContain('stm32');
  });
});

describe('Python board generators', () => {
  const gen = () => buildBoardGenerator({ Generator: MockGenerator }, 'python',
    getBoardBlockProfile('openhw-pi3'));

  it('generates RPi.GPIO source from Pi blocks', () => {
    const g = gen();
    resetBoardGenState(g);
    const setup = g.forBlock['pi_setup'](block('pi_setup', { MODE: 'BCM' }));
    const output = g.forBlock['pi_digital_write'](block('pi_digital_write', { PIN: '17', STATE: 'HIGH' }));
    // Setup lines are collected by the assembler (the block itself returns
    // its nested DO statements), so assert both the collected line and the
    // final generated program.
    expect([...g._boardSetup]).toContain('GPIO.setmode(GPIO.BCM)');
    expect(setup).toBe('');
    expect([...g._boardSetup]).toContain('GPIO.setup(17, GPIO.OUT, GPIO.PUD_OFF)');
    expect(output).toContain('GPIO.output(17, GPIO.HIGH)');
    expect([...g._boardImports]).toContain('import RPi.GPIO as GPIO');

    const code = generateBoardCode(g, ws([
      block('pi_setup', { MODE: 'BCM' }),
      block('pi_digital_write', { PIN: '17', STATE: 'HIGH' }),
    ]), getBoardBlockProfile('openhw-pi3'));
    expect(code).toContain('import RPi.GPIO as GPIO');
    expect(code).toContain('GPIO.output(17, GPIO.HIGH)');
    expect(code).not.toContain('void setup()');
  });

  it('generates micro:bit MicroPython source', () => {
    const g = gen();
    const code = g.forBlock['mb_display_icon'](block('mb_display_icon', { ICON: 'HEART' }));
    expect(code).toContain('display.show(Image.HEART)');
    expect([...g._boardImports]).toContain('from microbit import *');
    const read = g.forBlock['mb_pin_read'](block('mb_pin_read', { PIN: 'P2' }));
    expect(read[0]).toBe('p2.read_digital()');
  });

  it('generates peripheral Python against the Pyodide device shims', () => {
    const g = gen();
    expect(g.forBlock['sht31_read'](block('sht31_read'))[0]).toBe('_sht31.temperature');
    expect([...g._boardImports]).toContain('from adafruit_sht31d import SHT31D');
    expect(g.forBlock['bh1750_read'](block('bh1750_read'))[0]).toBe('_bh1750.lux');
    expect(g.forBlock['ina219_read'](block('ina219_read'))[0]).toBe('_ina219.bus_voltage');
    expect(g.forBlock['pcf8574_write'](block('pcf8574_write', { VALUE: 255 })))
      .toContain('write_byte(0x20, 255)');
  });
});

describe('Assembly board generators', () => {
  const profile = getBoardBlockProfile('openhw-8086');
  const gen = () => buildBoardGenerator({ Generator: MockGenerator }, 'assembly', profile);

  it('emits ISA-correct console + halt code and data', () => {
    const g = gen();
    const print = g.forBlock['retro_print'](block('retro_print', { TEXT: 'BLOCKLY_OK' }));
    const halt = g.forBlock['retro_halt'](block('retro_halt'));
    expect(print).toContain('MOV AH, 09h');
    expect(print).toContain('INT 21h');
    expect(halt).toContain('MOV AH, 4Ch');
    expect(g._boardData.join('\n')).toContain("DB 'BLOCKLY_OK$'");
  });

  it('assembles a listing with prologue/epilogue', () => {
    const g = gen();
    const code = generateBoardCode(g, ws([
      block('retro_print', { TEXT: 'OK' }),
      block('retro_halt'),
    ]), profile);
    expect(code).toContain('ORG 100h');
    expect(code).toContain('INT 21h');
    expect(code.trim().endsWith('END')).toBe(true);
    expect(code).not.toContain('void setup()');
  });

  it('uses 8085 OUT syntax on an 8085 board', () => {
    const p = getBoardBlockProfile('openhw-8085');
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'assembly', p);
    expect(g.forBlock['retro_out'](block('retro_out', { VALUE: 65, PORT: 1 })))
      .toContain('OUT 01h');
  });
});

describe('Arduino board/component generators', () => {
  const gen = () => buildGenerator({ Generator: MockGenerator });

  it('emits core Arduino APIs for drivers with no extra library', () => {
    const g = gen();
    expect(g.forBlock['tb6612fng_drive'](block('tb6612fng_drive', { MOTOR: 'A', SPEED: 128 })))
      .toContain('analogWrite(9, 128)');
    expect(g.forBlock['hc138_decode'](block('hc138_decode', {
      VALUE: 0, PIN_A: 2, PIN_B: 3, PIN_C: 4,
    }))).toContain('digitalWrite(2, 0)');
    expect(g.forBlock['ttp223_touched'](block('ttp223_touched', { PIN: 2 }))[0])
      .toBe('digitalRead(2)');
  });

  it('records library includes for I2C sensors', () => {
    const g = gen();
    resetBoardGenState(g);
    expect(g.forBlock['ads1115_read'](block('ads1115_read', { CH: '1' }))[0])
      .toBe('ads.readADC_SingleEnded(1)');
    expect([...g._boardIncludes]).toContain('#include <Adafruit_ADS1X15.h>');
    g.forBlock['bh1750_read'](block('bh1750_read'));
    expect([...g._boardIncludes]).toContain('#include <BH1750.h>');
  });

  it('emits a valid MCP3008 SPI helper instead of malformed transfers', () => {
    const g = gen();
    resetBoardGenState(g);
    expect(g.forBlock['mcp3008_read'](block('mcp3008_read', { CH: '3' }))[0])
      .toBe('_mcp3008_read(3)');
    const globals = [...g._boardGlobals].join('\n');
    expect(globals).toContain('static int _mcp3008_read(int ch)');
    expect(globals).toContain('SPI.beginTransaction');
    expect(globals).not.toContain('[0][0]');
  });
});

describe('Legacy board blocks on Python-resolved boards', () => {
  it('generates micro:bit radio / LEDs / gesture MicroPython (not Arduino)', () => {
    const p = getBoardBlockProfile('openhw-microbit-v2');
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'python', p);
    expect(g.forBlock['radio_set_group'](block('radio_set_group', { GROUP: 7 })))
      .toContain('radio.config(group=7)');
    expect(g.forBlock['radio_send_number'](block('radio_send_number', {}, {}, null, { NUM: '42' })))
      .toContain('radio.send(str(42))');
    expect(g.forBlock['show_leds'](block('show_leds', { L0: 'TRUE', L24: 'TRUE' })))
      .toContain("display.show(Image('9");
    expect(g.forBlock['gesture_is'](block('gesture_is', { GESTURE: 'SHAKE' }))[0])
      .toBe("accelerometer.is_gesture('shake')");

    const code = generateBoardCode(g, ws([
      block('radio_set_group', { GROUP: 7 }),
      block('show_leds', { L12: 'TRUE' }),
      block('gesture_is', { GESTURE: 'TILT' }), // reporter: emits no standalone line
    ]), p);
    expect(code).toContain('from microbit import *');
    expect(code).toContain('radio.config(group=7)');
    expect(code).toContain('display.show(Image(');
    expect(code).not.toContain('radio.setGroup');
    expect(code).not.toContain('void setup()');
  });

  it('resolves env=micropython Pico/ESP32 to Python with the mpy category', () => {
    for (const kind of ['rp2040', 'pico_w', 'rp2350', 'esp32', 'openhw-esp32-cam']) {
      const p = getBoardBlockProfile(kind, { env: 'micropython' });
      expect(p.language, kind).toBe('python');
      expect(boardCategoriesFor(p).map(c => c.id), kind).toContain('mpy');
    }
    // The editor's live global is the other env source (fallback).
    window.BLOCKLY_BOARD_ENV = 'micropython';
    try {
      expect(getBoardBlockProfile('rp2040').language).toBe('python');
    } finally {
      delete window.BLOCKLY_BOARD_ENV;
    }
    // Without env the same board stays Arduino (regression guard).
    expect(getBoardBlockProfile('rp2040').language).toBe('arduino');
  });

  it('emits machine.Pin code for Pico/ESP32 MicroPython blocks', () => {
    const p = getBoardBlockProfile('rp2040', { env: 'micropython' });
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'python', p);
    const code = generateBoardCode(g, ws([
      block('mp_pin_out', { PIN: '25', STATE: '1' }),
      block('mp_pin_in', { PIN: '2' }),
      block('mp_pin_toggle', { PIN: '25' }),
      block('mp_print', { TEXT: 'MPY_BLOCK_OK' }),
    ]), p);
    expect(code).toContain('from machine import Pin');
    expect(code).toContain('_mp_pin_25 = Pin(25, Pin.OUT)');
    expect(code).toContain('_mp_pin_25.value(1)');
    expect(code).toContain('_mp_pin_2_in = Pin(2, Pin.IN)');
    // A reporter alone emits no top-level line; check its code pair directly.
    expect(g.forBlock['mp_pin_in'](block('mp_pin_in', { PIN: '2' }))[0]).toBe('_mp_pin_2_in.value()');
    expect(code).toContain('_mp_pin_25.value(not _mp_pin_25.value())');
    expect(code).toContain("print('MPY_BLOCK_OK')");
    expect(code).not.toContain('digitalWrite');
  });

  it('generates ESP32/Pico MicroPython APIs for legacy board blocks', () => {
    const p = getBoardBlockProfile('rp2040', { env: 'micropython' });
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'python', p);
    expect(g.forBlock['pico_led_builtin'](block('pico_led_builtin', { STATE: 'HIGH' })))
      .toContain('_blockly_pico_led.value(1)');
    expect(g.forBlock['pico_analog_read'](block('pico_analog_read', { PIN: '26' }))[0])
      .toBe('ADC(26).read_u16()');
    expect(g.forBlock['machine_unused']).toBeUndefined(); // no stray registrations
    const ep = getBoardBlockProfile('esp32', { env: 'micropython' });
    const eg = buildBoardGenerator({ Generator: MockGenerator }, 'python', ep);
    expect(eg.forBlock['esp32_restart'](block('esp32_restart'))).toContain('machine.reset()');
    expect(eg.forBlock['esp32_wifi_connect'](block('esp32_wifi_connect', {
      SSID: 'MyNet', PASS: 'secret',
    }))).toContain("_blockly_wlan.connect('MyNet', 'secret')");
    // micro:bit blocks must not leak onto an MP Pico.
    expect(g.forBlock['radio_set_group'](block('radio_set_group', { GROUP: 1 })))
      .toContain('# radio_set_group is a micro:bit block');
  });

  it('generates rp4b Linux shell source (sysfs + guestbus + UART)', () => {
    const p = getBoardBlockProfile('rp4b');
    expect(p.shell).toBe(true);
    expect(boardCategoriesFor(p).map(c => c.id)).toContain('pi_shell');
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'python', p);
    const code = generateBoardCode(g, ws([
      block('pi_shell_print', { TEXT: 'BLOCKLY_SHELL_OK' }),
      block('pi_gpio_write', { PIN: '21', STATE: '0' }),
      block('pi_i2c_write', { ADDR: '3c', BYTES: '00 ae af' }),
      block('pi_i2c_read', { ADDR: '68', REG: '00', LEN: '2' }),
      block('pi_spi_write', { BYTES: '81' }),
      block('pi_shell_cmd', { CMD: 'echo RAW_SHELL_OK > /dev/ttyAMA0' }),
    ]), p);
    expect(code).toContain('#!/bin/sh');
    expect(code).toContain('# Generated by OpenHW Studio Block Editor — Pi Linux shell (rp4b)');
    expect(code).toContain('echo BLOCKLY_SHELL_OK > /dev/ttyAMA0');
    expect(code).toContain('echo 533 > /sys/class/gpio/export 2>/dev/null');
    expect(code).toContain('echo out > /sys/class/gpio/gpio533/direction');
    expect(code).toContain('echo 0 > /sys/class/gpio/gpio533/value');
    expect(code).toContain('/bin/guestbus i2cw 3c 00 ae af');
    expect(code).toContain('/bin/guestbus i2cr 68 00 2');
    expect(code).toContain('/bin/guestbus spiw 81');
    expect(code).toContain('echo RAW_SHELL_OK > /dev/ttyAMA0');
  });
});

describe('Assembly control-flow translation', () => {
  const gen8086 = () => buildBoardGenerator({ Generator: MockGenerator }, 'assembly',
    getBoardBlockProfile('retro_8086'));

  it('emits real compare/branch for if instead of a comment-only body', () => {
    const g = gen8086();
    const code = g.forBlock['if_then'](block('if_then', {}, { DO: '    BODY\n' },
      null, { COND: '1 EQ 1' }));
    expect(code).toContain('MOV AX, 1');
    expect(code).toContain('CMP AX, 1');
    expect(code).toContain('JNE ');
    expect(code).toContain('BODY');
    expect(code).toContain('ENDIF_');
    expect(code).not.toContain('not translatable');
  });

  it('emits real counted loops for repeat and loop-with', () => {
    const g = gen8086();
    const repeat = g.forBlock['repeat_times'](block('repeat_times', {}, { DO: '    BODY\n' },
      null, { TIMES: '3' }));
    expect(repeat).toContain('MOV CX, 3');
    expect(repeat).toContain('DEC CX');
    expect(repeat).toContain('JNZ LOOP_');
    const forLoop = g.forBlock['loop_with_for'](block('loop_with_for',
      { BY: '1' }, { DO: '    BODY\n' }, null, { FROM: '2', TO: '4' }));
    expect(forLoop).toContain('MOV CX, 3');
  });

  it('keeps a precise RV32 semihosting skip (no GPIO print model)', () => {
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'assembly',
      getBoardBlockProfile('retro_rv32'));
    const code = g.forBlock['retro_print'](block('retro_print', { TEXT: 'HI' }));
    expect(code).toContain('ECALL write semihosting (a7=64)');
    expect(code).toContain('no GPIO UART model');
  });

  it('assembles the generated 8086 control-flow listing with the real engine', async () => {
    const { readFileSync } = await import('node:fs');
    const { Emulator, initSync } = await import('8086emu/multi_cpu_emu.js');
    initSync({ module: readFileSync('node_modules/8086emu/multi_cpu_emu_bg.wasm') });
    const p = getBoardBlockProfile('retro_8086');
    const g = buildBoardGenerator({ Generator: MockGenerator }, 'assembly', p);
    const listing = generateBoardCode(g, ws([
      block('if_then', {}, {
        DO: '    MOV AH, 02h\n    MOV DL, 65\n    INT 21h\n',
      }, null, { COND: '1 EQ 1' }),
    ]), p);
    const emu = new Emulator('8086');
    const bytes = emu.assemble(listing); // throws on any invalid instruction
    expect(bytes.length).toBeGreaterThan(0);
    emu.load(bytes, 0x100);
    for (let i = 0; i < 600; i++) emu.step();
    expect(emu.out()).toContain('A');
    emu.free();
  });
});
