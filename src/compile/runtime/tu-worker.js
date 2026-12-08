// Parallel translation-unit worker for multi-file builds
// (docs/multiworker-tu-plan.md — implemented).
//
// The main build worker posts the ALREADY-COMPILED WebAssembly.Module (a
// structured clone shares the compiled code) plus the attempt's verified pack
// specs; this worker rebuilds the same immutable VFS through toolchain.js
// (decompressed-tar cache hits) and runs clang via the shared runTool — each
// pool worker holds one persistent files Map built at init, exactly like the
// main worker's per-build Map. Results return as transferable object bytes.
import { runTool } from './run-tool.js';
import { getFs, getPack, getAuxPack, getStm32Sysroot, sha256Hex } from './toolchain.js';

const enc = new TextEncoder();
const heapMB = () => {
  try {
    const m = globalThis.performance?.memory;
    return m ? Math.round(m.usedJSHeapSize / 1048576) : null;
  } catch { return null; }
};

let module = null;
let files = null;

self.onmessage = async (event) => {
  const msg = event.data ?? {};
  if (msg.type === 'tu-init') {
    const t0 = performance.now();
    try {
      module = msg.module;
      const { files: vfs } = await getFs(() => {});
      files = new Map(vfs);
      for (const spec of msg.packs ?? []) {
        const pack = await getPack(spec);
        for (const [p, bytes] of pack.files) files.set('/' + p.replace(/^\/+/, ''), bytes);
      }
      for (const spec of msg.auxPacks ?? []) {
        const aux = await getAuxPack(spec);
        for (const [p, bytes] of aux.files) files.set('/' + p.replace(/^\/+/, ''), bytes);
      }
      if (msg.sysroot) {
        const sysroot = await getStm32Sysroot();
        for (const [p, bytes] of sysroot.files) files.set(p, bytes);
      }
      for (const h of msg.builtins ?? []) files.set(h.path, new Uint8Array(h.bytes));
      for (const h of msg.headerTabs ?? []) files.set(h.path, enc.encode(String(h.text ?? '')));
      for (const f of msg.extraFiles ?? []) files.set(f.path, new Uint8Array(f.bytes));
      if (msg.pchBytes) files.set('/build/Arduino.h.pch', new Uint8Array(msg.pchBytes));
      self.postMessage({
        type: 'tu-ready', id: msg.id, initMs: Math.round(performance.now() - t0),
        heapMB: heapMB(),
      });
    } catch (e) {
      self.postMessage({ type: 'tu-init-error', id: msg.id, error: `${e.name}: ${e.message}` });
    }
    return;
  }
  if (msg.type !== 'tu-job') return;
  try {
    files.set(msg.srcPath, new Uint8Array(msg.srcBytes));
    const r = runTool(module, files, 'clang', msg.argv ?? [], msg.outPath);
    const out = files.get(msg.outPath);
    const object = out?.byteLength ? out.slice().buffer : null;
    self.postMessage({
      type: 'tu-result', id: msg.id, exit: r.exit, trapped: r.trapped, thrown: r.thrown,
      stdout: r.stdout, stderr: r.stderr, argv: r.argv,
      ms: r.ms, bytes: r.bytes, sha256: out?.byteLength ? await sha256Hex(out) : null,
      heapMB: heapMB(), object,
    }, object ? [object] : []);
  } catch (e) {
    self.postMessage({
      type: 'tu-result', id: msg.id, exit: null, trapped: false,
      thrown: `${e.name}: ${e.message}`, stderr: e.stack ?? '', argv: ['clang', ...(msg.argv ?? [])],
      object: null, heapMB: heapMB(),
    });
  }
};
