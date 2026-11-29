import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(here, '../../..');

// The owner first-party nRF52833 engine (nrf52833-periph-wasm) ships as a
// wasm-bindgen pair: the JS glue and the .wasm MUST come from the same
// build — a mismatched pair misbinds the exported ABI and the board dies
// with a confusing "missing export" instead of a clear error.
//
// Canonical bytes = the owner's committed demo/pkg of the nrf52833-periph-wasm
// Refreshed 2026-11-28 from one owner build of nrf52833-periph-wasm
// (SAADC channel latch, NVMC program/SVC flash path, SPIM2 END handshake).
// Glue + wasm MUST stay from the same build — a mixed pair misbinds exports.
//
// md5 of the same bytes (the owner's numbers):
//   glue 923f8ed420ff4086a90923a097aeb6bd
//   wasm cd1f7ad390ae6afad26f6ab1b0b756b4
const OWNER_PKG_SHA256 = {
  glue: '9e4a9402c7b6ee341fbba85a0f080790dd5b4c6a68a3438bac62fafafae77ef1',
  wasm: '28359a1fb407fedc4105d4602a38bc2d35e73583b4d626d734fb975905918283',
};

const GLUE_COPIES = [
  'src/worker/engines/microbit/nrf52833_periph_wasm.js',
  'public/vendor/board-engines/microbit/nrf52833_periph_wasm.js',
];
const WASM_COPIES = [
  'public/wasm/nrf52833_periph_wasm_bg.wasm',
  'public/vendor/board-engines/microbit/nrf52833_periph_wasm_bg.wasm',
];

// WebCrypto, not node:crypto: the vite alias maps node:crypto to the
// browser stub (it throws by design), and this test runs under vitest
// with that alias active.
async function sha256(file) {
  const buf = fs.readFileSync(file);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return Buffer.from(digest).toString('hex');
}

describe('micro:bit engine pair integrity (nrf52833-periph-wasm)', () => {
  test('every glue copy is the owner pkg build', async () => {
    for (const rel of GLUE_COPIES) {
      const file = path.join(frontendRoot, rel);
      assert.ok(fs.existsSync(file), `missing glue copy: ${rel}`);
      assert.equal(await sha256(file), OWNER_PKG_SHA256.glue, `glue copy drifted: ${rel}`);
    }
  });

  test('every wasm copy is the owner pkg build', async () => {
    for (const rel of WASM_COPIES) {
      const file = path.join(frontendRoot, rel);
      assert.ok(fs.existsSync(file), `missing wasm copy: ${rel}`);
      assert.equal(await sha256(file), OWNER_PKG_SHA256.wasm, `wasm copy drifted: ${rel}`);
    }
  });

  test('the deploy mirror exists so the vendor fallback resolves', () => {
    // The runner falls back to /vendor/board-engines/microbit/... in the
    // deployed app (node_modules is not served there).
    const dir = path.join(frontendRoot, 'public/vendor/board-engines/microbit');
    assert.ok(fs.existsSync(dir), 'deploy mirror missing');
    // The mirror carries the engine pair AND the byte-provenance README
    // (the refresh recipe lives next to the bytes it describes) — assert
    // the ENGINE files, not the directory's whole content.
    const engineFiles = fs.readdirSync(dir)
      .filter((f) => !f.endsWith('.md'))
      .sort();
    assert.deepEqual(engineFiles, ['nrf52833_periph_wasm.js', 'nrf52833_periph_wasm_bg.wasm']);
  });

  test('the glue exposes the exports the runner wires', () => {
    // Guard against a half-updated glue: every symbol the micro:bit
    // runner calls must exist in the shipped pair.
    const glue = fs.readFileSync(path.join(frontendRoot, GLUE_COPIES[0]), 'utf8');
    const exported = new Set();
    for (const m of glue.matchAll(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z0-9_]+)/gm)) {
      exported.add(m[1]);
    }
    for (const m of glue.matchAll(/^export\s*\{([^}]*)\}/gm)) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) exported.add(name);
      }
    }
    const required = [
      'reset_state', 'init', 'initSync', 'WasmCpu',
      'get_uart_output', 'uart_rx_byte',
      'uarte_take_txdma', 'uarte_complete_txdma',
      'twim_take_txdma', 'twim_complete_txdma', 'twim_take_rxdma', 'twim_complete_rxdma',
      'saadc_take_result', 'saadc_complete_result',
      'nvmc_take_erase', 'nvmc_complete_erase',
      'gpio_read_output', 'gpio_set_input', 'gpio_read_dir', 'matrix_state',
      'periph_read', 'periph_write',
      'pwm_get_duty', 'pwm_get_freq_hz', 'pwm_observe_seq_word',
    ];
    for (const name of required) {
      assert.ok(exported.has(name), `glue is missing export ${name} (mismatched pair?)`);
    }
  });
});
