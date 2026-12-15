// Construct Stm32f4Runner in node to verify its chip resolution
// (type→chip, bare-token chip attr, serial pins) against the
// STM32F4_EMU_CHIPS table. boot() runs async and falls back to idle
// in node (no browser importEngine/fetch), so only constructor-time
// state is asserted; full boots are covered by the e2e specs.
import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { Stm32f4Runner } from '../../../src/worker/runners/stm32f4-runner.ts';

function mk(boardType, opts = {}) {
  return new Stm32f4Runner('', [{ id: 'b1', type: boardType, attrs: {} }], [], () => {}, {
    boardType, boardId: 'b1', ...opts,
  });
}

describe('runner construction probe', () => {
  test('late-chip types resolve to facade chips', () => {
    const cases = [
      ['openhw-stm32f767zi', {}, 'stm32f767zi'],
      ['openhw-nucleo-f767zi', {}, 'stm32f767zi'],
      ['openhw-stm32h750vb', {}, 'stm32h750vb'],
      ['openhw-stm32f446re', {}, 'stm32f446re'],
      ['openhw-stm32f407ve', {}, 'stm32f407ve'],
      ['openhw-stm32f429', {}, 'stm32f429'],
      ['openhw-stm32f4', {}, 'stm32f407'],
      ['openhw-stm32f767zi', { chip: 'F767ZI' }, 'stm32f767zi'],
      ['openhw-stm32f767zi', { chip: 'stm32wb09ke' }, 'stm32wb09ke'],
    ];
    for (const [t, opts, want] of cases) {
      const r = mk(t, opts);
      assert.equal(r.chip, want, `${t} ${JSON.stringify(opts)}`);
      try { r.close?.(); } catch { /* idle boot */ }
    }
  });
  test('serial pins follow the Serial port', () => {
    const r3 = mk('openhw-stm32f767zi');
    assert.ok(r3.uartTxPins.includes('PB10'), `usart3 tx pins: ${r3.uartTxPins}`);
    const r1 = mk('openhw-stm32f446re');
    assert.ok(r1.uartTxPins.includes('PA2'), `usart2 tx pins: ${r1.uartTxPins}`);
    const r0 = mk('openhw-stm32f429');
    assert.ok(r0.uartTxPins.includes('PA9'), `usart1 tx pins: ${r0.uartTxPins}`);
  });
});
