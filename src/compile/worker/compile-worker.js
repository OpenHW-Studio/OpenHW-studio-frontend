// Build worker: one WebAssembly.Module, a FRESH Instance per tool step, and a
// new in-memory FS per build. No instance or artifact is reused across builds.
//
// clang.wasm here is the hash-pinned REFERENCE toolchain, NOT our build.
// No L2 verdict, no family-ready claim: an ELF is a compile artifact only.
import { WASIHost, createWasiImports, WasiExitError } from '../runtime/wasi.js';
import {
  TOOLCHAIN, BIG_AVR, BIG_RP2040, STM32_F1, ESP32,
  getModule, getGnuLdModule, getFs, getPack, getStm32Sysroot, getAuxPack, sha256Hex, releaseToolchainCaches,
  workerHeapMB, COMPILE_KEEP_MODULE,
  storeReuseBytes, loadReuseBytes, slimReuseResult, retainedReuseBytes, toolchainCacheStats,
} from '../runtime/toolchain.js';
import { makeEspImage, mergeEspImage } from '../runtime/esp32-image.js';
import { makeFullBuilder } from '../runtime/full-worker.js';

const enc = new TextEncoder();
const PREOPENS = [
  '/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj',
];
const SOURCE = '/project/sketch.c';
const OBJ = '/build/sketch.o';
const ELF = '/build/sketch.elf';
const BIN = '/build/sketch.bin';
const BIG_ELF = '/build/app.elf';
const BIG_HEX = '/build/app.hex';
const BIG_CPP = '/project/sketch.cpp';

// Flags are the exact ones used by eval/wasi-host/test-real-clang.mjs. Nothing
// here is an ABI claim: these are freestanding smoke-test steps, not a board plan.
const TARGETS = Object.freeze({
  avr: { triple: 'avr', cpu: 'atmega328p', note: 'object + ELF only; no engine run' },
  thumbv6m: { triple: 'thumbv6m-none-eabi', cpu: 'cortex-m0', note: 'object + ELF only; no engine run' },
  riscv32: { triple: 'riscv32-unknown-elf', cpu: 'generic-rv32', features: ['+m'], note: 'object + ELF only; no engine run' },
  xtensa: { triple: 'xtensa-none-elf', note: 'experimental target in this reference build; no engine run / no ready claim' },
});

let lastSignature = null;
let lastResult = null;
let lastBigSignature = null;
let lastBigResult = null;
let lastRpSignature = null;
let lastRpResult = null;
let lastStmSignature = null;
let lastStmResult = null;
const lastEspSignature = new Map();
const lastEspResult = new Map();
let clangInvocations = 0;

function progress(id, phase, detail, percent) {
  const d = phase === 'done' && typeof detail === 'string'
    ? `${detail} · workerHeap ${workerHeapMB()}MB` : detail;
  self.postMessage({ type: 'progress', id, phase, detail: d, percent });
}

function targetFlags(name) {
  const t = TARGETS[name];
  if (!t) throw new Error(`unknown target: ${name}`);
  const flags = ['-cc1', '-triple', t.triple];
  if (t.cpu) flags.push('-target-cpu', t.cpu);
  for (const f of t.features ?? []) flags.push('-target-feature', f);
  return flags;
}

/** argv[0] dispatch inside the same module: all three reference tools. */
function runTool(module, files, tool, args, outputPath) {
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

function artifactFrom(bytes) {
  return {
    name: 'sketch.elf',
    size: bytes.byteLength,
    sha256: null, // filled by caller (async digest)
    magic: Array.from(bytes.subarray(0, 4)).map(b => b.toString(16).padStart(2, '0')).join(''),
    bytes: bytes.slice().buffer,
  };
}

async function build(id, source, target) {
  const t0 = performance.now();
  const signature = await sha256Hex(enc.encode(`${TOOLCHAIN.version}\n${TOOLCHAIN.sha256}\n${target}\n${source}`));
  if (lastSignature === signature && lastResult) {
    const parts = await loadReuseBytes(signature, lastResult);
    if (parts) {
      progress(id, 'reuse', 'source + target unchanged: 0 compile steps', 100);
      const reuse = { ...lastResult, artifact: lastResult.artifact ? {
        ...lastResult.artifact,
        bytes: parts.artifact ?? null,
      } : null };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
      reuse.totalMs = Math.round(performance.now() - t0);
      self.postMessage({ ...reuse, type: 'result', id });
      return;
    }
    // Slim record's bytes evicted/unavailable: fall through to a real compile.
  }

  let moduleInfo;
  let fromMemory = false;
  const { module, meta, fromMemory: mem } = await getModule((p) => progress(id, p.phase, p.detail, p.percent));
  moduleInfo = meta;
  fromMemory = mem;
  const { files, meta: fsMeta } = await getFs((p) => progress(id, p.phase, p.detail, p.percent));

  files.set(SOURCE, enc.encode(String(source)));
  const steps = [];
  let artifact = null;
  let failure = null;
  const targetInfo = TARGETS[target];

  const run = async (name, tool, args, out, fatal) => {
    progress(id, 'step', `${name}: running`, 34 + steps.length * 20);
    const r = runTool(module, files, tool, args, out);
    if (tool === 'clang') clangInvocations++;
    const entry = {
      name, tool, argv: r.argv, exit: r.exit, trapped: r.trapped,
      stdout: r.stdout, stderr: r.stderr, bytes: r.bytes, ms: r.ms, fatal,
      thrown: r.thrown,
    };
    if (r.bytesBuffer) {
      entry.sha256 = await sha256Hex(new Uint8Array(r.bytesBuffer));
    }
    steps.push(entry);
    progress(id, 'step', `${name}: exit ${r.exit} in ${r.ms} ms`, 34 + steps.length * 20);
    if (fatal && (r.exit !== 0 || r.trapped)) {
      failure = {
        step: name,
        exit: r.exit,
        message: r.trapped ? `compiler trapped: ${r.thrown}` : `${tool} exited ${r.exit}`,
        stderr: r.stderr, // exact stderr from the failed step
      };
    }
    return r;
  };

  // 1) Frontend: source -> object.  Every invocation gets a fresh Instance.
  const c = await run(
    'clang -cc1 → sketch.o', 'clang',
    [...targetFlags(target), '-emit-obj', '-O2', SOURCE, '-o', OBJ],
    OBJ, true,
  );
  // 2) Link. Only a clean object is handed to lld; no stale object from a prior
  //    run. No --gc-sections here: this freestanding object has no _start, and
  //    gc removed every section, producing a source-independent (empty) ELF.
  if (!failure && c.bytesBuffer) {
    await run('ld.lld → sketch.elf', 'ld.lld',
      ['-o', ELF, OBJ], ELF, true);
  }
  // 3) Optional packaging via argv[0] dispatch. The reference WASI host does not
  //    implement one syscall objcopy needs ("Function not implemented"): report
  //    the exact stderr as a WARNING, keep the ELF, never pretend .bin was made.
  const elfBytes = files.get(ELF);
  if (!failure && elfBytes) {
    await run('llvm-objcopy -O binary (optional)', 'llvm-objcopy',
      ['-O', 'binary', ELF, BIN], BIN, false);
  }

  if (!failure) {
    const finalElf = files.get(ELF);
    if (!finalElf || finalElf.byteLength === 0) {
      failure = {
        step: 'ld.lld',
        exit: null,
        message: 'link produced no ELF bytes; no artifact is available',
        stderr: steps.find(s => s.tool === 'ld.lld')?.stderr ?? '',
      };
    } else {
      artifact = artifactFrom(finalElf);
      artifact.sha256 = await sha256Hex(new Uint8Array(artifact.bytes));
    }
  }

  const result = {
    type: 'result',
    id,
    ok: !failure,
    target,
    targetNote: targetInfo.note,
    artifact,
    steps,
    error: failure,
    cache: {
      clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
      clangError: moduleInfo.cacheError,
      source: 'changed',
      compileSteps: steps.filter(s => s.fatal && s.tool === 'clang').length,
      reused: false,
      moduleDownloadMs: moduleInfo.downloadMs,
      moduleCompileMs: moduleInfo.compileMs,
      vfsFiles: fsMeta.totalFiles,
      vfsMs: fsMeta.ms,
      imports: `fresh Instance per step; preopens ${PREOPENS.join(', ')}`,
      workerHeapMB: workerHeapMB(),
      reuseRetainedMB: +(((artifact?.bytes?.byteLength ?? 0)) / 1048576).toFixed(2),
      modulePinned: COMPILE_KEEP_MODULE,
    },
    stats: { clangInvocations, moduleFetchRequests: fromMemory ? 0 : moduleInfo.requests },
    totalMs: Math.round(performance.now() - t0),
  };
  lastSignature = signature;
  lastResult = (await storeReuseBytes(signature, result)) ? slimReuseResult(result) : result;
  result.cache.reuseRetainedMB = +(retainedReuseBytes(lastResult) / 1048576).toFixed(2);
  releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  result.cache.toolchain = toolchainCacheStats();
  progress(id, 'done', failure ? `FAILED: ${failure.message}` : `ELF ${artifact.size} B, sha256 ${artifact.sha256.slice(0, 12)}…`, 100);
  self.postMessage(result);
}

/**
 * Big firmware: real AVR Uno core pack + EIGHT real library packs from main
 * dist/. Every step's argv comes from the pack's own plan.json (no hand-written
 * ABI flags). Every pack is sha256-verified before a single byte is mounted.
 */
async function buildBig(id, source) {
  const t0 = performance.now();
  const signature = await sha256Hex(enc.encode(
    `big\n${TOOLCHAIN.sha256}\n${BIG_AVR.core.sha256}\n${BIG_AVR.libs.map(l => l.sha256).join(',')}\n${source}`,
  ));
  if (lastBigSignature === signature && lastBigResult) {
    const parts = await loadReuseBytes(signature, lastBigResult);
    if (parts) {
      progress(id, 'reuse', 'big firmware source + packs unchanged: 0 compile steps', 100);
      const reuse = { ...lastBigResult, artifact: lastBigResult.artifact ? {
        ...lastBigResult.artifact, bytes: parts.artifact ?? null,
      } : null };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
      reuse.totalMs = Math.round(performance.now() - t0);
      self.postMessage({ ...reuse, type: 'result', id });
      return;
    }
  }

  const { module, meta: moduleInfo, fromMemory } = await getModule((p) => progress(id, p.phase, p.detail, p.percent));
  const { files: vfs, meta: fsMeta } = await getFs((p) => progress(id, p.phase, p.detail, p.percent));
  const core = await getPack(BIG_AVR.core, (p) => progress(id, p.phase, p.detail, p.percent));
  const libs = await Promise.all(BIG_AVR.libs.map(spec => getPack(spec, (p) => progress(id, p.phase, p.detail, p.percent))));

  const files = new Map(vfs);
  for (const pack of [core, ...libs]) {
    for (const [p, bytes] of pack.files) files.set('/' + p, bytes);
  }
  // Real-pack layout quirks (no upstream file is edited): Servo's header asks
  // for avr/ServoTimers.h; the pack stores it flat, so add a mount alias.
  if (files.has('/include/Servo/ServoTimers.h')) {
    files.set('/include/Servo/avr/ServoTimers.h', files.get('/include/Servo/ServoTimers.h'));
  }
  files.set(BIG_CPP, enc.encode(String(source)));

  const steps = [];
  let artifact = null;
  let failure = null;
  const run = async (name, tool, args, out, fatal) => {
    progress(id, 'step', `${name}: running`, 52 + steps.length * 14);
    const r = runTool(module, files, tool, args, out);
    if (tool === 'clang') clangInvocations++;
    const entry = {
      name, tool, argv: r.argv, exit: r.exit, trapped: r.trapped,
      stdout: r.stdout, stderr: r.stderr, bytes: r.bytes, ms: r.ms, fatal, thrown: r.thrown,
    };
    if (r.bytesBuffer) entry.sha256 = await sha256Hex(new Uint8Array(r.bytesBuffer));
    steps.push(entry);
    progress(id, 'step', `${name}: exit ${r.exit} in ${r.ms} ms`, 52 + steps.length * 14);
    if (fatal && (r.exit !== 0 || r.trapped)) {
      failure = {
        step: name, exit: r.exit,
        message: r.trapped ? `compiler trapped: ${r.thrown}` : `${tool} exited ${r.exit}`,
        stderr: r.stderr,
      };
    }
    return r;
  };
  const expand = (argv, values) => argv.flatMap(a => (a in values ? values[a] : [a]));

  const corePlan = core.plan;
  const includeDirs = [...new Set([
    ...corePlan.includeDirs,
    ...libs.flatMap(l => l.plan.includeDirs ?? []),
  ])];
  const compileStep = corePlan.steps.find(s => s.id === 'sketch');
  if (!compileStep) throw new Error('core pack plan has no sketch step');
  const c = await run('clang (plan.json) → sketch.o', 'clang',
    expand(compileStep.argv, {
      '{{IN}}': [BIG_CPP],
      '{{OUT}}': [OBJ],
      '{{DEFINES}}': corePlan.defines ?? [],
      '{{INCLUDES}}': includeDirs.flatMap(d => ['-I/' + d]),
    }), OBJ, true);

  if (!failure && c.bytesBuffer) {
    const a = corePlan.artifacts;
    const libObjs = libs.flatMap(l => l.plan.artifacts?.objects ?? []);
    const linkStep = corePlan.steps.find(s => s.id === 'link');
    if (!linkStep) throw new Error('core pack plan has no link step');
    await run('ld.lld (plan.json) → app.elf', 'ld.lld',
      expand(linkStep.argv, {
        '{{LINK_SCRIPT}}': ['/' + a.script],
        '{{CRT}}': ['/' + a.crt],
        '{{OBJS}}': [OBJ, ...libObjs.map(p => '/' + p)],
        '{{CORE}}': ['/' + a.core],
        '{{LIBS}}': (a.libs ?? []).map(p => '/' + p),
        '{{OUT}}': [BIG_ELF],
      }), BIG_ELF, true);
  }

  // llvm-objcopy is dispatched via argv[0]. The reference clang.wasm fails the
  // same way under node:wasi ("Function not implemented"): report the EXACT
  // stderr as a warning and keep the ELF. No hex is claimed unless it exists.
  if (!failure && files.get(BIG_ELF)) {
    await run('llvm-objcopy -O ihex (optional)', 'llvm-objcopy',
      ['-O', 'ihex', BIG_ELF, BIG_HEX], BIG_HEX, false);
  }

  if (!failure) {
    const elf = files.get(BIG_ELF);
    if (!elf?.byteLength) {
      failure = {
        step: 'ld.lld', exit: null,
        message: 'link produced no ELF bytes; no artifact is available',
        stderr: steps.find(s => s.tool === 'ld.lld')?.stderr ?? '',
      };
    } else {
      artifact = { ...artifactFrom(elf), name: 'bigfirmware.elf' };
      artifact.sha256 = await sha256Hex(new Uint8Array(artifact.bytes));
    }
  }

  const packStats = [core, ...libs].map(p => p.stats);
  const result = {
    type: 'result', id, ok: !failure, mode: 'big', target: 'avr-uno',
    targetNote: 'real AVR Uno core pack + 8 library packs; object/ELF only — no engine run, no L2, no ready claim',
    libraries: BIG_AVR.libs.map(l => l.name),
    packs: packStats,
    artifact, steps, error: failure,
    cache: {
      clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
      clangError: moduleInfo.cacheError,
      source: 'changed',
      compileSteps: steps.filter(s => s.fatal && s.tool === 'clang').length,
      reused: false,
      moduleDownloadMs: moduleInfo.downloadMs,
      moduleCompileMs: moduleInfo.compileMs,
      vfsFiles: fsMeta.totalFiles,
      vfsMs: fsMeta.ms,
      packs: `${packStats.length} verified packs · ${packStats.reduce((n, p) => n + p.files, 0)} files · ${packStats.reduce((n, p) => n + p.bytes, 0)} B unpacked`,
      imports: `fresh Instance per step; preopens ${PREOPENS.join(', ')}`,
      workerHeapMB: workerHeapMB(),
      reuseRetainedMB: +(((artifact?.bytes?.byteLength ?? 0)) / 1048576).toFixed(2),
      modulePinned: COMPILE_KEEP_MODULE,
    },
    stats: {
      clangInvocations,
      moduleFetchRequests: fromMemory ? 0 : moduleInfo.requests,
      packFetchRequests: moduleInfo.cacheState === 'cache-hit' ? 0 : (fromMemory ? 0 : packStats.length),
    },
    totalMs: Math.round(performance.now() - t0),
  };
  lastBigSignature = signature;
  lastBigResult = (await storeReuseBytes(signature, result)) ? slimReuseResult(result) : result;
  result.cache.reuseRetainedMB = +(retainedReuseBytes(lastBigResult) / 1048576).toFixed(2);
  releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  result.cache.toolchain = toolchainCacheStats();
  progress(id, 'done', failure ? `FAILED: ${failure.message}`
    : `big firmware ELF ${artifact.size} B, sha256 ${artifact.sha256.slice(0, 12)}…`, 100);
  self.postMessage(result);
}

/** RP2040 Pico: real full + pruned pico core packs, plan-driven compile/link. */
async function buildRp2040(id, source) {
  const t0 = performance.now();
  const signature = await sha256Hex(enc.encode(
    `rp2040\n${TOOLCHAIN.sha256}\n${BIG_RP2040.packs.map(p => p.sha256).join(',')}\n${source}`,
  ));
  if (lastRpSignature === signature && lastRpResult) {
    const parts = await loadReuseBytes(signature, lastRpResult);
    if (parts) {
      progress(id, 'reuse', 'RP2040 source + packs unchanged: 0 compile steps', 100);
      const reuse = { ...lastRpResult, artifact: lastRpResult.artifact ? {
        ...lastRpResult.artifact, bytes: parts.artifact ?? null,
      } : null };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
      reuse.totalMs = Math.round(performance.now() - t0);
      self.postMessage({ ...reuse, type: 'result', id });
      return;
    }
  }

  const { module, meta: moduleInfo, fromMemory } = await getModule((p) => progress(id, p.phase, p.detail, p.percent));
  const { files: vfs, meta: fsMeta } = await getFs((p) => progress(id, p.phase, p.detail, p.percent));
  const packs = await Promise.all(BIG_RP2040.packs.map(spec => getPack(spec, (p) => progress(id, p.phase, p.detail, p.percent))));
  const files = new Map(vfs);
  for (const pack of packs) for (const [p, bytes] of pack.files) files.set('/' + p, bytes);
  files.set(BIG_CPP, enc.encode(String(source)));
  const plan = packs[1].plan; // pruned pack owns the transformed plan + linker script
  const steps = [];
  let artifact = null;
  let failure = null;
  const run = async (name, tool, args, out, fatal) => {
    progress(id, 'step', `${name}: running`, 55 + steps.length * 18);
    const r = runTool(module, files, tool, args, out);
    if (tool === 'clang') clangInvocations++;
    const entry = {
      name, tool, argv: r.argv, exit: r.exit, trapped: r.trapped,
      stdout: r.stdout, stderr: r.stderr, bytes: r.bytes, ms: r.ms, fatal, thrown: r.thrown,
    };
    if (r.bytesBuffer) entry.sha256 = await sha256Hex(new Uint8Array(r.bytesBuffer));
    steps.push(entry);
    progress(id, 'step', `${name}: exit ${r.exit} in ${r.ms} ms`, 55 + steps.length * 18);
    if (fatal && (r.exit !== 0 || r.trapped)) {
      failure = {
        step: name, exit: r.exit,
        message: r.trapped ? `compiler trapped: ${r.thrown}` : `${tool} exited ${r.exit}`,
        stderr: r.stderr,
      };
    }
    return r;
  };
  const expand = (argv, values) => argv.flatMap(a => {
    for (const [k, v] of Object.entries(values)) {
      if (a === k) return v;
      if (a.includes(k)) return [a.replace(k, v[0])];
    }
    return [a];
  });

  const c = await run('clang (pico plan) → sketch.o', 'clang',
    expand(plan.steps.find(s => s.id === 'sketch').argv, {
      '{{INCLUDES}}': plan.includes ?? [],
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [BIG_CPP],
      '{{OUT}}': [OBJ],
    }), OBJ, true);

  if (!failure && c.bytesBuffer) {
    await run('ld.lld (pico plan) → app.elf', 'ld.lld',
      expand(plan.steps.find(s => s.id === 'link').argv, {
        '{{LINKER_SCRIPT}}': ['/link/memmap_default.ld'],
        '{{OBJS}}': (plan.directObjects ?? []).map(p => p === '{{SKETCH_OBJ}}' ? OBJ : p),
        '{{LIBS}}': plan.libraries ?? [],
        '{{OUT}}': [BIG_ELF],
      }), BIG_ELF, true);
  }
  if (!failure) {
    const elf = files.get(BIG_ELF);
    if (!elf?.byteLength) {
      failure = {
        step: 'ld.lld', exit: null,
        message: 'link produced no ELF bytes; no artifact is available',
        stderr: steps.find(s => s.tool === 'ld.lld')?.stderr ?? '',
      };
    } else {
      artifact = { ...artifactFrom(elf), name: 'pico-blink.elf' };
      artifact.sha256 = await sha256Hex(new Uint8Array(artifact.bytes));
    }
  }
  const packStats = packs.map(p => p.stats);
  const result = {
    type: 'result', id, ok: !failure, mode: 'rp2040', target: 'rp2040:rp2040:rpipico',
    targetNote: 'real RP2040 pico core packs (full headers + pruned objects); ELF only — no boot2/UF2 packaging, no engine run, no L2, no ready claim',
    libraries: [], packs: packStats, artifact, steps, error: failure,
    cache: {
      clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
      clangError: moduleInfo.cacheError,
      source: 'changed',
      compileSteps: steps.filter(s => s.fatal && s.tool === 'clang').length,
      reused: false,
      moduleDownloadMs: moduleInfo.downloadMs,
      moduleCompileMs: moduleInfo.compileMs,
      vfsFiles: fsMeta.totalFiles,
      vfsMs: fsMeta.ms,
      packs: `${packStats.length} verified packs · ${packStats.reduce((n, p) => n + p.files, 0)} files · ${packStats.reduce((n, p) => n + p.bytes, 0)} B unpacked`,
      imports: `fresh Instance per step; preopens ${PREOPENS.join(', ')}`,
      workerHeapMB: workerHeapMB(),
      reuseRetainedMB: +(((artifact?.bytes?.byteLength ?? 0)) / 1048576).toFixed(2),
      modulePinned: COMPILE_KEEP_MODULE,
    },
    stats: {
      clangInvocations,
      moduleFetchRequests: fromMemory ? 0 : moduleInfo.requests,
      packFetchRequests: fromMemory ? 0 : packStats.length,
    },
    totalMs: Math.round(performance.now() - t0),
  };
  lastRpSignature = signature;
  lastRpResult = (await storeReuseBytes(signature, result)) ? slimReuseResult(result) : result;
  result.cache.reuseRetainedMB = +(retainedReuseBytes(lastRpResult) / 1048576).toFixed(2);
  releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  result.cache.toolchain = toolchainCacheStats();
  progress(id, 'done', failure ? `FAILED: ${failure.message}`
    : `RP2040 ELF ${artifact.size} B, sha256 ${artifact.sha256.slice(0, 12)}…`, 100);
  self.postMessage(result);
}

/**
 * STM32F1 Blue Pill: the regenerated path-clean pack is driven strictly by its
 * own plan.steps[] (docs/stm32-browser-contract.md). No flag is invented here.
 */
async function buildStm32(id, source) {
  const t0 = performance.now();
  const signature = await sha256Hex(enc.encode(
    `stm32-f1\n${TOOLCHAIN.sha256}\n${STM32_F1.pack.sha256}\n${source}`,
  ));
  if (lastStmSignature === signature && lastStmResult) {
    const parts = await loadReuseBytes(signature, lastStmResult);
    if (parts) {
      progress(id, 'reuse', 'STM32F1 source + pack unchanged: 0 compile steps', 100);
      const reuse = { ...lastStmResult, artifact: lastStmResult.artifact ? {
        ...lastStmResult.artifact, bytes: parts.artifact ?? null,
      } : null };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
      reuse.totalMs = Math.round(performance.now() - t0);
      self.postMessage({ ...reuse, type: 'result', id });
      return;
    }
  }

  const { module, meta: moduleInfo, fromMemory } = await getModule((p) => progress(id, p.phase, p.detail, p.percent));
  const { files: vfs, meta: fsMeta } = await getFs((p) => progress(id, p.phase, p.detail, p.percent));
  const [pack, sysroot] = await Promise.all([
    getPack(STM32_F1.pack, (p) => progress(id, p.phase, p.detail, p.percent)),
    getStm32Sysroot(),
  ]);
  const plan = pack.plan;
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    throw new Error('STM32 pack plan has no steps[]; refusing to invent argv');
  }

  const files = new Map(vfs);
  for (const [p, bytes] of sysroot.files) files.set(p, bytes);
  // clang's own builtin headers must win over GCC's namesake: GCC's arm_acle.h
  // calls __builtin_arm_* intrinsics this reference clang does not provide.
  for (const [p, bytes] of vfs) {
    if (p.startsWith('/usr/include/__') || /^\/usr\/include\/arm_(acle|neon)/.test(p)) files.set(p, bytes);
  }
  for (const [p, bytes] of pack.files) files.set('/' + p, bytes);
  const SRC = '/build/sketch.cpp';
  const OBJ = '/build/sketch.o';
  const ELF = '/build/app.elf';
  const BIN = '/build/app.bin';
  files.set(SRC, enc.encode(String(source)));

  const steps = [];
  let artifact = null;
  let failure = null;
  const expand = (argv, values) => argv.flatMap(a => {
    for (const [k, v] of Object.entries(values)) {
      if (a === k) return v;
      if (a.includes(k)) return [a.replace(k, v[0])];
    }
    return [a];
  });
  const run = async (step, fatal) => {
    progress(id, 'step', `${step.id}/${step.tool}: running`, 55 + steps.length * 13);
    const values = {
      '{{INCLUDES}}': (plan.includes ?? []).map(d => '-I/' + d.replace(/^\/+/, '')),
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [step.id === 'link' ? OBJ : step.id === 'objcopy' ? ELF : SRC],
      '{{OUT}}': [step.id === 'sketch' ? OBJ : step.id === 'link' ? ELF : BIN],
      '{{LINK_SCRIPT}}': ['/' + plan.linkerScript.replace(/^\/+/, '')],
      '{{OBJS}}': (plan.directObjects ?? []).map(p => p === '{{SKETCH_OBJ}}' ? OBJ : p),
      '{{LIBS}}': plan.libraries ?? [],
    };
    const argv = expand(step.argv, values);
    const out = step.id === 'sketch' ? OBJ : step.id === 'link' ? ELF : BIN;
    const r = runTool(module, files, step.tool, argv, out);
    if (step.tool === 'clang') clangInvocations++;
    const entry = {
      name: `${step.id} (plan.json)`, tool: step.tool, argv: r.argv,
      exit: r.exit, trapped: r.trapped, stdout: r.stdout, stderr: r.stderr,
      bytes: r.bytes, ms: r.ms, fatal, thrown: r.thrown,
    };
    if (r.bytesBuffer) entry.sha256 = await sha256Hex(new Uint8Array(r.bytesBuffer));
    steps.push(entry);
    progress(id, 'step', `${step.id}/${step.tool}: exit ${r.exit} in ${r.ms} ms`, 55 + steps.length * 13);
    if (fatal && (r.exit !== 0 || r.trapped)) {
      failure = {
        step: step.id, exit: r.exit,
        message: r.trapped ? `compiler trapped: ${r.thrown}` : `${step.tool} exited ${r.exit}`,
        stderr: r.stderr,
      };
    }
    return r;
  };

  for (const step of plan.steps) {
    if (failure) break;
    if (step.tool === 'llvm-objcopy') {
      // Optional packaging. The reference WASI tool fails it with an exact
      // stderr ("Function not implemented", also seen under node:wasi control);
      // report verbatim as a warning, keep the ELF, never claim a .bin.
      await run(step, false);
    } else {
      await run(step, true);
    }
  }

  if (!failure) {
    const elf = files.get(ELF);
    if (!elf?.byteLength) {
      failure = {
        step: 'link', exit: null,
        message: 'link produced no ELF bytes; no artifact is available',
        stderr: steps.find(s => s.tool === 'ld.lld')?.stderr ?? '',
      };
    } else {
      artifact = {
        name: 'bluepill-f1.elf',
        size: elf.byteLength,
        sha256: await sha256Hex(elf.slice()),
        magic: Array.from(elf.subarray(0, 4)).map(b => b.toString(16).padStart(2, '0')).join(''),
        bytes: elf.slice().buffer,
      };
    }
  }

  const result = {
    type: 'result', id, ok: !failure, mode: 'stm32', target: STM32_F1.board,
    targetNote: 'real STM32F1 Blue Pill core pack, plan.steps[] verbatim; ELF only — no engine run, no L2, no ready claim',
    libraries: [], packs: [pack.stats], artifact, steps, error: failure,
    cache: {
      clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
      clangError: moduleInfo.cacheError,
      source: 'changed',
      compileSteps: steps.filter(s => s.fatal && s.tool === 'clang').length,
      reused: false,
      moduleDownloadMs: moduleInfo.downloadMs,
      moduleCompileMs: moduleInfo.compileMs,
      vfsFiles: fsMeta.totalFiles,
      vfsMs: fsMeta.ms,
      packs: `${pack.stats.files} verified pack files · ${pack.stats.bytes} B unpacked · flagsHash ${pack.stats.flagsHash.slice(0, 12)}…`,
      sysroot: `${sysroot.stats.files} pinned GCC/newlib headers at /usr/include`,
      imports: `fresh Instance per step; preopens ${PREOPENS.join(', ')}`,
      workerHeapMB: workerHeapMB(),
      reuseRetainedMB: +(((artifact?.bytes?.byteLength ?? 0)) / 1048576).toFixed(2),
      modulePinned: COMPILE_KEEP_MODULE,
    },
    stats: {
      clangInvocations,
      moduleFetchRequests: fromMemory ? 0 : moduleInfo.requests,
      packFetchRequests: fromMemory ? 0 : 1,
      planSteps: plan.steps.map(s => `${s.id}:${s.tool}`),
    },
    totalMs: Math.round(performance.now() - t0),
  };
  lastStmSignature = signature;
  lastStmResult = (await storeReuseBytes(signature, result)) ? slimReuseResult(result) : result;
  result.cache.reuseRetainedMB = +(retainedReuseBytes(lastStmResult) / 1048576).toFixed(2);
  releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  result.cache.toolchain = toolchainCacheStats();
  progress(id, 'done', failure ? `FAILED: ${failure.message}`
    : `STM32F1 ELF ${artifact.size} B, sha256 ${artifact.sha256.slice(0, 12)}…`, 100);
  self.postMessage(result);
}

/**
 * ESP32: real hash-pinned core pack (classic Xtensa LX6 or C3 RISC-V) plus
 * pinned GCC sysroot headers and pack-local lld overlays. Every argv token
 * comes from the pack's own plan.json; only host absolute paths are remapped to
 * VFS paths (and GCC-driver-only flags that the harvested plan already lists
 * in droppedFlags are absent by construction). No engine run / no L2 / no ready.
 */
async function buildEsp32(id, source, boardName) {
  const t0 = performance.now();
  progress(id, 'esp32', `buildEsp32 entered: ${boardName}`, 1);
  const cfg = ESP32[boardName];
  if (!cfg) throw new Error(`unknown esp32 board: ${boardName}`);
  const signature = await sha256Hex(enc.encode(
    `esp32\n${boardName}\n${TOOLCHAIN.sha256}\n${cfg.pack.sha256}\n${cfg.sysroot.sha256}\n${cfg.overlay.sha256}\n${source}`,
  ));
  if (lastEspSignature.get(boardName) === signature && lastEspResult.has(boardName)) {
    const stored = lastEspResult.get(boardName);
    const parts = await loadReuseBytes(signature, stored);
    if (parts) {
      progress(id, 'reuse', `${boardName}: source + packs unchanged: 0 compile steps`, 100);
      const reuse = {
        ...stored,
        artifact: stored.artifact ? { ...stored.artifact, bytes: parts.artifact ?? null } : null,
        merged: stored.merged ? { ...stored.merged, bytes: parts.merged ?? null } : null,
      };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
      reuse.totalMs = Math.round(performance.now() - t0);
      self.postMessage({ ...reuse, type: 'result', id });
      return;
    }
  }

  const { module, meta: moduleInfo, fromMemory } = await getModule(
    (p) => progress(id, p.phase, p.detail, p.percent));
  const { files: vfs, meta: fsMeta } = await getFs(
    (p) => progress(id, p.phase, p.detail, p.percent));
  const core = await getPack(cfg.pack,
    (p) => progress(id, p.phase, p.detail, p.percent));
  const sysroot = await getAuxPack(cfg.sysroot,
    (p) => progress(id, p.phase, p.detail, p.percent));
  const overlay = await getAuxPack(cfg.overlay,
    (p) => progress(id, p.phase, p.detail, p.percent));

  const files = new Map(vfs);
  for (const pack of [core, sysroot, overlay]) {
    for (const [p, bytes] of pack.files) files.set('/' + p.replace(/^\/+/, ''), bytes);
  }
  files.set(BIG_CPP, enc.encode(String(source)));

  const plan = core.plan;
  const target = plan.targets[cfg.fqbn];
  if (!target) throw new Error(`${cfg.fqbn} absent from pack plan.json`);
  const steps = [];
  let artifact = null;
  let merged = null;
  let failure = null;
  const run = async (name, tool, args, out, fatal) => {
    progress(id, 'step', `${name}: running`, 56 + steps.length * 20);
    const r = runTool(module, files, tool, args, out);
    if (tool === 'clang') clangInvocations++;
    const entry = {
      name, tool, argv: r.argv, exit: r.exit, trapped: r.trapped,
      stdout: r.stdout, stderr: r.stderr, bytes: r.bytes, ms: r.ms, fatal, thrown: r.thrown,
    };
    if (r.bytesBuffer) entry.sha256 = await sha256Hex(new Uint8Array(r.bytesBuffer));
    steps.push(entry);
    progress(id, 'step', `${name}: exit ${r.exit} in ${r.ms} ms`, 56 + steps.length * 20);
    if (fatal && (r.exit !== 0 || r.trapped)) {
      failure = {
        step: name, exit: r.exit,
        message: r.trapped ? `compiler trapped: ${r.thrown}` : `${tool} exited ${r.exit}`,
        stderr: r.stderr, // exact tool stderr, never paraphrased
      };
    }
    return r;
  };
  const stepTime = async (name, fn) => {
    const ts = performance.now();
    try {
      await fn();
      steps.push({ name, tool: 'js', exit: 0, trapped: false, stderr: '', bytes: null,
        ms: Math.round(performance.now() - ts), fatal: false });
    } catch (e) {
      const message = `${e.name}: ${e.message}`;
      steps.push({ name, tool: 'js', exit: 1, trapped: false, stderr: message, bytes: null,
        ms: Math.round(performance.now() - ts), fatal: true });
      failure = { step: name, exit: 1, message, stderr: message };
    }
  };

  // Derive the harvested -iprefix root from plan.json itself (never typed in).
  const ipIdx = target.includes.indexOf('-iprefix');
  const idfPrefix = ipIdx >= 0 ? target.includes[ipIdx + 1] : null;
  if (!idfPrefix) throw new Error(`${cfg.fqbn}: plan has no -iprefix root`);
  const remap = (tok) => {
    if (tok === idfPrefix) return '/inc/idf/';
    if (tok.startsWith(idfPrefix)) return '/inc/idf/' + tok.slice(idfPrefix.length);
    if (tok.startsWith('-I/tmp/')) return '-I/project';
    if (tok.includes('/qio_qspi/include')) return '-I/inc/qio';
    if (tok.includes('/cores/esp32')) return '-I/inc/core';
    if (tok.includes('/variants/esp32')) return '-I/inc/variant';
    return tok;
  };

  const preamble = [
    '-target', cfg.triple, '-fintegrated-as', '-nostdinc++',
    `--sysroot=/sysroot/${cfg.arch}`,
    '-isystem', `/sysroot/${cfg.arch}/include/c++/14.2.0`,
    '-isystem', `/sysroot/${cfg.arch}/include/c++/14.2.0/${cfg.arch}`,
    '-isystem', `/sysroot/lib/gcc/${cfg.arch}/14.2.0/include`,
    '-isystem', `/sysroot/lib/gcc/${cfg.arch}/14.2.0/include-fixed`,
  ];
  const compileArgv = ['clang', ...preamble];
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') compileArgv.push(BIG_CPP);
    else if (tok === '{{OUT}}') compileArgv.push(OBJ);
    else if (tok === '{{INCLUDES}}') compileArgv.push(...target.includes.map(remap));
    else compileArgv.push(remap(tok));
  }
  const c = await run('clang (ESP32 plan) → sketch.o', 'clang', compileArgv.slice(1), OBJ, true);

  let resolvedLibs = 0;
  if (!failure && c.bytesBuffer) {
    const DRIVER_ONLY = new Set([
      '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
      '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL',
      '-mlongcalls', '-mdisable-hardware-atomics',
      '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw',
    ]);
    const libs = target.libs.map(t => `/lnk/lib${t.slice(2)}.a`).filter((p) => {
      const ok = files.has(p);
      if (ok) resolvedLibs++;
      return ok;
    });
    const linkArgv = [];
    const la = target.link.argv;
    for (let i = 0; i < la.length; i++) {
      const tok = la[i];
      if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-')
        || tok.startsWith('-L') || tok === '-o') continue;
      if (tok === '-T') { linkArgv.push('-T', '/lnk/' + la[++i]); continue; }
      if (tok === '{{OBJS}}') { linkArgv.push(OBJ, '/obj/core.a'); continue; }
      if (tok === '{{LIBS}}') { linkArgv.push(...libs); continue; }
      if (tok === '{{OUT}}') { linkArgv.push('-o', BIG_ELF); continue; }
      linkArgv.push(tok);
    }
    await run('ld.lld (ESP32 plan) → app.elf', 'ld.lld', linkArgv, BIG_ELF, true);
  }

  if (!failure) {
    const elf = files.get(BIG_ELF);
    if (!elf?.byteLength) {
      failure = {
        step: 'ld.lld', exit: null,
        message: 'link produced no ELF bytes; no artifact is available',
        stderr: steps.find(s => s.tool === 'ld.lld')?.stderr ?? '',
      };
    } else {
      artifact = { ...artifactFrom(elf), name: `${boardName}.elf` };
      artifact.sha256 = await sha256Hex(new Uint8Array(artifact.bytes));
      artifact.machine = elf.length > 19 ? new DataView(elf.buffer, elf.byteOffset, elf.byteLength).getUint16(18, true) : null;
      await stepTime('esp-image: ELF → 0xE9 app image', async () => {
        const app = await makeEspImage(elf, {
          chip: boardName, flashMode: 'dio', flashSize: '4MB', flashFreq: '80m',
          elfSha256Offset: 0xb0,
        });
        if (app[0] !== 0xe9) throw new Error('app image has no 0xE9 magic');
        files.set('/build/app.bin', app);
        const blobs = {
          bootloader: files.get('/lnk/bootloader.bin'),
          partitions: files.get('/lnk/partitions.bin'),
          bootApp0: files.get('/lnk/boot_app0.bin'),
          app,
        };
        for (const [k, b] of Object.entries(blobs)) if (!b?.byteLength) throw new Error(`missing ${k} blob`);
        const image = mergeEspImage(blobs, boardName);
        merged = {
          name: `${boardName}-merged.bin`,
          size: image.bytes.length,
          sha256: await sha256Hex(image.bytes),
          magic: Array.from(image.bytes.subarray(0, 4)).map(b => b.toString(16).padStart(2, '0')).join(''),
          appBinBytes: app.length,
          appBinMagic: Array.from(app.subarray(0, 4)).map(b => b.toString(16).padStart(2, '0')).join(''),
          appBinSha256: await sha256Hex(app),
          placed: image.placed,
          bytes: image.bytes.slice().buffer,
        };
      });
    }
  }

  const packStats = [core, sysroot, overlay].map(p => p.stats);
  const result = {
    type: 'result', id, ok: !failure, mode: 'esp32', target: cfg.fqbn,
    board: boardName,
    targetNote: `real ${cfg.fqbn} core pack + pinned GCC sysroot + pack-local lld overlay; ELF + 0xE9 app/merged.bin from pack blobs — no engine run, no L2, no ready claim`,
    libraries: [], packs: packStats, artifact, merged, steps, error: failure,
    resolvedLibs, libTokens: target.libs.length,
    cache: {
      clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
      clangError: moduleInfo.cacheError,
      source: 'changed',
      compileSteps: steps.filter(s => s.fatal && s.tool === 'clang').length,
      reused: false,
      moduleDownloadMs: moduleInfo.downloadMs,
      moduleCompileMs: moduleInfo.compileMs,
      vfsFiles: fsMeta.totalFiles,
      vfsMs: fsMeta.ms,
      packs: `${packStats.length} verified packs · ${packStats.reduce((n, p) => n + p.files, 0)} files · ${packStats.reduce((n, p) => n + p.bytes, 0)} B unpacked`,
      imports: `fresh Instance per step; preopens ${PREOPENS.join(', ')}`,
      workerHeapMB: workerHeapMB(),
      reuseRetainedMB: +((((artifact?.bytes?.byteLength ?? 0) + (merged?.bytes?.byteLength ?? 0))) / 1048576).toFixed(2),
      modulePinned: COMPILE_KEEP_MODULE,
    },
    stats: {
      clangInvocations,
      moduleFetchRequests: fromMemory ? 0 : moduleInfo.requests,
      packFetchRequests: fromMemory ? 0 : 3,
    },
    totalMs: Math.round(performance.now() - t0),
  };
  lastEspSignature.set(boardName, signature);
  lastEspResult.set(boardName, (await storeReuseBytes(signature, result)) ? slimReuseResult(result) : result);
  result.cache.reuseRetainedMB = +(retainedReuseBytes(lastEspResult.get(boardName)) / 1048576).toFixed(2);
  releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  result.cache.toolchain = toolchainCacheStats();
  progress(id, 'done', failure ? `FAILED: ${failure.message}`
    : `ESP32 ELF ${artifact.size} B / merged ${merged?.size ?? 0} B, sha256 ${artifact.sha256.slice(0, 12)}…, machine ${artifact.machine}`, 100);
  self.postMessage(result);
}

// Full-UI board builds share the exact same verifier, VFS and WASI runner.
const fullBuild = makeFullBuilder({
  enc, PREOPENS,
  getModule, getGnuLdModule, getFs, getPack, getAuxPack, getStm32Sysroot, sha256Hex,
  makeEspImage, mergeEspImage,
  runTool, progress,
  storeReuseBytes, loadReuseBytes, slimReuseResult, retainedReuseBytes,
  releaseToolchainCaches, toolchainCacheStats, keepModule: COMPILE_KEEP_MODULE,
  post: (result) => self.postMessage(result),
});

/** TIER-3 ZIP library TU: compile unmodified source with the supplied argv. */
async function buildLibrary(msg) {
  const { module } = await getModule((p) => progress(msg.id, p.phase, p.detail, p.percent));
  const { files: vfs } = await getFs((p) => progress(msg.id, p.phase, p.detail, p.percent));
  const files = new Map(vfs);
  for (const entry of msg.files ?? []) files.set(entry.path, new Uint8Array(entry.bytes));
  const r = runTool(module, files, 'clang', msg.argv ?? [], msg.objectPath ?? '/build/lib.o');
  const obj = files.get(msg.objectPath ?? '/build/lib.o');
  const steps = [{
    name: 'clang (ZIP library TU)', tool: 'clang', argv: r.argv, exit: r.exit,
    trapped: r.trapped, thrown: r.thrown, stdout: r.stdout, stderr: r.stderr,
    bytes: r.bytes, ms: r.ms, fatal: true,
  }];
  const ok = r.exit === 0 && !r.trapped && !!obj?.byteLength;
  self.postMessage({
    type: 'result', id: msg.id, ok, kind: 'library', steps,
    object: ok ? {
      bytes: obj.slice().buffer, size: obj.byteLength,
      sha256: await sha256Hex(obj.slice()),
    } : null,
    error: ok ? null : {
      step: 'clang (ZIP library TU)', exit: r.exit,
      message: r.trapped ? `compiler trapped: ${r.thrown}` : `clang exited ${r.exit}`,
      stderr: r.stderr,
    },
    cache: { vfsFiles: files.size }, totalMs: r.ms,
  });
}

self.onmessage = async (event) => {
  const msg = event.data ?? {};
  if (msg.type === 'build-library') {
    try { await buildLibrary(msg); }
    catch (e) {
      self.postMessage({ type: 'result', id: msg.id, ok: false, kind: 'library', steps: [],
        object: null, error: { step: 'worker', exit: null, message: `${e.name}: ${e.message}`, stderr: '' } });
    }
    return;
  }
  if (msg.type !== 'build') return;
  try {
    if (msg.mode === 'fqbn') await fullBuild(msg.id, msg.source ?? '', msg.cfg ?? {});
    else if (msg.mode === 'big') await buildBig(msg.id, msg.source ?? '');
    else if (msg.mode === 'rp2040') await buildRp2040(msg.id, msg.source ?? '');
    else if (msg.mode === 'stm32') await buildStm32(msg.id, msg.source ?? '');
    else if (msg.mode === 'esp32' || msg.mode === 'esp32c3') {
      await buildEsp32(msg.id, msg.source ?? '', msg.mode === 'esp32c3' ? 'c3' : (msg.board ?? 'classic'));
    } else await build(msg.id, msg.source ?? '', msg.target ?? 'avr');
  } catch (e) {
    self.postMessage({
      type: 'result', id: msg.id, ok: false, artifact: null, steps: [],
      error: { step: 'worker', exit: null, message: `${e.name}: ${e.message}`, stderr: '' },
      totalMs: 0,
    });
    progress(msg.id, 'error', `${e.name}: ${e.message}`, 100);
  } finally {
    // Drop ~150 MB of decompressed pack tar caches immediately after each build;
    // Cache API on disk still serves subsequent compiles without keeping RAM pinned.
    // keepModule follows COMPILE_KEEP_MODULE (default true = warm module+VFS;
    // `VITE_COMPILE_KEEP_MODULE=0` releases the ~80 MB module too — see toolchain.js).
    releaseToolchainCaches({ keepModule: COMPILE_KEEP_MODULE });
  }
};
