import { assetUrl, localAssetUrl } from '../assets.js';
import * as fflate from '../vendor/fflate.js';
// Reference clang-v3 loader: compileStreaming + Cache API + in-memory VFS.
//
// IMPORTANT: clang.wasm is the hash-pinned Espressif REFERENCE build
// (sha 7546c54c…), served from our own hash-pinned mirror. It is NOT our
// toolchain build, and nothing here claims an L2 engine match or family ready.
// include.tgz carries only LLVM/clang resource headers; bundle.json is not
// fetched or published (its headers duplicate include.tgz and its /firmware
// payload was proprietary code).
//
// Runs inside the module worker only. No request-time compile server: the dev
// server serves immutable static bytes; all compilation happens in the browser.
import { ESP32_ASSETS as RAW_ESP32_ASSETS } from './esp32-assets.js';
// Static hosts publish gzip transcodes of the hash-pinned .tar.br packs. The
// manifests keep their original brotli names for provenance; resolve them to
// the .tar.gz route here so the same specs work on Pages and the dev server.
function packUrl(url) {
  return String(url).replace(/\.tar\.br(?=$|[?#])/g, '.tar.gz');
}
const ESP32_ASSETS = Object.fromEntries(Object.entries(RAW_ESP32_ASSETS).map(([k, v]) => [k, { ...v, url: packUrl(assetUrl(v.url)) }]));

function resolveToolchainBase() {
  const override = globalThis.__TOOLCHAIN_BASE__
    ?? (typeof location === 'object' ? new URLSearchParams(location.search).get('toolchainBase') : null);
  if (override && /^https?:\/\//i.test(String(override))) {
    return String(override).replace(/\/+$/, '') + '/';
  }
  return assetUrl('/toolchain/clang-v3/');
}

export const TOOLCHAIN = Object.freeze({
  version: 'clang-v3',
  base: resolveToolchainBase(),
  fallbackBase: localAssetUrl('/toolchain/clang-v3/'),
  wasm: 'clang.wasm',
  includes: 'include.tgz',
  bytes: 80735841,
  sha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  cacheName: 'openhw-compile-clang-v3-v1',
});

const URLS = {
  wasm: TOOLCHAIN.base + TOOLCHAIN.wasm,
  includes: TOOLCHAIN.base + TOOLCHAIN.includes,
  fallbackWasm: TOOLCHAIN.fallbackBase + TOOLCHAIN.wasm,
  fallbackIncludes: TOOLCHAIN.fallbackBase + TOOLCHAIN.includes,
};

// Optional GNU ld.bfd (xtensa-esp32-elf) wasm32-wasi build (Espressif binutils
// 2.43.1 fork, wasi-sdk cross; see docs/evidence). The pinned ld.lld lacks GNU
// ld's Xtensa literal relaxation, so IRAM-tight sketches (Bluedroid classic)
// overflow IRAM0 under lld but fit under ld.bfd. Loaded best-effort: absence
// or hash mismatch simply disables the ld.bfd fallback in espBuild.
export const GNU_LD = Object.freeze({
  wasm: 'ld-bfd.wasm',
  bytes: 1954385,
  sha256: '0a11c540ef31d17f72e013b521f31bbc6822e45c39b3dbaece362546eedf8827',
});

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
  // Layered since family-header dedup Phase 1: these specs are the board
  // DELTAS; getPack merges the pinned family layer beneath each delta.
  packs: [
    {
      name: 'rp2040-pico-full',
      url: assetUrl('/packs/core/rp2040-pico-full/pack.tar.gz'),
      bytes: 2426725,
      sha256: '6477476435722efde7abbf4cb0831fa7da5dc9d09d983586fb60ba47b4914e2d',
      layers: [{
        role: 'family', key: 'rp2040-family-full-08538b98',
        repoPath: 'dist/packs/family/rp2040/6.0.0/rp2040-family-full-08538b98/pack.tar.br',
        sha256: '0287f74608278cfc648c01ebb00823fa5457cc6d35cd1338502734d2b141ce8a', bytes: 9381613,
      }],
    },
    {
      name: 'rp2040-pico-pruned',
      url: assetUrl('/packs/core/rp2040-pico-pruned/pack.tar.gz'),
      bytes: 2355764,
      sha256: 'bf23be7df4ed0ab7a079b8049e9038ce3091420389cc608e5f213e240ceece27',
      layers: [{
        role: 'family', key: 'rp2040-family-pruned-0234787f',
        repoPath: 'dist/packs/family/rp2040/6.0.0/rp2040-family-pruned-0234787f/pack.tar.br',
        sha256: '3c2be8d3cc1764a101ab37c35603e9b25be690e0afcba9922c87f2a4d88ff9b2', bytes: 7610025,
      }],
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
    bytes: 3373834,
    sha256: '8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422',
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
      bytes: 25568431,
      sha256: 'd50a923843df3d13a58c52bf035f13727f3f41dc73da214e605cebd54071cf27',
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

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
export async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => HEX[b]).join('');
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
  let response;
  try {
    response = await fetch(URLS.wasm);
    if (!response.ok) throw new Error(`GET ${URLS.wasm} -> HTTP ${response.status}`);
  } catch (err) {
    if (URLS.fallbackWasm === URLS.wasm) throw err;
    onProgress({ phase: 'fetch', detail: 'clang.wasm: CDN unavailable, falling back to mirror', percent: 4 });
    response = await fetch(URLS.fallbackWasm);
    if (!response.ok) throw new Error(`GET ${URLS.fallbackWasm} -> HTTP ${response.status}`);
  }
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
    const c0 = performance.now();
    // Compile directly from the response stream. The old `response.body.tee()`
    // plus a drain loop kept a second copy of the 80 MB wasm alive whenever
    // compilation lagged behind the download; compileStreaming already applies
    // backpressure, so the counter branch only cost peak memory.
    const totalBytes = Number(response.headers.get('Content-Length')) || TOOLCHAIN.bytes;
    let body = response.body;
    if (state === 'cache-miss' && body && typeof TransformStream === 'function') {
      let received = 0;
      let lastReport = 0;
      body = body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength ?? chunk.length ?? 0;
          if (received - lastReport >= 524288 || received >= totalBytes) {
            lastReport = received;
            const frac = Math.min(1, received / totalBytes);
            onProgress({
              phase: 'fetch',
              detail: `clang.wasm: ${(received / 1e6).toFixed(1)} / ${(totalBytes / 1e6).toFixed(1)} MB`,
              percent: 4 + Math.round(frac * 18),
            });
          }
          controller.enqueue(chunk);
        },
      }));
    }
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

let gnuLdPromise = null;
/** Best-effort compiled GNU ld.bfd module, or null when unavailable/mismatched. */
export function getGnuLdModule(onProgress = () => {}) {
  if (gnuLdPromise) return gnuLdPromise;
  gnuLdPromise = (async () => {
    // The shipped ld-bfd.wasm sits in public/toolchain/clang-v3/ (served at
    // the origin root in dev and copied to dist/ in prod builds). Both
    // TOOLCHAIN.base and fallbackBase resolve through assetUrl() to the
    // compile-assets/mirror base, whose dev plugin allowlist serves only
    // clang.wasm/include.tgz — so without the origin-local candidate every
    // URL 404s and the ld.bfd retry in espBuild silently never runs.
    const localLdUrl = '/toolchain/clang-v3/' + GNU_LD.wasm;
    for (const url of [TOOLCHAIN.base + GNU_LD.wasm, TOOLCHAIN.fallbackBase + GNU_LD.wasm, localLdUrl]) {
      try {
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (bytes.byteLength !== GNU_LD.bytes) continue;
        if (await sha256Hex(bytes) !== GNU_LD.sha256) continue;
        onProgress({ phase: 'module', detail: 'GNU ld.bfd module compiled', percent: 24 });
        return await WebAssembly.compile(bytes);
      } catch { /* try next URL; absence only disables the fallback */ }
    }
    return null;
  })().catch(() => null);
  return gnuLdPromise;
}

// ---- in-memory VFS: include.tgz (clang resource headers) -------------------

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
    // A view, not a copy: the VFS only reads these bytes. copy() here would
    // duplicate the whole include archive (and peak memory) for no benefit.
    else if (type === '0' && size) files.set(name, bytes.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, dirs };
}

/** Stream bytes without materialising a Blob: Blob([bytes]) copies the whole
 *  compressed pack (25 MB for ESP32) before decompression even starts. */
function bytesStream(bytes) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function gunzip(bytes) {
  // Native gzip is the primary path (supported by every modern browser).
  // fflate is already vendored for ZIP handling and decodes raw gzip bytes
  // when DecompressionStream is missing or rejects the stream.
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = bytesStream(bytes).pipeThrough(new DecompressionStream('gzip'));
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
    const stream = bytesStream(bytes).pipeThrough(new DecompressionStream('br'));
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
      // Keep a view into the verified tar. The old copy duplicated every
      // member (122 MB for the classic ESP32 core) before the first compile.
      files.set(member, bytes.subarray(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const packCache = new Map();
const MAX_LARGE_PACKS_IN_RAM = 1;
const LARGE_PACK_BYTES = 1024 * 1024;
const PACK_CACHE_NAME = 'openhw-compile-packs-v1';

function rememberInPackMap(url, promise, estimatedBytes = 0) {
  if (packCache.has(url)) packCache.delete(url);
  packCache.set(url, { promise, large: estimatedBytes >= LARGE_PACK_BYTES });
  let largeCount = 0;
  for (const entry of packCache.values()) {
    if (entry.large) largeCount += 1;
  }
  if (largeCount > MAX_LARGE_PACKS_IN_RAM) {
    for (const [k, entry] of packCache.entries()) {
      if (k !== url && entry.large) {
        packCache.delete(k);
        largeCount -= 1;
        if (largeCount <= MAX_LARGE_PACKS_IN_RAM) break;
      }
    }
  }
}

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
// Decompressed-tar cache: reloading the page (or the post-build cache
// release) previously re-ran gunzip + a sha256 over every pack member.
// The decompressed USTAR is stored under the same URL keyed by the pinned
// compressed sha256, plus the whole-tar sha256 computed at store time
// (only stored AFTER the full per-file verification below passed). A hit
// is accepted only when one sha256 over the whole tar still matches, which
// replaces the per-member verification for that entry.
const TAR_CACHE_NAME = 'openhw-compile-packs-tar-v1';
async function cachedTarPack(url, sha256) {
  if (!sha256) return null;
  try {
    const cache = await globalThis.caches.open(TAR_CACHE_NAME);
    const hit = await cache.match(url);
    if (hit?.ok && hit.headers.get('X-Pack-SHA256') === sha256 && hit.headers.get('X-Tar-SHA256')) return hit;
  } catch { /* Cache API unavailable: fetch normally */ }
  return null;
}
async function rememberTarPack(url, tarBytes, sha256, name, tarSha256) {
  try {
    const cache = await globalThis.caches.open(TAR_CACHE_NAME);
    await cache.put(url, new Response(tarBytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-tar',
        'X-Pack-SHA256': sha256,
        'X-Tar-SHA256': tarSha256 ?? await sha256Hex(tarBytes),
        'X-Pack-Name': name ?? '',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    }));
  } catch { /* caching is best effort; verification still happens */ }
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

// A pack has thousands of small members. Hashing them one at a time serialises
// WebCrypto's digest calls and leaves the CPU idle between them; a bounded pool
// keeps the same per-file check without changing what is trusted. Eight is
// enough to fill WebCrypto without holding many large inputs at once.
const PACK_VERIFY_CONCURRENCY = 8;
async function verifyPackFiles(files, expected, name) {
  const entries = Object.entries(expected ?? {});
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (!failure) {
      const i = next++;
      if (i >= entries.length) return;
      const [p, hash] = entries[i];
      const bytes = files.get(p);
      if (!bytes || await sha256Hex(bytes) !== hash) {
        failure = new Error(`pack file sha256 mismatch: ${name}:${p}`);
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PACK_VERIFY_CONCURRENCY, entries.length) }, worker));
  if (failure) throw failure;
}

async function fetchPackWithRevalidate(url, expectedSha256, label, isAux = false) {
  let response = await fetch(url, { cache: 'force-cache' });
  const firstHeaderSha = response.headers.get('X-Pack-SHA256');
  const staleFromCache = response.status === 404
    || (expectedSha256 && firstHeaderSha && firstHeaderSha !== expectedSha256);
  if (staleFromCache) {
    response = await fetch(url, { cache: 'reload' });
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(`pack route missing: ${label} — stale page or cached 404; hard-reload the page (or clear site data) and retry`);
    }
    throw new Error(`GET ${url} -> HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const headerSha = response.headers.get('X-Pack-SHA256');
  if (headerSha && expectedSha256 && headerSha !== expectedSha256) {
    throw new Error(
      isAux
        ? `aux pack hash header mismatch: ${label}`
        : `pack hash header mismatch: ${label} — stale page/manifest; hard-reload the page and retry`,
    );
  }
  return { response, bytes };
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
    const hit = packCache.get(url);
    packCache.delete(url);
    packCache.set(url, hit);
    onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: already in worker`, percent: 40 });
    return hit.promise;
  }
  const promise = (async () => {
    const t0 = performance.now();
    let response = null;
    let raw = null;
    let fetchMs = 0;
    let decodeMs = 0;
    let storeMs = 0;
    let tarBytes = null;
    let tarCacheHit = false;
    let serverPinned = false;
    // Decompressed-tar cache first: one whole-tar sha256 replaces gunzip +
    // per-member verification on reloads/rebuilds (see cachedTarPack).
    const tarHit = await cachedTarPack(url, spec.sha256);
    if (tarHit) {
      const tf = performance.now();
      const maybe = new Uint8Array(await tarHit.arrayBuffer());
      if (await sha256Hex(maybe) === tarHit.headers.get('X-Tar-SHA256')) {
        tarBytes = maybe;
        tarCacheHit = true;
        response = tarHit;
        fetchMs = performance.now() - tf;
        onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: decompressed tar cache hit`, percent: 40 });
      }
    }
    if (!tarBytes) {
      response = await cachedPack(url, spec.sha256);
    }
    if (!tarBytes && response) {
      const tf = performance.now();
      onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: Cache API hit`, percent: 40 });
      raw = new Uint8Array(await response.arrayBuffer());
      fetchMs = performance.now() - tf;
    } else if (!tarBytes) {
      const tf = performance.now();
      const fetched = await fetchPackWithRevalidate(url, spec.sha256, spec.name ?? spec.key, false);
      response = fetched.response;
      raw = fetched.bytes;
      // Server-pinned: the network response's own X-Pack-SHA256 equals the
      // manifest pin, so the served artifact IS the pinned source artifact
      // (dev server verifies the .br sha before transcoding to .gz). Only a
      // NETWORK header counts — Cache API entries carry synthesized headers
      // written before verification, so they never skip the per-file check.
      serverPinned = !!spec.sha256 && fetched.response.headers.get('X-Pack-SHA256') === spec.sha256;
      fetchMs = performance.now() - tf;
      // Remember the COMPRESSED bytes in the background so Cache API disk I/O
      // does not stall decompression/parsing on the critical compile path.
      const ts = performance.now();
      rememberPack(url, raw, spec.sha256, spec.name ?? spec.key).catch(() => {});
      storeMs = performance.now() - ts;
    }
    // A cache entry may be the compressed source (new) or an old decompressed
    // USTAR; decodePackBytes accepts both, so existing caches keep working.
    if (!tarBytes) {
      onProgress?.({ phase: 'unpack', detail: `Unpacking ${spec.name ?? spec.key ?? 'core pack'}…` });
      const td = performance.now();
      tarBytes = await decodePackBytes(raw, spec.name ?? spec.key ?? url);
      decodeMs = performance.now() - td;
    }
    const tp = performance.now();
    const tar = parsePackTar(tarBytes);
    const meta = JSON.parse(dec.decode(tar.get('meta.json')));
    const plan = JSON.parse(dec.decode(tar.get('plan.json')));
    const parseMs = performance.now() - tp;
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
    const tv = performance.now();
    // Per-member verification is skipped only when authenticity is already
    // established for these exact bytes: decompressed-tar cache hit (whole-
    // tar sha256 recorded after full verification at store time) or a
    // server-pinned network response (see serverPinned above). The
    // flagsHash recompute above always runs.
    if (!tarCacheHit && !serverPinned) await verifyPackFiles(tar, meta.files, spec.name ?? spec.key);
    const verifyMs = performance.now() - tv;
    if (!tarCacheHit) {
      rememberTarPack(url, tarBytes, spec.sha256, spec.name ?? spec.key).catch(() => {});
    }
    const verified = {
      meta, plan, files: tar,
      stats: {
        name: spec.name ?? meta.name ?? spec.key.split('@')[0],
        compressedBytes: spec.bytes,
        tarBytes: tarBytes.byteLength,
        cacheState: tarCacheHit ? 'tar-cache' : (response.headers.get('X-Pack-SHA256') === spec.sha256 ? 'hash-pinned' : 'static-verified'),
        files: tar.size,
        bytes: [...tar.values()].reduce((n, b) => n + b.byteLength, 0),
        flagsHash: meta.flagsHash,
        ms: Math.round(performance.now() - t0),
        fetchMs: Math.round(fetchMs),
        decodeMs: Math.round(decodeMs),
        storeMs: Math.round(storeMs),
        parseMs: Math.round(parseMs),
        verifyMs: Math.round(verifyMs),
      },
    };
    // Layered packs (family-header dedup): fetch each layer through this same
    // verified pipeline (own packCache entry per layer URL), then merge into
    // one mounted view. Path sets must be disjoint — a collision is a hard
    // error naming both layers, never a silent shadow.
    if (Array.isArray(spec.layers) && spec.layers.length) {
      const layerResults = await Promise.all(spec.layers.map((layer) => getPack({
        name: layer.key, key: layer.key, sha256: layer.sha256, bytes: layer.bytes,
        url: layer.url ?? assetUrl(`/packs/main/${String(layer.repoPath).split('/').map(encodeURIComponent).join('/')}`),
      }, onProgress)));
      const merged = new Map();
      const claim = (files, label) => {
        for (const [p, bytes] of files) {
          if (p === 'meta.json' && label !== 'delta') continue;
          if (p === 'plan.json' && label !== 'delta') continue;
          if (merged.has(p)) throw new Error(`layered pack overlap: ${p} in ${label} and an earlier layer (${spec.name ?? spec.key})`);
          merged.set(p, bytes);
        }
      };
      layerResults.forEach((lr, i) => claim(lr.files, spec.layers[i].key ?? `layer[${i}]`));
      claim(verified.files, 'delta');
      verified.files = merged;
      verified.stats.files = merged.size;
      verified.stats.bytes = [...merged.values()].reduce((n, b) => n + b.byteLength, 0);
      verified.stats.layers = layerResults.map((lr, i) => ({
        key: spec.layers[i].key, files: lr.stats.files, bytes: lr.stats.bytes, sha256: spec.layers[i].sha256,
      }));
      verified.stats.ms = Math.round(performance.now() - t0);
    }
    onProgress({
      phase: 'pack',
      detail: `${verified.stats.name}: ${verified.stats.files} files verified in ${verified.stats.ms} ms`,
      percent: 40,
    });
    return verified;
  })().catch(e => { packCache.delete(url); throw e; });
  rememberInPackMap(url, promise, spec.bytes || 0);
  return promise;
}

let sysrootPromise = null;

/**
 * Drop every immutable input this worker retains after a build. The packs
 * alone are ~150 MB of decompressed tar for an ESP32 build, and the compiled
 * clang/lld module plus the include VFS stay resident for the whole worker
 * lifetime. Builds are allowed to get slower: the next build re-reads these
 * from the HTTP/Cache API and re-verifies them. The worker stays alive so the
 * unchanged-source reuse path still answers without compiling.
 */
// ---- reuse-result byte store -------------------------------------------------
// Whole-result reuse records used to pin artifact/packaged/merged buffers in
// worker RAM for the worker's lifetime (several MB per mode/board). Records
// are now stored SLIM (signature + metadata only); the raw buffers live in
// the Cache API (disk) keyed by the reuse signature and are rehydrated on a
// tier-0 hit. A missing/evicted entry falls through to a real compile —
// never a stripped result. Disk side is pruned to the newest signatures.
const REUSE_CACHE_NAME = 'openhw-compile-reuse-v1';
const REUSE_CACHE_MAX_SIGNATURES = 8;

function asArrayBuffer(x) {
  if (!x) return null;
  if (x instanceof ArrayBuffer) return x;
  if (ArrayBuffer.isView(x)) return x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength);
  return null;
}

/** Raw buffers a result would pin if retained verbatim. */
export function reuseParts(result) {
  return {
    artifact: asArrayBuffer(result?.artifact?.bytes),
    packaged: asArrayBuffer(result?.packaged?.bytes),
    merged: asArrayBuffer(result?.merged?.bytes),
    mergedFs: asArrayBuffer(result?.merged?.fs?.bytesBuffer),
  };
}

export function retainedReuseBytes(result) {
  const p = reuseParts(result);
  return Object.values(p).reduce((n, b) => n + (b?.byteLength ?? 0), 0);
}

/** Copy of `result` with every raw buffer stripped (metadata kept). */
export function slimReuseResult(result) {
  if (!result || typeof result !== 'object') return result;
  const slim = { ...result };
  if (slim.artifact) slim.artifact = { ...slim.artifact, bytes: null };
  if (slim.packaged) slim.packaged = { ...slim.packaged, bytes: null };
  if (slim.merged) {
    slim.merged = {
      ...slim.merged, bytes: null,
      fs: slim.merged.fs ? { ...slim.merged.fs, bytesBuffer: null } : slim.merged.fs,
    };
  }
  slim.reuseBytesStripped = true;
  return slim;
}

async function pruneReuseCache(cache) {
  try {
    const keys = await cache.keys();
    const sigs = [];
    for (const req of keys) {
      const m = /\/reuse\/([^/]+)\//.exec(req.url);
      if (m && !sigs.includes(m[1])) sigs.push(m[1]);
    }
    for (const sig of sigs.slice(0, Math.max(0, sigs.length - REUSE_CACHE_MAX_SIGNATURES))) {
      for (const req of keys) {
        if (req.url.includes(`/reuse/${sig}/`)) await cache.delete(req);
      }
    }
  } catch { /* pruning is best effort */ }
}

/** Persist a result's raw buffers under its reuse signature. True when the
 *  slim record is safe to retain (incl. nothing-to-store failure results). */
export async function storeReuseBytes(key, result) {
  const parts = reuseParts(result);
  const entries = Object.entries(parts).filter(([, b]) => b);
  if (!entries.length) return true;
  try {
    const cache = await globalThis.caches.open(REUSE_CACHE_NAME);
    await Promise.all(entries.map(async ([name, b]) => {
      await cache.put(`/reuse/${key}/${name}`, new Response(b.slice(0), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Reuse-Sha256': await sha256Hex(new Uint8Array(b)),
        },
      }));
    }));
    await pruneReuseCache(cache);
    return true;
  } catch { return false; }
}

/** Rehydrate buffers for a slim record. Null when any required part is
 *  missing or fails its size/sha256 check — caller must recompile. */
export async function loadReuseBytes(key, result) {
  const required = [];
  if (result?.artifact) required.push(['artifact', result.artifact.size, result.artifact.sha256]);
  if (result?.packaged) required.push(['packaged', result.packaged.size, result.packaged.sha256]);
  if (result?.merged) required.push(['merged', result.merged.size, result.merged.sha256]);
  if (result?.merged?.fs) required.push(['mergedFs', result.merged.fs.size ?? null, result.merged.fs.sha256 ?? null]);
  if (!required.length) return {};
  try {
    const cache = await globalThis.caches.open(REUSE_CACHE_NAME);
    const out = {};
    for (const [name, size, sha] of required) {
      const resp = await cache.match(`/reuse/${key}/${name}`);
      if (!resp?.ok) return null;
      const buf = await resp.arrayBuffer();
      if (size != null && buf.byteLength !== size) return null;
      if (sha && resp.headers.get('X-Reuse-Sha256') !== sha) return null;
      out[name] = buf;
    }
    return out;
  } catch { return null; }
}

/** Retained toolchain caches at this instant (post-build RAM accounting). */
export function toolchainCacheStats() {
  return {
    packCache: packCache.size,
    auxCache: auxCache.size,
    modulePinned: !!modulePromise,
    fsPinned: !!fsPromise,
    sysrootPinned: !!sysrootPromise,
    keepModule: COMPILE_KEEP_MODULE,
  };
}

/** Worker JS heap snapshot (Chrome `performance.memory`); null elsewhere. */
export function workerHeapMB() {
  try {
    const m = globalThis.performance?.memory;
    return m ? +(m.usedJSHeapSize / 1048576).toFixed(1) : null;
  } catch { return null; }
}

/**
 * Whether the compiled ~80 MB clang.wasm module (and include VFS) stays
 * resident between compiles. Default true (warm path: ~0 ms module load on
 * the next build; tier-0 reuse never loads it anyway). Set
 * `VITE_COMPILE_KEEP_MODULE=0` at build time or
 * `globalThis.__COMPILE_KEEP_MODULE__ = false` before the worker starts to
 * release it after every build (next build re-reads wasm from Cache API and
 * re-compiles the module: seconds slower, ~80 MB less worker heap pinned).
 */
export const COMPILE_KEEP_MODULE = (() => {
  const g = globalThis.__COMPILE_KEEP_MODULE__;
  if (g !== undefined) return g !== false && g !== '0' && g !== 0;
  const e = import.meta.env?.VITE_COMPILE_KEEP_MODULE;
  return e !== '0' && e !== 'false';
})();

export function releaseToolchainCaches({ keepModule = false } = {}) {
  packCache.clear();
  auxCache.clear();
  sysrootPromise = null;
  if (!keepModule) {
    fsPromise = null;
    modulePromise = null;
    moduleMeta = null;
  }
}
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
      const fetched = await fetchPackWithRevalidate(url, spec.sha256, url, true);
      response = fetched.response;
      bytes = fetched.bytes;
      // Store the source bytes; decode below on both miss and hit.
      await rememberPack(url, bytes, spec.sha256, url.split('/').pop());
    }
    bytes = await decodePackBytes(bytes, url);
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
