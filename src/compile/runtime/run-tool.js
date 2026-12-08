// Shared WASI tool runner for the build worker and TU pool workers.
// Verbatim move from web/worker.js (docs/multiworker-tu-plan.md §7): one fresh
// WebAssembly.Instance per tool step over the caller's shared files map.
import { WASIHost, createWasiImports, WasiExitError } from './wasi.js';

export const PREOPENS = [
  '/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj',
];

/** argv[0] dispatch inside the same module: all three reference tools. */
export function runTool(module, files, tool, args, outputPath) {
  const t0 = performance.now();
  const host = new WASIHost({
    args: [tool, ...args],
    env: {},
    files, // shared Map: clang's object is visible to lld and objcopy
    preopens: PREOPENS,
  });
  const instance = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(instance);
  let exit = 0;
  let trapped = false;
  let thrown = null;
  try {
    if (typeof instance.exports._start !== 'function') throw new Error('guest has no _start export');
    instance.exports._start();
  } catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; thrown = `${e.name}: ${e.message}`; }
  }
  const out = outputPath ? (files.get(outputPath) ?? null) : null;
  return {
    tool,
    argv: [tool, ...args],
    exit,
    trapped,
    thrown,
    stdout: host.output.stdout,
    stderr: host.output.stderr, // exact, never paraphrased
    bytes: out?.byteLength ?? null,
    bytesBuffer: out ? out.slice().buffer : null,
    ms: Math.round(performance.now() - t0),
  };
}
