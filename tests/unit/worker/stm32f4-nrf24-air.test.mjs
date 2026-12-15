import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import { Stm32f4Runner } from '../../../src/worker/runners/stm32f4-runner.ts';

// NRF24 air-pair runner wiring (FEATURES limitation #8 residual):
// two openhw-nrf24l01 modules on ONE board/engine instance — shared
// SPI1 pins (SCK/MOSI/MISO), distinct CSN (PA4 / PB13) and CE
// (PA3 / PB14). buildBusSpecs must register BOTH engine regfiles
// (peripheral SPI1, framing nrf24, per-instance CS): the engine
// links every pair of nrf24 regfiles at registration, so air
// exchange needs no JS pumping (proven engine-side by
// test_nrf24_air.mjs + the FE-vendored-bytes probe). The runner's
// CE poll re-attempts a MAX_RT-retained head via the facade's
// spi.nrfAirFlush on a guest CE rising edge (the modeled CE pulse).
process.on('unhandledRejection', () => { /* headless boot has no engine */ });

function buildRunner() {
  const r = new Stm32f4Runner(
    ':00000001FF',
    [
      { id: 'f41', type: 'openhw-stm32f4', attrs: {} },
      { id: 'nrfA', type: 'openhw-nrf24l01', attrs: {} },
      { id: 'nrfB', type: 'openhw-nrf24l01', attrs: {} },
    ],
    [
      { from: 'f41:PA5', to: 'nrfA:SCK' }, { from: 'f41:PA5', to: 'nrfB:SCK' },
      { from: 'f41:PA7', to: 'nrfA:MOSI' }, { from: 'f41:PA7', to: 'nrfB:MOSI' },
      { from: 'f41:PA6', to: 'nrfA:MISO' }, { from: 'f41:PA6', to: 'nrfB:MISO' },
      { from: 'f41:PA4', to: 'nrfA:CSN' },
      { from: 'f41:PA3', to: 'nrfA:CE' },
      { from: 'f41:PB13', to: 'nrfB:CSN' },
      { from: 'f41:PB14', to: 'nrfB:CE' },
    ],
    () => {},
    { boardId: 'f41' },
  );
  try { r.stop?.(); } catch { /* ignore */ }
  return r;
}

describe('stm32f4 NRF24 air pair (two modules, one engine instance)', () => {
  test('buildBusSpecs registers both regfiles + CE peers, taps per CS', () => {
    const r = buildRunner();
    const withAssets = {};
    r['buildBusSpecs'](withAssets);

    const regs = withAssets.ext_devices?.spiRegfiles || [];
    assert.equal(regs.length, 2, `expected 2 spiRegfiles, got ${JSON.stringify(regs)}`);
    const byCs = Object.fromEntries(regs.map((x) => [x.cs, x]));
    for (const cs of ['PA4', 'PB13']) {
      assert.ok(byCs[cs], `regfile for CS ${cs} missing`);
      assert.equal(byCs[cs].peripheral, 'SPI1');
      assert.equal(byCs[cs].framing, 'nrf24');
      assert.equal(byCs[cs].size, 32);
    }

    const peers = r['f4NrfPeers'] || [];
    assert.equal(peers.length, 2, 'expected 2 recorded air peers');
    const peerByCs = Object.fromEntries(peers.map((p) => [p.cs, p]));
    assert.equal(peerByCs.PA4?.cePin, 'PA3');
    assert.equal(peerByCs.PB13?.cePin, 'PB14');
    assert.equal(peerByCs.PA4?.peri, 'SPI1');
    assert.equal(peerByCs.PB13?.peri, 'SPI1');

    const tapCs = new Set((withAssets.spi || []).map((s) => s.cs));
    assert.ok(tapCs.has('PA4') && tapCs.has('PB13'), `tap specs missing a CS: ${[...tapCs]}`);
    try { r.stop?.(); } catch { /* ignore */ }
  });

  test('nrfCePoll flushes only on CE rising edges, per peer', () => {
    const r = buildRunner();
    const withAssets = {};
    r['buildBusSpecs'](withAssets);

    const odr = { A: 0, B: 0 };
    const calls = [];
    r['mcu'] = {
      periphRead: (addr) => {
        if (addr === 0x40020000 + 0x14) return odr.A >>> 0;
        if (addr === 0x40020400 + 0x14) return odr.B >>> 0;
        return 0;
      },
      spi: { nrfAirFlush: (peri, cs) => { calls.push([peri, cs]); return true; } },
    };

    r['nrfCePoll']();
    assert.deepEqual(calls, [], 'no flush while CE low');

    odr.A |= (1 << 3); // PA3 = nrfA CE rises
    r['nrfCePoll']();
    assert.deepEqual(calls, [['SPI1', 'PA4']]);

    r['nrfCePoll']();
    assert.equal(calls.length, 1, 'held-high CE must not re-flush');

    odr.A &= ~(1 << 3);
    odr.B |= (1 << 14); // PB14 = nrfB CE rises
    r['nrfCePoll']();
    assert.deepEqual(calls, [['SPI1', 'PA4'], ['SPI1', 'PB13']]);

    r['f4NrfPeers'] = [];
    odr.A |= (1 << 3);
    r['nrfCePoll']();
    assert.equal(calls.length, 2, 'no peers -> no flush, no throw');
    try { r.stop?.(); } catch { /* ignore */ }
  });
});
