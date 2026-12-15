import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { describe, test } from 'vitest';
import {
  STM32F4_EMU_CHIPS,
  stm32F4ChipForType,
  stm32F4ChipInfo,
  matchBoardFamily,
} from '../../../src/worker/boards-registry.ts';

// FE runner board opt-in for late STM32 chips (stm32f4-runner.ts +
// boards-registry.ts wired from one table). These pins keep the table
// in sync with the mirrored engine facade + SVDs: a chip the facade
// gains/loses, or an SVD that stops shipping, fails here instead of
// silently falling back to the F407 map in the runner.

const FACADE = 'src/engines/stm32f4-emu/stm32f4.js';
const SVD_DIR = 'public/vendor/board-engines/stm32f4-emu/site/vendor';

function facadeChipKeys() {
  const t = readFileSync(FACADE, 'utf8');
  const seg = t.slice(t.indexOf('const CHIPS'), t.indexOf('function resolveChip'));
  return [...seg.matchAll(/^    (stm32\w+): \{/gm)].map((m) => m[1]);
}

describe('stm32f4-emu board opt-in table', () => {
  test('table == mirrored facade CHIPS minus the F1-lane f103cb', () => {
    const facade = facadeChipKeys().sort();
    const table = STM32F4_EMU_CHIPS.map((c) => c.chip).sort();
    assert.deepEqual(table, facade.filter((k) => k !== 'stm32f103cb'));
    assert.equal(stm32F4ChipInfo('stm32f103cb'), null);
  });

  test('every chip has a mirrored SVD carrying its Serial base', () => {
    for (const c of STM32F4_EMU_CHIPS) {
      const p = `${SVD_DIR}/${c.svd}`;
      assert.ok(existsSync(p), `${c.chip}: missing SVD ${c.svd}`);
      const hex = '0x' + c.serial.addr.toString(16).toUpperCase().padStart(8, '0');
      const hexL = '0x' + c.serial.addr.toString(16).padStart(8, '0');
      const svdText = readFileSync(p, 'utf8');
      assert.ok(
        svdText.includes(hex) || svdText.includes(hexL),
        `${c.chip}: Serial base ${hex} not in ${c.svd}`,
      );
      assert.ok(c.clockMHz > 0, `${c.chip}: clock`);
      if (c.led) {
        assert.match(c.led.bank, /^[A-Q]$/, `${c.chip}: led bank`);
        assert.ok(c.led.pin >= 0 && c.led.pin <= 15, `${c.chip}: led pin`);
      }
    }
  });

  test('every chip type resolves to an stm32f4-emu family', () => {
    for (const c of STM32F4_EMU_CHIPS) {
      const fam = matchBoardFamily(`openhw-${c.chip}`);
      assert.equal(fam.engine, 'stm32f4-emu', `${c.chip}: engine (${fam.family})`);
      assert.equal(fam.runner, 'runners/stm32f4-runner.ts', `${c.chip}: runner`);
      assert.equal(stm32F4ChipForType(`openhw-${c.chip}`), c.chip, `${c.chip}: resolver`);
    }
  });

  test('resolver: specific-before-generic and legacy fallbacks', () => {
    assert.equal(stm32F4ChipForType('openhw-stm32f407ve'), 'stm32f407ve');
    assert.equal(stm32F4ChipForType('openhw-stm32f407ze'), 'stm32f407ve');
    assert.equal(stm32F4ChipForType('openhw-stm32f407'), 'stm32f407');
    assert.equal(stm32F4ChipForType('openhw-nucleo-f767zi'), 'stm32f767zi');
    assert.equal(stm32F4ChipForType('NUCLEO_F767ZI'), 'stm32f767zi');
    assert.equal(stm32F4ChipForType('stm32h750vb'), 'stm32h750vb');
    assert.equal(stm32F4ChipForType('openhw-nucleo-wb09ke'), 'stm32wb09ke');
    // Legacy defaults preserved: bare types hit no token.
    assert.equal(stm32F4ChipForType('openhw-stm32f4'), null);
    assert.equal(stm32F4ChipForType('discovery'), null);
    // F1 lane untouched.
    assert.equal(stm32F4ChipForType('openhw-stm32f103cb'), null);
    assert.equal(stm32F4ChipForType('openhw-stm32-bluepill'), null);
    assert.equal(matchBoardFamily('openhw-stm32-bluepill').engine, 'stm32f1-emu');
    assert.equal(matchBoardFamily('openhw-stm32f103cb').engine, 'stm32f1-emu');
  });
});
