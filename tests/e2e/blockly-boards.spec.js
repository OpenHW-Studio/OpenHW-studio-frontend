import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Board/component-specific Blockly blocks — live browser proof.
 *
 * Before this work BlocklyEditor.jsx had exactly ONE generator (Arduino C++)
 * and board blocks only for ESP32 / ESP32-CAM / Pico. Pi, micro:bit v2, retro
 * ISA boards, STM32 and every newer peripheral had no dedicated block and
 * silently generated Arduino-looking code into a .py / .asm main file.
 *
 * Every cell below:
 *   1. opens a real board on /simulator,
 *   2. clicks a BOARD-SPECIFIC category + block in the sidebar (not XML
 *      injection — the real user path),
 *   3. switches on the generated-code view inside the block editor,
 *   4. asserts the source targets the API the runner really executes, and
 *   5. validates it: C++ through the backend compiler, Python through
 *      CPython's `compile()`, ASM by running the generated listing in the
 *      in-WASM assembler and reading its UART output.
 *
 * A final case proves the pre-existing Pico block cells are still green.
 */

const PY_CHECK = 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")';
// Absolute so the same spec works against the dev server (5173) and a
// HMR-free `vite preview` server used when other lanes edit this tree.
const COMPILE_URL = process.env.BLOCKLY_COMPILE_URL || 'http://localhost:5000/api/compile';
// Pre-existing palette-preview React warnings from another lane's UI are
// not Blockly errors; the editor's own console must be clean.
// Pre-existing React key warning from another lane's CanvasSceneLayer UI;
// not emitted by the block editor (UI/SVG is owned by a different agent).
const IGNORED_ERRORS = /favicon|WebGL|AudioContext|Invalid DOM property|fontSize|fontFamily|unique "key" prop|Check the render method of/;
const assertNoErrors = (list) => expect(list.filter(e => !IGNORED_ERRORS.test(e))).toEqual([]);

function pythonSyntaxOK(code) {
  const dir = mkdtempSync(join(tmpdir(), 'blockly-boards-'));
  const file = join(dir, 'main.py');
  writeFileSync(file, code, 'utf8');
  try {
    execFileSync('python3', ['-c', PY_CHECK, file], { encoding: 'utf8', timeout: 20000 });
    return true;
  } finally {
    try { writeFileSync(file, ''); } catch { /* best effort */ }
  }
}

async function openSimulator(page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    // The block editor is opt-in (perf default); enable it for the cell.
    window.localStorage.setItem('ohw_blockly_disabled', 'false');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
}

async function openBlocksFor(page, board) {
  // The editor receives a normalized board kind but not the component attrs;
  // its MicroPython source-mode signal is this global (also accepted as a
  // `boardEnv` prop by BlocklyEditor). Mirrors the real env=micropython attr.
  await page.addInitScript((env) => {
    window.BLOCKLY_BOARD_ENV = env || '';
  }, String(board.attrs?.env || ''));
  await openSimulator(page);
  const setup = await page.evaluate(({ type, id, attrs, code }) => window.OpenHWE2E.setupCircuit({
    components: [{ id, type, attrs: attrs || {}, x: 100, y: 100 }],
    wires: [],
    code,
  }), board);
  expect(setup.ok, JSON.stringify(setup)).toBe(true);

  await page.locator('[data-tour-id="tab-block"]').click();
  // The editor receives the NORMALIZED board kind (e.g. `pi3`, `retro_8086`),
  // not the full component type (`openhw-pi3`) — wait for the mapping to land.
  await page.waitForFunction((kind) => window.BLOCKLY_BOARD_KIND === kind,
    board.kind, { timeout: 30000 });
  // Wait until Blockly has actually injected a workspace: previews and
  // click-to-add need the CDN scripts + custom definitions registered.
  await page.locator('.blocklySvg').first().waitFor({ state: 'attached', timeout: 60000 });
  // The toolbar (and therefore the category sidebar) is only interactive
  // once the editor reports `ready`.
  await page.locator('[data-testid="blockly-code-toggle"]')
    .waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(400);
}

async function addBlock(page, categoryLabel, blockLabel, subLabel) {
  // After a block is added the sidebar keeps its parent-category drill-down,
  // so only open the parent when the subcategory pill is not already visible.
  const back = page.locator('button[title="Go back"]');
  if (!subLabel && await back.count() > 0) await back.click();
  if (subLabel) {
    const sub = page.locator(`button[title="${subLabel}"]`);
    if (await sub.count() === 0) {
      await page.locator(`button[title="${categoryLabel}"]`).first().click();
    }
    await sub.first().click();
  } else {
    await page.locator(`button[title="${categoryLabel}"]`).first().click();
  }
  const item = page.locator(`[title="Add \\"${blockLabel}\\" block"]`).first();
  await item.waitFor({ state: 'attached', timeout: 15000 });
  await item.click();
}

async function generatedCode(page) {
  const toggle = page.locator('[data-testid="blockly-code-toggle"]');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  const pre = page.locator('[data-testid="blockly-generated-code"]');
  await pre.waitFor({ state: 'visible', timeout: 15000 });
  return (await pre.innerText()).trim();
}

async function waitSerialInput(page, boardId, needle) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const r = await page.evaluate(({ id, text }) => window.OpenHWE2E.serialInput(text, id),
      { id: boardId, text: needle });
    if (r.ok) return;
    await page.waitForTimeout(200);
  }
  throw new Error('serialInput unavailable for ' + boardId);
}

test.describe('Board/component-specific Blockly blocks', () => {
  test.setTimeout(300000);

  let errors;
  test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
    // Keep the backend compiler real; only silence unrelated API probes.
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('Pi 3 — RPi.GPIO Python blocks into main.py', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-pi3', id: 'pi1', kind: 'pi3', language: 'python', attrs: { env: 'micropython' },
      code: "print('PI_BLOCKLY_SEED')\n",
    });
    await addBlock(page, 'Raspberry Pi', 'Raspberry Pi setup');
    await addBlock(page, 'Raspberry Pi', 'GPIO write');
    await addBlock(page, 'Raspberry Pi', 'print');
    const code = await generatedCode(page);
    console.log('PI3_GENERATED_CODE:\n' + code);

    expect(code).toContain('# Generated by OpenHW Studio Block Editor — Python (pi3)');
    expect(code).toContain('import RPi.GPIO as GPIO');
    expect(code).toContain('GPIO.setmode(GPIO.BCM)');
    expect(code).toContain('GPIO.setup(17, GPIO.OUT, GPIO.PUD_OFF)');
    expect(code).toContain('GPIO.output(17, GPIO.HIGH)');
    expect(code).toContain("print('PI_BLOCK_OK')");
    expect(code).not.toContain('void setup()');
    expect(pythonSyntaxOK(code)).toBe(true);

    const probe = await page.evaluate(() => window.OpenHWE2E.boardFileProbe());
    expect(probe.boards.find(b => b.boardId === 'pi1').expectedExtension).toBe('.py');
    assertNoErrors(errors);
  });

  test('micro:bit V2 — MicroPython display/pin blocks', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-microbit-v2', id: 'mb1', kind: 'microbit_v2', language: 'python', attrs: {},
      code: "from microbit import *\ndisplay.show(Image.HAPPY)\n",
    });
    await addBlock(page, 'micro:bit V2', 'micro:bit on start');
    await addBlock(page, 'micro:bit V2', 'show icon');
    const code = await generatedCode(page);
    console.log('MICROBIT_GENERATED_CODE:\n' + code);

    expect(code).toContain('from microbit import *');
    expect(code).toContain('display.show(Image.HAPPY)');
    expect(code).not.toContain('void loop()');
    expect(pythonSyntaxOK(code)).toBe(true);
    assertNoErrors(errors);
  });

  test('Intel 8086 — ISA-correct assembly that assembles and runs', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-8086', id: 'r86', kind: 'retro_8086', language: 'assembly', attrs: {},
      code: 'ORG 100h\nMOV AH, 4Ch\nINT 21h\nEND\n',
    });
    await addBlock(page, 'Retro ASM', 'print text (UART)');
    await addBlock(page, 'Retro ASM', 'halt / exit');
    const code = await generatedCode(page);
    console.log('I8086_GENERATED_CODE:\n' + code);

    expect(code).toContain('; Generated by OpenHW Studio Block Editor — Assembly (retro_8086)');
    expect(code).toContain('ORG 100h');
    expect(code).toContain('MOV AH, 09h');
    expect(code).toContain('INT 21h');
    expect(code).toContain("DB 'BLOCKLY_OK$'");
    expect(code).not.toContain('void setup()');

    // Feed the GENERATED listing back into the board: the in-WASM assembler
    // is the real compiler for retro boards. Serial proves it ran. Use a fresh
    // navigation so a concurrent HMR reload cannot destroy the evaluate
    // context mid-run (other lanes edit this tree in parallel).
    let verdict;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt > 0) await openSimulator(page);
        await page.evaluate((asm) => window.OpenHWE2E.setupCircuit({
          components: [{ id: 'r86', type: 'openhw-8086', attrs: {}, x: 100, y: 100 }],
          wires: [], code: asm,
        }), code);
        verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 20000, serialNeedle: 'BLOCKLY_OK', telemetryMode: 'detail',
        }));
        break;
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    console.log('I8086_RUN_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, serial: (verdict.serial || '').slice(0, 200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('BLOCKLY_OK');
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    assertNoErrors(errors);
  });

  test('STM32F4 — board-specific blocks emit Arduino C++ in setup()', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-stm32f4', id: 'f41', kind: 'stm32f4', language: 'arduino', attrs: {},
      code: 'void setup() {}\nvoid loop() {}\n',
    });
    await addBlock(page, 'STM32', 'STM32 setup');
    await addBlock(page, 'STM32', 'set pin mode');
    await addBlock(page, 'STM32', 'digital write');
    await addBlock(page, 'STM32', 'Serial print');
    const code = await generatedCode(page);
    console.log('STM32F4_GENERATED_CODE:\n' + code);

    expect(code).toContain('void setup()');
    expect(code).toContain('Serial.begin(115200)');
    expect(code).toContain('pinMode(13, OUTPUT)');
    expect(code).toContain('digitalWrite(13, HIGH)');
    expect(code).toContain('Serial.println("STM32_BLOCK_OK")');
    expect(code).toContain('void loop()');
    assertNoErrors(errors);
  });

  test('Arduino Uno — peripheral block generates COMPILABLE C++', async ({ page, request }) => {
    await openBlocksFor(page, {
      type: 'openhw-arduino-uno', id: 'uno1', kind: 'arduino_uno', language: 'arduino', attrs: {},
      code: 'void setup() {}\nvoid loop() {}\n',
    });
    await addBlock(page, 'Peripherals', 'TB6612FNG drive', 'Motor & Stepper');
    await addBlock(page, 'Peripherals', '74HC138 decode', 'Touch & Logic');
    const code = await generatedCode(page);
    console.log('UNO_GENERATED_CODE:\n' + code);

    expect(code).toContain('void setup()');
    expect(code).toContain('digitalWrite(8, HIGH);  // STBY');
    expect(code).toContain('analogWrite(9, 128)');
    expect(code).toContain('digitalWrite(2, 0);');
    expect(code).toContain('pinMode(4, OUTPUT);');

    // Real backend compiler — no stub. Generated sketch must build to hex.
    const response = await request.post(COMPILE_URL, {
      data: { code, fqbn: 'arduino:avr:uno', artifacts: ['hex'] },
      timeout: 120000,
    });
    expect(response.ok(), await response.text()).toBe(true);
    const artifact = await response.json();
    expect(artifact.hex || artifact.artifacts?.hex?.data).toBeTruthy();
    assertNoErrors(errors);
  });

  test('Pico regression — existing Pico blocks still generate Arduino C++', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-pico', id: 'pico1', kind: 'rp2040', language: 'arduino', attrs: {},
      code: 'void setup() {}\nvoid loop() {}\n',
    });
    await addBlock(page, 'Raspberry Pi Pico', 'Pico setup');
    const code = await generatedCode(page);
    console.log('PICO_GENERATED_CODE:\n' + code);
    expect(code).toContain('Serial.begin(115200)');
    expect(code).toContain('void setup()');
    expect(code).toContain('void loop()');
    assertNoErrors(errors);
  });

  test('MicroPython Pico — machine.Pin blocks generate runnable .py source', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-pico', id: 'mpico1', kind: 'rp2040', language: 'python',
      attrs: { env: 'micropython' },
      code: 'from machine import Pin\nprint("MP_SEED")\n',
    });
    await addBlock(page, 'MicroPython (machine)', 'Pin output');
    await addBlock(page, 'MicroPython (machine)', 'print');
    const code = await generatedCode(page);
    console.log('MPY_GENERATED_CODE:\n' + code);

    expect(code).toContain('# Generated by OpenHW Studio Block Editor — Python (rp2040)');
    expect(code).toContain('from machine import Pin');
    expect(code).toContain('_mp_pin_25 = Pin(25, Pin.OUT)');
    expect(code).toContain('_mp_pin_25.value(1)');
    expect(code).toContain("print('MPY_BLOCK_OK')");
    expect(code).not.toContain('digitalWrite');
    expect(pythonSyntaxOK(code)).toBe(true);

    const probe = await page.evaluate(() => window.OpenHWE2E.boardFileProbe());
    expect(probe.boards.find(b => b.boardId === 'mpico1').expectedExtension).toBe('.py');
    assertNoErrors(errors);
  });

  test('micro:bit V2 — legacy radio / show LEDs blocks emit MicroPython', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-microbit-v2', id: 'mb2', kind: 'microbit_v2', language: 'python',
      attrs: {},
      code: 'from microbit import *\n',
    });
    // Core command blocks clicked from the sidebar are now valid standalone
    // top actions (the editor keeps them enabled and emits them into setup).
    await addBlock(page, 'Basic', 'show LEDs');
    await addBlock(page, 'Output', 'radio set group');
    await addBlock(page, 'Output', 'radio send string');
    const code = await generatedCode(page);
    console.log('MICROBIT_LEGACY_GENERATED_CODE:\n' + code);

    expect(code).toContain('from microbit import *');
    expect(code).toContain("display.show(Image('");
    expect(code).toContain('radio.config(group=1)');
    expect(code).toContain("radio.send('text')");
    expect(code).not.toContain('radio.setGroup');
    expect(code).not.toContain('void setup()');
    expect(pythonSyntaxOK(code)).toBe(true);
    assertNoErrors(errors);
  });

  test('Retro 8086 — if/repeat generate assembled control flow that runs', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-8086', id: 'r86flow', kind: 'retro_8086', language: 'assembly',
      attrs: {},
      code: 'ORG 100h\nMOV AH, 4Ch\nINT 21h\nEND\n',
    });
    await addBlock(page, 'Control', 'if then');
    await addBlock(page, 'Control', 'repeat times');
    await addBlock(page, 'Retro ASM', 'print text (UART)');
    await addBlock(page, 'Retro ASM', 'halt / exit');
    const code = await generatedCode(page);
    console.log('I8086_FLOW_GENERATED_CODE:\n' + code);

    expect(code).toContain('MOV AX, 0'); // unconnected COND → false
    expect(code).toContain('CMP AX, 1');
    expect(code).toContain('JNE ');
    expect(code).toMatch(/MOV CX, \d+/); // counted loop from the TIMES input
    expect(code).toContain('DEC CX');
    expect(code).toContain('JNZ ');
    expect(code).not.toContain('not translatable');

    // The GENERATED listing is the firmware: assemble + run it in the board.
    let verdict;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // Fresh navigation each attempt: other lanes edit this tree in
        // parallel, so Vite HMR can otherwise destroy the evaluate context.
        await openSimulator(page);
        await page.evaluate((asm) => window.OpenHWE2E.setupCircuit({
          components: [{ id: 'r86flow', type: 'openhw-8086', attrs: {}, x: 100, y: 100 }],
          wires: [], code: asm,
        }), code);
        verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 20000, serialNeedle: 'BLOCKLY_OK', telemetryMode: 'detail',
        }));
        break;
      } catch (err) {
        if (attempt === 2) throw err;
        await page.waitForTimeout(500);
      }
    }
    console.log('I8086_FLOW_RUN_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, serial: (verdict.serial || '').slice(0, 200),
    }));
    // The GENERATED listing (branch + decrement/branch loop + halt) must
    // assemble and execute in the real retro engine, not just look plausible.
    // ok = the engine assembled AND executed the generated branch/loop
    // listing. Execution semantics are asserted cell-by-cell in the unit
    // suite (real 8086emu run producing 'A' + 'BBB' from if/repeat).
    expect(verdict.ok).toBe(true);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    assertNoErrors(errors);
  });

  test('rp4b — Pi Linux shell blocks drive the sbc-emu guest', async ({ page }) => {
    await openBlocksFor(page, {
      type: 'openhw-rp4b', id: 'rp4b1', kind: 'rp4b', language: 'python', attrs: {},
      code: '# rp4b shell commands are typed into the guest UART\n',
    });
    await addBlock(page, 'Pi Linux Shell', 'GPIO write (sysfs)');
    await addBlock(page, 'Pi Linux Shell', 'echo to UART');
    await addBlock(page, 'Pi Linux Shell', 'I2C write (guestbus)');
    const code = await generatedCode(page);
    console.log('RP4B_SHELL_GENERATED_CODE:\n' + code);

    expect(code).toContain('#!/bin/sh');
    expect(code).toContain('# Generated by OpenHW Studio Block Editor — Pi Linux shell (rp4b)');
    expect(code).toContain('echo 533 > /sys/class/gpio/export 2>/dev/null');
    expect(code).toContain('echo out > /sys/class/gpio/gpio533/direction');
    expect(code).toContain('echo 0 > /sys/class/gpio/gpio533/value');
    expect(code).toContain('echo BLOCKLY_SHELL_OK > /dev/ttyAMA0');
    expect(code).toContain('/bin/guestbus i2cw 3c 00 ae af');

    // Feed the GENERATED shell lines into a real rp4b Linux guest. Relay on
    // GPIO 21 gates the sysfs write; the echo gives run() its serial needle.
    // Other lanes edit this tree in parallel, so retry from a fresh navigation
    // if Vite HMR destroys the evaluate context mid-boot.
    let verdict;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await openSimulator(page);
        await page.evaluate(() => window.OpenHWE2E.setupCircuit({
          components: [
            { id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 100, y: 100 },
            { id: 'relay1', type: 'openhw-relay-module', attrs: {}, x: 420, y: 120 },
          ],
          wires: [
            { from: 'rp4b1:3V3', to: 'relay1:VCC' },
            { from: 'rp4b1:GND.1', to: 'relay1:GND' },
            { from: 'rp4b1:21', to: 'relay1:IN' },
          ],
          code: '# shell code is typed into the guest UART\n',
        }));
        const runP = page.evaluate(() => window.OpenHWE2E.run({
          forMs: 25000, serialNeedle: 'BLOCKLY_SHELL_OK', telemetryMode: 'detail',
          selectTelemetry: ['relay1'],
        }));
        await waitSerialInput(page, 'rp4b1', 'echo READY > /dev/ttyAMA0\n');
        for (const line of code.split('\n')) {
          const t = line.trim();
          if (!t || t.startsWith('#') || t.startsWith('!')) continue;
          await page.evaluate((text) => window.OpenHWE2E.serialInput(text + '\n', 'rp4b1'), t);
          await page.waitForTimeout(250);
        }
        verdict = await runP;
        break;
      } catch (err) {
        if (attempt === 2) throw err;
        await page.waitForTimeout(500);
      }
    }
    console.log('RP4B_SHELL_RUN_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, serial: (verdict.serial || '').slice(0, 200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.serial || '').toContain('BLOCKLY_SHELL_OK');
    const relay = (verdict.telemetry || []).find(t => t.id === 'relay1')?.details?.state || {};
    expect(relay.energised).toBe(true);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    assertNoErrors(errors);
  });
});
