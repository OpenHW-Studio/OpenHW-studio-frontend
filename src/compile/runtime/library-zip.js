/**
 * TIER 3 — browser-only ZIP library upload (plan.md §5.3 / §6.4, decision D5).
 *
 * Contract: catalog → local store → GitHub-SHA → ZIP. This module implements
 * the last link and the shared, named-error resolver runner. It is browser
 * code (WebCrypto for SHA-256); it never talks to a server and never falls
 * back silently. Every rejection is a ZipLibraryError with a stable `code`.
 *
 * The file is valid JavaScript as well as TypeScript (JSDoc types only), so
 * `web/library-zip.js` is a byte-for-byte copy and needs no build step.
 */

/** @typedef {'catalog'|'local'|'github'|'zip'} Tier */
/** @typedef {{tier:Tier, raw:string, name?:string, version?:string, hash?:string, owner?:string, repo?:string, sha?:string}} ManifestEntry */
/** @typedef {{name:string, path:string, bytes:Uint8Array, sha256:string}} SourceFile */
/** @typedef {{tier:Tier, name:string, version:string, spec:string, [key:string]:any}} Resolution */

export const ERROR = Object.freeze({
  FFLATE_MISSING: 'E_FFLATE_MISSING',
  MANIFEST_BAD_LINE: 'E_MANIFEST_BAD_LINE',
  MANIFEST_NO_ZIP: 'E_MANIFEST_NO_ZIP',
  MANIFEST_MULTIPLE_ZIP: 'E_MANIFEST_MULTIPLE_ZIP',
  HASH_MISMATCH: 'E_ZIP_HASH_MISMATCH',
  BAD_ZIP: 'E_ZIP_BAD_ARCHIVE',
  ZIP64: 'E_ZIP_UNSUPPORTED_ZIP64',
  BAD_ENTRY: 'E_ZIP_BAD_ENTRY',
  ABSOLUTE_PATH: 'E_ZIP_ABSOLUTE_PATH',
  TRAVERSAL: 'E_ZIP_PATH_TRAVERSAL',
  SYMLINK: 'E_ZIP_SYMLINK',
  UNSUPPORTED_MODE: 'E_ZIP_UNSUPPORTED_MODE',
  DUPLICATE_ENTRY: 'E_ZIP_DUPLICATE_ENTRY',
  HEADER_MISMATCH: 'E_ZIP_HEADER_MISMATCH',
  CORRUPT: 'E_ZIP_CORRUPT',
  CRC_MISMATCH: 'E_ZIP_CRC_MISMATCH',
  NO_PROPERTIES: 'E_ZIP_NO_PROPERTIES',
  MULTIPLE_PROPERTIES: 'E_ZIP_MULTIPLE_PROPERTIES',
  BAD_PROPERTIES: 'E_ZIP_BAD_PROPERTIES',
  ARCH_MISMATCH: 'E_ZIP_ARCH_MISMATCH',
  DUPLICATE_LIBRARY: 'E_DUPLICATE_LIBRARY',
  TIER_UNAVAILABLE: 'E_TIER_UNAVAILABLE',
});

export class ZipLibraryError extends Error {
  /**
   * @param {string} code one of ERROR
   * @param {string} message human-readable failure, never paraphrased elsewhere
   * @param {Record<string, any>} [detail] exact evidence (hashes, paths, ...)
   */
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'ZipLibraryError';
    this.code = code;
    this.detail = detail;
  }
}

/** @param {string} code @param {string} message @param {Record<string, any>} [detail] */
function fail(code, message, detail) { throw new ZipLibraryError(code, message, detail); }

/** @type {any} */ let fflate = null;
/** Inject fflate's inflateSync. Browser and Node import the module differently. */
export function configureFflate(mod) {
  if (!mod || typeof mod.inflateSync !== 'function') {
    fail(ERROR.FFLATE_MISSING, 'configureFflate needs an object with inflateSync');
  }
  fflate = mod;
}

// fflate 0.8.3 does not export CRC-32, so compute the ZIP CRC locally.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function needFflate() {
  if (!fflate) fail(ERROR.FFLATE_MISSING, 'fflate is not configured for this realm');
  return fflate;
}

/** WebCrypto SHA-256 → lowercase hex. Works in Chrome and Node >= 18. */
export async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) {
    throw new ZipLibraryError('E_WEBAUTH_MISSING', 'WebCrypto subtle.digest is unavailable');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', /** @type {BufferSource} */ (bytes));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Project manifest — order is the tier contract. Duplicates are refused.
// ---------------------------------------------------------------------------

const ZIP_RE = /^zip:sha256:([0-9a-fA-F]{64})$/;
const GH_RE = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([0-9a-fA-F]{7,40})$/;
const CAT_RE = /^([^:@\s][^@]*?)@([0-9][0-9A-Za-z.+-]*)$/;

/** @param {string} text */
export function parseManifest(text) {
  /** @type {ManifestEntry[]} */
  const out = [];
  String(text ?? '').split(/\r?\n/).forEach((line, i) => {
    const raw = line.trim();
    if (!raw || raw.startsWith('#')) return;
    const z = ZIP_RE.exec(raw);
    if (z) { out.push({ tier: 'zip', raw, hash: z[1].toLowerCase() }); return; }
    const g = GH_RE.exec(raw);
    if (g) {
      out.push({ tier: 'github', raw, owner: g[1], repo: g[2], sha: g[3].toLowerCase(),
        name: `${g[1]}/${g[2]}` });
      return;
    }
    const c = CAT_RE.exec(raw);
    if (c) { out.push({ tier: 'catalog', raw, name: c[1].trim(), version: c[2] }); return; }
    fail(ERROR.MANIFEST_BAD_LINE, `unrecognised library line ${i + 1}: ${JSON.stringify(raw)}`, { line: i + 1, raw });
  });
  return out;
}

/**
 * One version per library name per project (plan §3.7). Names are compared
 * case-insensitively and across every tier, including ZIP-derived names.
 * @param {Resolution[]} resolutions
 */
export function checkDuplicates(resolutions) {
  /** @type {Map<string, Resolution>} */
  const seen = new Map();
  for (const r of resolutions) {
    const key = String(r.name).toLocaleLowerCase();
    const prev = seen.get(key);
    if (prev) {
      fail(ERROR.DUPLICATE_LIBRARY,
        `library "${r.name}" is listed twice (${prev.spec} and ${r.spec}); one version per name per project`,
        { name: r.name, first: prev.spec, second: r.spec,
          firstVersion: prev.version, secondVersion: r.version });
    }
    seen.set(key, r);
  }
  return resolutions;
}

// ---------------------------------------------------------------------------
// Strict ZIP reader. We parse the central directory ourselves so symlinks and
// traversal are rejected BEFORE any byte is decompressed. fflate supplies the
// inflate + CRC primitives only.
// ---------------------------------------------------------------------------

function u16(b, o) { return (b[o] | (b[o + 1] << 8)) >>> 0; }
function u32(b, o) {
  return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000) >>> 0;
}
function str(b, o, n, utf8) {
  const part = b.subarray(o, o + n);
  if (!utf8 && part.some(x => x > 0x7f)) {
    fail(ERROR.BAD_ENTRY, 'non-ASCII ZIP entry name without the UTF-8 flag', { name: part.toString('latin1') });
  }
  // Uint8Array.toString() joins with commas — decode byte-by-byte instead.
  if (utf8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(part); }
    catch (e) {
      fail(ERROR.BAD_ENTRY, 'invalid UTF-8 ZIP entry name', { name: Array.from(part, c => String.fromCharCode(c)).join('') });
    }
  }
  return Array.from(part, c => String.fromCharCode(c)).join('');
}

/**
 * Turn a raw ZIP path into a guarded relative path. Named failures keep the
 * raw name in `detail` for the UI and the report.
 * @param {string} raw
 */
function guardPath(raw) {
  if (!raw || raw.length > 4096) fail(ERROR.BAD_ENTRY, 'empty or over-long ZIP path', { name: raw });
  if (/[\0-\x1f\x7f]/.test(raw)) fail(ERROR.BAD_ENTRY, 'control character in ZIP path', { name: raw });
  const norm = raw.replace(/\\/g, '/');
  if (norm.startsWith('/') || norm.startsWith('//') || /^[A-Za-z]:[\\/]?/.test(norm)) {
    fail(ERROR.ABSOLUTE_PATH, `absolute ZIP path refused: ${raw}`, { name: raw });
  }
  const parts = norm.split('/');
  for (const p of parts) {
    if (p === '..') fail(ERROR.TRAVERSAL, `path traversal segment in ZIP: ${raw}`, { name: raw });
    if (p.includes(':')) fail(ERROR.BAD_ENTRY, `colon/ADS segment in ZIP path: ${raw}`, { name: raw });
  }
  const clean = parts.filter(p => p !== '' && p !== '.');
  if (!clean.length) fail(ERROR.BAD_ENTRY, `ZIP path has no components: ${raw}`, { name: raw });
  return clean.join('/') + (norm.endsWith('/') ? '/' : '');
}

/**
 * @param {Uint8Array} zipBytes
 * @returns {Array<{raw:string, path:string, dir:boolean, method:number, crc:number,
 *                  compSize:number, size:number, local:number, mode:number}>}
 */
function readCentralDirectory(zipBytes) {
  const b = zipBytes;
  if (!(b instanceof Uint8Array) || b.length < 22) fail(ERROR.BAD_ZIP, 'ZIP is too short');
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail(ERROR.BAD_ZIP, 'end-of-central-directory record not found');
  const count = u16(b, eocd + 10);
  const cdOff = u32(b, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) {
    fail(ERROR.ZIP64, 'ZIP64 archives are not accepted by the ZIP library tier');
  }
  if (cdOff + count * 46 > eocd) fail(ERROR.BAD_ZIP, 'central directory overruns the EOCD');

  /** @type {Array<any>} */
  const entries = [];
  /** @type {Set<string>} */
  const paths = new Set();
  let off = cdOff;
  for (let i = 0; i < count; i++) {
    if (u32(b, off) !== 0x02014b50) fail(ERROR.BAD_ZIP, `bad central directory signature at entry ${i}`);
    const flags = u16(b, off + 8);
    const method = u16(b, off + 10);
    const crc = u32(b, off + 16);
    const compSize = u32(b, off + 20);
    const size = u32(b, off + 24);
    const fnLen = u16(b, off + 28);
    const exLen = u16(b, off + 30);
    const coLen = u16(b, off + 32);
    const external = u32(b, off + 38);
    const local = u32(b, off + 42);
    if (off + 46 + fnLen + exLen + coLen > b.length) fail(ERROR.BAD_ZIP, `truncated central directory entry ${i}`);
    const raw = str(b, off + 46, fnLen, !!(flags & 0x800));
    const path = guardPath(raw);
    if (paths.has(path)) fail(ERROR.DUPLICATE_ENTRY, `duplicate ZIP entry: ${path}`, { name: raw });
    paths.add(path);

    const mode = external >>> 16;
    const type = mode & 0o170000;
    if (type === 0o120000) {
      fail(ERROR.SYMLINK, `symlink entry refused: ${raw}`, { name: raw, mode: '0' + type.toString(8) });
    }
    if (type && type !== 0o040000 && type !== 0o100000) {
      fail(ERROR.UNSUPPORTED_MODE, `special file entry refused: ${raw}`,
        { name: raw, mode: '0' + type.toString(8) });
    }
    if (compSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      fail(ERROR.ZIP64, `ZIP64 entry refused: ${raw}`, { name: raw });
    }
    if (method !== 0 && method !== 8) {
      fail(ERROR.BAD_ENTRY, `unsupported compression method ${method}: ${raw}`, { name: raw, method });
    }
    const dir = path.endsWith('/') || type === 0o040000;
    entries.push({ raw, path, dir, method, crc, compSize, size, local, mode });
    off += 46 + fnLen + exLen + coLen;
  }
  return entries;
}

/**
 * Decompress a validated archive. Every file's bytes are byte-for-byte the
 * archive bytes: no text decode/re-encode, no patching, no path rewriting.
 * @param {Uint8Array} zipBytes
 * @returns {Map<string, Uint8Array>}
 */
export function unzipStrict(zipBytes) {
  const { inflateSync } = needFflate();
  const b = zipBytes;
  const entries = readCentralDirectory(b);
  /** @type {Map<string, Uint8Array>} */
  const out = new Map();
  for (const e of entries) {
    if (u32(b, e.local) !== 0x04034b50) {
      fail(ERROR.HEADER_MISMATCH, `local header signature mismatch: ${e.raw}`, { name: e.raw });
    }
    const lfLen = u16(b, e.local + 26);
    const lxLen = u16(b, e.local + 28);
    const start = e.local + 30 + lfLen + lxLen;
    if (start + e.compSize > b.length) fail(ERROR.CORRUPT, `truncated file data: ${e.raw}`, { name: e.raw });
    const localName = str(b, e.local + 30, lfLen, !!(u16(b, e.local + 6) & 0x800));
    if (localName !== e.raw) {
      fail(ERROR.HEADER_MISMATCH, `local name differs from central directory: ${e.raw}`,
        { name: e.raw, localName });
    }
    if (e.dir) {
      if (e.size !== 0 || e.compSize !== 0) {
        fail(ERROR.BAD_ENTRY, `directory entry has data: ${e.raw}`, { name: e.raw });
      }
      out.set(e.path, new Uint8Array(0));
      continue;
    }
    /** @type {Uint8Array} */
    let data;
    if (e.method === 0) data = new Uint8Array(b.subarray(start, start + e.compSize));
    else {
      // A corrupt deflate stream must never leak fflate's raw `Error 3 ...`
      // into the UI: every refusal is a named ZipLibraryError.
      const maxOut = 512 * 1024 * 1024;
      if (e.size > maxOut) {
        fail(ERROR.CORRUPT, `uncompressed size out of range: ${e.raw} (${e.size})`,
          { name: e.raw, size: e.size, max: maxOut });
      }
      try {
        data = inflateSync(b.subarray(start, start + e.compSize), { out: new Uint8Array(e.size) });
      } catch (err) {
        fail(ERROR.CORRUPT, `inflate failed: ${e.raw} (${String(err?.message ?? err)})`,
          { name: e.raw, cause: String(err?.message ?? err) });
      }
    }
    if (data.length !== e.size) {
      fail(ERROR.CORRUPT, `uncompressed size mismatch: ${e.raw} (${data.length} != ${e.size})`,
        { name: e.raw, got: data.length, expected: e.size });
    }
    if ((crc32(data) >>> 0) !== (e.crc >>> 0)) {
      fail(ERROR.CRC_MISMATCH, `CRC32 mismatch: ${e.raw}`, { name: e.raw,
        got: (crc32(data) >>> 0).toString(16), expected: (e.crc >>> 0).toString(16) });
    }
    out.set(e.path, data);
  }
  return out;
}

/** @param {string} text */
function parseProperties(text) {
  /** @type {Record<string, string>} */
  const props = {};
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    props[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  if (!props.name || !props.version) {
    fail(ERROR.BAD_PROPERTIES, 'library.properties must define name and version', { props });
  }
  return props;
}

/**
 * Resolve one uploaded ZIP against its manifest line. The ZIP hash is checked
 * against the manifest BEFORE any decompression, and a mismatched hash is a
 * named refusal — never a "try anyway" path.
 *
 * @param {{zipBytes:Uint8Array, manifest:string|ManifestEntry[], arch?:string}} opts
 * @returns {Promise<Resolution & {hash:string, properties:Record<string,string>, files:SourceFile[],
 *                                 root:string, fileCount:number, totalBytes:number}>}
 */
export async function resolveZipLibrary(opts) {
  const entries = Array.isArray(opts.manifest) ? opts.manifest : parseManifest(opts.manifest);
  const zipLines = entries.filter(e => e.tier === 'zip');
  if (!zipLines.length) fail(ERROR.MANIFEST_NO_ZIP, 'manifest has no zip:sha256:<hash> line');
  if (zipLines.length > 1) {
    fail(ERROR.MANIFEST_MULTIPLE_ZIP, 'only one ZIP library upload is supported per project',
      { specs: zipLines.map(e => e.raw) });
  }
  const expected = zipLines[0].hash;
  const actual = await sha256Hex(opts.zipBytes);
  if (actual !== expected) {
    fail(ERROR.HASH_MISMATCH, 'uploaded ZIP does not match the manifest hash', { expected, actual });
  }

  const files = unzipStrict(opts.zipBytes);
  const propsPaths = [...files.keys()].filter(p => p.split('/').pop() === 'library.properties');
  if (!propsPaths.length) fail(ERROR.NO_PROPERTIES, 'ZIP has no library.properties');
  if (propsPaths.length > 1) {
    fail(ERROR.MULTIPLE_PROPERTIES, 'ZIP has more than one library.properties', { paths: propsPaths });
  }
  const propsPath = propsPaths[0];
  const props = parseProperties(new TextDecoder().decode(files.get(propsPath)));
  // `architectures=` is advisory metadata (the author's tested targets),
  // not a capability proof: e.g. LiquidCrystal I2C declares
  // `architectures=avr` in library.properties, yet its Wire-only code
  // compiles cleanly for RP2040. Mirror arduino-cli (and our backend
  // compiler): warn loudly and attempt the compile — a genuinely
  // incompatible library then fails honestly at clang with the exact
  // compiler error instead of a metadata refusal before any attempt.
  let archMismatch = null;
  if (opts.arch) {
    const archs = (props.architectures ?? '*').split(',').map(s => s.trim());
    if (!archs.includes('*') && !archs.includes(opts.arch)) {
      archMismatch = { code: ERROR.ARCH_MISMATCH, architectures: archs, arch: opts.arch,
        message: `library ${props.name}@${props.version} claims to run on ${archs.join(', ')} architecture(s) and may fail compilation for arch ${opts.arch}` };
      console.warn(`[library-zip] WARNING: ${archMismatch.message} — attempting compile anyway.`);
    }
  }
  const root = propsPath.slice(0, propsPath.lastIndexOf('/') + 1);
  /** @type {SourceFile[]} */
  const sourceFiles = [];
  let totalBytes = 0;
  for (const [path, bytes] of files) {
    if (bytes.length === 0 && path.endsWith('/')) continue;
    if (!path.startsWith(root)) continue;
    const sha256 = await sha256Hex(bytes);
    sourceFiles.push({ name: path.slice(root.length) || path, path, bytes, sha256 });
    totalBytes += bytes.length;
  }
  return {
    tier: 'zip', name: props.name, version: props.version,
    spec: zipLines[0].raw, hash: actual, properties: props, root,
    files: sourceFiles, fileCount: sourceFiles.length, totalBytes,
    architectures: (props.architectures ?? '*').split(',').map(s => s.trim()),
    archMismatch,
    depends: (props.depends ?? '').split(',').map(s => s.trim()).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Tier chain. A missing handler is a NAMED error; nothing silently falls
// through to the next tier and no tier fabricates a pack or an object.
// ---------------------------------------------------------------------------

/**
 * @param {{manifest:string|ManifestEntry[], handlers:{catalog?:Function, local?:Function,
 *          github?:Function, zip?:Function}, zipBytes?:Uint8Array, arch?:string}} opts
 * @returns {Promise<Resolution[]>}
 */
export async function resolveLibraries(opts) {
  const entries = Array.isArray(opts.manifest) ? opts.manifest : parseManifest(opts.manifest);
  /** @type {Resolution[]} */
  const out = [];
  for (const entry of entries) {
    const handler = opts.handlers?.[entry.tier];
    if (typeof handler !== 'function') {
      fail(ERROR.TIER_UNAVAILABLE, `no resolver for tier "${entry.tier}" (${entry.raw})`, { tier: entry.tier });
    }
    // A handler either returns a complete resolution or throws its own named
    // error. Never catch-and-continue: that would be a silent fallback.
    const resolution = await handler({ entry, zipBytes: opts.zipBytes, arch: opts.arch });
    if (!resolution || typeof resolution.name !== 'string' || typeof resolution.version !== 'string') {
      fail(ERROR.TIER_UNAVAILABLE, `tier "${entry.tier}" returned an incomplete resolution`, { tier: entry.tier });
    }
    out.push(resolution);
  }
  return checkDuplicates(out);
}

// ---------------------------------------------------------------------------
// Object cache: key is exactly sha256(source) + argv (plan.md §6.5).
// ---------------------------------------------------------------------------

export class ObjectCache {
  /** @param {{cacheName?:string, useCacheApi?:boolean}} [opts] */
  constructor(opts = {}) {
    this.cacheName = opts.cacheName ?? 'openhw-zip-object-v1';
    this.useCacheApi = opts.useCacheApi !== false && !!globalThis.caches;
    /** @type {Map<string, {objectBytes:Uint8Array, meta:any}>} */
    this.mem = new Map();
    this.backend = this.useCacheApi ? 'Cache API + memory' : 'memory only';
  }

  /** @param {Uint8Array} sourceBytes @param {string[]} argv */
  async key(sourceBytes, argv) {
    const src = await sha256Hex(sourceBytes);
    const args = await sha256Hex(new TextEncoder().encode(JSON.stringify(argv)));
    return `${src}:${args}`;
  }

  async get(sourceBytes, argv) {
    const key = await this.key(sourceBytes, argv);
    return this.getByKey(key);
  }

  /** Look up a known key. Callers that already computed the key (for example
   *  the durable ZIP record key) must not pay for a second source hash. */
  async getByKey(key) {
    if (this.mem.has(key)) return { key, ...this.mem.get(key), cache: 'memory-hit' };
    if (this.useCacheApi) {
      try {
        const cache = await globalThis.caches.open(this.cacheName);
        const hit = await cache.match(`/zip-object/${key}`);
        if (hit && hit.headers.get('X-Object-Cache-Key') === key) {
          const objectBytes = new Uint8Array(await hit.arrayBuffer());
          const meta = JSON.parse(hit.headers.get('X-Object-Meta') ?? '{}');
          this.mem.set(key, { objectBytes, meta });
          return { key, objectBytes, meta, cache: 'cache-api-hit' };
        }
      } catch { /* cache is an optimisation, not a correctness gate */ }
    }
    return { key, objectBytes: null, meta: null, cache: 'miss' };
  }

  async put(sourceBytes, argv, objectBytes, meta = {}) {
    const key = await this.key(sourceBytes, argv);
    return this.putByKey(key, objectBytes, meta);
  }

  async putByKey(key, objectBytes, meta = {}) {
    this.mem.set(key, { objectBytes: new Uint8Array(objectBytes), meta });
    if (this.useCacheApi) {
      try {
        const cache = await globalThis.caches.open(this.cacheName);
        await cache.put(`/zip-object/${key}`, new Response(objectBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Object-Cache-Key': key,
            'X-Object-Meta': JSON.stringify(meta),
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        }));
      } catch { /* memory copy is authoritative for this session */ }
    }
    return key;
  }
}
