import { packageELF, parseELF } from './elf-package.js';
import { uf2ImageWithFs } from './elf-analysis.js';
import { LayeredVfs } from './vfs.js';
import { parseDiagnostics } from './diagnostics.js';
import { checkAvrAssemblyTabs } from './asm-check.js';
import { COMPILE_KEEP_MODULE, workerHeapMB } from './toolchain.js';

const SHT_NOBITS = 8;
const SHF_ALLOC = 2;
const PT_LOAD = 1;

/**
 * LLD honours the harvested RP2040 linker script's absolute `.heap` assignment
 * by placing non-allocatable sections at file offsets near 0x2000_0000. The
 * linker output is a valid ELF but carries ~512 MB of zero padding that no
 * flash image ever uses (the reference GNU ld ELF is ~1.7 MB). Repack the SAME
 * section bytes without that padding: allocated sections and all PT_LOAD
 * program headers are copied verbatim, SHT_NOBITS keeps its declared virtual
 * size (it occupies no file bytes), and every sh_offset/e_shoff is rewritten
 * deterministically. If anything looks inconsistent we return null and publish
 * the linker output untouched — never a fabricated or clamped artifact.
 */
function compactElf32(bytes) {
  if (!bytes || bytes.length < 52 || bytes[4] !== 1 || bytes[5] !== 1) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shoff = dv.getUint32(32, true);
  const shentsize = dv.getUint16(46, true);
  const shnum = dv.getUint16(48, true);
  const phoff = dv.getUint32(28, true);
  const phentsize = dv.getUint16(42, true);
  const phnum = dv.getUint16(44, true);
  if (!shoff || shentsize < 40 || !shnum || shoff + shnum * shentsize > bytes.length) return null;
  if (phoff && (!phentsize || phoff + phnum * phentsize > bytes.length)) return null;
  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    sections.push({
      o, type: dv.getUint32(o + 4, true), flags: dv.getUint32(o + 8, true),
      align: dv.getUint32(o + 32, true), offset: dv.getUint32(o + 16, true),
      size: dv.getUint32(o + 20, true),
    });
  }
  // Keep every allocated section and every PT_LOAD file range at its original
  // offset, so the compiled firmware image is byte-for-byte unchanged.
  let prefixEnd = 52 + phnum * phentsize;
  const segments = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    const off = dv.getUint32(o + 4, true), filesz = dv.getUint32(o + 16, true);
    segments.push({ o, type: dv.getUint32(o, true), offset: off, filesz });
    if (!filesz || off >= prefixEnd) continue;
    if (off + filesz > prefixEnd) prefixEnd = off + filesz;
  }
  for (const s of sections) {
    if (!(s.flags & SHF_ALLOC) || s.type === SHT_NOBITS) continue;
    if (s.offset + s.size > prefixEnd) prefixEnd = s.offset + s.size;
  }
  if (prefixEnd > bytes.length) return null;

  const newOffsets = new Array(shnum);
  const tail = [];
  let cursor = prefixEnd;
  for (let i = 0; i < shnum; i++) {
    const s = sections[i];
    if ((s.flags & SHF_ALLOC) && s.type !== SHT_NOBITS) {
      newOffsets[i] = s.offset;
      continue;
    }
    const align = s.align > 1 && (s.align & (s.align - 1)) === 0 ? s.align : 1;
    const pad = (align - (cursor % align)) % align;
    if (pad) { tail.push(new Uint8Array(pad)); cursor += pad; }
    newOffsets[i] = cursor;
    if (s.type === SHT_NOBITS) continue; // no file bytes, keep sh_size as-is
    if (s.offset + s.size > bytes.length) return null;
    tail.push(bytes.subarray(s.offset, s.offset + s.size));
    cursor += s.size;
  }
  const newShoff = cursor + ((4 - (cursor % 4)) % 4);
  const out = new Uint8Array(newShoff + shnum * shentsize);
  out.set(bytes.subarray(0, prefixEnd), 0);
  let at = prefixEnd;
  for (const chunk of tail) { out.set(chunk, at); at += chunk.length; }
  out.set(bytes.subarray(shoff, shoff + shnum * shentsize), newShoff);
  const odv = new DataView(out.buffer);
  odv.setUint32(32, newShoff, true); // e_shoff
  for (let i = 0; i < shnum; i++) odv.setUint32(newShoff + i * shentsize + 16, newOffsets[i], true);
  // Non-PT_LOAD segments (e.g. RISCV_ATTRIBUTES) can live in the padded tail.
  // Repoint them at the section that carried their bytes; never guess.
  for (const seg of segments) {
    if (!seg.filesz || seg.offset < prefixEnd) continue;
    const idx = sections.findIndex((s, i) => s.type !== SHT_NOBITS && s.offset === seg.offset
      && s.size >= seg.filesz && newOffsets[i] !== undefined);
    if (idx < 0) return null;
    odv.setUint32(seg.o + 4, newOffsets[idx], true); // p_offset
  }
  if (out.byteLength >= bytes.byteLength) return null;
  return { bytes: out, removed: bytes.byteLength - out.byteLength };
}

// Full-UI board builds. Uses the SAME toolchain, pack verifier and WASI runner
// as the existing suites. Nothing here invents a flag: every argv token comes
// from the selected pack's own plan.json; only {{PLACEHOLDERS}} are substituted
// and host paths are remapped to the in-memory VFS.
//
// Honesty: an artifact is a compile artifact only. No engine run, no L2,
// no family-ready claim. A board without a real core pack is REFUSED.

const SRC = '/build/sketch.cpp';
const OBJ = '/build/sketch.o';
const ELF = '/build/app.elf';

function expand(argv, values) {
  return argv.flatMap((a) => {
    for (const [k, v] of Object.entries(values)) {
      if (a === k) return v;
      if (a.includes(k)) return [a.replace(k, v[0])];
    }
    return [a];
  });
}

function shaOrNull(bytes, sha256Hex) {
  return bytes ? sha256Hex(bytes) : null;
}

const OBJECT_CACHE_MAX = 64;
const OBJECT_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const USER_OBJ_CACHE = 'openhw-user-obj-v1';
const objectCache = new Map();
let objectCacheBytes = 0;

function cacheObject(key, entry) {
  const prev = objectCache.get(key);
  if (prev) objectCacheBytes -= prev.bytes.byteLength;
  if (prev) objectCache.delete(key);
  objectCache.set(key, entry);
  objectCacheBytes += entry.bytes.byteLength;
  // Evict oldest until both caps hold (ESP32 objects can be megabytes each;
  // a count-only cap could still retain ~100 MB in this worker).
  while (objectCache.size > OBJECT_CACHE_MAX || objectCacheBytes > OBJECT_CACHE_MAX_BYTES) {
    const oldestKey = objectCache.keys().next().value;
    if (oldestKey === undefined) break;
    objectCacheBytes -= objectCache.get(oldestKey).bytes.byteLength;
    objectCache.delete(oldestKey);
  }
}

function tabIncludeFlags(cfg) {
  const dirs = new Set();
  for (const t of cfg.tabs ?? []) {
    if (!/\.h$/i.test(t.name)) continue;
    dirs.add('/build');
    const parts = String(t.name).split('/');
    for (let i = 1; i < parts.length; i++) {
      dirs.add('/build/' + parts.slice(0, i).join('/'));
    }
  }
  return [...dirs].map((d) => `-I${d}`);
}

async function readPersistentObj(key) {
  try {
    if (!globalThis.caches) return null;
    const c = await globalThis.caches.open(USER_OBJ_CACHE);
    const resp = await c.match(`/user-obj/${key}`);
    if (!resp) return null;
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const sha256 = resp.headers.get('X-Obj-SHA256') ?? '';
    const stderr = decodeURIComponent(resp.headers.get('X-Obj-Stderr') ?? '');
    return { bytes, sha256, stderr };
  } catch { return null; }
}

async function writePersistentObj(key, entry) {
  try {
    if (!globalThis.caches) return;
    const c = await globalThis.caches.open(USER_OBJ_CACHE);
    await c.put(`/user-obj/${key}`, new Response(entry.bytes, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Obj-SHA256': entry.sha256,
        'X-Obj-Stderr': encodeURIComponent((entry.stderr ?? '').slice(0, 2048)),
      },
    }));
  } catch { /* ignore quota / private mode */ }
}

function headerSigFor(cfg) {
  const hdrs = (cfg.tabs ?? [])
    .filter((t) => /\.h$/i.test(t.name))
    .map((t) => `${t.name}:${t.source ?? ''}`)
    .sort();
  return hdrs.join('\u0000');
}

/** Compile tiers (no invented flags; every tier keeps the same planBuild
 *  argv/link, so artifacts are byte-identical for the same input — PCH stays
 *  opt-in via cfg.usePch because its DWARF differs):
 *  Tier 0 (reuse): whole-result signature hit in makeFullBuilder — identical
 *    source+packs+libs+zips+tabs hit `cache.signature` and return in ~0 ms
 *    with `cache.reused=true, compileSteps=0`.
 *  Tier 1 (incremental): per-TU object cache (memory + Cache API
 *    USER_OBJ_CACHE). An edited sketch recompiles only the TUs whose
 *    source bytes changed; unchanged tabs/ZIP TUs hit `cachedCompileStep`
 *    (step entry `cached:true, ms:0`). Link always re-runs.
 *  Tier 2 (full): current planBuild path, every TU compiled fresh.
 */
/** Cache-key prefix binding an object to the exact pack set it was compiled
 *  against. argv alone is not enough: pruned and full packs share include
 *  path strings but differ in header CONTENT (e.g. an omitted header), so a
 *  full-pack object must never satisfy a strict pruned-pack build. The
 *  ATTEMPT's specs are used (state.packSpecs), not cfg.packs: cfg always
 *  lists every board pack, while an attempt mounts only its own subset.
 *  BUGFIX (tier audit): the prefix must also cover RP2040 pack `layers`
 *  (family pack carrying Arduino.h), ESP32 `auxPacks`, and library pack
 *  sha256/flagsHash — previously a layer/lib bytes change with the same
 *  fqbn/key could satisfy a stale cached object. */
function packKeyPrefix(state, cfg) {
  const specSig = (p) => (typeof p === 'string' ? p : [
    p?.sha256 ?? '', p?.key ?? p?.name ?? '', p?.flagsHash ?? '',
    ...((p?.layers ?? []).map((l) => `${l?.sha256 ?? ''}:${l?.key ?? ''}`)),
  ].join(':'));
  return [
    cfg?.fqbn ?? '',
    ...(state?.packSpecs ?? []).map(specSig),
    ...(cfg?.libs ?? []).map(specSig),
    ...(cfg?.zips ?? []).map((z) => z?.sha256 ?? z?.name ?? ''),
    ...(cfg?.auxPacks ?? []).map((a) => `${a?.sha256 ?? ''}:${a?.key ?? a?.name ?? ''}:${a?.url ?? ''}`),
  ].join('|');
}

async function objectCacheKey(ctx, tool, headerSig, argv, srcBytes, keyPrefix) {
  const keyBytes = ctx.enc.encode(`${keyPrefix}\u0000${tool}\u0000${headerSig}\u0000${argv.join('\u0000')}\u0000`);
  const combined = new Uint8Array(keyBytes.length + srcBytes.length);
  combined.set(keyBytes, 0);
  combined.set(srcBytes, keyBytes.length);
  return ctx.sha256Hex(combined);
}

async function cachedCompileStep(ctx, state, name, tool, args, srcPath, outPath, headerSig, fatal, keyPrefix = '') {
  const srcBytes = state.files.get(srcPath);
  if (srcBytes) {
    const keyBytes = ctx.enc.encode(`${keyPrefix}\u0000${tool}\u0000${headerSig}\u0000${args.join('\u0000')}\u0000`);
    const combined = new Uint8Array(keyBytes.length + srcBytes.length);
    combined.set(keyBytes, 0);
    combined.set(srcBytes, keyBytes.length);
    const key = await ctx.sha256Hex(combined);
    let hit = objectCache.get(key);
    if (!hit) {
      hit = await readPersistentObj(key);
      if (hit) cacheObject(key, hit);
    }
    if (hit) {
      const copy = hit.bytes.slice(0);
      state.files.set(outPath, copy);
      state.steps.push({
        name: `${name} (cached)`, tool, argv: [...args], exit: 0, trapped: false, thrown: null,
        stdout: '', stderr: hit.stderr, bytes: copy.length, sha256: hit.sha256, ms: 0, fatal, cached: true,
      });
      ctx.progress(state.id, 'step', `${name}: cached (0 ms)`, 52 + state.steps.length * 12);
      return { exit: 0, trapped: false, thrown: null, stdout: '', stderr: hit.stderr, bytes: copy.length, bytesBuffer: copy.buffer };
    }
    const r = await step(ctx, state, name, tool, args, outPath, fatal);
    if (r.exit === 0 && !r.trapped && r.bytesBuffer) {
      const bytes = new Uint8Array(r.bytesBuffer.slice(0));
      const sha256 = await ctx.sha256Hex(bytes);
      const entry = { bytes, stderr: r.stderr, sha256 };
      cacheObject(key, entry);
      await writePersistentObj(key, entry);
    }
    return r;
  }
  return step(ctx, state, name, tool, args, outPath, fatal);
}

function asmFlagsFromCompileArgv(compileArgv, srcTok, outTok) {
  const out = [];
  for (let i = 0; i < compileArgv.length; i++) {
    const a = compileArgv[i];
    if (a === srcTok || a === outTok || a === '-c' || a === '-x') {
      if (a === '-x') i++;
      continue;
    }
    if (/^-std=|^-(?:fno-rtti|fno-exceptions|fpermissive|fexceptions|fuse-cxa-atexit)$/.test(a)) continue;
    out.push(a);
  }
  return out;
}

/**
 * Adapt a harvested C++ sketch argv for a plain C translation unit. clang
 * rejects `-std=gnu++*` for C inputs ("invalid argument '-std=gnu++23' not
 * allowed with 'C'"), so map the C++ dialect to a C dialect (gnu++11 -> gnu11,
 * newer -> gnu17, matching the families' harvested c_flags) and force `-x c`.
 * All other tokens (target, defines, includes, warnings) pass through verbatim.
 */
export function cTuArgv(argv, srcPath) {
  const out = [];
  let hasX = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-x' && i + 1 < argv.length) {
      hasX = true;
      out.push('-x', 'c');
      i++;
      continue;
    }
    if (/^-std=/.test(a) && a.includes('++')) {
      out.push(a.includes('++11') ? a.replace('++11', '11') : a.replace(/\+\+.*$/, '17'));
      continue;
    }
    if (a === srcPath && !hasX) out.push('-x', 'c');
    out.push(a);
  }
  return out;
}

const isCTab = (name) => /\.c$/i.test(String(name));

// ---- optional precompiled Arduino.h (cfg.usePch, default off) --------------
// Measured with the pinned clang.wasm (Node WASI spike): sketch TU ~3.5x
// faster steady-state, emitted code identical, DWARF smaller/different — so
// PCH artifacts are NOT byte-identical to a non-PCH host reference. Opt-in
// only; the PCH is built with the exact plan argv (source swapped to the
// pack's Arduino.h) and cached in Cache API under a key covering the full
// argv + attempt pack specs, so any flag/define/header change invalidates.
const PCH_CACHE = 'openhw-pch-v1';
const PCH_PATH = '/build/Arduino.h.pch';

function withPchArgv(argv, srcPath) {
  const out = [];
  let inserted = false;
  for (const tok of argv) {
    if (tok === srcPath && !inserted) { out.push('-include-pch', PCH_PATH); inserted = true; }
    out.push(tok);
  }
  return inserted ? out : argv;
}

async function ensurePch(ctx, state, cfg, compileArgv) {
  try {
    if ((cfg.tabs ?? []).some((t) => /(?:^|\/)Arduino\.h$/i.test(t.name))) return null;
    const keyTokens = compileArgv.filter((t) => t !== SRC && t !== OBJ && t !== ELF);
    const key = await ctx.sha256Hex(ctx.enc.encode(
      ['pch-v1', packKeyPrefix(state, cfg), ...keyTokens].join('\u0000')));
    try {
      const cache = await globalThis.caches?.open(PCH_CACHE);
      const hit = cache ? await cache.match(`/pch/${key}`) : null;
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (bytes.byteLength && await ctx.sha256Hex(bytes) === hit.headers.get('X-Pch-Sha256')) {
          state.files.set(PCH_PATH, bytes);
          state.steps.push({
            name: 'pch (Arduino.h) cache hit', tool: 'clang', argv: [], exit: 0,
            trapped: false, thrown: null, stdout: '', stderr: '',
            bytes: bytes.byteLength, ms: 0, fatal: false,
            sha256: await ctx.sha256Hex(bytes), cached: true,
          });
          return PCH_PATH;
        }
      }
    } catch { /* cache unavailable: build below */ }

    const candidates = [...state.files.keys()]
      .filter((p) => p.endsWith('/Arduino.h'))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
    if (!candidates.length) return null;
    const arduinoH = candidates[0];

    const argv = [];
    let sawSource = false;
    for (let i = 0; i < compileArgv.length; i++) {
      const t = compileArgv[i];
      if (t === SRC) { argv.push('-x', 'c++-header', arduinoH); sawSource = true; continue; }
      if (t === OBJ || t === ELF || t === '-o') continue;
      if (t === '-MMD' || t === '-MD') continue;
      if (t === '-MF' || t === '-MT' || t === '-MQ') { i++; continue; }
      if (t === '-x' && i + 1 < compileArgv.length) { argv.push('-x', 'c++-header'); i++; continue; }
      argv.push(t);
    }
    if (!sawSource) return null;
    argv.push('-emit-ast', '-o', PCH_PATH);
    const r = await step(ctx, state, 'pch (Arduino.h) build', 'clang', argv, PCH_PATH, false);
    if (r.exit !== 0 || r.trapped) return null;
    const bytes = state.files.get(PCH_PATH);
    if (!bytes?.byteLength) return null;
    try {
      const cache = await globalThis.caches.open(PCH_CACHE);
      await cache.put(`/pch/${key}`, new Response(bytes, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Pch-Sha256': await ctx.sha256Hex(bytes),
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }));
    } catch { /* best effort */ }
    return PCH_PATH;
  } catch {
    return null;
  }
}

// ---- multi-worker TU pool -------------------------------------------------
// Extra .cpp/.c tabs are independent objects. On machines with enough RAM
// (navigator.deviceMemory >= 8, never the deciding factor alone) and a
// multi-file build (>= TU_POOL_MIN uncached tabs), compile them in parallel
// Web Workers. Each pool worker receives the ALREADY-COMPILED module (shared
// compiled code via structured clone) and re-derives the immutable VFS from
// the tar cache. Any pool error falls back to the sequential path, so the
// feature can only change latency, never the produced bytes.
const TU_POOL_MIN = 5;
const TU_POOL_MAX = 3;

function tuPoolSize(cfg) {
  try {
    const forced = cfg.tuPool ?? globalThis.__tuPoolSize;
    const hwCap = Math.max(0, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1);
    if (forced !== undefined) return Math.max(0, Math.min(TU_POOL_MAX, hwCap, Number(forced) || 0));
    if (!globalThis.Worker) return 0;
    const mem = globalThis.navigator?.deviceMemory;
    if (mem !== undefined && mem < 8) return 0;
    const familyCap = cfg.family === 'esp32' ? 2 : TU_POOL_MAX;
    return Math.min(familyCap, hwCap);
  } catch {
    return 0;
  }
}

function notePoolFallback(state, detail) {
  state.poolFallback = true;
  state.steps.push({
    name: `TU pool unavailable (${detail}) — sequential fallback`, tool: 'pool', argv: [],
    exit: 0, trapped: false, thrown: null, stdout: '', stderr: detail,
    bytes: null, ms: 0, fatal: false,
  });
}

export async function compileTabsInPool(ctx, state, cfg, items) {
  // §9 risk guard: one oversized TU (e.g. a generated parser table) makes
  // even a 2-worker pool a RAM hazard on small devices — stay sequential.
  const maxSrc = items.reduce((m, it) => Math.max(m, state.files?.get(it.tuPath)?.byteLength ?? 0), 0);
  if (maxSrc > 512 * 1024) return null;
  const poolSize = Math.min(tuPoolSize(cfg), items.length);
  if (!ctx.module || poolSize < 2) return null;
  const workers = [];
  const pending = new Map();
  const results = new Map();
  let nextId = 0;
  try {
    for (let i = 0; i < poolSize; i++) workers.push(new Worker(new URL('./tu-worker.js', import.meta.url), { type: 'module' }));
  } catch {
    for (const w of workers) w.terminate();
    notePoolFallback(state, 'worker construction failed');
    return null;
  }
  const terminateAll = () => { for (const w of workers) w.terminate(); };
  if (cfg.tuPoolKill) {
    terminateAll();
    notePoolFallback(state, 'pool killed by test hook tuPoolKill');
    return null;
  }
  // Init payload: specs only (workers fetch+verify themselves from the tar
  // cache the main worker just warmed), plus the VFS extras a TU compile
  // needs beyond core+lib packs: ESP32 aux packs, STM32 sysroot (+ clang
  // builtin headers overlay), header tabs, and the PCH when enabled.
  const initBuiltins = [];
  if (cfg.family === 'stm32') {
    for (const p of state.files.keys()) {
      if (p.startsWith('/usr/include/__') || /^\/usr\/include\/arm_(acle|neon)/.test(p)) {
        const b = state.files.get(p);
        if (b) initBuiltins.push({ path: p, bytes: b.slice().buffer });
      }
    }
  }
  const initPch = state.pchPath ? state.files.get(PCH_PATH) : null;
  const initPayload = {
    type: 'tu-init',
    module: ctx.module,
    packs: [...(state.packSpecs ?? []), ...(state.libPackSpecs ?? [])],
    auxPacks: (cfg.auxPacks ?? []).filter((a) => a?.url).map((a) => ({ ...a, name: a.key })),
    sysroot: cfg.family === 'stm32',
    builtins: initBuiltins,
    headerTabs: (cfg.tabs ?? []).filter((t) => /\.h$/i.test(t.name))
      .map((t) => ({ path: `/build/${t.name}`, text: String(t.source ?? '') })),
    // ZIP library files live only in the main worker's VFS overlay
    // (/inc/zip/...); pool workers re-derive packs but never see them
    // unless shipped here. Ship every mounted ZIP file (bounded count).
    extraFiles: [...state.files.keys()]
      .filter((p) => p.startsWith('/inc/zip/'))
      .slice(0, 512)
      .map((p) => ({ path: p, bytes: state.files.get(p).slice().buffer })),
    pchBytes: initPch ? initPch.slice().buffer : null,
  };
  const initPromise = Promise.all(workers.map((w, i) => new Promise((resolve, reject) => {
    const id = `init-${i}`;
    const timer = setTimeout(() => reject(new Error('TU pool init timeout')), 120000);
    w.onmessage = (ev) => {
      const m = ev.data ?? {};
      if (m.type === 'tu-ready' && m.id === id) {
        clearTimeout(timer);
        (state.poolTelemetry ??= []).push({ worker: i, initMs: m.initMs ?? null, heapAfterInitMB: m.heapMB ?? null });
        resolve();
      } else if (m.type === 'tu-init-error' && m.id === id) {
        clearTimeout(timer); reject(new Error(m.error));
      }
    };
    w.onerror = (ev) => { clearTimeout(timer); reject(new Error(String(ev?.message ?? 'TU worker error'))); };
    w.postMessage({ ...initPayload, id });
  })));
  try {
    await initPromise;
  } catch (e) {
    terminateAll();
    notePoolFallback(state, String(e?.message ?? e).slice(0, 160));
    return null;
  }
  for (const w of workers) {
    w.onmessage = (ev) => {
      const m = ev.data ?? {};
      if (m.type !== 'tu-result') return;
      const entry = pending.get(m.id);
      if (!entry) return;
      pending.delete(m.id);
      entry.resolve(m);
    };
    w.onerror = (ev) => {
      for (const [, entry] of pending) entry.reject(new Error(String(ev?.message ?? 'TU worker error')));
      pending.clear();
    };
  }
  const jobs = items.map((item, idx) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const source = state.files.get(item.tuPath);
    const copy = source.slice();
    workers[idx % poolSize].postMessage({
      type: 'tu-job', id, argv: item.argv, srcPath: item.tuPath, outPath: item.out,
      srcBytes: copy.buffer,
    }, [copy.buffer]);
  }));
  try {
    const settled = await Promise.allSettled(jobs);
    settled.forEach((s2, i) => {
      if (s2.status === 'fulfilled') {
        results.set(items[i].out, s2.value);
        if (s2.value.heapMB != null) (state.poolTelemetry ??= []).push({ job: items[i].out, heapAfterJobMB: s2.value.heapMB });
      } else {
        results.set(items[i].out, { poolError: s2.reason });
      }
    });
  } finally {
    terminateAll();
  }
  return results;
}

async function compileUserTabs(ctx, state, cfg, compileArgv, srcTok, outTok, headerSig) {
  const tuObjects = [];
  const tabs = cfg.tus ?? [];
  const prepared = tabs.map((name, i) => {
    const tuPath = `/build/${name}`;
    const out = `/build/tab${i}.o`;
    let argv = compileArgv.map((tok) => (tok === srcTok ? tuPath : tok === outTok ? out : tok));
    if (isCTab(name)) argv = cTuArgv(argv, tuPath);
    else if (cfg.usePch && state.pchPath) argv = withPchArgv(argv, tuPath);
    return { i, name, tuPath, out, argv };
  });
  for (const item of prepared) {
    state.files.set(item.tuPath,
      ctx.enc.encode(`#line 1 "${item.name}"\n${String(cfg.tabs?.find((t) => t.name === item.name)?.source ?? '')}`));
  }
  // Same key recipe as cachedCompileStep: sha256(prefix|tool|headerSig|argv + source).
  const uncached = [];
  for (const item of prepared) {
    const src = state.files.get(item.tuPath);
    const keyBytes = ctx.enc.encode(`${packKeyPrefix(state, cfg)}\u0000clang\u0000${headerSig}\u0000${item.argv.join('\u0000')}\u0000`);
    const combined = new Uint8Array(keyBytes.length + src.length);
    combined.set(keyBytes, 0);
    combined.set(src, keyBytes.length);
    if (!objectCache.has(await ctx.sha256Hex(combined))) uncached.push(item);
  }
  const uncachedBytes = uncached.reduce((n, it) => n + (state.files.get(it.tuPath)?.byteLength ?? 0), 0);
  let pooled = null;
  if (uncached.length >= TU_POOL_MIN && uncachedBytes >= 64 * 1024) {
    pooled = await compileTabsInPool(ctx, state, cfg, uncached);
  }
  for (const item of prepared) {
    const r = pooled?.get(item.out);
    if (r && !r.poolError) {
      state.steps.push({
        name: `clang (${item.name}) → tab${item.i}.o`, tool: 'clang', argv: r.argv ?? ['clang', ...item.argv],
        exit: r.exit, trapped: r.trapped, thrown: r.thrown, stdout: r.stdout ?? '',
        stderr: r.stderr ?? '', bytes: r.bytes ?? null, ms: r.ms ?? 0, fatal: true, sha256: r.sha256 ?? undefined,
        pool: true,
      });
      if (r.object) state.files.set(item.out, new Uint8Array(r.object));
      // Pooled objects enter the same object cache as sequential compiles
      // (same key recipe), so an identical rebuild is a cache hit and
      // spawns no pool (docs/multiworker-tu-plan.md §8 fixture 3).
      if (r.exit === 0 && !r.trapped && r.object) {
        const srcBytes = state.files.get(item.tuPath);
        if (srcBytes) {
          const keyBytes = ctx.enc.encode(`${packKeyPrefix(state, cfg)}\u0000clang\u0000${headerSig}\u0000${item.argv.join('\u0000')}\u0000`);
          const combined = new Uint8Array(keyBytes.length + srcBytes.length);
          combined.set(keyBytes, 0);
          combined.set(srcBytes, keyBytes.length);
          const key = await ctx.sha256Hex(combined);
          const entry = {
            bytes: new Uint8Array(r.object.slice(0)), stderr: r.stderr ?? '',
            sha256: r.sha256 ?? await ctx.sha256Hex(new Uint8Array(r.object)),
          };
          cacheObject(key, entry);
          await writePersistentObj(key, entry);
        }
      }
      if ((r.exit !== 0 || r.trapped) && !state.failure) {
        state.failure = {
          step: `clang (${item.name}) → tab${item.i}.o`, exit: r.exit,
          message: r.trapped ? `compiler trapped: ${r.thrown}` : `clang exited ${r.exit}`,
          stderr: r.stderr ?? '',
        };
      }
      tuObjects.push(item.out);
      continue;
    }
    if (state.failure) break;
    await cachedCompileStep(ctx, state, `clang (${item.name}) → tab${item.i}.o`, 'clang', item.argv, item.tuPath, item.out, headerSig, true, packKeyPrefix(state, cfg));
    tuObjects.push(item.out);
  }
  if (pooled?.size) ctx.progress(state.id, 'step', `TU pool: ${uncached.length} tabs compiled on ${Math.min(tuPoolSize(cfg), uncached.length)} workers`, 60);
  const asmTus = cfg.asmTus ?? [];
  if (!state.failure && asmTus.length) {
    if (cfg.family === 'avr') {
      const chk = checkAvrAssemblyTabs(cfg.tabs);
      if (!chk.ok) {
        state.steps.push({
          name: 'asm-check (AVR operands)', tool: 'asm-check', argv: [], exit: 1,
          trapped: false, thrown: null, stdout: '', stderr: chk.stderr, bytes: null, ms: 0, fatal: true,
        });
        state.failure = { step: 'asm-check', exit: 1, message: 'AVR assembly operand check failed', stderr: chk.stderr };
        return tuObjects;
      }
    }
    const baseAsmFlags = asmFlagsFromCompileArgv(compileArgv, srcTok, outTok);
    for (let i = 0; i < asmTus.length; i++) {
      if (state.failure) break;
      const name = asmTus[i];
      const src = String(cfg.tabs?.find((t) => t.name === name)?.source ?? '');
      const rawPath = `/build/asm${i}.${name.endsWith('.S') ? 'S' : 's'}`;
      state.files.set(rawPath, ctx.enc.encode(src));
      const out = `/build/asm${i}.o`;
      let asmInput = rawPath;
      if (name.endsWith('.S')) {
        const ppPath = `/build/asm${i}.pp.s`;
        const ppArgv = [...baseAsmFlags, '-E', '-x', 'assembler-with-cpp', rawPath, '-o', ppPath];
        await step(ctx, state, `clang -E (${name})`, 'clang', ppArgv, ppPath, true);
        if (state.failure) break;
        asmInput = ppPath;
      }
      const asArgv = [...baseAsmFlags, '-c', '-x', 'assembler', '-g', '-gdwarf-4', asmInput, '-o', out];
      await cachedCompileStep(ctx, state, `clang -as (${name}) → asm${i}.o`, 'clang', asArgv, asmInput, out, headerSig, true, packKeyPrefix(state, cfg));
      tuObjects.push(out);
    }
  }
  return tuObjects;
}

/** Shared step runner: keeps exact argv, exit, ms and verbatim stderr. */
async function step(ctx, state, name, tool, args, out, fatal) {
  ctx.progress(state.id, 'step', `${name}: running`, 52 + state.steps.length * 12);
  const r = ctx.runTool(ctx.module, state.files, tool, args, out);
  const entry = {
    name, tool, argv: r.argv, exit: r.exit, trapped: r.trapped, thrown: r.thrown,
    stdout: r.stdout, stderr: r.stderr, bytes: r.bytes, ms: r.ms, fatal,
  };
  if (r.bytesBuffer) entry.sha256 = await ctx.sha256Hex(new Uint8Array(r.bytesBuffer));
  state.steps.push(entry);
  ctx.progress(state.id, 'step', `${name}: exit ${r.exit} in ${r.ms} ms`, 52 + state.steps.length * 12);
  if (fatal && (r.exit !== 0 || r.trapped)) {
    state.failure = {
      step: name, exit: r.exit,
      message: r.trapped ? `compiler trapped: ${r.thrown}` : `${tool} exited ${r.exit}`,
      stderr: r.stderr,
    };
  }
  return r;
}

async function loadPacks(ctx, state, specs) {
  // Core and library packs are independent immutable files. Start all fetches
  // together so a cold build overlaps their network/decode time; `packCache`
  // still deduplicates the same URL, and the caller mounts in manifest order.
  return Promise.all(specs.map((spec) => ctx.getPack({
    name: spec.name ?? spec.key ?? fqbnName(spec),
    url: spec.url,
    key: spec.key,
    bytes: spec.bytes,
    sha256: spec.sha256,
    flagsHash: spec.flagsHash,
    layers: spec.layers,
    cleanPaths: false,
  }, (p) => ctx.progress(state.id, p.phase, p.detail, p.percent))));
}
function fqbnName(spec) { return String(spec?.name ?? spec?.url ?? 'pack').split('/').pop(); }

/** Include directories derived from the REAL files in a verified library pack.
 *  Packs from different lanes use `plan.includeDirs` or `plan.artifacts.headers`;
 *  deriving from mounted header paths works for both without inventing flags. */
function libIncludeDirs(libPacks) {
  const dirs = [];
  for (const pack of libPacks ?? []) {
    // Packs that DECLARE plan.includeDirs already publish the exact include
    // roots. Deriving deep dirs from every header would add shims like
    // FastLED/fl/stl/stddef.h ahead of the real AVR system headers and break
    // the build. Only derive for packs that declare no include roots at all.
    if (Array.isArray(pack.plan?.includeDirs) && pack.plan.includeDirs.length) continue;
    for (const [p] of pack.files) {
      if (p.startsWith('include/') && /\.(h|hpp|hh|hxx)$/i.test(p)) {
        const d = p.slice(0, p.lastIndexOf('/'));
        if (!dirs.includes(d)) dirs.push(d);
      }
    }
  }
  return dirs;
}

// Pack files maps are immutable after getPack verification, so the
// '/'-prefixed layer for a pack is built once and reused across builds
// (WeakMap keyed by the pack's own Map). Mount order = layer order.
const prefixedLayers = new WeakMap();
function prefixedLayer(files) {
  let layer = prefixedLayers.get(files);
  if (!layer) {
    layer = new Map();
    for (const [p, bytes] of files) layer.set('/' + p.replace(/^\/+/, ''), bytes);
    prefixedLayers.set(files, layer);
  }
  return layer;
}

function mount(state, pack) {
  state.files.addLayer(prefixedLayer(pack.files));
}

/** Dedupe object paths keeping the LAST occurrence (matches VFS layering:
 *  the last mounted pack wins for a given path). Core-bundled packs such as
 *  RP2040 WiFi bundle dependency objects (SPI, LittleFS, lwIP...) that also
 *  ship in their own packs; linking the same .o twice is a duplicate-symbol
 *  error, so each path must appear once on the link line. */
function dedupeObjectsKeepLast(paths) {
  const seen = new Set();
  const out = [];
  for (let i = paths.length - 1; i >= 0; i--) {
    if (!seen.has(paths[i])) { seen.add(paths[i]); out.unshift(paths[i]); }
  }
  return out;
}

// Pack100 library packs flatten subdirectory headers into the library root
// (upstream OneWire/util/OneWire_direct_regtype.h ships as
// include/OneWire/OneWire_direct_regtype.h; SD's utility/SdFat.h likewise),
// so quoted includes that clang resolves relative to the including file's
// directory ("util/...", "utility/...") miss. Restore those paths as
// overlay aliases: scan packed headers under each library include root for
// quoted includes of the form "subdir/file" whose basename exists flat in
// that root, and alias the subdir path to the flat file. Alias-only (no
// argv change), only where the target path does not already exist.
const QUOTED_INCLUDE_SUBDIR_RE = /#\s*include\s*"([A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+)"/g;
const MAX_HEADER_ALIASES = 512;
function restoreFlattenedHeaderAliases(state, libPacks) {
  const dec = new TextDecoder();
  let aliases = 0;
  for (const pack of libPacks ?? []) {
    const roots = Array.isArray(pack.plan?.includeDirs) && pack.plan.includeDirs.length
      ? pack.plan.includeDirs
      : ['include/' + (pack.plan?.name || pack.meta?.name || '').replace(/\s+/g, '_')];
    for (const root of roots) {
      const rootPrefix = '/' + String(root).replace(/^\/+/, '').replace(/\/+$/, '') + '/';
      const flat = new Map();
      const present = new Set();
      const headers = [];
      for (const [p, bytes] of prefixedLayer(pack.files)) {
        if (!p.startsWith(rootPrefix)) continue;
        const rel = p.slice(rootPrefix.length);
        present.add(rel);
        if (!/\.(h|hpp|hh|hxx)$/i.test(rel)) continue;
        const base = rel.split('/').pop();
        if (!flat.has(base)) flat.set(base, p);
        headers.push([p, bytes]);
      }
      if (!flat.size) continue;
      for (const [srcPath, bytes] of headers) {
        let text;
        try { text = dec.decode(bytes); } catch { continue; }
        QUOTED_INCLUDE_SUBDIR_RE.lastIndex = 0;
        let m;
        while ((m = QUOTED_INCLUDE_SUBDIR_RE.exec(text)) !== null) {
          if (aliases >= MAX_HEADER_ALIASES) return;
          const inc = m[1].replace(/^\/+/, '');
          const aliasPath = rootPrefix + inc;
          if (state.files.has(aliasPath)) continue;
          const target = rootPrefix + inc.split('/').pop();
          // Only restore when the subpath is genuinely ABSENT from the
          // pack. When both flat and subpath copies ship (ArduinoJson AVR
          // pack has include/ArduinoJson/<X>.hpp AND .../Variant/<X>.hpp,
          // with includeDirs [include, include/ArduinoJson]), an alias at
          // rootPrefix+inc would ALSO be reachable as include/<inc> from
          // the parent include root — double-mounting the same header
          // under two paths and breaking its include guards
          // (redefinition errors). The pack's own layout already resolves.
          if (flat.has(inc.split('/').pop()) && state.files.has(target) && !present.has(inc)) {
            state.files.set(aliasPath, state.files.get(target));
            aliases++;
          }
        }
      }
    }
  }
}

/**
 * Classify a failed build against a pruned pack's omission manifest. Fallback
 * to the full pack is allowed only when the pack really omitted content AND the
 * failure names an omitted file (or is a generic missing-file/undefined-symbol
 * failure that omissions can explain). An unrelated error (syntax error, bad
 * flag) keeps its real failure instead of hiding behind a slow full rebuild.
 */
function omissionEvidence(failure, meta) {
  const text = `${failure?.message ?? ''}\n${failure?.stderr ?? ''}`;
  const omitted = meta?.omitted ?? {};
  const hits = [];
  for (const rel of [...(omitted.headers ?? []), ...(omitted.objects ?? [])]) {
    const variants = [rel];
    if (rel.startsWith('inc/idf/')) variants.push(rel.slice('inc/idf/'.length));
    if (rel.startsWith('inc/qio/')) variants.push(rel.slice('inc/qio/'.length));
    if (rel.startsWith('inc/')) variants.push(rel.slice('inc/'.length));
    const base = rel.split('/').pop();
    if (base) variants.push(base);
    if (variants.some((v) => v && text.includes(v))) hits.push(rel);
  }
  const hasOmissions = (omitted.headerCount ?? omitted.headers?.length ?? 0)
    + (omitted.objectCount ?? omitted.objects?.length ?? 0)
    + (omitted.archiveMemberCount ?? omitted.archiveMembers?.length ?? 0) > 0;
  const generic = /\b(undefined reference|file not found|no such file|cannot find|archive member|not found)\b/i.test(text);
  return { hits, generic, hasOmissions };
}

/**
 * ZIPs to actually mount/compile: only those the sketch (or another
 * referenced ZIP's headers) includes. Autofill pulls the full transitive
 * dep closure (e.g. STMPE610 + TSC2007 via ILI9341), and compiling every
 * ZIP TU unconditionally links genuine upstream collisions (both define
 * TS_Point) that arduino-cli never sees because it only links referenced
 * libraries. Referenced = a header basename from the ZIP appears in an
 * #include ("..." or <...>) anywhere in the sketch tabs, or in an already
 * selected ZIP's headers (transitive). When nothing is referenced (empty
 * sketch / no includes) fall back to all ZIPs — today's behavior.
 */
// Host-only / non-target ZIP directories that must never be compiled as
// TUs for an embedded target (RF24 ships pyRF24 boost bindings,
// examples_linux Raspberry Pi apps, utility/<host-platform> backends...).
// Segment-based (not anchored) because f.name is root-stripped.
const ZIP_TU_EXCLUDE_RE = /(?:^|\/)(?:examples?[^/]*|extras|tests?|py[^/]*|tools?|bindings?|utility\/(?:rpi|pigpio|wiringpi|spidev|mraa|atxmega[^/]*|linux[^/]*|rp2[^/]*|esp[^/]*|stm32[^/]*)|linux[^/]*)(?:\/|$)/i;
function isExcludedZipTu(name) {
  return ZIP_TU_EXCLUDE_RE.test(String(name || ''));
}

function selectReferencedZips(cfg, state, libPacks = null) {
  const zips = cfg.zips ?? [];
  if (zips.length <= 1) return zips;
  const dec = new TextDecoder();
  const includeRe = /#\s*include\s*[<"]([^>"]+)[>"]/g;
  const collectIncludes = (text, into) => {
    includeRe.lastIndex = 0;
    let m;
    while ((m = includeRe.exec(text)) !== null) into.add(m[1].split('/').pop().toLowerCase());
  };
  const wanted = new Set();
  for (const tab of cfg.tabs ?? []) collectIncludes(String(tab.source ?? ''), wanted);
  // Also seed from PACKED-lib headers the sketch already pulls in: a ZIP
  // dep is often referenced only transitively through a packed header
  // (e.g. ILI9341.h -> Adafruit_GFX.h), never directly by the sketch.
  // Walk packed headers whose basename is already wanted, transitively.
  if (Array.isArray(libPacks) && libPacks.length) {
    const packedHeaders = new Map();
    for (const pack of libPacks) {
      for (const [p] of pack.files) {
        if (!/\.(h|hpp|hh|hxx)$/i.test(p)) continue;
        const base = p.split('/').pop().toLowerCase();
        if (!packedHeaders.has(base)) packedHeaders.set(base, []);
        packedHeaders.get(base).push([p, pack.files.get(p)]);
      }
    }
    let grewPack = true;
    while (grewPack) {
      grewPack = false;
      for (const base of [...wanted]) {
        for (const [, bytes] of packedHeaders.get(base) ?? []) {
          const before = wanted.size;
          try { collectIncludes(dec.decode(bytes), wanted); } catch { /* binary */ }
          if (wanted.size > before) grewPack = true;
        }
      }
    }
  }
  const byBasename = new Map();
  for (const zip of zips) {
    const bases = new Set();
    for (const f of zip.files ?? []) {
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) bases.add(f.name.split('/').pop().toLowerCase());
    }
    byBasename.set(zip, bases);
  }
  const selected = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const zip of zips) {
      if (selected.has(zip)) continue;
      if (![...byBasename.get(zip)].some((b) => wanted.has(b))) continue;
      selected.add(zip);
      grew = true;
      for (const f of zip.files ?? []) {
        // Scan sources as well as headers: transitive deps are often only
        // included from a .cpp (WebServer.cpp -> SHA1Builder.h,
        // BLE2902.cpp -> Preferences.h). Header-only walking dropped those
        // ZIPs as "unreferenced" and the compile died on the missing header.
        if (/\.(h|hpp|hh|hxx|cpp|c|cc|cxx|inl|tpp)$/i.test(f.name)) {
          try { collectIncludes(dec.decode(f.bytes), wanted); } catch { /* bytes may be binary */ }
        }
      }
    }
  }
  // Sketch includes are authoritative: if nothing referenced any ZIP
  // header (directly or transitively through packed/ZIP headers), no ZIP
  // is needed. Returning all (the old fallback) relinked the very
  // collisions this filter exists to prevent.
  if (!selected.size) {
    state.steps.push({
      name: `zip deps skipped (unreferenced): ${zips.map((z) => z.name).join(', ')}`, tool: 'js',
      argv: [], exit: 0, trapped: false, thrown: null, stdout: '', stderr: '',
      bytes: null, ms: 0, fatal: false,
    });
    return [];
  }
  const kept = zips.filter((z) => selected.has(z));
  const dropped = zips.filter((z) => !selected.has(z)).map((z) => z.name);
  if (dropped.length) {
    state.steps.push({
      name: `zip deps skipped (unreferenced): ${dropped.join(', ')}`, tool: 'js',
      argv: [], exit: 0, trapped: false, thrown: null, stdout: '', stderr: '',
      bytes: null, ms: 0, fatal: false,
    });
  }
  return kept;
}

/**
 * AVR and RP2040 boards share the same plan shape: steps[] with a sketch and
 * link action, artifacts.core/objects, includeDirs/defines. Library packs add
 * include dirs and objects. ZIP libraries add mounted headers and freshly
 * compiled objects from their unmodified source files.
 */
async function planBuild(ctx, state, cfg, corePacks, libPacks) {
  // A pruned pack is a byte-identical copy of the full pack's plan.json, so the
  // plan comes from whichever core pack this attempt loaded (pruned or full).
  const plan = corePacks[0].plan;
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    throw new Error(`${cfg.fqbn}: plan has no steps[]; refusing to invent argv`);
  }
  state.plan = plan;
  const zipIncludes = [];
  const zipTus = [];
  // AVR PROGMEM shim (ZIP builds only): the sysroot pgmspace.h maps
  // PROGMEM to __attribute__((address_space(1))), and clang++ rejects
  // assigning such arrays to plain pointers (MFRC522 firmware tables:
  // 'const byte*' from 'const __attribute__((address_space(1))) byte[]').
  // avr-gcc accepts the same spelling with plain decay. Overlay a shim
  // header that includes the real one then undefines/redefines PROGMEM
  // empty for TU compiles in this build. Placement semantics differ
  // (RAM instead of flash) — compile-audit level honesty: this only
  // affects ZIP-library TUs on AVR, packed objects are untouched.
  // The shim must NOT overlay the pack's own
  // /include/system/avr/pgmspace.h: that VFS path is the ONLY copy of
  // the real header, so replacing it leaves #include_next with nothing
  // to find ('avr/pgmspace.h' file not found on every AVR ZIP build).
  // Mount it in its own include dir PREPENDED to the plan dirs (below),
  // so #include_next reaches the pack header in include/system.
  // Under /inc/zip/ so the TU pool's extraFiles shipping includes it.
  const avrShimIncludes = [];
  if (cfg.family === 'avr' && (cfg.zips ?? []).length) {
    const shim = [
      '#pragma once',
      '#include_next <avr/pgmspace.h>',
      '#undef PROGMEM',
      '#define PROGMEM',
      '#undef __ATTR_PROGMEM__',
      '#define __ATTR_PROGMEM__',
      '',
    ].join('\n');
    state.files.set('/inc/zip/__avr_progmemo_shim__/avr/pgmspace.h', ctx.enc.encode(shim));
    avrShimIncludes.push('inc/zip/__avr_progmemo_shim__');
    state.steps.push({
      name: 'avr PROGMEM shim overlay (ZIP builds)', tool: 'js', argv: [], exit: 0,
      trapped: false, thrown: null, stdout: '', stderr: '',
      bytes: null, ms: 0, fatal: false,
    });
  }
  for (const zip of selectReferencedZips(cfg, state, libPacks)) {
    for (const f of zip.files ?? []) {
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) {
        const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
        state.files.set(at, new Uint8Array(f.bytes));
        const dir = at.slice(0, at.lastIndexOf('/'));
        if (!zipIncludes.includes(dir)) zipIncludes.push(dir);
      } else if (!isExcludedZipTu(f.name) && /\.(c|cc|cpp|cxx)$/i.test(f.name)) {
        const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
        state.files.set(at, new Uint8Array(f.bytes));
        zipTus.push({ name: f.name, path: at });
      }
    }
  }
  const includeTokens = [...new Set([
    // AVR PROGMEM shim dir first (see above): #include_next must fall
    // through to the pack's include/system header, not shadow it.
    ...avrShimIncludes,
    ...(plan.includeDirs ?? []),
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libPacks.flatMap((l) => l.plan.includeDirs ?? []),
    ...libIncludeDirs(libPacks),
    ...zipIncludes,
  ])].map((d) => '-I/' + String(d).replace(/^\/+/, ''));
  const libObjects = libPacks.flatMap((l) => l.plan.artifacts?.objects ?? [])
    .map((p) => '/' + String(p).replace(/^\/+/, ''));
  const isRp = cfg.family === 'rp2040';
  const objects = dedupeObjectsKeepLast(isRp
    ? [...(plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p), ...libObjects]
    : [OBJ, ...libObjects]);
  const script = isRp
    ? '/link/memmap_default.ld'
    : '/' + String(plan.artifacts?.script ?? plan.linkerScript ?? '').replace(/^\/+/, '');
  // NOTE: RP2040 core.a's main() is WEAK, so a bare-SDK user main() wins
  // without duplicate-symbol errors and core.a stays on the link line in
  // both modes (it also provides _exit and other runtime symbols).
  const libs = (isRp ? plan.libraries : plan.artifacts?.libs ?? []).map((p) => '/' + String(p).replace(/^\/+/, ''));
  const compileValues = {
    '{{INCLUDES}}': includeTokens,
    '{{DEFINES}}': plan.defines ?? [],
    '{{IN}}': [SRC],
    '{{OUT}}': [OBJ],
  };
  const linkValues = {
    '{{LINK_SCRIPT}}': [script],
    '{{LINKER_SCRIPT}}': [script],
    '{{CRT}}': ['/' + String(plan.artifacts?.crt ?? '').replace(/^\/+/, '')],
    '{{OBJS}}': objects,
    '{{CORE}}': ['/' + String(plan.artifacts?.core ?? '').replace(/^\/+/, '')],
    '{{LIBS}}': libs,
    '{{OUT}}': [ELF],
  };
  const compile = plan.steps.find((s) => s.id === 'sketch' || s.tool === 'clang');
  const link = plan.steps.find((s) => s.id === 'link' || s.tool === 'ld.lld');
  if (!compile || !link) throw new Error(`${cfg.fqbn}: plan has no sketch/link step`);
  const compileArgv = [...expand(compile.argv, compileValues)];
  // AVR sketch TU: <stdint.h> limit macros (UINT8_MAX &co) are gated behind
  // __STDC_LIMIT_MACROS in C++ mode (avr-libc exposes them unconditionally
  // for gcc). Sketches including MFRC522.h etc. died on the sketch step
  // before any ZIP TU compiled. Same define the ZIP-TU argv already gets.
  if (cfg.family === 'avr') compileArgv.push('-D__STDC_LIMIT_MACROS');
  compileArgv.push(...tabIncludeFlags(cfg), ...(cfg.optionTokens ?? []));
  const headerSig = headerSigFor(cfg);
  const hasSketch = !!String(state.files.get(SRC) ? new TextDecoder().decode(state.files.get(SRC)) : '').trim();
  if (cfg.usePch) state.pchPath = await ensurePch(ctx, state, cfg, compileArgv);
  const sketchArgv = state.pchPath ? withPchArgv(compileArgv, SRC) : compileArgv;
  const c = hasSketch
    ? await cachedCompileStep(ctx, state, 'clang (plan.json) → sketch.o', compile.tool, sketchArgv, SRC, OBJ, headerSig, true, packKeyPrefix(state, cfg))
    : { exit: 0, bytesBuffer: true };

  // Extra .cpp/.c/.S/.s tabs are independent translation units. Headers are mounted
  // in the VFS by full-ui.js so #include "name.h" resolves without a fake pack.
  const tuObjects = await compileUserTabs(ctx, state, cfg, compileArgv, SRC, OBJ, headerSig);

  // Bare-SDK RP2040: Arduino's pico core replaces pico-sdk stdio, so
  // stdio_init_all() is not in any archive. Provide a documented compat shim
  // that routes it to Arduino Serial (what the Arduino core's own main does)
  // only when the project references it and does not define it itself.
  if (cfg.framework === 'sdk' && cfg.family === 'rp2040') {
    const allSrc = (cfg.tabs ?? []).map((t) => String(t.source ?? '')).join('\n');
    if (/\bstdio_init_all\s*\(/.test(allSrc) && !/\bvoid\s+stdio_init_all\s*\(/.test(allSrc)) {
      const shimPath = '/build/sdk_stdio_compat.cpp';
      const shimOut = '/build/sdk_stdio_compat.o';
      state.files.set(shimPath, ctx.enc.encode(
        '// Compat shim: pico-sdk-style stdio_init_all() in an Arduino-pico project.\n'
        + '// arduino-pico deliberately #defines stdio_init_all to a static_assert\n'
        + '// (issue #1433); this shim overrides that and routes stdio init to the\n'
        + '// Arduino Serial port, which is what the core uses instead of pico stdio.\n'
        + '#include <Arduino.h>\n#undef stdio_init_all\n'
        + '// pico-sdk declares bool stdio_init_all(void) — match it exactly.\n'
        + 'extern "C" bool stdio_init_all(void) { Serial.begin(115200); return true; }\n'));
      const shimArgv = compileArgv.map((t) => (t === SRC ? shimPath : t === OBJ ? shimOut : t));
      await cachedCompileStep(ctx, state, 'clang (stdio compat shim) → sdk_stdio_compat.o',
        'clang', shimArgv, shimPath, shimOut, headerSig, true, packKeyPrefix(state, cfg));
      if (!state.failure) tuObjects.push(shimOut);
    }
  }

  // NOTE: do NOT append -lm here — the AVR sysroot has no libm.a
  // (avr-libc folds math into libc), so ld.lld fails 'unable to find
  // library -lm' on every AVR ZIP build (regressed LiquidCrystal I2C).
  // Transitive floorf-class references resolve via libc.a functions that
  // the plan link already pulls; genuine missing-math errors surface as
  // honest undefined-symbol failures instead.
  const avrZipLinkExtra = [];

  // ZIP libraries contribute unmodified source TUs. Each is compiled with the
  // SAME plan argv (only {{IN}}/{{OUT}} change) and linked as a real object.
  if (!state.failure && zipTus.length) {
    // Uploaded ZIP sources are arbitrary user C++/C. The AVR board plan
    // has no C++ ABI runtime archive (no libstdc++.a), so compile ZIP TUs
    // without RTTI — the standard embedded choice — to avoid emitting
    // typeinfo/vtable references that cannot be linked here. This is a
    // real clang flag, not a harvested ABI value or an invented pack.
    const zipItems = zipTus.map((tu, i) => {
      const out = `/build/zip${i}.o`;
      let zipArgv = [...expand(compile.argv, { ...compileValues, '{{IN}}': [tu.path], '{{OUT}}': [out] })];
      if (isCTab(tu.name)) zipArgv = cTuArgv(zipArgv, tu.path);
      return {
        i, name: tu.name, tuPath: tu.path, out,
        argv: [...zipArgv,
          // AVR ZIP TUs: no libstdc++ runtime (RTTI off, as before) and
          // __STDC_LIMIT_MACROS so <stdint.h> exposes UINT8_MAX etc. in C++
          // the way avr-libc headers do for gcc (packed objects were
          // gcc-built and never hit this).
          ...(cfg.family === 'avr' ? ['-fno-rtti', '-D__STDC_LIMIT_MACROS'] : []),
          ...(cfg.optionTokens ?? [])],
      };
    });
    // Tier 1: ZIP TUs use the same per-TU object cache as sketch/tabs
    // (previously plain `step` recompiled them on every edit). Pooled
    // compiles below write back to the cache; hits skip the pool entirely.
    const zipKeyPrefix = packKeyPrefix(state, cfg);
    const zipUncached = [];
    for (const item of zipItems) {
      const src = state.files.get(item.tuPath);
      item._key = src ? await objectCacheKey(ctx, compile.tool, headerSig, item.argv, src, zipKeyPrefix) : null;
      if (!item._key || (!objectCache.has(item._key) && !(await readPersistentObj(item._key)))) zipUncached.push(item);
    }
    const zipBytesTotal = zipUncached.reduce((n, it) => n + (state.files.get(it.tuPath)?.byteLength ?? 0), 0);
    const zipPooled = zipUncached.length >= TU_POOL_MIN && zipBytesTotal >= 64 * 1024
      ? await compileTabsInPool(ctx, state, cfg, zipUncached)
      : null;
    for (const item of zipItems) {
      const r = zipPooled?.get(item.out);
      if (r && !r.poolError) {
        state.steps.push({
          name: `clang (zip ${item.name}) → zip${item.i}.o`, tool: compile.tool,
          argv: r.argv ?? ['clang', ...item.argv], exit: r.exit, trapped: r.trapped,
          thrown: r.thrown, stdout: r.stdout ?? '', stderr: r.stderr ?? '',
          bytes: r.bytes ?? null, ms: r.ms ?? 0, fatal: true, sha256: r.sha256 ?? undefined, pool: true,
        });
        if (r.object) state.files.set(item.out, new Uint8Array(r.object));
        if (r.exit === 0 && !r.trapped && r.object && item._key) {
          const entry = {
            bytes: new Uint8Array(r.object.slice(0)), stderr: r.stderr ?? '',
            sha256: r.sha256 ?? await ctx.sha256Hex(new Uint8Array(r.object)),
          };
          cacheObject(item._key, entry);
          await writePersistentObj(item._key, entry);
        }
        if ((r.exit !== 0 || r.trapped) && !state.failure) {
          state.failure = {
            step: `clang (zip ${item.name}) → zip${item.i}.o`, exit: r.exit,
            message: r.trapped ? `compiler trapped: ${r.thrown}` : `clang exited ${r.exit}`,
            stderr: r.stderr ?? '',
          };
        }
        continue;
      }
      if (state.failure) break;
      await cachedCompileStep(ctx, state, `clang (zip ${item.name}) → zip${item.i}.o`, compile.tool, item.argv, item.tuPath, item.out, headerSig, true, zipKeyPrefix);
    }
  }
  const zipObjects = zipTus.map((_, i) => `/build/zip${i}.o`);
  const baseObjects = objects.filter((o) => {
    if (!hasSketch && o === OBJ) return false;
    if (cfg.framework === 'sdk' && /(?:^|\/)main\.cpp\.o$/.test(o)) return false;
    return true;
  });
  if (!state.failure && (c.bytesBuffer || tuObjects.length)) {
    await step(ctx, state, 'ld.lld (plan.json) → app.elf', link.tool,
      [...expand(link.argv, { ...linkValues, '{{OBJS}}': [...baseObjects, ...tuObjects, ...zipObjects] }), ...avrZipLinkExtra], ELF, true);
  }
}

export function makeFullBuilder(ctx) {
  return async function buildFqbn(id, source, cfg) {
    const t0 = performance.now();
    const hasInoTab = !(cfg.tabs?.length) || cfg.tabs.some((t) => /\.ino$/i.test(t.name));
    // An explicit framework from preprocess() wins: PlatformIO Arduino
    // projects (src/main.cpp, no .ino) must not be forced into SDK mode by
    // the no-.ino heuristic. The heuristic only applies when cfg has none.
    const isSdkMode = cfg.framework ? cfg.framework === 'sdk'
      : (!hasInoTab && (cfg.tabs ?? []).some((t) => /\.(c|cpp)$/i.test(t.name)));
    const allCode = [source, ...(cfg.tabs ?? []).map((t) => t.source ?? '')].join('\n');
    if (isSdkMode) {
      const hasEntry = cfg.family === 'esp32'
        ? /\bapp_main\s*\(/.test(allCode)
        : /\bmain\s*\(/.test(allCode);
      if (!hasEntry) {
        const expected = cfg.family === 'esp32' ? 'void app_main(void)' : 'int main(void)';
        const message = `E_MISSING_SDK_ENTRYPOINT: ${cfg.family} SDK build needs ${expected} in a .c/.cpp tab.`;
        ctx.progress(id, 'error', message, 100);
        ctx.post({ type: 'result', id, ok: false, mode: cfg.mode, target: cfg.fqbn, fqbn: cfg.fqbn,
          artifact: null, steps: [], error: { step: 'preflight', exit: null, message }, totalMs: 0 });
        return;
      }
    } else if (!/\bvoid\s+setup\s*\(/.test(source) || !/\bvoid\s+loop\s*\(/.test(source)) {
      const message = 'E_MISSING_ARDUINO_ENTRYPOINTS: this board firmware needs void setup() and void loop() in the sketch. Use an example, or add both functions (a freestanding C function is only valid in the minimal compiler-bench mode).';
      ctx.progress(id, 'error', message, 100);
      ctx.post({ type: 'result', id, ok: false, mode: cfg.mode, target: cfg.fqbn, fqbn: cfg.fqbn,
        artifact: null, steps: [], error: { step: 'preflight', exit: null, message }, totalMs: 0 });
      return;
    }
    const sigInput = [
      'full-v1', cfg.fqbn, source,
      // Tier-0 signature must bind the same bytes as packKeyPrefix: core pack
      // layers (RP2040 family pack), lib sha256/flagsHash, aux packs.
      ...(cfg.packs ?? []).map((p) => `${p.sha256 ?? ''}:${(p.layers ?? []).map((l) => l.sha256 ?? '').join(',')}`),
      ...(cfg.libs ?? []).map((p) => `${p.sha256 ?? p.key ?? p.name ?? ''}:${p.flagsHash ?? ''}`),
      ...(cfg.zips ?? []).map((p) => p.sha256),
      ...(cfg.auxPacks ?? []).map((p) => `${p.sha256 ?? p.key ?? p.name ?? ''}:${p.url ?? ''}`),
      ...(cfg.tabs ?? []).map((t) => `${t.name}:${t.source}`),
      ...(cfg.options ?? []).map((o) => `${o.id}=${o.value}`),
      JSON.stringify(cfg.imageConfig ?? {}),
      cfg.fsImage?.sha256 ?? '',
      String(cfg.fsImage?.offset ?? ''),
      `allowFullFallback:${cfg.allowFullFallback !== false}`,
      `usePch:${cfg.usePch === true}`,
    ].join('\n');
    const signature = await ctx.sha256Hex(ctx.enc.encode(sigInput));
    if (cache.signature === signature && cache.result?.ok && cache.result?.artifact
        && cache.result.fqbn === cfg.fqbn && cache.result.family === cfg.family) {
      // Retained record is slim (buffers in the reuse Cache API). Rehydrate on
      // hit WITHOUT loading the module (signature checked before getModule);
      // a missing/evicted part falls through to a real compile below.
      let parts = null;
      if (cache.result.reuseBytesStripped) {
        parts = ctx.loadReuseBytes ? await ctx.loadReuseBytes(signature, cache.result) : null;
      } else {
        parts = {
          artifact: cache.result.artifact?.bytes?.slice(0) ?? null,
          packaged: cache.result.packaged?.bytes?.slice(0) ?? null,
          merged: cache.result.merged?.bytes?.slice(0) ?? null,
          mergedFs: cache.result.merged?.fs?.bytesBuffer?.slice(0) ?? null,
        };
      }
      if (parts) {
        ctx.progress(id, 'reuse', `${cfg.fqbn}: source + argv unchanged: 0 compile steps`, 100);
        const reuse = {
          ...cache.result,
          artifact: cache.result.artifact
            ? { ...cache.result.artifact, bytes: parts.artifact }
            : null,
          packaged: cache.result.packaged
            ? { ...cache.result.packaged, bytes: parts.packaged }
            : null,
          merged: cache.result.merged
            ? {
                ...cache.result.merged,
                bytes: parts.merged,
                fs: cache.result.merged.fs
                  ? { ...cache.result.merged.fs, bytesBuffer: parts.mergedFs }
                  : null,
              }
            : null,
        };
        reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true, workerHeapMB: workerHeapMB(), reuseRetainedMB: 0 };
        reuse.totalMs = Math.round(performance.now() - t0);
        ctx.post({ ...reuse, type: 'result', id });
        return;
      }
      cache.signature = null;
      cache.result = null;
    }

    const base = {
      type: 'result', id, ok: false, mode: cfg.mode, target: cfg.fqbn, fqbn: cfg.fqbn,
      board: cfg.board, family: cfg.family, artifact: null, steps: [], error: null,
      libraries: (cfg.libs ?? []).map((l) => l.name),
      zips: (cfg.zips ?? []).map((z) => ({ name: z.name, sha256: z.sha256 })),
      gccFallbacks: cfg.gccFallbacks ?? [],
      options: cfg.options ?? [],
      imageConfig: cfg.imageConfig ?? {},
      merged: null,
      targetNote: cfg.note ?? 'Compile artifact only — no engine run, no L2 verification, no family-ready claim.',
      cache: { source: 'changed' }, totalMs: 0,
    };
    if (!cfg.packs?.length) {
      base.error = {
        step: 'pack', exit: null,
        message: `no real core pack for ${cfg.fqbn}; simulator-only firmware support — compile refused, no artifact`,
        stderr: '',
      };
      base.targetNote = 'Firmware-supported board with NO immutable core pack in main dist/packs. No compile, no artifact, no ready claim.';
      base.totalMs = Math.round(performance.now() - t0);
      ctx.post(base);
      return;
    }

    // Every family that ships a pruned core pack next to the full one loads
    // ONLY the pruned pack first: fetching both keeps both decompressed tars
    // resident and defeats the RAM reduction. A sketch that needs content the
    // pruner omitted fails loudly by name; this then retries ONCE with the full
    // pack and marks fallback:true. WASI preview1 is synchronous, so a lazy
    // mid-compile fetch is impossible: fallback is a whole-build retry, never a
    // silent build.
    const allSpecs = cfg.packs;
    const prunedSpecs = allSpecs.filter((p) => p.kind === 'pruned');
    const fullSpecs = allSpecs.filter((p) => p.kind !== 'pruned');
    const strictPacks = cfg.allowFullFallback === false && prunedSpecs.length > 0;
    const attempts = strictPacks
      ? [prunedSpecs]
      : prunedSpecs.length ? [prunedSpecs, fullSpecs] : [allSpecs];

    const runAttempt = async (packSpecs) => {
      const state = { id, steps: [], failure: null, files: null, plan: null, packSpecs };
      try {
        // All four cold-start inputs are independent: the compiler module, the
        // include VFS, the core pack, the library packs, and (for ESP32) the
        // auxiliary packs. Start them before awaiting any one of them; otherwise
        // a cold build serialises 80 MB of wasm with a 130 MB pack and the UI
        // sits idle between network waits. The retained set is the same at the
        // end of the build, so this changes latency, not steady-state memory.
        const auxPromise = cfg.mode.startsWith('esp32')
          ? Promise.all((cfg.auxPacks ?? []).filter((spec) => spec.url).map((spec) =>
            ctx.getAuxPack({ ...spec, name: spec.key }, (p) => ctx.progress(id, p.phase, p.detail, p.percent))))
          : Promise.resolve([]);
        const [mod, fsResult, corePacks, libPacksRaw, auxResults] = await Promise.all([
          ctx.getModule((p) => ctx.progress(id, p.phase, p.detail, p.percent)),
          ctx.getFs((p) => ctx.progress(id, p.phase, p.detail, p.percent)),
          loadPacks(ctx, state, packSpecs),
          cfg.libs?.length ? loadPacks(ctx, state, cfg.libs) : Promise.resolve([]),
          auxPromise,
        ]);
        const { module, meta: moduleInfo, fromMemory } = mod;
        ctx.module = module;
        const { files: vfs, meta: fsMeta } = fsResult;
        let libPacks = libPacksRaw;
        // Impostor-pack guard: the registry's ESP32/RP2040 "WiFi 1.2.7"
        // rows pack the WiFiNINA SPI-shield driver (same library.properties
        // name), whose WiFiClass has getSocket()/firmwareVersion() but no
        // mode()/WIFI_STA — sketches then die 'no member named mode'.
        // Signature-check every lib pack's WiFi.h after verification and
        // drop impostors with a named step; the backend core ZIP (real
        // core WiFi) is selected instead via selectReferencedZips/upload
        // shadowing in resolvePackedLibraries. ZIPS are unaffected (they
        // mount from cfg.zips, not libPacks).
        {
          const keptLibs = [];
          const keptLibIdx = [];
          libPacks.forEach((pack, libIdx) => {
            let impostor = false;
            for (const [path, bytes] of pack.files) {
              if (!path.endsWith('WiFi.h')) continue;
              let text = '';
              try { text = new TextDecoder().decode(bytes); } catch { continue; }
              if (/\bgetSocket\s*\(/.test(text) && !/\bWIFI_STA\b/.test(text) && !/\bmode\s*\(/.test(text)) impostor = true;
              break;
            }
            if (impostor) {
              state.steps.push({
                name: `lib pack skipped (wrong-library impostor): ${pack.plan?.name || 'WiFi'}`, tool: 'js',
                argv: [], exit: 0, trapped: false, thrown: null, stdout: '',
                stderr: 'WiFi.h carries the WiFiNINA driver signature (getSocket, no WIFI_STA/mode) — not the ESP32/RP2040 core WiFi library',
                bytes: null, ms: 0, fatal: false,
              });
            } else { keptLibs.push(pack); keptLibIdx.push(libIdx); }
          });
          libPacks = keptLibs;
          // TU-pool workers re-derive the VFS from pack SPECS owned by this
          // attempt (compileTabsInPool initPayload.packs = state.packSpecs,
          // which holds CORE specs only). Library packs must ride along:
          // a ZIP TU whose headers live in a packed sibling (ESP32
          // WebServer ZIP -> "Network.h" from the packed WiFi extension)
          // compiled fine in the main worker but died 'file not found' in
          // pool workers, which never mounted cfg.libs. Record the KEPT
          // lib specs (post impostor-guard) for the pool init payload.
          state.libPackSpecs = keptLibIdx.map((i) => (cfg.libs ?? [])[i]).filter(Boolean);
        }
        state.files = new LayeredVfs([vfs]);
        // A pruned attempt loads only the pruned pack; a full attempt loads only
        // the full pack. Mount library packs afterwards so their objects/headers
        // win over the core pack, exactly like the full-pack path.
        for (const p of corePacks) mount(state, p);
        for (const p of libPacks) mount(state, p);
        // Servo's upstream header asks for avr/ServoTimers.h while the pack is flat.
        if (state.files.has('/include/Servo/ServoTimers.h')) {
          state.files.set('/include/Servo/avr/ServoTimers.h', state.files.get('/include/Servo/ServoTimers.h'));
        }
        // Generic form of the Servo case: packs that flatten util//utility/
        // subdirectories (OneWire, SD, ...) get their quoted-include paths
        // restored as aliases. See restoreFlattenedHeaderAliases.
        restoreFlattenedHeaderAliases(state, libPacks);
        state.files.set(SRC, ctx.enc.encode(String(source)));
        for (const tab of cfg.tabs ?? []) {
          if (/\.h$/i.test(tab.name)) state.files.set(`/build/${tab.name}`, ctx.enc.encode(String(tab.source ?? '')));
        }
        // Provide minimal default config shims only when user selects config-heavy
        // libraries (e.g. lvgl) and has not supplied their own header tab.
        const libNames = new Set((cfg.libs ?? []).map((l) => String(l.name ?? '').toLowerCase()));
        const hasTab = (name) => (cfg.tabs ?? []).some((t) => String(t.name).toLowerCase() === name.toLowerCase());
        if ((libNames.has('lvgl') || /#\s*include\s*[<"]lvgl\.h[>"]/i.test(source)) && !hasTab('lv_conf.h') && !state.files.has('/build/lv_conf.h')) {
          state.files.set('/build/lv_conf.h', ctx.enc.encode('#ifndef LV_CONF_H\n#define LV_CONF_H\n#define LV_COLOR_DEPTH 16\n#define LV_USE_LOG 0\n#endif\n'));
        }

        if (cfg.mode === 'generic-avr' || cfg.mode === 'generic-rp2040') {
          await planBuild(ctx, state, cfg, corePacks, libPacks);
        } else if (cfg.mode === 'stm32') {
          await stmBuild(ctx, state, cfg, corePacks, libPacks, source);
        } else if (cfg.mode.startsWith('esp32')) {
          await espBuild(ctx, state, cfg, corePacks, libPacks, auxResults);
        } else {
          throw new Error(`unsupported full-UI mode: ${cfg.mode}`);
        }

        let artifact = null;
        let packaged = null;
        if (!state.failure) {
          const elf = state.files.get(ELF);
          if (!elf?.byteLength) {
            state.failure = {
              step: 'ld.lld', exit: null,
              message: 'link produced no ELF bytes; no artifact is available',
              stderr: state.steps.find((s) => s.tool === 'ld.lld')?.stderr ?? '',
            };
          } else {
            let elfBytes = elf.slice();
            if (cfg.family === 'rp2040') {
              const t0 = performance.now();
              const compact = compactElf32(elfBytes);
              if (compact) {
                state.steps.push({
                  name: 'ELF compact (LLD non-alloc offsets)', tool: 'js', exit: 0, trapped: false,
                  stderr: '', bytes: compact.bytes.byteLength, ms: Math.round(performance.now() - t0),
                  fatal: false, sha256: await ctx.sha256Hex(compact.bytes),
                });
                elfBytes = compact.bytes;
              }
            }
            artifact = {
              name: `${cfg.board}.elf`, size: elfBytes.byteLength,
              sha256: await ctx.sha256Hex(elfBytes),
              magic: Array.from(elfBytes.subarray(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join(''),
              machine: elfBytes.length > 19 ? new DataView(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength).getUint16(18, true) : null,
              bytes: elfBytes.buffer,
            };
            if (cfg.family === 'avr' || cfg.family === 'stm32' || cfg.family === 'rp2040') {
              const t0 = performance.now();
              try {
                let pkg;
                if (cfg.family === 'rp2040' && cfg.fsImage?.imageBytes) {
                  // RP2040 LittleFS: append the FS image to the UF2 right
                  // after the firmware span (4 KiB aligned). The chosen
                  // address is reported in the result — firmware must mount
                  // LittleFS at exactly that offset.
                  const fsBytes = new Uint8Array(cfg.fsImage.imageBytes);
                  if (await ctx.sha256Hex(fsBytes) !== cfg.fsImage.sha256) {
                    throw new Error('E_FS_IMAGE_HASH_MISMATCH: RP2040 LittleFS image hash mismatch');
                  }
                  const elf = parseELF(elfBytes);
                  let fwEnd = 0x10000000;
                  for (const seg of elf.segments) {
                    if (seg.type === 1 && seg.filesz && seg.paddr >= 0x10000000 && seg.paddr < 0x20000000) {
                      fwEnd = Math.max(fwEnd, seg.paddr + seg.filesz);
                    }
                  }
                  const fsAddress = Math.ceil(fwEnd / 4096) * 4096;
                  const flashLimit = Number(cfg.limits?.maximum_size ?? 0x400000);
                  if (fsAddress + fsBytes.length > 0x10000000 + flashLimit) {
                    throw new Error(`E_FS_TOO_LARGE: LittleFS image (${fsBytes.length} B at 0x${fsAddress.toString(16)}) exceeds the board flash limit (${flashLimit} B)`);
                  }
                  pkg = uf2ImageWithFs(elfBytes, {
                    fsBytes, fsAddress,
                    boot2: state.files.get('/boot2.bin') ?? state.files.get('/lnk/boot2.bin') ?? null,
                  });
                  pkg.kind = 'uf2';
                } else {
                  pkg = packageELF(elfBytes, cfg.family, {
                    boot2: state.files.get('/boot2.bin') ?? state.files.get('/lnk/boot2.bin') ?? null,
                  });
                }
                packaged = {
                  kind: pkg.kind, name: `${cfg.board}.${pkg.kind}`,
                  size: pkg.bytes.byteLength, sha256: await ctx.sha256Hex(pkg.bytes),
                  baseAddress: pkg.baseAddress, blocks: pkg.blocks, lines: pkg.lines,
                  fsAddress: pkg.fsAddress ?? null, fsBlocks: pkg.fsBlocks ?? 0,
                  bytes: pkg.bytes.buffer,
                };
                state.steps.push({
                  name: `js packager → ${packaged.name}`, tool: 'js', exit: 0, trapped: false,
                  stderr: '', bytes: packaged.size, ms: Math.round(performance.now() - t0), fatal: false,
                  sha256: packaged.sha256,
                });
              } catch (e) {
                state.steps.push({
                  name: 'js packager (named limitation)', tool: 'js', exit: 1, trapped: false,
                  stderr: `${e.name}: ${e.message}\n${e.stack ?? ''}`, bytes: null,
                  ms: Math.round(performance.now() - t0), fatal: false,
                });
              }
            }
          }
        }
        const packs = [...corePacks, ...libPacks].map((p) => p.stats).concat(state.auxStats ?? []);
        const result = {
          ...base, ok: !state.failure,
          artifact, steps: state.steps, error: state.failure, packs, merged: state.merged ?? null, packaged,
          targetNote: state.elfOnly ? `${base.targetNote} · ${state.elfOnly}` : base.targetNote,
          resolvedLibs: state.resolvedLibs, libTokens: state.libTokens,
          poolFallback: state.poolFallback ?? false,
          planSteps: state.plan ? (state.plan.steps ?? []).map((s) => `${s.id}:${s.tool}`) : [],
        tus: cfg.tus ?? [],
          cache: {
            ...base.cache,
            clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
            tuPool: state.poolTelemetry ?? null,
            compileSteps: state.steps.filter((s) => s.fatal && s.tool === 'clang').length,
            reused: false,
            moduleDownloadMs: moduleInfo.downloadMs,
            moduleCompileMs: moduleInfo.compileMs,
            vfsFiles: fsMeta.totalFiles, vfsMs: fsMeta.ms,
            packs: `${packs.length} verified packs · ${packs.reduce((n, p) => n + p.files, 0)} files · ${packs.reduce((n, p) => n + p.bytes, 0)} B unpacked`,
            workerHeapMB: workerHeapMB(),
            reuseRetainedMB: +(((
              (artifact?.bytes?.byteLength ?? 0)
              + (packaged?.bytes?.byteLength ?? 0)
              + (state.merged?.bytes?.byteLength ?? 0)
            )) / 1048576).toFixed(2),
            modulePinned: COMPILE_KEEP_MODULE,
          },
          totalMs: Math.round(performance.now() - t0),
        };
        // VFS GC: artifact/packaged/merged bytes are already copied out of
        // the build VFS into the result, so drop every mounted file now
        // instead of holding the whole core+library trees until the worker
        // releases its toolchain caches after posting. Peak RAM after link
        // drops immediately on low-memory machines.
        if (state.files) state.files.clear();
        result.cache.vfsCleared = true;
        return { result, state, corePacks };
      } catch (e) {
        try { state.files?.clear(); } catch { /* already gone */ }
        return {
          result: {
            ...base, ok: false,
            error: { step: 'worker', exit: null, message: `${e.name}: ${e.message}`, stderr: e.stack ?? '' },
            totalMs: Math.round(performance.now() - t0),
          },
          state, corePacks: [], thrown: e,
        };
      }
    };

    let outcome = null;
    let fallback = null;
    for (let i = 0; i < attempts.length; i++) {
      outcome = await runAttempt(attempts[i]);
      if (i !== 0 || attempts.length < 2 || outcome.result.ok) break;
      const pruned = outcome.corePacks.find((p) => p.meta?.prunedFromSha256);
      const failure = outcome.state?.failure ?? outcome.result.error;
      const evidence = omissionEvidence(failure, pruned?.meta);
      if (!evidence.hasOmissions || !(evidence.hits.length || evidence.generic)) break;
      fallback = {
        from: 'pruned', to: 'full',
        reason: failure?.message ?? 'pruned pack build failed',
        named: evidence.hits.slice(0, 8),
        omitted: {
          headers: pruned?.meta?.omitted?.headerCount ?? pruned?.meta?.omitted?.headers?.length ?? 0,
          objects: pruned?.meta?.omitted?.objectCount ?? pruned?.meta?.omitted?.objects?.length ?? 0,
          archiveMembers: pruned?.meta?.omitted?.archiveMemberCount
            ?? pruned?.meta?.omitted?.archiveMembers?.length ?? 0,
        },
        prunedBytes: pruned?.stats?.compressedBytes ?? null,
      };
      ctx.progress(id, 'fallback',
        `pruned ${cfg.family} pack omitted ${evidence.hits[0] ?? 'content'}; retrying with the full core pack`, 50);
      // Free the pruned attempt's pack tar buffers BEFORE the full pack
      // loads — holding both decompressed trees at once doubles peak RAM
      // on ESP32 (122 MB tar). fallback/evidence values are already copied.
      outcome.corePacks = [];
      outcome.state = null;
    }

    const result = outcome.result;
    if (strictPacks) {
      // The integration target must never fetch the full core pack. Keep the
      // pruned-only failure exactly as the compiler reported it (loud, by name)
      // and label the policy so a caller cannot mistake it for a transient error.
      result.strictPacks = true;
      const pruned = outcome.corePacks.find((p) => p.meta?.prunedFromSha256);
      const evidence = omissionEvidence(outcome.state?.failure ?? outcome.result.error, pruned?.meta);
      if (!result.ok && evidence.hasOmissions && (evidence.hits.length || evidence.generic)) {
        const headers = evidence.hits.slice(0, 12);
        const prunedName = pruned?.stats?.name ?? prunedSpecs[0]?.key ?? 'pruned core pack';
        const full = fullSpecs[0] ?? null;
        result.omission = {
          code: 'E_PRUNED_OMISSION',
          headers,
          omitted: {
            headers: pruned?.meta?.omitted?.headerCount ?? pruned?.meta?.omitted?.headers?.length ?? 0,
            objects: pruned?.meta?.omitted?.objectCount ?? pruned?.meta?.omitted?.objects?.length ?? 0,
            archiveMembers: pruned?.meta?.omitted?.archiveMemberCount
              ?? pruned?.meta?.omitted?.archiveMembers?.length ?? 0,
          },
          prunedPack: prunedName,
          prunedBytes: pruned?.stats?.compressedBytes ?? null,
          fullCorePack: full?.key ?? null,
          fullCoreBytes: full?.bytes ?? null,
          message: `${prunedName} deliberately omits ${headers.join(', ') || 'content the sketch needs'}; `
            + `allowFullFallback:false forbids fetching the full core pack${full ? ` (${full.key})` : ''}. `
            + 'Add the named header(s) to the pruned pack, or build with the full pack where that is allowed.',
        };
        result.targetNote = `${result.targetNote} · strict pruned packs (allowFullFallback:false): the full core pack was NOT fetched; omitted content must be added to the pruned pack (${evidence.hits[0] ?? 'see step log'})`;
        result.steps = [{
          name: 'strict pruned packs: full-pack fallback disabled', tool: 'pack', exit: null,
          trapped: false, stderr: `omitted ${evidence.hits[0] ?? 'content'}`, bytes: null, ms: 0, fatal: false,
        }, ...(result.steps ?? [])];
      }
    }
    if (fallback && result.ok) {
      result.fallback = fallback;
      result.steps = [{
        name: 'pruned core pack omitted content → full-pack retry', tool: 'pack', exit: 0,
        trapped: false, stderr: fallback.reason, bytes: null, ms: 0, fatal: false,
      }, ...(result.steps ?? [])];
      result.targetNote = `${result.targetNote} · pruned pack omitted content (${fallback.named[0] ?? 'see step log'}); rebuilt from the full core pack (fallback)`;
    }
    // Never cache a failed build: a retry must compile again, not report a stale 0 B reuse.
    const tabNames = (cfg.tabs ?? []).map((t) => t.name);
    const allStderr = [
      ...(result.steps ?? []).map((s) => s.stderr ?? ''),
      result.error?.stderr ?? '',
    ].filter(Boolean).join('\n');
    result.diagnostics = parseDiagnostics(allStderr, tabNames);
    if (result.ok && result.artifact) {
      // Retain a SLIM reuse record (signature + metadata); raw buffers go to
      // the reuse Cache API (disk) and are rehydrated on the next tier-0 hit.
      // If the disk store fails, keep the full result (tier-0 still works,
      // RAM cost only in that degraded case).
      const stored = ctx.storeReuseBytes ? await ctx.storeReuseBytes(signature, result) : false;
      cache.signature = signature;
      cache.result = stored && ctx.slimReuseResult ? ctx.slimReuseResult(result) : result;
      if (ctx.retainedReuseBytes) {
        result.cache.reuseRetainedMB = +(ctx.retainedReuseBytes(cache.result) / 1048576).toFixed(2);
      }
    }
    else { cache.signature = null; cache.result = null; }
    // Release decompressed pack tars BEFORE posting so the stats below (and
    // the idle worker) reflect post-build retention; the compile-worker's
    // finally-release is then a no-op for packs. Object/VFS/module retention
    // follows COMPILE_KEEP_MODULE (ctx.keepModule, default true).
    if (ctx.releaseToolchainCaches) {
      ctx.releaseToolchainCaches({ keepModule: ctx.keepModule !== false });
    }
    if (ctx.toolchainCacheStats) result.cache.toolchain = ctx.toolchainCacheStats();
    ctx.progress(id, 'done', result.ok
      ? `${cfg.fqbn} ELF ${result.artifact.size} B${fallback ? ' (full-pack fallback)' : ''}`
      : `FAILED: ${result.error?.message}`, 100);
    ctx.post(result);
  };
}
const cache = { signature: null, result: null };

/** STM32 library packs from older harvests ship real obj/*.o files without
 *  declaring them in plan.json. Link ONLY objects that (a) came from a
 *  hash-verified mounted pack and (b) are actually present in the build VFS.
 *  Sorted + deduped so repeated builds stay deterministic and hash-identical. */
function verifiedLibObjects(state, libPacks, declared) {
  const out = [];
  const seen = new Set(declared.map((p) => String(p).replace(/^\/+/, '')));
  for (const pack of libPacks ?? []) {
    const verifiedPaths = new Set(Object.keys(pack.meta?.files ?? {}));
    const candidates = [...pack.files.keys()]
      .filter((p) => (p.startsWith('obj/') || p.startsWith('/obj/')) && /\.o$/i.test(p)
        && verifiedPaths.has(String(p).replace(/^\/+/, '')))
      .map((p) => String(p).replace(/^\/+/, ''))
      .sort();
    for (const p of candidates) {
      if (seen.has(p)) continue;
      const mounted = '/' + p;
      if (!state.files.has(mounted)) continue; // never link an unverified/absent file
      seen.add(p);
      out.push(mounted);
    }
  }
  return out;
}

/** STM32: plan.steps[] verbatim, pinned ARM sysroot, no invented ABI flags. */
async function stmBuild(ctx, state, cfg, corePacks, libPacks, source) {
  // clang's builtin headers must win over GCC namesake arm_acle.h etc.
  const builtins = new Map([...state.files].filter(([p]) => p.startsWith('/usr/include/__')
    || /^\/usr\/include\/arm_(acle|neon)/.test(p)));
  const sysroot = await ctx.getStm32Sysroot();
  state.files.addLayer(sysroot.files);
  for (const [p, bytes] of builtins) state.files.set(p, bytes);
  for (const p of corePacks) mount(state, p);
  for (const p of libPacks) mount(state, p);
  // Same flattened-subdir restoration as the plan-driven builders
  // (OneWire util/, SD utility/, ...). See restoreFlattenedHeaderAliases.
  restoreFlattenedHeaderAliases(state, libPacks);
  state.files.set(SRC, ctx.enc.encode(String(source)));
  for (const tab of cfg.tabs ?? []) {
    if (/\.h$/i.test(tab.name)) state.files.set(`/build/${tab.name}`, ctx.enc.encode(String(tab.source ?? '')));
  }

  const plan = corePacks[0].plan;
  if (!Array.isArray(plan.steps) || !plan.steps.length) {
    throw new Error(`${cfg.fqbn}: STM32 pack plan has no steps[]; refusing to invent argv`);
  }
  state.plan = plan;
  if (cfg.framework === 'sdk') {
    // Bare STM32 SDK (STM32Cube): the user's main() must be the only
    // definition; the Arduino core archive's main.cpp.o is stripped while the
    // rest of core.a (runtime, newlib glue) stays linkable.
    stripEntrypointMember(state, ['/obj/core.a'], 'main');
  }
  const zipTus = [];
  const zipIncludes = [];
  for (const zip of selectReferencedZips(cfg, state, libPacks)) {
    for (const f of zip.files ?? []) {
      const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
      if (!isExcludedZipTu(f.name) && /\.(c|cc|cpp|cxx)$/i.test(f.name)) {
        state.files.set(at, new Uint8Array(f.bytes));
        zipTus.push({ name: f.name, path: at });
      }
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) {
        state.files.set(at, new Uint8Array(f.bytes));
        const dir = at.slice(0, at.lastIndexOf('/'));
        if (!zipIncludes.includes(dir)) zipIncludes.push(dir);
      }
    }
  }
  const includeDirs = [...new Set([
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libPacks.flatMap((l) => l.plan.includeDirs ?? []),
    ...libIncludeDirs(libPacks),
    ...(cfg.zips ?? []).map((z) => '/inc/zip/' + z.name),
    ...zipIncludes,
  ])];
  const declaredObjects = [
    ...(plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p),
    ...libPacks.flatMap((l) => l.plan.artifacts?.objects ?? l.plan.objects ?? [])
      .map((p) => '/' + String(p).replace(/^\/+/, '')),
  ];
  const undeclaredObjects = verifiedLibObjects(state, libPacks, declaredObjects);
  const values = {
    '{{INCLUDES}}': includeDirs.map((d) => '-I/' + String(d).replace(/^\/+/, '')),
    '{{DEFINES}}': plan.defines ?? [],
    '{{IN}}': [SRC], '{{OUT}}': [OBJ],
    '{{LINK_SCRIPT}}': ['/' + String(plan.linkerScript ?? '').replace(/^\/+/, '')],
    // STM32 library packs carry their real unmodified objects in
    // plan.artifacts.objects (older packs also in plan.objects). Some packs
    // omit that declaration while still shipping verified obj/*.o files;
    // append those too, in deterministic order. Never fabricate an object.
    '{{OBJS}}': [...new Set([...declaredObjects, ...undeclaredObjects])],
    '{{LIBS}}': plan.libraries ?? [],
  };
  const sketchStep = plan.steps.find((s) => s.id === 'sketch');
  const headerSig = headerSigFor(cfg);
  const baseSketchArgv = expand(sketchStep.argv, { ...values, '{{IN}}': [SRC], '{{OUT}}': [OBJ] });
  baseSketchArgv.push(...tabIncludeFlags(cfg), ...(cfg.optionTokens ?? []));
  const tuObjects = await compileUserTabs(ctx, state, cfg, baseSketchArgv, SRC, OBJ, headerSig);
  for (const planStep of plan.steps) {
    if (state.failure) break;
    if (planStep.tool === 'llvm-objcopy') continue; // replaced by web/elf-package.js
    const v = {
      ...values,
      // Multi-TU tabs must be present in the REAL link step, not only in the
      // ZIP relink path above. Object compilation happens before this loop.
      // Dedupe across the merged lists: the same object path listed twice
      // (e.g. a dep pack shipping the same .o as another pack, or a TU
      // object also present in the declared set) links as a duplicate
      // symbol (ld.lld: multiple definition of ...) — dedupe by path.
      '{{OBJS}}': [...new Set([...values['{{OBJS}}'], ...tuObjects])],
      '{{IN}}': [planStep.id === 'link' ? OBJ : planStep.id === 'objcopy' ? ELF : SRC],
      '{{OUT}}': [planStep.id === 'sketch' ? OBJ : planStep.id === 'link' ? ELF : '/build/app.bin'],
    };
    const fatal = planStep.tool !== 'llvm-objcopy';
    const argv = expand(planStep.argv, v);
    if (planStep.tool === 'clang') argv.push(...(cfg.optionTokens ?? []));
    // ZIP translation units are compiled right after the sketch step (below)
    // and only then linked. Running the plan's fatal link step *before*
    // them fails with undefined symbols for every symbol the ZIP provides,
    // and the fatal failure then blocks the +ZIP relink — so when ZIP TUs
    // exist, skip the in-loop link entirely; a single link including the
    // ZIP objects runs after the loop (parity with planBuild).
    if (planStep.id === 'link' && zipTus.length) continue;
    await step(ctx, state, `${planStep.id} (plan.json)`, planStep.tool,
      argv, v['{{OUT}}'][0], fatal);
    if (planStep.id === 'sketch' && sketchStep && !state.failure) {
      for (let i = 0; i < zipTus.length; i++) {
        let zargv = expand(sketchStep.argv, { ...values, '{{IN}}': [zipTus[i].path], '{{OUT}}': [`/build/zip${i}.o`] });
        if (isCTab(zipTus[i].name)) zargv = cTuArgv(zargv, zipTus[i].path);
        await step(ctx, state, `clang (zip ${zipTus[i].name})`, sketchStep.tool, zargv,
          `/build/zip${i}.o`, true);
      }
    }
  }
  // Single link once ZIP objects exist (or the plan's link when there are no
  // ZIPs, which already ran in-loop above). Only objects that actually
  // compiled (exist in the VFS) join the link line.
  if (zipTus.length && !state.failure) {
    const link = plan.steps.find((s) => s.id === 'link');
    if (link) {
      const zipObjects = zipTus
        .map((_, i) => `/build/zip${i}.o`)
        .filter((p) => state.files.has(p));
      await step(ctx, state, 'ld.lld (plan.json, + ZIP TUs)', link.tool,
        expand(link.argv, {
          ...values,
          '{{OBJS}}': [...new Set([...values['{{OBJS}}'], ...tuObjects, ...zipObjects])],
          '{{OUT}}': [ELF],
        }), ELF, true);
    }
  }
}
/**
 * Espressif's GNU as encodes R_XTENSA_32 (type 1) addends implicitly in the
 * target section word while leaving Elf32_Rela.r_addend = 0. LLVM ld.lld
 * treats .rela.* strictly as explicit-addend RELA and discards the section
 * word, zeroing struct/string member offsets (e.g. s_config + 0x38).
 * Promote any implicit non-zero R_XTENSA_32 addend into r_addend in-place.
 */
function normalizeXtensaElfRela(buf, off, len) {
  if (len < 52 || buf[off] !== 0x7f || buf[off + 1] !== 0x45 || buf[off + 2] !== 0x4c || buf[off + 3] !== 0x46) {
    return false;
  }
  const dv = new DataView(buf.buffer, buf.byteOffset + off, len);
  if (dv.getUint16(16, true) !== 1 || dv.getUint16(18, true) !== 0x5e) return false; // ET_REL, EM_XTENSA
  const shoff = dv.getUint32(32, true);
  const shent = dv.getUint16(46, true);
  const shnum = dv.getUint16(48, true);
  if (!shoff || shent < 40 || shoff + shnum * shent > len) return false;
  let changed = false;
  for (let i = 0; i < shnum; i++) {
    const so = shoff + i * shent;
    if (dv.getUint32(so + 4, true) !== 4) continue; // SHT_RELA
    const relaOff = dv.getUint32(so + 16, true);
    const relaSize = dv.getUint32(so + 20, true);
    const targetIdx = dv.getUint32(so + 28, true);
    if (targetIdx >= shnum) continue;
    const to = shoff + targetIdx * shent;
    if (dv.getUint32(to + 4, true) === 8) continue; // SHT_NOBITS
    const tOff = dv.getUint32(to + 16, true);
    const tSize = dv.getUint32(to + 20, true);
    for (let r = relaOff; r + 12 <= relaOff + relaSize && r + 12 <= len; r += 12) {
      if ((dv.getUint32(r + 4, true) & 0xff) !== 1) continue; // R_XTENSA_32
      if (dv.getInt32(r + 8, true) !== 0) continue;
      const rOff = dv.getUint32(r, true);
      if (rOff + 4 > tSize || tOff + rOff + 4 > len) continue;
      const implicit = dv.getInt32(tOff + rOff, true);
      if (implicit !== 0) {
        dv.setInt32(r + 8, implicit, true);
        changed = true;
      }
    }
  }
  return changed;
}

function normalizeXtensaInputs(files, linkArgv) {
  // Returns Map<path, pristineBytes> for every file mutated, so a later
  // GNU ld.bfd retry can restore the pre-normalize inputs: the promoted
  // explicit addends are lld-shaped (Espressif GAS encodes R_XTENSA_32
  // addends implicitly in the section word). GNU ld expects the pristine
  // implicit encoding — feeding it normalized inputs fails relaxation
  // ("could not decode instruction") / DWARF parsing. lld attempts keep
  // running on the normalized copies exactly as before.
  const pristine = new Map();
  const seen = new Set();
  for (const tok of linkArgv) {
    if (!tok || tok.startsWith('-') || seen.has(tok)) continue;
    seen.add(tok);
    const orig = files.get(tok);
    if (!orig || orig.byteLength < 64) continue;
    const copy = orig.slice();
    let changed = false;
    if (copy[0] === 0x21 && copy[1] === 0x3c && copy[2] === 0x61 && copy[3] === 0x72) {
      let pos = 8;
      while (pos + 60 <= copy.length) {
        let sizeStr = '';
        for (let k = 48; k < 58; k++) sizeStr += String.fromCharCode(copy[pos + k]);
        const mSize = parseInt(sizeStr.trim(), 10) || 0;
        const mStart = pos + 60;
        if (mStart + mSize > copy.length) break;
        if (normalizeXtensaElfRela(copy, mStart, mSize)) changed = true;
        pos = mStart + mSize + (mSize % 2);
      }
    } else {
      changed = normalizeXtensaElfRela(copy, 0, copy.length);
    }
    if (changed) { pristine.set(tok, orig); files.set(tok, copy); }
  }
  return pristine;
}

/** Defined global/weak symbol names of an ELF object (for ar index rebuild). */
function elfDefinedSymbols(bytes) {
  const out = new Set();
  try {
    if (bytes.length < 52 || bytes[0] !== 0x7f || bytes[1] !== 0x45) return out;
    const is64 = bytes[4] === 2;
    const little = bytes[5] !== 2;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (o) => dv.getUint16(o, little);
    const u32 = (o) => dv.getUint32(o, little);
    const u64 = (o) => Number(dv.getBigUint64(o, little));
    const shoff = is64 ? u64(40) : u32(32);
    const shentsize = is64 ? u16(58) : u16(46);
    let shnum = is64 ? u16(60) : u16(48);
    if (!shoff || !shentsize) return out;
    const sec = (i) => {
      const o = shoff + i * shentsize;
      return is64
        ? { type: u32(o + 4), link: u32(o + 40), off: u64(o + 24), size: u64(o + 32), entsize: u64(o + 56) }
        : { type: u32(o + 4), link: u32(o + 24), off: u32(o + 16), size: u32(o + 20), entsize: u32(o + 36) };
    };
    if (!shnum) shnum = sec(0).size;
    for (let i = 0; i < shnum; i++) {
      const s = sec(i);
      if ((s.type !== 2 && s.type !== 11) || !s.entsize) continue; // SHT_SYMTAB / SHT_DYNSYM
      const str = sec(s.link);
      const count = Math.floor(s.size / s.entsize);
      for (let j = 0; j < count; j++) {
        const o = s.off + j * s.entsize;
        const nameOff = u32(o);
        const info = is64 ? bytes[o + 4] : bytes[o + 12];
        const shndx = is64 ? u16(o + 6) : u16(o + 14);
        if (shndx === 0 || (info >> 4) === 0 || !nameOff) continue; // undefined or LOCAL
        const strOff = str.off + nameOff;
        let end = strOff;
        while (end < str.off + str.size && bytes[end] !== 0) end++;
        out.add(new TextDecoder().decode(bytes.subarray(strOff, end)));
      }
    }
  } catch { /* not an ELF object: no symbols */ }
  return out;
}

/** Parse a regular GNU/BSD ar archive. Returns [{name, data}] or null. */
function parseAr(bytes) {
  const dec = new TextDecoder('latin1');
  const head = dec.decode(bytes.subarray(0, 8));
  if (head !== '!<arch>\n') return null; // thin archives unsupported
  const members = [];
  let longTable = null;
  let off = 8;
  while (off + 60 <= bytes.length) {
    const hdr = bytes.subarray(off, off + 60);
    const rawName = dec.decode(hdr.subarray(0, 16));
    const size = parseInt(dec.decode(hdr.subarray(48, 58)).trim(), 10) || 0;
    const dataStart = off + 60;
    if (dataStart + size > bytes.length) return null;
    let data = bytes.subarray(dataStart, dataStart + size);
    const name = rawName.trim();
    if (name === '/') {
      // symbol index: regenerated on rebuild
    } else if (name === '/SYM64/') {
      // 64-bit index: regenerated on rebuild
    } else if (name === '//') {
      longTable = data;
    } else if (name.startsWith('#1/')) {
      const nlen = parseInt(name.slice(3), 10) || 0;
      members.push({ name: dec.decode(data.subarray(0, nlen)), data: data.subarray(nlen) });
    } else if (name.startsWith('/') && longTable) {
      const start = parseInt(name.slice(1), 10) || 0;
      let end = start;
      while (end < longTable.length && longTable[end] !== 0x2f && longTable[end] !== 0x0a) end++;
      members.push({ name: dec.decode(longTable.subarray(start, end)), data });
    } else {
      members.push({ name: name.endsWith('/') ? name.slice(0, -1) : name, data });
    }
    off = dataStart + size + (size & 1);
  }
  return members;
}

/**
 * Rewrite an ar archive without the members `shouldDrop(name, data, definedSymbols)`
 * rejects, regenerating the GNU symbol index. Returns the original bytes
 * unchanged when nothing was dropped or the archive cannot be parsed.
 * Used in ESP32 SDK mode to remove Arduino's app_main-defining member from
 * libcore.a/obj/core.a while keeping every other symbol (e.g. the panic
 * handler wrapper) linkable.
 */
export function stripArchiveMembers(bytes, shouldDrop) {
  const members = parseAr(bytes);
  if (!members) return bytes;
  const kept = [];
  let dropped = false;
  for (const m of members) {
    const syms = elfDefinedSymbols(m.data);
    if (shouldDrop(m.name, m.data, syms)) { dropped = true; continue; }
    kept.push({ name: m.name, data: m.data, symbols: [...syms] });
  }
  if (!dropped) return bytes;

  const enc = new TextEncoder();
  const header = (nameField, size) => {
    const h = new Uint8Array(60).fill(0x20);
    h.set(enc.encode(nameField.slice(0, 16)), 0);
    h.set(enc.encode('0'), 16);
    h.set(enc.encode('0'), 24);
    h.set(enc.encode('0'), 30);
    h.set(enc.encode('100644'), 36);
    h.set(enc.encode(String(size)), 48);
    h.set([0x60, 0x0a], 58);
    return h;
  };
  const memberBytes = (nameField, data) => {
    const parts = [header(nameField, data.length), data];
    if (data.length & 1) parts.push(new Uint8Array([0x0a]));
    return parts;
  };

  // Long-name table for names that do not fit the 16-byte field (with '/').
  let longTable = new Uint8Array(0);
  const nameFieldFor = (name) => {
    if (name.length <= 15 && !name.includes(' ')) return name + '/';
    const off = longTable.length;
    const entry = enc.encode(name + '/\n');
    const merged = new Uint8Array(off + entry.length);
    merged.set(longTable, 0);
    merged.set(entry, off);
    longTable = merged;
    return '/' + off;
  };
  const memberFields = kept.map((m) => nameFieldFor(m.name));

  // GNU symbol index: BE32 count, BE32 member offsets, NUL-terminated names.
  // Member offsets depend on the index+table sizes, so lay out first.
  const indexSymbols = [];
  const seenSyms = new Set();
  for (const m of kept) {
    for (const s of m.symbols) {
      if (!seenSyms.has(s)) { seenSyms.add(s); indexSymbols.push(s); }
    }
  }
  const indexDataLen = 4 + indexSymbols.length * 4 + indexSymbols.reduce((n, s) => n + enc.encode(s).length + 1, 0);
  const indexTotal = 60 + indexDataLen + (indexDataLen & 1);
  const tableTotal = longTable.length ? 60 + longTable.length + (longTable.length & 1) : 0;
  let cursor = 8 + indexTotal + tableTotal;
  const memberOffsets = new Map();
  kept.forEach((m, i) => {
    memberOffsets.set(i, cursor);
    cursor += 60 + m.data.length + (m.data.length & 1);
  });
  const symbolOwnerOffset = new Map();
  kept.forEach((m, i) => {
    for (const s of m.symbols) if (!symbolOwnerOffset.has(s)) symbolOwnerOffset.set(s, memberOffsets.get(i));
  });
  const indexData = new Uint8Array(indexDataLen);
  const idv = new DataView(indexData.buffer);
  idv.setUint32(0, indexSymbols.length, false);
  indexSymbols.forEach((s, i) => idv.setUint32(4 + i * 4, symbolOwnerOffset.get(s), false));
  let strOff = 4 + indexSymbols.length * 4;
  for (const s of indexSymbols) {
    indexData.set(enc.encode(s), strOff);
    strOff += enc.encode(s).length + 1;
  }

  const parts = [enc.encode('!<arch>\n'), ...memberBytes('/', indexData)];
  if (longTable.length) parts.push(...memberBytes('//', longTable));
  kept.forEach((m, i) => parts.push(...memberBytes(memberFields[i], m.data)));
  const out = new Uint8Array(cursor);
  let pos = 0;
  for (const part of parts) { out.set(part, pos); pos += part.length; }
  return out;
}

/** Remove every archive member that DEFINES `symbol` from the mounted
 *  archive at each path (in place, via the VFS overlay). Used in bare-SDK
 *  builds so the user's entrypoint (app_main/main) is the only definition,
 *  while all other archive members stay linkable. */
function stripEntrypointMember(state, paths, symbol) {
  for (const p of paths) {
    const orig = state.files.get(p);
    if (!orig) continue;
    const stripped = stripArchiveMembers(orig, (name, data, syms) => syms.has(symbol));
    if (stripped !== orig) state.files.set(p, stripped);
  }
}

// Retain clang-style global constructors in the __init_array bracket.
// The harvested IDF sections.ld KEEPs only `.ctors` (gcc-style entries);
// clang.wasm emits ctor pointers into `.init_array` (optionally
// `.init_array.<priority>`), which --gc-sections otherwise collects
// together with the constructor function itself — the function is
// referenced ONLY by that section entry, never by a symbol reference.
// This is Limitation #17: zip-compiled BLEDevice.cpp lost
// _setBleLibraryInUse, initArduino() released BLE memory, and
// BLEDevice::createServer() returned nullptr. Upgrade an existing plain
// `.init_array` KEEP to the SORT form; if the script has none (the core
// IDF script used by the ld.bfd retry), insert the SORT KEEP right after
// the `.ctors` KEEP, inside the same bracket. Idempotent.
function withInitArrayKeep(text) {
  const sorted = 'KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array SORT(.init_array.*)))';
  if (text.includes(sorted)) return text;
  const plain = 'KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))';
  if (text.includes(plain)) return text.replace(plain, sorted);
  const ctors = 'KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))';
  if (text.includes(ctors)) return text.replace(ctors, ctors + '\n    ' + sorted);
  return text;
}

/** ESP32 S3/C6: same plan-driven path as classic/C3, with cfg-supplied packs. */
async function espBuild(ctx, state, cfg, corePacks, libPacks = [], auxResultsPromise = null) {
  const core = corePacks[0];
  const plan = core.plan;
  const target = plan.targets?.[cfg.fqbn];
  if (!target) throw new Error(`${cfg.fqbn}: absent from pack plan.json targets[]`);
  const aux = [];
  state.auxStats = [];
  const auxSpecs = (cfg.auxPacks ?? []).filter((spec) => spec.url);
  // Sysroot, lld overlay and LEDC overlay are independent immutable packs.
  // main() already started them alongside clang/VFS/core; fall back to starting
  // them here for callers that invoke espBuild directly.
  const auxResults = auxResultsPromise ?? await Promise.all(auxSpecs.map((spec) =>
    ctx.getAuxPack({ ...spec, name: spec.key }, (p) => ctx.progress(state.id, p.phase, p.detail, p.percent))));
  for (const r of auxResults) {
    aux.push(r);
    state.auxStats.push(r.stats);
    state.files.addLayer(prefixedLayer(r.files));
  }
  const ipIdx = target.includes.indexOf('-iprefix');
  const idfPrefix = ipIdx >= 0 ? target.includes[ipIdx + 1] : null;
  if (!idfPrefix) throw new Error(`${cfg.fqbn}: plan has no -iprefix root`);
  const remap = (tok) => {
    if (tok === idfPrefix) return '/inc/idf/';
    if (tok.startsWith(idfPrefix)) return '/inc/idf/' + tok.slice(idfPrefix.length);
    if (tok.startsWith('-I/tmp/')) return '-I/project';
    if (tok.includes('/qio_qspi/include')) return '-I/inc/qio';
    if (tok.includes('/cores/esp32')) return '-I/inc/core';
    if (tok.includes('/variants/')) return '-I/inc/variant';
    // Harvested defines carry shell-escaped quotes
    // (-DMBEDTLS_CONFIG_FILE=\"mbedtls/esp_config.h\"). The gcc driver
    // strips one escape level; clang -cc1 receives the literal backslash
    // and #include MBEDTLS_CONFIG_FILE then expands to \"...\" which is
    // not a valid FILENAME. Unescape \" in -D tokens (only).
    if (tok.startsWith('-D') && tok.includes('\\"')) return tok.replace(/\\"/g, '"');
    return tok;
  };
  const arch = cfg.arch;
  const preamble = [
    '-target', cfg.triple, '-fintegrated-as', '-nostdinc++',
    `--sysroot=/sysroot/${arch}`,
    '-isystem', `/sysroot/${arch}/include/c++/14.2.0`,
    '-isystem', `/sysroot/${arch}/include/c++/14.2.0/${arch}`,
    '-isystem', `/sysroot/lib/gcc/${arch}/14.2.0/include`,
    '-isystem', `/sysroot/lib/gcc/${arch}/14.2.0/include-fixed`,
  ];
  // Uploaded ZIP libraries: mount real headers and compile source TUs with
  // the same plan argv (exactly like planBuild/stmBuild).
  const zipTus = [];
  const zipIncludes = [];
  for (const zip of selectReferencedZips(cfg, state, libPacks)) {
    for (const f of zip.files ?? []) {
      const at = '/inc/zip/' + zip.name + '/' + String(f.name).replace(/^\/+/, '');
      state.files.set(at, new Uint8Array(f.bytes));
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) {
        const dir = at.slice(0, at.lastIndexOf('/'));
        if (!zipIncludes.includes(dir)) zipIncludes.push(dir);
      }
      if (!isExcludedZipTu(f.name) && /\.(c|cc|cpp|cxx)$/i.test(f.name)) zipTus.push({ name: f.name, path: at });
    }
  }
  const compileArgv = [...preamble];
  // TinyUSB: the harvested plan carries ARDUINO_USB_MODE but not
  // CONFIG_TINYUSB_ENABLED (arduino-cli injects it from boards.txt
  // build.tinyusb/sdkconfig per variant). Without it, core USB.h
  // declares nothing and USB.begin() sketches die 'undeclared USB'.
  // Mirror the injection when the plan opts into USB mode.
  if ((target.compile.argv || []).some((t) => /^-DARDUINO_USB_MODE=/.test(t))
      && !(target.compile.argv || []).some((t) => /TINYUSB_ENABLED/.test(t))) {
    compileArgv.push('-DCONFIG_TINYUSB_ENABLED=1');
  }
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') compileArgv.push(SRC);
    else if (tok === '{{OUT}}') compileArgv.push(OBJ);
    else if (tok === '{{INCLUDES}}') compileArgv.push(...target.includes.map(remap));
    else compileArgv.push(remap(tok));
  }
  // Library packs selected in the UI contribute their real headers and objects.
  // Paths are derived from the immutable pack contents, never hand-written ABI flags.
  const libIncludes = [];
  const libObjects = [];
  for (const pack of libPacks) {
    for (const [p] of pack.files) {
      if (p.startsWith('include/') && /\.(h|hpp|hh)$/i.test(p)) {
        const dir = '/' + p.slice(0, p.lastIndexOf('/'));
        if (!libIncludes.includes(dir)) libIncludes.push(dir);
      } else if (p.startsWith('obj/') && /\.o$/i.test(p)) {
        libObjects.push('/' + p);
      }
    }
  }
  libObjects.splice(0, libObjects.length, ...dedupeObjectsKeepLast(libObjects));
  // Same flattened-subdir restoration as the other builders. ESP32 derives
  // include dirs from the mounted (flat) header paths above, so flat
  // headers resolve; only quoted "subdir/file" includes need the alias.
  {
    const espRoots = libIncludes.map((d) => d.replace(/^\/+/, ''));
    const espPacks = libPacks.map((pack) => ({
      ...pack,
      plan: { ...(pack.plan || {}), includeDirs: pack.plan?.includeDirs?.length ? pack.plan.includeDirs : espRoots },
    }));
    restoreFlattenedHeaderAliases(state, espPacks);
  }
  compileArgv.push(...libIncludes.map((d) => '-I' + d));
  compileArgv.push(...zipIncludes.map((d) => '-I' + d));
  compileArgv.push(...(cfg.optionTokens ?? []));
  const headerSig = headerSigFor(cfg);
  const hasSketch = !!String(state.files.get(SRC) ? new TextDecoder().decode(state.files.get(SRC)) : '').trim();
  if (cfg.usePch) state.pchPath = await ensurePch(ctx, state, cfg, compileArgv);
  const espSketchArgv = state.pchPath ? withPchArgv(compileArgv, SRC) : compileArgv;
  const c = hasSketch
    ? await cachedCompileStep(ctx, state, 'clang (ESP32 plan) → sketch.o', 'clang', espSketchArgv, SRC, OBJ, headerSig, true, packKeyPrefix(state, cfg))
    : { exit: 0, bytesBuffer: true };
  if (state.failure || (!c.bytesBuffer && !cfg.tus?.length)) return;
  const tuObjects = await compileUserTabs(ctx, state, cfg, compileArgv, SRC, OBJ, headerSig);
  if (zipTus.length && !state.failure) {
    const zipItems = zipTus.map((tu, i) => {
      const out = `/build/zip${i}.o`;
      const argv = [];
      for (const tok of compileArgv) {
        if (tok === OBJ) argv.push(out); else argv.push(tok);
      }
      // Replace only the sketch source input with this ZIP TU.
      for (let j = 0; j < argv.length; j++) if (argv[j] === SRC) argv[j] = tu.path;
      // ESP32 ZIP TUs: gcc accepts narrowing in initializer lists that
      // clang++ rejects as errors (USBHID.cpp TUD_HID_INOUT_DESCRIPTOR).
      // Downgrade to warning for ZIP TUs only — packed objects and the
      // sketch keep the plan's exact warning posture.
      argv.push('-Wno-c++11-narrowing');
      return { i, name: tu.name, tuPath: tu.path, out, argv: isCTab(tu.name) ? cTuArgv(argv, tu.path) : argv };
    });
    const zipBytesTotal = zipItems.reduce((n, it) => n + (state.files.get(it.tuPath)?.byteLength ?? 0), 0);
    const zipPooled = zipItems.length >= TU_POOL_MIN && zipBytesTotal >= 64 * 1024
      ? await compileTabsInPool(ctx, state, cfg, zipItems)
      : null;
    for (const item of zipItems) {
      const r = zipPooled?.get(item.out);
      if (r && !r.poolError) {
        state.steps.push({
          name: `clang (zip ${item.name}) → zip${item.i}.o`, tool: 'clang',
          argv: r.argv ?? ['clang', ...item.argv], exit: r.exit, trapped: r.trapped,
          thrown: r.thrown, stdout: r.stdout ?? '', stderr: r.stderr ?? '',
          bytes: r.bytes ?? null, ms: r.ms ?? 0, fatal: true, sha256: r.sha256 ?? undefined, pool: true,
        });
        if (r.object) state.files.set(item.out, new Uint8Array(r.object));
        if ((r.exit !== 0 || r.trapped) && !state.failure) {
          state.failure = {
            step: `clang (zip ${item.name}) → zip${item.i}.o`, exit: r.exit,
            message: r.trapped ? `compiler trapped: ${r.thrown}` : `clang exited ${r.exit}`,
            stderr: r.stderr ?? '',
          };
        }
        continue;
      }
      if (state.failure) break;
      await step(ctx, state, `clang (zip ${item.name}) → zip${item.i}.o`, 'clang', item.argv, item.out, true);
    }
  }
  if (state.failure) return;
  const DRIVER_ONLY = new Set([
    '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
    '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
    '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
    '-mfix-esp32-psram-cache-strategy=memw',
  ]);
  const libs = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`).filter((p) => state.files.has(p));
  state.resolvedLibs = libs.length;
  state.libTokens = target.libs.length;
  if (cfg.framework === 'sdk') {
    // Bare ESP-IDF: the user's app_main must be the only definition. Strip
    // the app_main-defining member from both Arduino core archives in the
    // overlay (other members/symbols, e.g. __wrap_esp_panic_handler, stay).
    stripEntrypointMember(state, ['/obj/core.a', '/lnk/libcore.a'], 'app_main');
  }
  const la = target.link.argv;
  const linkArgv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    // -march= is an upstream GCC DRIVER flag: the driver translates it for the
    // linker. ld.lld parses `-march=X` as `-m arch=X` and rejects it as an
    // unknown emulation. The -target triple already fixes the RISC-V ISA, so
    // drop only this driver token — never invent a replacement emulation.
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { linkArgv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') { linkArgv.push(...(hasSketch ? [OBJ] : []), ...tuObjects, '/obj/core.a', ...libObjects, ...zipTus.map((_, i) => `/build/zip${i}.o`)); continue; }
    if (tok === '{{LIBS}}') { linkArgv.push(...libs); continue; }
    if (tok === '{{OUT}}') { linkArgv.push('-o', ELF); continue; }
    linkArgv.push(tok);
  }
  // Classic no longer discards `.init_array`: the collected classic-overlay
  // now carries the real IDF sections.ld with one proven line added inside the
  // __init_array_start/__init_array_end bracket (KEEP .init_array), so clang's
  // global constructor actually runs. See web/build-classic-ctor-overlay.mjs
  // and packs/test-esp32-global-ctors.mjs (30/30, static bracket proof).
  if (cfg.board === 'c6') {
    // ESP32-C6 compatibility shim, NOT an IDF script. The real arduino-cli GNU
    // ld map (evidence: eval/pack100/esp-fini.json) shows every `.fini_array`
    // input discarded by --gc-sections (address 0x0): the harvested IDF
    // sections.ld has no .fini_array placement or KEEP(). ld.lld instead keeps
    // it as a GC root and drops its four 4-byte inputs as an orphan into the
    // 0x28-byte lp_reserved_seg, overflowing by exactly 16 bytes. This derived
    // fragment restores the REAL GNU ld behaviour; it is deliberately tiny,
    // labelled, and gated to C6. Value: fragment sha256 a53c9ec5...; see
    // packs/test-pack100-esp-fini.mjs for the offline proof (0 overflow,
    // 0 strong undefined, valid RISC-V ELF).
    const finiDiscard = new TextEncoder().encode(
      'SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n');
    state.files.set('/lnk/fini-discard.ld', finiDiscard);
    linkArgv.push('-T', '/lnk/fini-discard.ld');
    // The real Espressif forked lld and GNU ld both tolerate the IDF's NOLOAD
    // `.flash_rodata_dummy` VMA overlap; the vanilla lld in the pinned browser
    // toolchain rejects it with a section-range error. Disable that one lld
    // check so the browser sees the same layout the real toolchain produces.
    // This is a real lld option, not an invented ABI flag; proven in
    // packs/test-pack100-esp-fini.mjs.
    linkArgv.push('--no-check-sections');
  }
  if (cfg.board === 'classic' || cfg.board === 's3') {
    const secBytes = state.files.get('/lnk/sections.ld');
    if (secBytes) {
      const secText = new TextDecoder().decode(secBytes);
      // classic-overlay places .vector_literals at 0x40080000 before
      // .iram0.vectors (0x40080400), leaving _iram_start = 0x40080400. That
      // causes heap_caps_init to treat 0x40080000..0x40080400 as free IRAM
      // heap and overwrite .vector_literals. Anchor _iram_start at the start
      // of .vector_literals (0x40080000) and keep vector offsets relative to
      // _vector_table (0x40080400).
      // NOTE (measured on the classic BLE link, ld.lld overflow 2,243 B):
      // the 992 B ALIGN(0x400) pad after the 32 B of vector literals cannot
      // be reclaimed by reordering .iram0.vectors first — the pinned lld
      // then fails R_XTENSA_SLOT0_OP (forward literal refs from vectors),
      // and dropping the pad alone leaves _vector_table unaligned to the
      // VECBASE 1 KiB grain. The pad stays; see the ICF retry below.
      const patchedRaw = secText.replace(
        /(\.vector_literals\s*:\s*\{)([\s\S]*?)(\.iram0\.vectors\s*:\s*\{[\s\S]*?\}\s*>\s*iram0_0_seg)/,
        (_, litOpen, litBody, vecBlock) => {
          const newLit = litOpen + '\n    _iram_start = ABSOLUTE(.);' + litBody;
          const newVec = vecBlock
            .replace(/\s*_iram_start\s*=\s*ABSOLUTE\(\.\);/, '')
            .replace(/\b_iram_start\b/g, '_vector_table');
          return newLit + newVec;
        }
      );
      const patchedFinal = withInitArrayKeep(patchedRaw);
      if (patchedFinal !== secText) {
        state.files.set('/lnk/sections.ld', new TextEncoder().encode(patchedFinal));
      }
      const finiDiscard = new TextEncoder().encode('SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n');
      state.files.set('/lnk/classic-fini-discard.ld', finiDiscard);
      linkArgv.push('-T', '/lnk/classic-fini-discard.ld');
    }
  }
  let pristineInputs = null;
  if (cfg.arch === 'xtensa-esp-elf') {
    pristineInputs = normalizeXtensaInputs(state.files, linkArgv);
  }
  await step(ctx, state, 'ld.lld (ESP32 plan) → app.elf', 'ld.lld', linkArgv, ELF, true);
  // IRAM-fit retry (classic/S3 Xtensa only): the pinned ld.lld lacks GNU
  // ld's Xtensa literal relaxation, so IRAM-heavy sketches (Bluedroid on
  // classic: +17,284 B vs GNU ld, overflowing IRAM0) fail the segment
  // ASSERT even though GNU ld fits them. Identical-section folding
  // (--icf=all) reclaims identical .literal/.text sections (~800 B on the
  // BLE link). Retry ONLY on this named failure — sketches that link
  // normally never pay ICF's semantics. If the retry also overflows, its
  // failure (with the smaller overflow) is the reported one.
  if (state.failure && cfg.arch === 'xtensa-esp-elf'
    && /IRAM0 segment data does not fit/.test(String(state.failure.stderr || state.failure.message || ''))) {
    const firstFailure = state.failure;
    state.failure = null;
    state.steps.push({ name: 'ld.lld IRAM0 fit retry (+ --icf=all)', tool: 'js', exit: 0, trapped: false,
      stderr: `first link overflowed IRAM0 (${String(firstFailure.message || '').slice(0, 120)}); retrying with --icf=all`,
      bytes: null, ms: 0, fatal: false });
    await step(ctx, state, 'ld.lld (ESP32 plan, +ICF retry) → app.elf', 'ld.lld', [...linkArgv, '--icf=all'], ELF, true);
  }
  // GNU ld.bfd retry (Xtensa IRAM0 overflow only): the pinned ld.lld lacks
  // GNU ld's Xtensa literal relaxation (~17.3 KB on the classic BLE link),
  // so Bluedroid-class sketches still overflow after --icf=all. When the
  // optional ld.bfd module is present, retry once with it against the
  // pack's REAL IDF sections.ld (the classic-overlay script's absolute
  // `_iram_start + off` vector assignments are lld-only syntax GNU ld
  // misplaces; the init_array SORT line is kept for clang ctors), with
  // libs rescanned as one --start-group (GNU single-pass archive
  // semantics; lld rescans implicitly) plus -L /lnk for the script
  // INCLUDEs and the bare `memory.ld` plan token. Sketches that link
  // under lld never reach here.
  if (state.failure && cfg.arch === 'xtensa-esp-elf' && ctx.getGnuLdModule
    && /IRAM0 segment data does not fit/.test(String(state.failure.stderr || state.failure.message || ''))) {
    const firstFailure = state.failure;
    const gnuLd = ctx.gnuLdModule ??= await ctx.getGnuLdModule((p) => ctx.progress(state.id, p.phase, p.detail, p.percent)).catch(() => null);
    const realSec = gnuLd ? core.files?.get?.('lnk/sections.ld') : null;
    if (gnuLd && realSec) {
      state.failure = null;
      state.steps.push({ name: 'ld.bfd IRAM0 fit retry (GNU ld relaxation)', tool: 'js', exit: 0, trapped: false,
        stderr: `lld+ICF overflowed IRAM0 (${String(firstFailure.message || '').slice(0, 120)}); retrying with GNU ld.bfd + real IDF sections.ld`,
        bytes: null, ms: 0, fatal: false });
      const secText = withInitArrayKeep(new TextDecoder().decode(realSec));
      state.files.set('/lnk/sections.ld', new TextEncoder().encode(secText));
      // Restore pristine (pre-normalize) link inputs: normalized explicit
      // addends are for lld only; GNU ld relaxation/DWARF parsing expects
      // Espressif's implicit-addend encoding (see normalizeXtensaInputs).
      if (pristineInputs?.size) {
        for (const [p, bytes] of pristineInputs) state.files.set(p, bytes);
      }
      // GNU ld is single-pass over archives (lld rescans implicitly): the
      // plan expansion puts /obj/core.a BEFORE the library objects, whose
      // undefined refs (i2cWrite, spiAttachSS, random, ...) core.a provides.
      // Wrap the whole archive span (core.a .. last /lnk lib) in one group
      // so archives rescan until no new undefineds appear; explicit .o
      // files inside the span are still included exactly once. Wrapping
      // only the /lnk libs left core.a outside the rescan and produced
      // undefined references from Wire/SPI/BLE pack objects.
      const isArchiveTok = (t) => t === '/obj/core.a' || /^\/lnk\/lib[^/]+\.a$/.test(t || '');
      let firstArch = linkArgv.findIndex(isArchiveTok);
      let lastArch = -1;
      for (let i = linkArgv.length - 1; i >= 0; i--) { if (isArchiveTok(linkArgv[i])) { lastArch = i; break; } }
      const bfdArgv = [];
      for (let i = 0; i < linkArgv.length; i++) {
        if (i === firstArch) bfdArgv.push('--start-group');
        bfdArgv.push(linkArgv[i]);
        if (i === lastArch) bfdArgv.push('--end-group');
      }
      const tool = cfg.board === 's3' ? 'xtensa-esp32s3-elf-ld.bfd'
        : cfg.board === 's2' ? 'xtensa-esp32s2-elf-ld.bfd' : 'xtensa-esp32-elf-ld.bfd';
      const prevModule = ctx.module;
      ctx.module = gnuLd;
      try {
        await step(ctx, state, 'ld.bfd (ESP32 plan, real IDF sections.ld) → app.elf', tool,
          ['-m', 'elf32xtensa', '-L', '/lnk', ...bfdArgv], ELF, true);
      } finally { ctx.module = prevModule; }
    }
  }
  if (state.failure) return;
  // Arduino-IDE flash options feed the EXISTING esptool-compatible image writer.
  // Only chips with a harvested merge path are packaged. For the others the
  // REAL ELF is still a valid artifact: return it as an honest ELF-only build
  // with a visible note, never a fabricated flash image or a fake success.
  const IMAGE_BOARDS = new Set(['classic', 'c3', 's3', 'c6']);
  if (!IMAGE_BOARDS.has(cfg.board)) {
    state.elfOnly = `no harvested image/merge path for ${cfg.fqbn}; firmware ELF only (no flash image fabricated)`;
    ctx.progress(state.id, 'done', state.elfOnly, 100);
    return;
  }
  const img = cfg.imageConfig ?? {};
  const partitions = img.partitions ?? 'default';
  if (partitions !== 'default') {
    throw new Error(`E_NO_HARVESTED_PLAN: no harvested partition blob for ${partitions}`);
  }
  const flashSize = img.flash_size ?? '4MB';
  const flashMode = img.flash_mode ?? 'dio';
  const flashFreq = img.flash_freq ?? '80m';
  const elf = state.files.get(ELF);
  const app = await ctx.makeEspImage(elf, {
    chip: cfg.board, flashMode, flashSize, flashFreq, elfSha256Offset: 0xb0,
  });
  if (app[0] !== 0xe9) throw new Error('E_NO_HARVESTED_PLAN: app image has no 0xE9 header');
  state.files.set('/build/app.bin', app);
  const blobs = {
    bootloader: state.files.get('/lnk/bootloader.bin'),
    partitions: state.files.get('/lnk/partitions.bin'),
    bootApp0: state.files.get('/lnk/boot_app0.bin'),
    app,
  };
  for (const [k, b] of Object.entries(blobs)) if (!b?.byteLength) {
    throw new Error(`E_NO_HARVESTED_PLAN: missing ${k} blob for ${cfg.fqbn}`);
  }
  const extra = [];
  let fsInfo = null;
  if (cfg.fsImage) {
    let fsBytes;
    if (cfg.fsImage.imageBytes) {
      fsBytes = new Uint8Array(cfg.fsImage.imageBytes);
    } else {
      const resp = await fetch(cfg.fsImage.url);
      if (!resp.ok) throw new Error(`E_NO_FS_WRITER: FS image fetch failed HTTP ${resp.status}`);
      fsBytes = new Uint8Array(await resp.arrayBuffer());
    }
    if (await ctx.sha256Hex(fsBytes) !== cfg.fsImage.sha256 || fsBytes.length !== cfg.fsImage.bytes) {
      throw new Error('E_NO_FS_WRITER: harvested FS image hash/size mismatch');
    }
    if (cfg.fsImage.offset + fsBytes.length > (Number.parseInt(flashSize, 10) || 4) * 1024 * 1024) {
      throw new Error('E_NO_FS_WRITER: FS partition exceeds selected flash size');
    }
    extra.push({ offset: cfg.fsImage.offset, bytes: fsBytes });
    fsInfo = {
      name: `${cfg.board}-fs.bin`, sha256: cfg.fsImage.sha256, bytes: fsBytes.length,
      offset: cfg.fsImage.offset, fileSetSha256: cfg.fsImage.fileSetSha256,
      scheme: cfg.fsImage.scheme,
      bytesBuffer: fsBytes.slice().buffer,
    };
  }
  const padTo = Number.parseInt(flashSize, 10) * 1024 * 1024 || 4 * 1024 * 1024;
  const merged = ctx.mergeEspImage(blobs, cfg.board, padTo, extra);
  state.merged = {
    name: `${cfg.board}-merged.bin`, size: merged.bytes.length,
    sha256: await ctx.sha256Hex(merged.bytes),
    magic: Array.from(merged.bytes.subarray(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join(''),
    appBinBytes: app.length, appBinMagic: Array.from(app.subarray(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join(''),
    appBinSha256: await ctx.sha256Hex(app), placed: merged.placed,
    flashMode, flashSize, flashFreq, partitionScheme: partitions, fs: fsInfo,
    bytes: merged.bytes.slice().buffer,
  };
  state.steps.push({ name: 'esp-image: 0xE9 app + merged (selected options)', tool: 'js',
    exit: 0, trapped: false, stderr: '', bytes: app.length, ms: 0, fatal: false });
}
