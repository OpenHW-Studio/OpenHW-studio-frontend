/**
 * browserSupport.js — the browser compiler's honest coverage gate.
 *
 * A compile may run in the browser only when the FQBN is one of the 16 real
 * core packs and every requested library resolves to a PACKED catalog row for
 * that exact board. Anything else throws a BrowserCompileError; compileCode
 * turns that into a visible reason + backend fallback.
 */
import { createEngine } from 'arduino-compiler-wasm';
import { assetUrl } from './assets.js';
import { extractAngleIncludes } from './libraryAutofill.js';
import { fetchAndCacheBackendLibraryZip } from './zipLibraries.js';

export const BROWSER_COMPILE_FQBNS = Object.freeze([
  'arduino:avr:uno',
  'arduino:avr:nano:cpu=atmega328old',
  'arduino:avr:mega:cpu=atmega2560',
  'arduino:avr:leonardo',
  'rp2040:rp2040:rpipico',
  'rp2040:rp2040:rpipicow',
  'rp2040:rp2040:rpipico2',
  'rp2040:rp2040:rpipico2w',
  'rp2040:rp2040:rpipico2:arch=riscv',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG',
  'esp32:esp32:esp32',
  'esp32:esp32:esp32s3',
  'esp32:esp32:esp32c3',
  'esp32:esp32:esp32c6',
]);

export class BrowserCompileError extends Error {
  constructor(code, message, cause = null) {
    super(message);
    this.name = 'BrowserCompileError';
    this.code = code;
    this.cause = cause;
  }
}

export function checkBrowserSupport(fqbn) {
  const target = String(fqbn || '').trim();
  if (!target) return { ok: false, reason: 'the compile request has no FQBN' };
  if (!BROWSER_COMPILE_FQBNS.includes(target)) {
    return { ok: false, reason: `${target} has no browser core pack` };
  }
  return { ok: true, reason: null };
}

let registryPromise = null;

export function loadCompilerRegistry() {
  if (!registryPromise) {
    registryPromise = (async () => {
      const [registryRes, overlayRes, catalogRes, policyRes] = await Promise.all([
        fetch(assetUrl('/manifests/fqbns.json'), { cache: 'no-cache' }),
        fetch(assetUrl('/manifests/board-runtime.json'), { cache: 'no-cache' }),
        fetch(assetUrl('/manifests/libraries-index.json'), { cache: 'no-cache' }),
        fetch(assetUrl('/manifests/core-libraries.json'), { cache: 'no-cache' }),
      ]);
      if (!registryRes.ok || !overlayRes.ok) {
        throw new BrowserCompileError(
          'E_BROWSER_ASSET',
          `compiler manifests fetch failed (HTTP ${registryRes.status}/${overlayRes.status})`,
        );
      }
      const [registry, overlay, catalog, policy] = await Promise.all([
        registryRes.json(),
        overlayRes.json(),
        catalogRes.ok ? catalogRes.json() : Promise.resolve(null),
        policyRes.ok ? policyRes.json() : Promise.resolve(null),
      ]);
      const boards = new Map((registry.fqbns || []).map((b) => [b.fqbn, b]));
      const overlays = new Map((overlay.boards || []).map((b) => [b.fqbn, b]));
      const engine = createEngine({
        registry,
        overlay,
        catalog: catalog || undefined,
        policy: policy || undefined,
        urlFor: (pack) => packUrlFor(pack?.repoPath || pack?.path),
      });
      return { registry, boards, overlays, engine };
    })().catch((err) => {
      registryPromise = null;
      throw err instanceof BrowserCompileError
        ? err
        : new BrowserCompileError('E_BROWSER_ASSET', `compiler manifests unavailable: ${err.message}`, err);
    });
  }
  return registryPromise;
}

function encodePackPath(repoRel) {
  const raw = String(repoRel || '').replace(/\\/g, '/');
  const distMatch = /(?:^|\/)(dist\/.+)$/.exec(raw);
  const clean = distMatch ? distMatch[1] : raw.replace(/^\/+/, '');
  return clean
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

function packUrlFor(repoRel) {
  return assetUrl(`/packs/main/${encodePackPath(repoRel)}`);
}

const libraryManifestPromises = new Map();

function normalizeLibName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim()
    .replace(/\s+(library)$/i, '')
    .trim();
}

export function loadLibraryManifest(board) {
  const slug = board?.slug;
  if (!slug) throw new BrowserCompileError('E_BROWSER_ASSET', `${board?.fqbn || 'board'} has no library manifest slug`);
  if (!libraryManifestPromises.has(slug)) {
    const promise = (async () => {
      const res = await fetch(assetUrl(`/manifests/libraries/${encodeURIComponent(slug)}.json`), {
        cache: 'no-cache',
      });
      if (!res.ok) {
        throw new BrowserCompileError(
          'E_BROWSER_ASSET',
          `library manifest for ${board.fqbn} failed (HTTP ${res.status})`,
        );
      }
      return res.json();
    })().catch((err) => {
      libraryManifestPromises.delete(slug);
      throw err;
    });
    libraryManifestPromises.set(slug, promise);
  }
  return libraryManifestPromises.get(slug);
}

const VALID_NAME_RE = /^[\w][\w\s.\-()]*$/;
const VALID_VERSION_RE = /^\d+(\.\d+){0,3}$/;
const MAX_LIBRARIES = 50;

/** Same rules as the backend's libraryTxtParser (last version wins). */
export function parseLibrariesTxt(txt) {
  if (!txt || typeof txt !== 'string') return [];
  const seen = new Map();
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('@');
    let name = at === -1 ? line : line.slice(0, at).trim();
    let version = at === -1 ? null : (line.slice(at + 1).trim() || null);
    if (!name || !VALID_NAME_RE.test(name)) continue;
    if (version && !VALID_VERSION_RE.test(version)) version = null;
    seen.set(name.toLowerCase(), { name, version });
    if (seen.size >= MAX_LIBRARIES) break;
  }
  return [...seen.values()];
}

function payloadTabsForResolve(payload) {
  const tabs = [{ name: 'sketch.ino', source: String(payload?.code || '') }];
  for (const file of Array.isArray(payload?.files) ? payload.files : []) {
    if (file?.name) tabs.push({ name: String(file.name), source: String(file.content ?? '') });
  }
  return tabs;
}

async function resolvePackedLibraries(board, payload, engine) {
  const requested = parseLibrariesTxt(payload?.libraries_txt);
  const uploadedZips = Array.isArray(payload?.uploads) ? payload.uploads : [];
  const uploadByName = new Map(
    uploadedZips
      .filter((z) => z && typeof z.name === 'string')
      .map((z) => [z.name.toLowerCase(), z]),
  );

  const manifest = await loadLibraryManifest(board);
  // Canonical merge (owner web/full-ui.js loadLibraryManifest): the 100-row
  // catalog PLUS family `extensions` — core-bundled libraries that are not
  // Library-Manager rows (RP2040 WiFi/Keyboard/lwIP_CYW43/tusb-hid, ESP32
  // WiFi/HTTPClient, ...). Reading rows alone missed every packed extension
  // row, so those libraries fell through to backend ZIPs whose sources lack
  // the SDK include dirs their headers need (lwIP_CYW43.h, tusb-hid.h).
  const rows = [
    ...(manifest.libraries || manifest.rows || []),
    ...(manifest.extensions || []),
  ];

  const selectedKeys = [];
  for (const entry of requested) {
    // An uploaded ZIP with the same library name shadows the catalog row,
    // allowing non-packed libraries to compile in-browser.
    if (uploadByName.has(entry.name.toLowerCase())) {
      continue;
    }
    const candidates = rows.filter(
      (row) => normalizeLibName(row.name) === normalizeLibName(entry.name) && row.status === 'packed' && row.pack,
    );
    let row = null;
    if (entry.version) {
      row = candidates.find((candidate) => String(candidate.pack.version ?? '') === entry.version) || null;
      if (!row) {
        const fetchedZip = await fetchAndCacheBackendLibraryZip(entry.name).catch(() => null);
        if (fetchedZip) {
          uploadedZips.push(fetchedZip);
          uploadByName.set(entry.name.toLowerCase(), fetchedZip);
          continue;
        }
        const available = candidates.map((candidate) => candidate.pack.version).filter(Boolean).join(', ');
        throw new BrowserCompileError(
          'E_BROWSER_UNSUPPORTED_LIBRARY',
          `${entry.name}@${entry.version} is not packed for ${board.fqbn}${available ? ` (packed: ${available})` : ''}`,
        );
      }
    } else {
      row = candidates[0] || null;
    }
    if (!row) {
      // No packed row (typical for core-bundled ESP32 libs: HTTPClient, FS,
      // BLE, Preferences...). The backend ZIP fallback serves the real
      // library from the core tree; fetch + cache it as an upload rather
      // than rejecting the whole compile. Packed-row preference above is
      // unchanged when a row exists.
      const fetchedZip = await fetchAndCacheBackendLibraryZip(entry.name).catch(() => null);
      if (fetchedZip) {
        uploadedZips.push(fetchedZip);
        uploadByName.set(entry.name.toLowerCase(), fetchedZip);
        continue;
      }
      throw new BrowserCompileError(
        'E_BROWSER_UNSUPPORTED_LIBRARY',
        `${entry.name} is not packed for ${board.fqbn}`,
      );
    }
    const repoRel = row.pack.repoPath || row.pack.path;
    if (!repoRel || row.pack.bytes == null || !row.pack.sha256) {
      throw new BrowserCompileError(
        'E_BROWSER_UNSUPPORTED_LIBRARY',
        `${entry.name} has no verified pack bytes for ${board.fqbn}`,
      );
    }
    const version = String(row.pack.version ?? '');
    selectedKeys.push(version ? `${row.name}@${version}` : row.name);
  }

  // Sketch-TU header seeding (catalog header-mount blocker, FEATURES #17):
  // the sketch TU compiles on the main worker, where espBuild derives its
  // -I dirs only from the packs/zips this resolve returns (full-worker.js
  // runAttempt mounts cfg.libs, espBuild adds /include/<lib> dirs). When the
  // backend lib-index autofill is unreachable (backend down / static
  // deployment), nothing seeded BLE/WiFi/etc., cfg.libs came back empty and
  // the sketch died at line 1 ('BLEDevice.h' file not found) even though the
  // packed extension is served locally by compile-assets. Seed from the
  // sketch's own #includes against the board manifest we already loaded:
  // pack.header is the library's main header and is unique across packed
  // rows (verified per board), so <BLEDevice.h> -> BLE, <WiFi.h> -> WiFi.
  // Fallback only: names already requested (libraries_txt/autofill, incl.
  // user @pins) or shadowed by an uploaded ZIP keep their existing path —
  // when the backend ZIP was fetched it still shadows the pack in
  // engine.resolve, exactly as before.
  {
    const tabs = payloadTabsForResolve(payload);
    const tabBases = new Set(tabs.map((t) => String(t.name || '').split('/').pop().toLowerCase()));
    const requestedNames = new Set(requested.map((e) => normalizeLibName(e.name)));
    const packedRows = rows.filter((r) => r.status === 'packed' && r.pack);
    const seenBases = new Set();
    for (const tab of tabs) {
      for (const inc of extractAngleIncludes(String(tab.source ?? ''))) {
        const base = String(inc).split('/').pop().toLowerCase();
        if (!base || seenBases.has(base) || tabBases.has(base)) continue;
        seenBases.add(base);
        let candidates = packedRows.filter(
          (r) => String(r.pack.header || '').split('/').pop().toLowerCase() === base,
        );
        if (!candidates.length) {
          // Secondary header of a library (e.g. <BLEServer.h> from the BLE
          // pack): a sourceFile at include/<row-name>/<header> whose dir
          // normalizes to the row name. Unique-dir matches only, so a
          // same-basename header in another library (ArduinoBLE's
          // BLEDevice.h) cannot hijack a pack.header match above.
          const dirMatches = packedRows.filter((r) => {
            const dir = String(r.name || '');
            return Object.keys(r.pack.sourceFiles || {}).some((p) => {
              const parts = p.split('/');
              return parts.length === 3 && parts[0] === 'include'
                && parts[2].toLowerCase() === base
                && normalizeLibName(parts[1]) === normalizeLibName(dir);
            });
          });
          if (dirMatches.length === 1) candidates = dirMatches;
        }
        if (!candidates.length) continue;
        // Prefer a family extension row (core-bundled packs) on any tie.
        candidates.sort((a, b) => Number(b.extension === true) - Number(a.extension === true));
        const row = candidates[0];
        if (requestedNames.has(normalizeLibName(row.name))) continue;
        if (uploadByName.has(String(row.name).toLowerCase())) continue;
        const repoRel = row.pack.repoPath || row.pack.path;
        if (!repoRel || row.pack.bytes == null || !row.pack.sha256) continue;
        const version = String(row.pack.version ?? '');
        const key = version ? `${row.name}@${version}` : row.name;
        if (!selectedKeys.includes(key)) selectedKeys.push(key);
      }
    }
  }

  // Use wasm-compiler's createEngine().resolve() to auto-add built-in core
  // libraries (Wire, SPI, EEPROM, SoftwareSerial) and apply shadowing rules.
  if (engine) {
    const resolved = engine.resolve({
      fqbn: board.fqbn,
      tabs: payloadTabsForResolve(payload),
      selected: selectedKeys,
      uploads: uploadedZips,
    });
    if (resolved.missing?.length) {
      const first = resolved.missing[0];
      throw new BrowserCompileError(
        'E_BROWSER_UNSUPPORTED_LIBRARY',
        `${first.key} is not packed for ${board.fqbn} (${first.reason})`,
      );
    }
    const libs = resolved.libraries
      .filter((lib) => lib.repoPath && lib.bytes != null && lib.sha256)
      .map((lib) => ({
        name: lib.name,
        key: `${lib.name}@${lib.version ?? ''}@${board.slug}`,
        url: packUrlFor(lib.repoPath),
        bytes: lib.bytes,
        sha256: lib.sha256,
        flagsHash: lib.flagsHash,
      }));
    return { libs, zips: resolved.uploads || uploadedZips };
  }

  const libs = !requested.length
    ? []
    : selectedKeys.map((k) => {
      const [name, version = ''] = k.split('@');
      const row = rows.find((r) => r.name === name && String(r.pack?.version ?? '') === version && r.status === 'packed');
      return {
        name: row.name,
        key: `${row.name}@${version}@${board.slug}`,
        url: packUrlFor(row.pack.repoPath || row.pack.path),
        bytes: row.pack.bytes,
        sha256: row.pack.sha256,
        flagsHash: row.pack.flagsHash,
      };
    });
  return { libs, zips: uploadedZips };
}

/**
 * Build the `cfg` object the production full-worker expects. Throws
 * BrowserCompileError for every unsupported/missing piece; no default pack,
 * no invented flag, no silently dropped library.
 */
export async function buildBrowserConfig(payload, registry) {
  const fqbn = String(payload?.fqbn || '').trim();
  const support = checkBrowserSupport(fqbn);
  if (!support.ok) throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', support.reason);

  const board = registry.boards.get(fqbn);
  if (!board) {
    throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', `${fqbn} is missing from the compiler registry`);
  }
  if (!board.corePack?.repoPath || !board.corePack.sha256 || board.corePack.bytes == null) {
    throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', `${fqbn} has no verified browser core pack`);
  }

  const family = board.family;
  const mode = family === 'avr' ? 'generic-avr'
    : family === 'rp2040' ? 'generic-rp2040'
      : family === 'stm32' ? 'stm32'
        : family === 'esp32' ? 'esp32'
          : null;
  if (!mode) {
    throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', `${fqbn} family "${family}" is not browser-supported`);
  }

  const overlay = registry.overlays.get(fqbn) || {};
  const boardId = overlay.board || board.board;
  const { libs, zips } = await resolvePackedLibraries(board, payload, registry.engine);

  const core = board.corePack;
  const packs = [{
    kind: 'core',
    key: board.slug,
    name: board.fqbn,
    url: packUrlFor(core.repoPath),
    bytes: core.bytes,
    sha256: core.sha256,
    flagsHash: core.flagsHash,
    // RP2040 core packs are layered: the registry delta pack (corePack)
    // references a family pack via `layers` that carries Arduino.h and the
    // core headers. Omitting `layers` here silently dropped the whole
    // family half of the core, so every RP2040 browser compile died at the
    // sketch step with "'Arduino.h' file not found". getPack() merges
    // layers when present (toolchain.js) — forward them verbatim.
    ...(Array.isArray(core.layers) && core.layers.length ? {
      layers: core.layers.map((layer) => ({
        key: layer.key,
        repoPath: layer.repoPath || layer.path,
        url: packUrlFor(layer.repoPath || layer.path),
        bytes: layer.bytes,
        sha256: layer.sha256,
      })),
    } : {}),
  }];

  const auxPacks = (overlay.auxPacks || []).map((aux) => ({
    ...aux,
    url: assetUrl(aux.url),
  }));

  const arch = family === 'esp32'
    ? (boardId === 'classic' || boardId === 's3' ? 'xtensa-esp-elf' : 'riscv32-esp-elf')
    : null;

  return {
    fqbn,
    family,
    mode,
    board: boardId,
    packs,
    auxPacks,
    libs,
    triple: arch,
    arch,
    options: [],
    optionTokens: [],
    imageConfig: {},
    zips,
    note: board.board,
  };
}

export function resetCompilerRegistryForTests() {
  registryPromise = null;
  libraryManifestPromises.clear();
}
