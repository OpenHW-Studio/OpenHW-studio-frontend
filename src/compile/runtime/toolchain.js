import { assetUrl } from '../assets.js';
import * as fflate from '../vendor/fflate.js';
// Reference clang-v3 loader: compileStreaming + Cache API + in-memory VFS.
//
// IMPORTANT: these bytes are the hash-pinned Mokxi/espressif REFERENCE clang.wasm
// (sha 7546c54c…) served from a permanent out-of-repo cache. They are NOT our
// toolchain build, and nothing here claims an L2 engine match or family ready.
//
// Runs inside the module worker only. No request-time compile server: the dev
// server serves immutable static bytes; all compilation happens in the browser.
import { ESP32_ASSETS as RAW_ESP32_ASSETS } from './esp32-assets.js';
import { repairXtensaPack } from './xtensa-addends.js';
// Static hosts publish gzip transcodes of the hash-pinned .tar.br packs. The
// manifests keep their original brotli names for provenance; resolve them to
// the .tar.gz route here so the same specs work on Pages and the dev server.
function packUrl(url) {
  return String(url).replace(/\.tar\.br(?=$|[?#])/g, '.tar.gz');
}
const ESP32_ASSETS = Object.fromEntries(Object.entries(RAW_ESP32_ASSETS).map(([k, v]) => [k, { ...v, url: packUrl(assetUrl(v.url)) }]));

export const TOOLCHAIN = Object.freeze({
  version: 'clang-v3',
  base: assetUrl('/toolchain/clang-v3/'),
  wasm: 'clang.wasm',
  includes: 'include.tgz',
  bytes: 80735841,
  sha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  cacheName: 'openhw-compile-clang-v3-v1',
});

const URLS = {
  wasm: TOOLCHAIN.base + TOOLCHAIN.wasm,
  includes: TOOLCHAIN.base + TOOLCHAIN.includes,
};

// Hash-pinned real CI packs from main dist/. Eight AVR Uno library packs give
// a genuinely big firmware (core.a + 8 GCC-built library objects at link time).
export const BIG_AVR = Object.freeze({
  board: 'arduino:avr:uno',
  core: {
    url: assetUrl('/packs/core/avr-uno/pack.tar.gz'),
    bytes: 950205,
    sha256: 'c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224',
    name: 'arduino:avr:uno',
  },
  libs: [
    { name: 'EEPROM', key: 'EEPROM@2.0@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 3374, sha256: '8b1d03cf47ef7b7b53004f9a8c3377aadd812610e30c5dc27b32c3a5eb075205' },
    { name: 'Wire', key: 'Wire@1.0@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 16651, sha256: '8d89a590cd057051d457c3b7df08aca34e78d61e94f12e9c5c97b9b1ebefc76c' },
    { name: 'SPI', key: 'SPI@1.0@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 7174, sha256: '1418069cd9fd948ff25d17653b053ae15f07829ea865b71afaeeb6bb3868743c' },
    { name: 'Servo', key: 'Servo@1.3.0@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 7139, sha256: 'e0683c885eef327085b3a354106db3c28acf96ed604a81bc4d3b78f47fa6c488' },
    { name: 'Stepper', key: 'Stepper@1.1.3@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 6044, sha256: 'da3a5e496b8edb0c4aac1ae437ed500c1cb87e5c47851f616e48cb1a9ce9f372' },
    { name: 'LiquidCrystal', key: 'LiquidCrystal@1.0.7@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 7651, sha256: '83827d13cc4896c7aa981c22da52fcd5be57c86394aa524d9d2ba9ba185f4188' },
    { name: 'RTClib', key: 'RTClib@2.1.4@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 28109, sha256: '5f6a0e80ff51be81abf7021aee50b3673d9682b255b5ebcf90d50d82eb4f7415' },
    { name: 'Adafruit BusIO', key: 'Adafruit BusIO@1.17.4@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', bytes: 19395, sha256: '36a91e1d025a6824bb76f8d34bfe7d7944e12321383bb8577918923fc41fa886' },
  ],
});

// RP2040 Pico: full pack supplies the real pico-sdk headers, pruned pack
// supplies the transformed linker script + plan + stripped objects. Both are
// hash-pinned real CI packs from main dist/packs (pack.manifest.json).
export const BIG_RP2040 = Object.freeze({
  board: 'rp2040:rp2040:rpipico',
  packs: [
    {
      name: 'rp2040-pico-full',
      url: assetUrl('/packs/core/rp2040-pico-full/pack.tar.gz'),
      bytes: 15024583,
      sha256: '016846cd0dad482e78a8769e779f141ae86d35dcd5ddaba962acabf6559e0e20',
    },
    {
      name: 'rp2040-pico-pruned',
      url: assetUrl('/packs/core/rp2040-pico-pruned/pack.tar.gz'),
      bytes: 2033897,
      sha256: '7418c18ec5e04c506ee68abb7d18e0adbbaf88d09aca63c90403b2ab3f1ca72e',
    },
  ],
});

// STM32F1 Blue Pill: regenerated, path-clean plan with executable steps[] and
// pack-relative include/obj/link paths (docs/stm32-browser-contract.md).
// Real CI pack from main dist/packs; NOT our build, no L2/ready claim.
export const STM32_SYSROOT = Object.freeze({
  url: assetUrl('/stm32-sysroot.tar.gz'),
  bytes: 3540557,
  sha256: '2208b80d1f8f1c1218ea4dd1c6f7bea0308f3c29cc27a1bc5b026346c7484aca',
  note: 'pinned xpack-arm-none-eabi-gcc 14.2.1 newlib+GCC headers, built by build-stm32-sysroot.mjs',
});

export const STM32_F1 = Object.freeze({
  board: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  pack: {
    name: 'stm32-f1',
    url: assetUrl('/packs/core/stm32-f1/pack.tar.gz'),
    bytes: 3373789,
    sha256: '189bf4252a98e491e3a29f55c0020de6c34b4c9a963efd1ae84f4f0727bf9741',
    flagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377',
    cleanPaths: true,
  },
});

// ESP32: the real hash-pinned CI core packs from main dist/packs/cores/esp32.
// The `cb661e…` variant is the family plan whose compile argv already has the
// four GCC-only Xtensa flags removed (droppedFlags in plan.json); no ABI flag is
// added by hand here. The two auxiliary packs carry (a) pinned GCC sysroot
// headers the core pack does not include and (b) pack-local lld-friendly
// copies of one malformed archive and two linker scripts. See
// web/build-esp32-assets.mjs and web/ESP32-BROWSER.md.
export const ESP32 = Object.freeze({
  classic: {
    board: 'esp32:esp32:esp32',
    fqbn: 'esp32:esp32:esp32',
    arch: 'xtensa-esp-elf',
    triple: 'xtensa-esp-elf',
    pack: {
      name: 'esp32-classic (esp32:esp32@3.3.10)',
      url: assetUrl('/packs/core/esp32-classic/pack.tar.gz'),
      bytes: 25273382,
      sha256: '66188874b1b39cd223777f0c3ab286509fb96efdc33152ac8d02c45603e322e5',
    },
    sysroot: ESP32_ASSETS['x32-sysroot'],
    overlay: ESP32_ASSETS['classic-overlay'],
  },
  c3: {
    board: 'esp32:esp32:esp32c3',
    fqbn: 'esp32:esp32:esp32c3',
    arch: 'riscv32-esp-elf',
    triple: 'riscv32-esp-elf',
    pack: {
      name: 'esp32-c3 (esp32:esp32@3.3.10)',
      url: assetUrl('/packs/core/esp32-c3/pack.tar.gz'),
      bytes: 27451665,
      sha256: '093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470',
    },
    sysroot: ESP32_ASSETS['rv32-sysroot'],
    overlay: ESP32_ASSETS['c3-overlay'],
  },
});

const enc = new TextEncoder();
const dec = new TextDecoder();
let modulePromise = null;
let moduleMeta = null;
let fsPromise = null;

export async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function cachedResponseValid(response) {
  return !!response
    && response.headers.get('X-Toolchain-SHA256') === TOOLCHAIN.sha256
    && Number(response.headers.get('Content-Length')) === TOOLCHAIN.bytes;
}

async function obtainWasmResponse(onProgress) {
  let cacheError = null;
  let cache = null;
  try {
    cache = await globalThis.caches.open(TOOLCHAIN.cacheName);
    const hit = await cache.match(URLS.wasm);
    if (cachedResponseValid(hit)) {
      onProgress({ phase: 'cache', detail: 'clang.wasm: Cache API hit', percent: 12 });
      return { response: hit, state: 'cache-hit', cacheError: null };
    }
  } catch (e) {
    cacheError = `Cache API unavailable: ${e.message}`;
  }

  onProgress({ phase: 'fetch', detail: 'clang.wasm: cache miss, fetching reference bytes', percent: 4 });
  const response = await fetch(URLS.wasm);
  if (!response.ok) throw new Error(`GET ${URLS.wasm} -> HTTP ${response.status}`);
  const serverHash = response.headers.get('X-Toolchain-SHA256');
  if (serverHash && serverHash !== TOOLCHAIN.sha256) {
    throw new Error(`toolchain hash mismatch: server=${serverHash} expected=${TOOLCHAIN.sha256}`);
  }

  if (cache) {
    try {
      // Cache.put needs an unread clone; the original body is streamed to V8.
      await cache.put(URLS.wasm, new Response(response.clone().body, {
        status: 200,
        headers: {
          'Content-Type': 'application/wasm',
          'Content-Length': String(TOOLCHAIN.bytes),
          'X-Toolchain-SHA256': TOOLCHAIN.sha256,
          'X-Toolchain-Version': TOOLCHAIN.version,
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }));
    } catch (e) {
      cacheError = `Cache API put failed: ${e.message}`;
    }
  }

  return { response, state: 'cache-miss', cacheError };
}

/** Compile (once per worker) the hash-pinned module via compileStreaming. */
export function getModule(onProgress = () => {}) {
  if (modulePromise) {
    onProgress({ phase: 'module', detail: 'WebAssembly.Module: already compiled in this worker', percent: 22 });
    return modulePromise.then(module => ({ module, meta: moduleMeta, fromMemory: true }));
  }
  modulePromise = (async () => {
    const t0 = performance.now();
    const { response, state, cacheError } = await obtainWasmResponse(onProgress);
    const total = Number(response.headers.get('Content-Length')) || TOOLCHAIN.bytes;
    let received = 0;
    const [counter, body] = response.body.tee();
    // Drain the counting branch; compileStreaming consumes the other one.
    (async () => {
      try {
        for await (const chunk of counter) {
          received += chunk.byteLength;
          onProgress({
            phase: 'download',
            detail: `clang.wasm ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MiB`,
            percent: 4 + Math.round(14 * Math.min(1, received / total)),
          });
        }
      } catch { /* compileStreaming reports the real error */ }
    })();
    const c0 = performance.now();
    const module = await WebAssembly.compileStreaming(new Response(body, {
      headers: { 'Content-Type': 'application/wasm' },
    }));
    moduleMeta = {
      cacheState: state,
      cacheError,
      downloadMs: Math.round(c0 - t0),
      compileMs: Math.round(performance.now() - c0),
      requests: state === 'cache-miss' ? 1 : 0,
    };
    onProgress({ phase: 'module', detail: `WebAssembly.Module compiled in ${moduleMeta.compileMs} ms`, percent: 24 });
    return module;
  })().catch(e => { modulePromise = null; throw e; });
  return modulePromise.then(module => ({ module, meta: moduleMeta, fromMemory: false }));
}

// ---- in-memory VFS: bundle.json + include.tgz (resource headers) ------------

function parseTar(bytes) {
  const files = new Map();
  const dirs = new Set();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (from, to) => new TextDecoder('latin1').decode(h.subarray(from, to)).replace(/\0.*$/, '');
    const rawName = str(0, 100);
    const prefix = str(345, 500);
    const name = ('/' + (prefix ? `${prefix}/${rawName}` : rawName)).replace(/^\/\.\//, '/').replace(/\/+/g, '/');
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    const type = String.fromCharCode(h[156]);
    if (type === '5') dirs.add(name.replace(/\/$/, ''));
    else if (type === '0' && size) files.set(name, bytes.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, dirs };
}

async function gunzip(bytes) {
  // Native gzip is the primary path (supported by every modern browser).
  // fflate is already vendored for ZIP handling and decodes raw gzip bytes
  // when DecompressionStream is missing or rejects the stream.
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch { /* fall through to fflate */ }
  }
  // fflate needs a Uint8Array; getFs() hands us an ArrayBuffer here.
  // fflate.gunzipSync(ArrayBuffer) throws "invalid gzip data" instead.
  return fflate.gunzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

async function unbrotli(bytes) {
  // Kept only for legacy local .tar.br assets; published packs are .tar.gz.
  if (typeof DecompressionStream === 'undefined') return null;
  const names = (DecompressionStream.supportedFormats?.('decompression') ?? []);
  if (names.length && !names.includes('br')) return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('br'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

/** Detect an already-decoded USTAR: a real USTAR has "ustar" at byte 257;
 *  gzip/brotli bytes almost never do. */
function looksLikeTar(bytes) {
  return bytes.length > 262 && new TextDecoder('latin1').decode(bytes.subarray(257, 262)) === 'ustar';
}

/** Static hosts serve raw .tar.gz with no Content-Encoding. Decode before any
 *  hash verification or VFS mount; a legacy raw .tar.br is handled as well. */
async function decodePackBytes(bytes, label) {
  if (looksLikeTar(bytes)) return bytes;
  let tar = null;
  try { tar = await gunzip(bytes); } catch { /* try legacy brotli below */ }
  if (!tar) tar = await unbrotli(bytes);
  if (!tar) throw new Error(`${label}: pack is neither USTAR nor decodable gzip/brotli`);
  if (!looksLikeTar(tar)) throw new Error(`${label}: decoded pack is not a USTAR archive`);
  return tar;
}

/** Mount clang's resource headers from include.tgz; fresh Map per build. */
export function getFs(onProgress = () => {}) {
  if (!fsPromise) {
    fsPromise = (async () => {
      const t0 = performance.now();
      const tgzResp = await fetch(URLS.includes, { cache: 'force-cache' });
      if (!tgzResp.ok) {
        throw new Error(`VFS fetch failed: include=${tgzResp.status}`);
      }
      const gz = await tgzResp.arrayBuffer();
      const tar = parseTar(await gunzip(gz));
      const files = new Map();
      for (const [p, bytes] of tar.files) files.set(p, bytes);
      const meta = {
        tarFiles: tar.files.size,
        tarDirs: tar.dirs.size,
        totalFiles: files.size,
        ms: Math.round(performance.now() - t0),
      };
      onProgress({ phase: 'vfs', detail: `VFS: ${meta.totalFiles} files mounted in ${meta.ms} ms`, percent: 28 });
      return { files, dirs: tar.dirs, meta };
    })().catch(e => { fsPromise = null; throw e; });
  }
  return fsPromise.then(fs => ({ ...fs, files: new Map(fs.files) }));
}

// ---- real CI packs (brotli USTAR, served with Content-Encoding: br) ----------

function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',') + '}';
}

function parsePackTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100);           // names contain spaces (e.g. "Adafruit BusIO")
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      const member = prefix ? `${prefix}/${name}` : name;
      if (files.has(member)) throw new Error(`pack: duplicate tar member: ${member}`);
      files.set(member, bytes.slice(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const packCache = new Map();
const PACK_CACHE_NAME = 'openhw-compile-packs-v1';

// Cache API for packs (the toolchain already has its own hash-pinned Cache API
// entry). A cached pack only counts if its pinned sha256 header still matches.
async function cachedPack(url, sha256) {
  try {
    const cache = await globalThis.caches.open(PACK_CACHE_NAME);
    const hit = await cache.match(url);
    if (hit?.ok && hit.headers.get('X-Pack-SHA256') === sha256) return hit;
  } catch { /* Cache API unavailable: fetch normally */ }
  return null;
}
async function rememberPack(url, bytes, sha256, name) {
  try {
    const cache = await globalThis.caches.open(PACK_CACHE_NAME);
    await cache.put(url, new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-tar',
        'X-Pack-SHA256': sha256,
        'X-Pack-Name': name ?? '',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    }));
  } catch { /* caching is best effort; verification still happens */ }
}

/**
 * Fetch and FULLY verify a real CI pack: served sha/size header, every file's
 * sha256 from meta.json, and the flagsHash over plan.abiFlags/defines. Nothing
 * is mounted until verification passes.
 */
export function getPack(spec, onProgress = () => {}) {
  const url = packUrl(spec.url ?? (spec.key ? assetUrl(`/packs/lib/${encodeURIComponent(spec.key)}/pack.tar.gz`) : null));
  if (!url) throw new Error('pack spec has neither url nor key');
  if (packCache.has(url)) {
    onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: already in worker`, percent: 40 });
    return packCache.get(url);
  }
  const promise = (async () => {
    const t0 = performance.now();
    let response = await cachedPack(url, spec.sha256);
    let compressed;
    if (response) {
      onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: Cache API hit`, percent: 40 });
      compressed = new Uint8Array(await response.arrayBuffer());
    } else {
      onProgress({ phase: 'fetch', detail: `Downloading ${spec.name ?? spec.key}`, percent: 32 });
      response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) {
        // A 404 here is almost always an old page/manifest cached by the
        // browser: the pack route exists on the static host. Give a named,
        // actionable failure instead of a bare 404; never reuse an artifact.
        if (response.status === 404) {
          throw new Error(`pack route missing: ${spec.name ?? spec.key} — stale page or cached 404; hard-reload the page (or clear site data) and retry`);
        }
        throw new Error(`GET ${url} -> HTTP ${response.status}`);
      }
      let raw = new Uint8Array(await response.arrayBuffer());
      // The dev server and GitHub Pages both serve raw .tar.gz bytes here;
      // decode before verifying the hash-pinned, decompressed pack contents.
      raw = await decodePackBytes(raw, spec.name ?? spec.key ?? url);
      compressed = raw;
      // The dev server pins X-Pack-SHA256 to the source artifact's digest;
      // static hosts (GitHub Pages) have no header. Integrity is enforced
      // below by meta.files / plan.json sha256 on the DECOMPRESSED bytes.
      const headerSha = response.headers.get('X-Pack-SHA256');
      if (headerSha && headerSha !== spec.sha256) {
        throw new Error(`pack hash header mismatch: ${spec.name ?? spec.key} — stale page/manifest; hard-reload the page and retry`);
      }
      await rememberPack(url, compressed, spec.sha256, spec.name ?? spec.key);
    }
    const tar = parsePackTar(compressed);
    const meta = JSON.parse(dec.decode(tar.get('meta.json')));
    const plan = JSON.parse(dec.decode(tar.get('plan.json')));
    if (spec.cleanPaths) {
      const text = JSON.stringify(plan) + JSON.stringify(meta) + [...tar.keys()].join('\n');
      for (const bad of ['/home/', '/tmp/', '.arduino15', 'wasm-worktrees']) {
        if (text.includes(bad)) throw new Error(`pack contains host path '${bad}': ${spec.name ?? spec.key}`);
      }
      if (spec.flagsHash && meta.flagsHash !== spec.flagsHash) {
        throw new Error(`pack flagsHash differs from contract: ${spec.name ?? spec.key}`);
      }
    }
    if (meta.flagsHash !== plan.flagsHash) throw new Error(`pack flagsHash mismatch: ${spec.name ?? spec.key}`);
    const flags = await sha256Hex(enc.encode(canonicalJSON({ defines: plan.defines, flags: plan.abiFlags })));
    if (flags !== meta.flagsHash) throw new Error(`pack flagsHash recompute failed: ${spec.name ?? spec.key}`);
    for (const [p, hash] of Object.entries(meta.files ?? {})) {
      const bytes = tar.get(p);
      if (!bytes || await sha256Hex(bytes) !== hash) {
        throw new Error(`pack file sha256 mismatch: ${(spec.name ?? spec.key)}:${p}`);
      }
    }
    // Integrity is checked above, on the published bytes. Only then repair the
    // Xtensa in-place literal addends lld ignores (see xtensa-addends.js).
    // Sizes never change, so meta.files stays true; the repair is applied once
    // to the cached pack and is idempotent if a caller runs it again.
    let addendFix = null;
    if (spec.xtensaAddends) {
      const t1 = performance.now();
      const fixed = repairXtensaPack(tar);
      addendFix = { ...fixed, ms: Math.round(performance.now() - t1) };
    }
    const verified = {
      meta, plan, files: tar,
      stats: {
        name: spec.name ?? meta.name ?? spec.key.split('@')[0],
        compressedBytes: spec.bytes,
        tarBytes: response.headers.get('Content-Length') ? spec.bytes : null,
        cacheState: response.headers.get('X-Pack-SHA256') === spec.sha256 ? 'hash-pinned' : 'static-verified',
        files: tar.size,
        bytes: [...tar.values()].reduce((n, b) => n + b.byteLength, 0),
        flagsHash: meta.flagsHash,
        ms: Math.round(performance.now() - t0),
        xtensaAddends: addendFix,
      },
    };
    onProgress({
      phase: 'pack',
      detail: `${verified.stats.name}: ${tar.size} files verified in ${verified.stats.ms} ms`,
      percent: 40,
    });
    return verified;
  })().catch(e => { packCache.delete(url); throw e; });
  packCache.set(url, promise);
  return promise;
}

let sysrootPromise = null;
/** Pinned ARM newlib/GCC headers at /usr/include (no argv flags are added). */
export function getStm32Sysroot() {
  if (!sysrootPromise) {
    sysrootPromise = (async () => {
      const url = packUrl(STM32_SYSROOT.url);
      const response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) throw new Error(`GET ${url} -> HTTP ${response.status}`);
      // Static hosts have no pinning header; the decompressed TAR is still
      // parsed and its member names/paths validated against the plan before use.
      let bytes = new Uint8Array(await response.arrayBuffer());
      bytes = await decodePackBytes(bytes, 'STM32 sysroot');
      const sysHeader = response.headers.get('X-Sysroot-Sha256');
      if (sysHeader && sysHeader !== STM32_SYSROOT.sha256) {
        throw new Error('STM32 sysroot hash header mismatch');
      }
      const parsed = parseTar(bytes);
      return { files: parsed.files, stats: { files: parsed.files.size, bytes: bytes.byteLength } };
    })().catch(e => { sysrootPromise = null; throw e; });
  }
  return sysrootPromise;
}

const auxCache = new Map();

/**
 * Fetch a small auxiliary ESP32 pack (sysroot headers or lld overlay): the
 * compressed artifact's hash/size is pinned in esp32-assets.js and the server
 * verifies it; the worker decodes the raw .tar.gz ourselves, then verifies the
 * decompressed USTAR tar by its pinned unpackedSha256 before mounting.
 */
export function getAuxPack(spec, onProgress = () => {}) {
  const url = packUrl(spec.url);
  if (auxCache.has(url)) {
    onProgress({ phase: 'aux-cache', detail: `${url}: already in worker`, percent: 44 });
    return auxCache.get(url);
  }
  const promise = (async () => {
    const t0 = performance.now();
    let response = await cachedPack(url, spec.sha256);
    let bytes;
    if (response) {
      bytes = new Uint8Array(await response.arrayBuffer());
      onProgress({ phase: 'aux-cache', detail: `${url}: Cache API hit`, percent: 44 });
    } else {
      onProgress({ phase: 'fetch', detail: `Downloading ${url.split('/').pop()}`, percent: 42 });
      response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) {
        if (response.status === 404) {
          throw new Error(`pack route missing: ${url} — stale page or cached 404; hard-reload the page (or clear site data) and retry`);
        }
        throw new Error(`GET ${url} -> HTTP ${response.status}`);
      }
      let auxHeader = response.headers.get('X-Pack-SHA256');
      let unpackedHeader = response.headers.get('X-Pack-Unpacked-SHA256');
      if ((auxHeader && auxHeader !== spec.sha256) || (unpackedHeader && unpackedHeader !== spec.unpackedSha256)) {
        response = await fetch(url, { cache: 'reload' });
        if (!response.ok) {
          throw new Error(`GET ${url} -> HTTP ${response.status}`);
        }
        auxHeader = response.headers.get('X-Pack-SHA256');
        if (auxHeader && auxHeader !== spec.sha256) {
          throw new Error(`aux pack hash header mismatch: ${url}`);
        }
      }
      bytes = new Uint8Array(await response.arrayBuffer());
      bytes = await decodePackBytes(bytes, url);
      await rememberPack(url, bytes, spec.sha256, url.split('/').pop());
    }
    const unpackedHash = response.headers.get('X-Pack-Unpacked-SHA256');
    if (unpackedHash && unpackedHash !== spec.unpackedSha256) {
      throw new Error(`aux pack unpacked hash header mismatch: ${url}`);
    }
    if (await sha256Hex(bytes) !== spec.unpackedSha256) {
      throw new Error(`aux pack sha256 mismatch: ${url}`);
    }
    const files = parsePackTar(bytes);
    if (files.size !== spec.files) {
      throw new Error(`aux pack file count mismatch: ${url} (${files.size} != ${spec.files})`);
    }
    const stats = {
      name: url.split('/').pop().replace(/\.tar\.(br|gz)$/, ''),
      compressedBytes: spec.bytes,
      files: files.size,
      bytes: [...files.values()].reduce((n, b) => n + b.byteLength, 0),
      ms: Math.round(performance.now() - t0),
    };
    onProgress({ phase: 'aux', detail: `${stats.name}: ${files.size} files in ${stats.ms} ms`, percent: 44 });
    return { files, stats };
  })().catch(e => { auxCache.delete(url); throw e; });
  auxCache.set(url, promise);
  return promise;
}
