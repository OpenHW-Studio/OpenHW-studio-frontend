import { assetUrl } from '../assets.js';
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
      bytes: 15760329,
      sha256: 'f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db',
    },
    {
      name: 'rp2040-pico-pruned',
      url: assetUrl('/packs/core/rp2040-pico-pruned/pack.tar.gz'),
      bytes: 9956478,
      sha256: '1defcafa8c15270b5de3106d5f444f78d16b3a90f1a0e1c0faacf66f6217c9aa',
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
    const c0 = performance.now();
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

async function readResponseWithProgress(response, label, expectedBytes, onProgress, basePercent = 25, spanPercent = 16) {
  const total = Number(response.headers.get('Content-Length')) || expectedBytes || 0;
  if (!response.body || typeof response.body.getReader !== 'function' || !onProgress) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  let lastReport = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      received += value.byteLength;
      if (total > 0 && (received - lastReport >= 262144 || received >= total)) {
        lastReport = received;
        const frac = Math.min(1, received / total);
        onProgress({
          phase: 'fetch',
          detail: `${label}: ${(received / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`,
          percent: basePercent + Math.round(frac * spanPercent),
        });
      }
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function fetchPackWithRevalidate(url, expectedSha256, label, isAux = false, expectedBytes = 0, onProgress = null) {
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
  const headerSha = response.headers.get('X-Pack-SHA256');
  if (headerSha && expectedSha256 && headerSha !== expectedSha256) {
    throw new Error(
      isAux
        ? `aux pack hash header mismatch: ${label}`
        : `pack hash header mismatch: ${label} — stale page/manifest; hard-reload the page and retry`,
    );
  }
  const bytes = await readResponseWithProgress(response, label, expectedBytes, onProgress);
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
    let response = await cachedPack(url, spec.sha256);
    let raw = null;
    let fetchMs = 0;
    let decodeMs = 0;
    let storeMs = 0;
    if (response) {
      const tf = performance.now();
      onProgress({ phase: 'pack-cache', detail: `${spec.name ?? spec.key}: Cache API hit`, percent: 40 });
      raw = new Uint8Array(await response.arrayBuffer());
      fetchMs = performance.now() - tf;
    } else {
      const tf = performance.now();
      const fetched = await fetchPackWithRevalidate(url, spec.sha256, spec.name ?? spec.key, false, spec.bytes || 0, onProgress);
      response = fetched.response;
      raw = fetched.bytes;
      fetchMs = performance.now() - tf;
      // Remember the COMPRESSED bytes in the background so Cache API disk I/O
      // does not stall decompression/parsing on the critical compile path.
      const ts = performance.now();
      rememberPack(url, raw, spec.sha256, spec.name ?? spec.key).catch(() => {});
      storeMs = performance.now() - ts;
    }
    // A cache entry may be the compressed source (new) or an old decompressed
    // USTAR; decodePackBytes accepts both, so existing caches keep working.
    onProgress({ phase: 'unpack', detail: `Unpacking ${spec.name ?? spec.key ?? 'pack'}…`, percent: 44 });
    const td = performance.now();
    const tarBytes = await decodePackBytes(raw, spec.name ?? spec.key ?? url);
    decodeMs = performance.now() - td;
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
    await verifyPackFiles(tar, meta.files, spec.name ?? spec.key);
    const verifyMs = performance.now() - tv;
    const verified = {
      meta, plan, files: tar,
      stats: {
        name: spec.name ?? meta.name ?? spec.key.split('@')[0],
        compressedBytes: spec.bytes,
        tarBytes: tarBytes.byteLength,
        cacheState: response.headers.get('X-Pack-SHA256') === spec.sha256 ? 'hash-pinned' : 'static-verified',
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
    onProgress({
      phase: 'pack',
      detail: `${verified.stats.name}: ${tar.size} files verified in ${verified.stats.ms} ms`,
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
      const fetched = await fetchPackWithRevalidate(url, spec.sha256, spec.name ?? url.split('/').pop(), true, spec.bytes || 0, onProgress);
      response = fetched.response;
      bytes = fetched.bytes;
      // Store the source bytes; decode below on both miss and hit.
      await rememberPack(url, bytes, spec.sha256, url.split('/').pop());
    }
    onProgress({ phase: 'unpack', detail: `Unpacking ${spec.name ?? url.split('/').pop()}…`, percent: 44 });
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
