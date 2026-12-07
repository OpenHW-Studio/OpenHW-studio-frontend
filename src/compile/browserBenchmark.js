/**
 * Short (<200ms) device capability benchmark for the in-browser WASM compiler.
 * Checks WebAssembly + Worker support, reported RAM/cores, and runs a tiny
 * memory + WASM compile micro-benchmark without downloading the 80 MB clang.wasm.
 */

// Minimal valid WASM module: (module (func (export "f") (param i32) (result i32) local.get 0 i32.const 1 i32.add))
const TINY_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x41, 0x01, 0x6a, 0x0b,
]);

let cachedResult = null;

/**
 * Run a fast device capability check for in-browser compilation.
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<{ tier: 'capable'|'limited'|'unsupported', benchMs: number, cores: number|null, memoryGb: number|null, wasmOk: boolean, summary: string }>}
 */
export async function runBrowserCompileBenchmark({ force = false } = {}) {
  if (cachedResult && !force) return cachedResult;

  const cores = typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
    ? navigator.hardwareConcurrency
    : null;
  const memoryGb = typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory)
    ? navigator.deviceMemory
    : null;
  const hasWasm = typeof WebAssembly === 'object' && typeof WebAssembly.compile === 'function';
  const hasWorker = typeof Worker === 'function';

  if (!hasWasm || !hasWorker) {
    cachedResult = {
      tier: 'unsupported',
      benchMs: 0,
      cores,
      memoryGb,
      wasmOk: false,
      summary: 'Browser lacks WebAssembly or Web Worker support; use Backend compiler.',
    };
    return cachedResult;
  }

  const t0 = performance.now();
  let wasmOk = false;
  try {
    // 1. Touch a 2 MB buffer (simulates VFS/pack decompression memory bandwidth).
    const buf = new Uint8Array(2 * 1024 * 1024);
    let acc = 0;
    for (let i = 0; i < buf.length; i += 64) {
      buf[i] = i & 0xff;
      acc = (acc + buf[i]) & 0xff;
    }
    // 2. Compile & instantiate a tiny WASM module.
    const mod = await WebAssembly.compile(TINY_WASM);
    const inst = await WebAssembly.instantiate(mod);
    wasmOk = typeof inst.exports?.f === 'function' && inst.exports.f(41 + (acc & 0)) === 42;
  } catch {
    wasmOk = false;
  }
  const benchMs = Math.round(performance.now() - t0);

  if (!wasmOk || (memoryGb !== null && memoryGb < 2)) {
    cachedResult = {
      tier: 'unsupported',
      benchMs,
      cores,
      memoryGb,
      wasmOk,
      summary: `Device is too constrained for WASM toolchain (${memoryGb ?? '?'} GB RAM, ${benchMs} ms). Use Backend compiler.`,
    };
    return cachedResult;
  }

  const lowRam = memoryGb !== null && memoryGb < 4;
  const lowCores = cores !== null && cores <= 2;
  const slowBench = benchMs > 120;
  const tier = (lowRam || lowCores || slowBench) ? 'limited' : 'capable';

  const specs = [
    cores !== null ? `${cores} cores` : null,
    memoryGb !== null ? `${memoryGb} GB RAM` : null,
    `${benchMs} ms check`,
  ].filter(Boolean).join(', ');

  cachedResult = {
    tier,
    benchMs,
    cores,
    memoryGb,
    wasmOk,
    summary: tier === 'capable'
      ? `Device ready for in-browser compile (${specs}).`
      : `Device may be slow for in-browser compile (${specs}); Backend compiler recommended.`,
  };
  return cachedResult;
}

