import { packageELF } from './elf-package.js';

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

function mount(state, pack) {
  for (const [p, bytes] of pack.files) {
    state.files.set('/' + p.replace(/^\/+/, ''), bytes);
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
  for (const zip of cfg.zips ?? []) {
    for (const f of zip.files ?? []) {
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) {
        const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
        state.files.set(at, new Uint8Array(f.bytes));
        const dir = at.slice(0, at.lastIndexOf('/'));
        if (!zipIncludes.includes(dir)) zipIncludes.push(dir);
      } else if (/\.(c|cc|cpp|cxx)$/i.test(f.name)) {
        const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
        state.files.set(at, new Uint8Array(f.bytes));
        zipTus.push({ name: f.name, path: at });
      }
    }
  }
  const includeTokens = [...new Set([
    ...(plan.includeDirs ?? []),
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libPacks.flatMap((l) => l.plan.includeDirs ?? []),
    ...libIncludeDirs(libPacks),
    ...zipIncludes,
  ])].map((d) => '-I/' + String(d).replace(/^\/+/, ''));
  const libObjects = libPacks.flatMap((l) => l.plan.artifacts?.objects ?? [])
    .map((p) => '/' + String(p).replace(/^\/+/, ''));
  const isRp = cfg.family === 'rp2040';
  const objects = isRp
    ? [...(plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p), ...libObjects]
    : [OBJ, ...libObjects];
  const script = isRp
    ? '/link/memmap_default.ld'
    : '/' + String(plan.artifacts?.script ?? plan.linkerScript ?? '').replace(/^\/+/, '');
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
  if (cfg.tabs?.some((t) => /\.h$/i.test(t.name))) compileArgv.push('-I/build');
  compileArgv.push(...(cfg.optionTokens ?? []));
  const c = await step(ctx, state, 'clang (plan.json) → sketch.o', compile.tool,
    compileArgv, OBJ, true);

  // Extra .cpp/.c tabs are independent translation units. Headers are mounted
  // in the VFS by full-ui.js so #include "name.h" resolves without a fake pack.
  const tuObjects = [];
  for (let i = 0; i < (cfg.tus ?? []).length; i++) {
    if (state.failure) break;
    const name = cfg.tus[i];
    const safe = name.replace(/[^A-Za-z0-9_]/g, '_');
    const path = `/build/tab${i}.cpp`;
    state.files.set(path, ctx.enc.encode(`#line 1 "${name}"\n${String(cfg.tabs?.find((t) => t.name === name)?.source ?? '')}`));
    const out = `/build/tab${i}.o`;
    const tuArgv = [...expand(compile.argv, { ...compileValues, '{{IN}}': [path], '{{OUT}}': [out] })];
    if (cfg.tabs?.some((t) => /\.h$/i.test(t.name))) tuArgv.push('-I/build');
    tuArgv.push(...(cfg.optionTokens ?? []));
    await step(ctx, state, `clang (${name}) → tab${i}.o`, compile.tool, tuArgv, out, true);
    tuObjects.push(out);
  }

  // ZIP libraries contribute unmodified source TUs. Each is compiled with the
  // SAME plan argv (only {{IN}}/{{OUT}} change) and linked as a real object.
  if (!state.failure) {
    for (let i = 0; i < zipTus.length; i++) {
      const tu = zipTus[i];
      const out = `/build/zip${i}.o`;
      await step(ctx, state, `clang (zip ${tu.name}) → zip${i}.o`, compile.tool,
        [...expand(compile.argv, { ...compileValues, '{{IN}}': [tu.path], '{{OUT}}': [out] }),
          // Uploaded ZIP sources are arbitrary user C++/C. The AVR board plan
          // has no C++ ABI runtime archive (no libstdc++.a), so compile ZIP TUs
          // without RTTI — the standard embedded choice — to avoid emitting
          // typeinfo/vtable references that cannot be linked here. This is a
          // real clang flag, not a harvested ABI value or an invented pack.
          ...(cfg.family === 'avr' ? ['-fno-rtti'] : []),
          ...(cfg.optionTokens ?? [])], out, true);
    }
  }
  const zipObjects = zipTus.map((_, i) => `/build/zip${i}.o`);
  if (!state.failure && c.bytesBuffer) {
    await step(ctx, state, 'ld.lld (plan.json) → app.elf', link.tool,
      expand(link.argv, { ...linkValues, '{{OBJS}}': [...objects, ...tuObjects, ...zipObjects] }), ELF, true);
  }
}

export function makeFullBuilder(ctx) {
  return async function buildFqbn(id, source, cfg) {
    const t0 = performance.now();
    // Arduino-core families require the sketch entrypoints. A freestanding C function such as
    // `int add()` is only valid in the minimal smoke-test mode, never in an FQBN build.
    if (!/\bvoid\s+setup\s*\(/.test(source) || !/\bvoid\s+loop\s*\(/.test(source)) {
      const message = 'E_MISSING_ARDUINO_ENTRYPOINTS: this board firmware needs void setup() and void loop() in the sketch. Use an example, or add both functions (a freestanding C function is only valid in the minimal compiler-bench mode).';
      ctx.progress(id, 'error', message, 100);
      ctx.post({ type: 'result', id, ok: false, mode: cfg.mode, target: cfg.fqbn, fqbn: cfg.fqbn,
        artifact: null, steps: [], error: { step: 'preflight', exit: null, message }, totalMs: 0 });
      return;
    }
    const sigInput = [
      'full-v1', cfg.fqbn, source,
      ...(cfg.packs ?? []).map((p) => p.sha256),
      ...(cfg.libs ?? []).map((p) => p.key),
      ...(cfg.zips ?? []).map((p) => p.sha256),
      ...(cfg.tabs ?? []).map((t) => `${t.name}:${t.source}`),
      ...(cfg.options ?? []).map((o) => `${o.id}=${o.value}`),
      JSON.stringify(cfg.imageConfig ?? {}),
      cfg.fsImage?.sha256 ?? '',
      String(cfg.fsImage?.offset ?? ''),
      `allowFullFallback:${cfg.allowFullFallback !== false}`,
    ].join('\n');
    const signature = await ctx.sha256Hex(ctx.enc.encode(sigInput));
    if (cache.signature === signature && cache.result?.ok && cache.result?.artifact
        && cache.result.fqbn === cfg.fqbn && cache.result.family === cfg.family) {
      ctx.progress(id, 'reuse', `${cfg.fqbn}: source + argv unchanged: 0 compile steps`, 100);
      const reuse = {
        ...cache.result,
        artifact: cache.result.artifact
          ? { ...cache.result.artifact, bytes: cache.result.artifact.bytes.slice(0) }
          : null,
        packaged: cache.result.packaged
          ? { ...cache.result.packaged, bytes: cache.result.packaged.bytes?.slice(0) }
          : null,
        merged: cache.result.merged
          ? {
              ...cache.result.merged,
              bytes: cache.result.merged.bytes?.slice(0),
              fs: cache.result.merged.fs
                ? { ...cache.result.merged.fs, bytesBuffer: cache.result.merged.fs.bytesBuffer?.slice(0) }
                : null,
            }
          : null,
      };
      reuse.cache = { ...reuse.cache, source: 'unchanged', compileSteps: 0, reused: true };
      reuse.totalMs = Math.round(performance.now() - t0);
      ctx.post({ ...reuse, type: 'result', id });
      return;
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
      const state = { id, steps: [], failure: null, files: null, plan: null };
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
        const [mod, fsResult, corePacks, libPacks, auxResults] = await Promise.all([
          ctx.getModule((p) => ctx.progress(id, p.phase, p.detail, p.percent)),
          ctx.getFs((p) => ctx.progress(id, p.phase, p.detail, p.percent)),
          loadPacks(ctx, state, packSpecs),
          cfg.libs?.length ? loadPacks(ctx, state, cfg.libs) : Promise.resolve([]),
          auxPromise,
        ]);
        const { module, meta: moduleInfo, fromMemory } = mod;
        ctx.module = module;
        const { files: vfs, meta: fsMeta } = fsResult;
        state.files = new Map(vfs);
        // A pruned attempt loads only the pruned pack; a full attempt loads only
        // the full pack. Mount library packs afterwards so their objects/headers
        // win over the core pack, exactly like the full-pack path.
        for (const p of corePacks) mount(state, p);
        for (const p of libPacks) mount(state, p);
        // Servo's upstream header asks for avr/ServoTimers.h while the pack is flat.
        if (state.files.has('/include/Servo/ServoTimers.h')) {
          state.files.set('/include/Servo/avr/ServoTimers.h', state.files.get('/include/Servo/ServoTimers.h'));
        }
        state.files.set(SRC, ctx.enc.encode(String(source)));
        for (const tab of cfg.tabs ?? []) {
          if (/\.h$/i.test(tab.name)) state.files.set(`/build/${tab.name}`, ctx.enc.encode(String(tab.source ?? '')));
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
                const pkg = packageELF(elfBytes, cfg.family, {
                  boot2: state.files.get('/boot2.bin') ?? state.files.get('/lnk/boot2.bin') ?? null,
                });
                packaged = {
                  kind: pkg.kind, name: `${cfg.board}.${pkg.kind}`,
                  size: pkg.bytes.byteLength, sha256: await ctx.sha256Hex(pkg.bytes),
                  baseAddress: pkg.baseAddress, blocks: pkg.blocks, lines: pkg.lines,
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
          planSteps: state.plan ? (state.plan.steps ?? []).map((s) => `${s.id}:${s.tool}`) : [],
        tus: cfg.tus ?? [],
          cache: {
            ...base.cache,
            clang: fromMemory ? `module in worker (loaded via ${moduleInfo.cacheState})` : moduleInfo.cacheState,
            compileSteps: state.steps.filter((s) => s.fatal && s.tool === 'clang').length,
            reused: false,
            moduleDownloadMs: moduleInfo.downloadMs,
            moduleCompileMs: moduleInfo.compileMs,
            vfsFiles: fsMeta.totalFiles, vfsMs: fsMeta.ms,
            packs: `${packs.length} verified packs · ${packs.reduce((n, p) => n + p.files, 0)} files · ${packs.reduce((n, p) => n + p.bytes, 0)} B unpacked`,
          },
          totalMs: Math.round(performance.now() - t0),
        };
        return { result, state, corePacks };
      } catch (e) {
        return {
          result: {
            ...base, ok: false,
            error: { step: 'worker', exit: null, message: `${e.name}: ${e.message}`, stderr: e.stack ?? '' },
            totalMs: Math.round(performance.now() - t0),
          },
          state, corePacks: [], thrown: e,
        };
      } finally {
        state.files?.clear?.();
        state.files = null;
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
    if (result.ok && result.artifact) { cache.signature = signature; cache.result = result; }
    else { cache.signature = null; cache.result = null; }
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
  for (const [p, bytes] of sysroot.files) state.files.set(p, bytes);
  for (const [p, bytes] of builtins) state.files.set(p, bytes);
  for (const p of corePacks) mount(state, p);
  for (const p of libPacks) mount(state, p);
  state.files.set(SRC, ctx.enc.encode(String(source)));
  for (const tab of cfg.tabs ?? []) {
    if (/\.h$/i.test(tab.name)) state.files.set(`/build/${tab.name}`, ctx.enc.encode(String(tab.source ?? '')));
  }

  const plan = corePacks[0].plan;
  if (!Array.isArray(plan.steps) || !plan.steps.length) {
    throw new Error(`${cfg.fqbn}: STM32 pack plan has no steps[]; refusing to invent argv`);
  }
  state.plan = plan;
  const zipTus = [];
  for (const zip of cfg.zips ?? []) {
    for (const f of zip.files ?? []) {
      if (/\.(c|cc|cpp|cxx)$/i.test(f.name)) {
        const at = '/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, '');
        state.files.set(at, new Uint8Array(f.bytes));
        zipTus.push({ name: f.name, path: at });
      }
      if (/\.(h|hpp|hh|hxx)$/i.test(f.name)) {
        state.files.set('/inc/zip/' + zip.name + '/' + f.name.replace(/^\/+/, ''), new Uint8Array(f.bytes));
      }
    }
  }
  const includeDirs = [...new Set([
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libPacks.flatMap((l) => l.plan.includeDirs ?? []),
    ...libIncludeDirs(libPacks),
    ...(cfg.zips ?? []).map((z) => '/inc/zip/' + z.name),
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
  // Extra .cpp/.c tabs are independent translation units. The plan's sketch
  // argv is reused verbatim; only {{IN}}/{{OUT}} change, which is exactly how
  // planBuild() handles the AVR/RP2040 families.
  const tuObjects = [];
  for (let i = 0; i < (cfg.tus ?? []).length; i++) {
    if (state.failure) break;
    const name = cfg.tus[i];
    const tuPath = `/build/tab${i}.cpp`;
    state.files.set(tuPath, ctx.enc.encode(`#line 1 "${name}"\n${String(cfg.tabs?.find((t) => t.name === name)?.source ?? '')}`));
    const out = `/build/tab${i}.o`;
    const argv = expand(sketchStep.argv, { ...values, '{{IN}}': [tuPath], '{{OUT}}': [out] });
    if (cfg.tabs?.some((t) => /\.h$/i.test(t.name))) argv.push('-I/build');
    argv.push(...(cfg.optionTokens ?? []));
    await step(ctx, state, `clang (${name}) → tab${i}.o`, sketchStep.tool, argv, out, true);
    tuObjects.push(out);
  }
  for (const planStep of plan.steps) {
    if (state.failure) break;
    if (planStep.tool === 'llvm-objcopy') continue; // replaced by web/elf-package.js
    const v = {
      ...values,
      // Multi-TU tabs must be present in the REAL link step, not only in the
      // ZIP relink path above. Object compilation happens before this loop.
      '{{OBJS}}': [...values['{{OBJS}}'], ...tuObjects],
      '{{IN}}': [planStep.id === 'link' ? OBJ : planStep.id === 'objcopy' ? ELF : SRC],
      '{{OUT}}': [planStep.id === 'sketch' ? OBJ : planStep.id === 'link' ? ELF : '/build/app.bin'],
    };
    const fatal = planStep.tool !== 'llvm-objcopy';
    const argv = expand(planStep.argv, v);
    if (planStep.tool === 'clang') argv.push(...(cfg.optionTokens ?? []));
    await step(ctx, state, `${planStep.id} (plan.json)`, planStep.tool,
      argv, v['{{OUT}}'][0], fatal);
    if (planStep.id === 'sketch' && sketchStep && !state.failure) {
      for (let i = 0; i < zipTus.length; i++) {
        await step(ctx, state, `clang (zip ${zipTus[i].name})`, sketchStep.tool,
          expand(sketchStep.argv, { ...values, '{{IN}}': [zipTus[i].path], '{{OUT}}': [`/build/zip${i}.o`] }),
          `/build/zip${i}.o`, true);
      }
    }
    if (planStep.id === 'link' && zipTus.length) {
      // Objects were already linked above; a re-link with ZIP objects happens
      // only when a ZIP TU actually compiled successfully.
    }
  }
  // If ZIP TUs were added, relink so their objects are really in the ELF.
  if (zipTus.length && !state.failure) {
    const link = plan.steps.find((s) => s.id === 'link');
    if (link) {
      await step(ctx, state, 'ld.lld (plan.json, + ZIP TUs)', link.tool,
        expand(link.argv, {
          ...values,
          '{{OBJS}}': [...values['{{OBJS}}'], ...tuObjects, ...zipTus.map((_, i) => `/build/zip${i}.o`)],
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
  const seen = new Set();
  for (const tok of linkArgv) {
    if (!tok || tok.startsWith('-') || seen.has(tok)) continue;
    seen.add(tok);
    const orig = files.get(tok);
    if (!orig || orig.byteLength < 64) continue;
    const copy = orig.slice();
    let changed = false;
    if (copy[0] === 0x21 && copy[1] === 0x3c && copy[2] === 0x61 && copy[3] === 0x72) {
      // !<arch>\n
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
    if (changed) files.set(tok, copy);
  }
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
    for (const [p, bytes] of r.files) state.files.set('/' + p.replace(/^\/+/, ''), bytes);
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
  for (const zip of cfg.zips ?? []) {
    for (const f of zip.files ?? []) {
      const at = '/inc/zip/' + zip.name + '/' + String(f.name).replace(/^\/+/, '');
      state.files.set(at, new Uint8Array(f.bytes));
      if (/\.(c|cc|cpp|cxx)$/i.test(f.name)) zipTus.push({ name: f.name, path: at });
    }
  }
  const compileArgv = [...preamble];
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
  compileArgv.push(...libIncludes.map((d) => '-I' + d));
  compileArgv.push(...(cfg.zips ?? []).map((z) => '-I/inc/zip/' + z.name));
  compileArgv.push(...(cfg.optionTokens ?? []));
  const c = await step(ctx, state, 'clang (ESP32 plan) → sketch.o', 'clang', compileArgv, OBJ, true);
  if (state.failure || !c.bytesBuffer) return;
  // Extra .cpp/.c tabs are independent translation units (same harvested
  // compile argv, only {{IN}}/{{OUT}} substituted) and must be linked too.
  const tuObjects = [];
  for (let i = 0; i < (cfg.tus ?? []).length; i++) {
    if (state.failure) break;
    const name = cfg.tus[i];
    const tuPath = `/build/tab${i}.cpp`;
    state.files.set(tuPath, ctx.enc.encode(`#line 1 "${name}"\n${String(cfg.tabs?.find((t) => t.name === name)?.source ?? '')}`));
    const out = `/build/tab${i}.o`;
    const argv = [];
    for (const tok of compileArgv) {
      if (tok === SRC) argv.push(tuPath);
      else if (tok === OBJ) argv.push(out);
      else argv.push(tok);
    }
    await step(ctx, state, `clang (${name}) → tab${i}.o`, 'clang', argv, out, true);
    tuObjects.push(out);
  }
  for (let i = 0; i < zipTus.length; i++) {
    if (state.failure) break;
    const isC = /\.c$/i.test(zipTus[i].name);
    const out = `/build/zip${i}.o`;
    const argv = [];
    for (let k = 0; k < compileArgv.length; k++) {
      const tok = compileArgv[k];
      if (isC && (tok.startsWith('-std=gnu++') || tok.startsWith('-std=c++') || tok === '-fno-exceptions' || tok === '-fno-rtti' || tok === '-fpermissive')) {
        continue;
      }
      if (isC && tok === '-x' && compileArgv[k + 1] === 'c++') {
        argv.push('-x', 'c');
        k += 1;
        continue;
      }
      if (tok === OBJ) argv.push(out);
      else if (tok === SRC) argv.push(zipTus[i].path);
      else argv.push(tok);
    }
    await step(ctx, state, `clang (zip ${zipTus[i].name}) → zip${i}.o`, 'clang', argv, out, true);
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
    if (tok === '{{OBJS}}') { linkArgv.push(OBJ, '/obj/core.a', ...libObjects, ...tuObjects, ...zipTus.map((_, i) => `/build/zip${i}.o`)); continue; }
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
      const patched = secText.replace(
        /(\.vector_literals\s*:\s*\{)([\s\S]*?)(\.iram0\.vectors\s*:\s*\{[\s\S]*?\}\s*>\s*iram0_0_seg)/,
        (_, litOpen, litBody, vecBlock) => {
          const newLit = litOpen + '\n    _iram_start = ABSOLUTE(.);' + litBody;
          const newVec = vecBlock
            .replace(/\s*_iram_start\s*=\s*ABSOLUTE\(\.\);/, '')
            .replace(/\b_iram_start\b/g, '_vector_table');
          return newLit + newVec;
        }
      );
      if (patched !== secText) {
        state.files.set('/lnk/sections.ld', new TextEncoder().encode(patched));
      }
    }
  }
  if (cfg.arch === 'xtensa-esp-elf') {
    normalizeXtensaInputs(state.files, linkArgv);
  }
  await step(ctx, state, 'ld.lld (ESP32 plan) → app.elf', 'ld.lld', linkArgv, ELF, true);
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
    const resp = await fetch(cfg.fsImage.url);
    if (!resp.ok) throw new Error(`E_NO_FS_WRITER: FS image fetch failed HTTP ${resp.status}`);
    const fsBytes = new Uint8Array(await resp.arrayBuffer());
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
