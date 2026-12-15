import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { describe, test } from 'vitest';
import {
  STM32F4_EMU_CHIPS,
  stm32F4ChipForType,
  matchBoardFamily,
} from '../../../src/worker/boards-registry.ts';
import {
  STM32_BOARD_SHELLS,
  STM32_REGISTRY_ONLY_SHELLS,
  stm32ShellPinIds,
} from '../../../src/worker/board-profiles.ts';
import { COMPONENT_PINS } from '../../../src/worker/registries/component-registry.ts';
import { buildStm32BoardManifest } from '../../../src/pages/simulationpage/constants/stm32BoardShells.jsx';

// Canvas shells for the late STM32 chips (feboards follow-up): the
// STM32_BOARD_SHELLS table (Arduino-variant-derived pins) must cover
// every runner-opted-in chip that lacks a package shell, every shell
// type must resolve through the page kind cascade + worker registry to
// its chip, and the worker COMPONENT_PINS + page manifests must carry
// exactly the table's pin ids.

const PRE_EXISTING_SHELLS = ['stm32f401', 'stm32f411', 'stm32f407', 'stm32f407ve', 'stm32f429'];

function normalizePairs() {
  const t = readFileSync('src/pages/simulationpage/utils/hardwareUtils.js', 'utf8');
  const seg = t.slice(t.indexOf('Late-chip STM32 shells'), t.indexOf('STM32F4 variants before the F4 catch-all'));
  assert.ok(seg.length > 0, 'normalize late-chip block found');
  const pairs = [];
  for (const m of seg.matchAll(/s\.includes\('([^']+)'\)(?: \|\| s\.includes\('([^']+)'\))?\) return '(\w+)'/g)) {
    pairs.push({ tokens: [m[1], m[2]].filter(Boolean), kind: m[3] });
  }
  return pairs;
}

function kindForType(type, pairs) {
  const s = type.toLowerCase();
  for (const p of pairs) {
    if (p.tokens.some((tok) => s.includes(tok))) return p.kind;
  }
  return null;
}

describe('stm32 late-chip canvas shells', () => {
  test('shell table covers table-chips minus package shells minus registry-only', () => {
    const tableChips = STM32F4_EMU_CHIPS.map((c) => c.chip);
    const shellChips = STM32_BOARD_SHELLS.map((s) => s.chip);
    const onlyChips = STM32_REGISTRY_ONLY_SHELLS.map((s) => s.chip);
    assert.deepEqual(onlyChips, ['stm32n657x0']);
    const expected = tableChips.filter(
      (c) => !PRE_EXISTING_SHELLS.includes(c) && !onlyChips.includes(c),
    );
    assert.deepEqual([...shellChips].sort(), [...expected].sort());
    assert.equal(shellChips.length, 37);
    for (const s of STM32_BOARD_SHELLS) {
      assert.equal(s.type, `openhw-${s.chip}`);
      assert.ok(s.pins.length >= 12, `${s.chip}: pin count ${s.pins.length}`);
      assert.equal(new Set(s.pins).size, s.pins.length, `${s.chip}: duplicate pins`);
      for (const p of s.pins) assert.match(p, /^P[A-K]\d+$/, `${s.chip}: pin ${p}`);
    }
  });

  test('every shell type resolves kind + family + chip consistently', () => {
    const pairs = normalizePairs();
    for (const s of STM32_BOARD_SHELLS) {
      assert.equal(kindForType(s.type, pairs), s.chip, `${s.type}: kind`);
      assert.equal(stm32F4ChipForType(s.type), s.chip, `${s.type}: chip resolver`);
      const fam = matchBoardFamily(s.type);
      assert.equal(fam.engine, 'stm32f4-emu', `${s.type}: family engine`);
      assert.equal(fam.family, s.chip, `${s.type}: family`);
    }
    // Registry-only chip still resolves everywhere except pins.
    assert.equal(kindForType('openhw-stm32n657x0', pairs), 'stm32n657x0');
    assert.equal(stm32F4ChipForType('openhw-stm32n657x0'), 'stm32n657x0');
    // Legacy kinds untouched by the new chain.
    assert.equal(kindForType('openhw-stm32f407ve', pairs), null);
    assert.equal(kindForType('openhw-stm32f4', pairs), null);
    assert.equal(kindForType('openhw-stm32f103cb', pairs), null);
    assert.equal(kindForType('openhw-stm32-bluepill', pairs), null);
  });

  test('worker COMPONENT_PINS mirror the shell pin ids', () => {
    for (const s of STM32_BOARD_SHELLS) {
      const expected = stm32ShellPinIds(s).map((p) => p.id);
      const got = (COMPONENT_PINS[s.type] || []).map((p) => p.id);
      assert.deepEqual(got, expected, `${s.type}: COMPONENT_PINS`);
      if (s.led) assert.ok(got.includes(s.led), `${s.type}: LED pin ${s.led} on shell`);
      if (s.serialTx) assert.ok(got.includes(s.serialTx), `${s.type}: Serial TX ${s.serialTx} on shell`);
      if (s.serialRx) assert.ok(got.includes(s.serialRx), `${s.type}: Serial RX ${s.serialRx} on shell`);
    }
    assert.equal(COMPONENT_PINS['openhw-stm32n657x0'], undefined, 'n657 stays registry-only (no pins)');
  });

  test('page manifests carry the same pins inside bounds', () => {
    for (const s of STM32_BOARD_SHELLS) {
      const m = buildStm32BoardManifest(s);
      assert.equal(m.type, s.type);
      assert.equal(m.group, 'Board Variants');
      assert.deepEqual(m.pins.map((p) => p.id), stm32ShellPinIds(s).map((p) => p.id), `${s.type}: manifest pins`);
      for (const p of m.pins) {
        assert.ok(p.x >= 0 && p.x <= m.w, `${s.type}:${p.id} x in bounds`);
        assert.ok(p.y >= 0 && p.y <= m.h, `${s.type}:${p.id} y in bounds`);
        assert.ok(p.description && p.description.length > 0, `${s.type}:${p.id} description`);
      }
      assert.equal(m.attrs.chip.default, s.chip);
    }
  });

  test('FQBN map derives from the shell table; null only where no pnum exists', () => {
    const withFqbn = STM32_BOARD_SHELLS.filter((s) => s.fqbn);
    const without = STM32_BOARD_SHELLS.filter((s) => !s.fqbn).map((s) => s.chip);
    assert.deepEqual(without.sort(), ['stm32f469i', 'stm32f769i']);
    assert.equal(withFqbn.length, 35);
    for (const s of withFqbn) {
      assert.match(s.fqbn, /^STMicroelectronics:stm32:[A-Za-z0-9_]+:pnum=[A-Za-z0-9_]+$/, `${s.chip}: fqbn shape`);
    }
    // Page wiring: constants derive FQBN/display/baud from the table and
    // the loader registers shells before the catalog build.
    const constants = readFileSync('src/pages/simulationpage/constants/simulatorConstants.js', 'utf8');
    assert.ok(constants.includes('STM32_BOARD_SHELLS.filter((s) => s.fqbn)'), 'BOARD_FQBN derived from shells');
    const loader = readFileSync('src/pages/simulationpage/utils/emulatorLoader.js', 'utf8');
    const regIdx = loader.indexOf('registerStm32BoardShells(slots)');
    const catIdx = loader.indexOf('const catalog = buildCatalog(registry, groupMapping);');
    assert.ok(regIdx > 0 && catIdx > regIdx, 'shells registered before catalog build');
    const telemetry = readFileSync('src/pages/simulationpage/utils/telemetryRegistry.js', 'utf8');
    assert.ok(telemetry.includes('STM32_BOARD_SHELLS.map((s) => [s.type, STM32_SHELL_TELEMETRY])'), 'telemetry derived from shells');
  });

  test('every non-sibling FQBN exists in the local Arduino core boards.txt (when present)', () => {
    const coreBoards = `${process.env.HOME}/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/boards.txt`;
    if (!existsSync(coreBoards)) return; // pin set is machine-local; shapes pinned above
    const txt = readFileSync(coreBoards, 'utf8');
    for (const s of STM32_BOARD_SHELLS.filter((x) => x.fqbn && !x.fqbnSibling)) {
      const pnum = s.fqbn.split('pnum=')[1];
      assert.ok(txt.includes(`.menu.pnum.${pnum}=`), `${s.chip}: pnum ${pnum} in boards.txt`);
    }
  });

  test('registry-only list is exactly the no-variant chip', () => {
    for (const r of STM32_REGISTRY_ONLY_SHELLS) {
      assert.ok(STM32F4_EMU_CHIPS.some((c) => c.chip === r.chip), `${r.chip} in runner table`);
      assert.ok(!STM32_BOARD_SHELLS.some((s) => s.chip === r.chip), `${r.chip} has no shell row`);
      assert.match(r.reason, /no Arduino-core variant/, `${r.chip}: reason`);
    }
  });
});
