/**
 * browserCompile.js — runs the real WASM toolchain and adapts its result to
 * the backend compile contract the simulator already consumes.
 *
 * Every failure is a BrowserCompileError with a named code. compileCode logs
 * the reason and retries on the backend; no stale artifact is returned.
 */
import { preprocess } from './runtime/preprocess.js';
import { compileInWorker } from './compileClient.js';
import {
  BrowserCompileError,
  buildBrowserConfig,
  checkBrowserSupport,
  loadCompilerRegistry,
  loadLibraryManifest,
  parseLibrariesTxt,
} from './browserSupport.js';
import {
  fetchAndCacheBackendLibraryZip,
  listBrowserLibraryZips,
  resolveUploadedZipsForBoard,
} from './zipLibraries.js';
import { computeLibraryAutofill, fetchLibraryIndex } from './libraryAutofill.js';

function asBytes(entry) {
  const raw = entry?.bytes;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return new Uint8Array(0);
}

function toBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function hasMagic(bytes, expected) {
  if (bytes.length < expected.length) return false;
  return expected.every((byte, index) => bytes[index] === byte);
}

function safeSketchName(value) {
  const cleaned = String(value || 'sketch')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[^a-zA-Z0-9_]+/, '_');
  return cleaned || 'sketch';
}

function buildTabs(payload) {
  const mainName = `${safeSketchName(payload?.sketchName)}.ino`;
  const mainCode = String(payload?.code || '');
  const files = Array.isArray(payload?.files) ? payload.files : [];
  const tabs = [{ name: mainName, source: mainCode }];
  for (const file of files) {
    const name = String(file?.name || '').trim();
    if (!name) continue;
    const source = String(file?.content ?? '');
    // The caller already passes the main sketch in `code`. If it also includes
    // the same .ino tab, keep one copy (identical content) instead of emitting
    // duplicate setup()/loop() definitions.
    if (/\.ino$/i.test(name) && (name === mainName || source === mainCode)) continue;
    tabs.push({ name, source });
  }
  return tabs;
}

function buildStdout(steps) {
  const lines = [];
  for (const step of steps || []) {
    if (step?.stderr) lines.push(String(step.stderr).trimEnd());
    if (step?.stdout) lines.push(String(step.stdout).trimEnd());
  }
  const text = lines.filter(Boolean).join('\n');
  return text.length > 200000 ? `${text.slice(0, 200000)}\n… output truncated …` : text;
}

function firstFatalStep(steps) {
  return (steps || []).find((step) => step?.fatal && (step.exit !== 0 || step.trapped || step.thrown)) || null;
}

function adaptResult(result, cfg) {
  const artifact = result?.artifact;
  const elfBytes = asBytes(artifact);
  if (!elfBytes.length || !hasMagic(elfBytes, [0x7f, 0x45, 0x4c, 0x46])) {
    throw new BrowserCompileError('E_BROWSER_COMPILE', 'the browser compiler returned no valid ELF artifact');
  }
  const elfName = artifact?.name || 'firmware.elf';
  const elfBase64 = toBase64(elfBytes);
  const artifacts = {
    elf: { fileName: elfName, encoding: 'base64', data: elfBase64 },
  };

  let primaryName = 'hex';
  let primaryFileName = 'firmware.hex';
  let primaryEncoding = 'utf8';
  let primaryData = '';
  let legacyHex = '';
  let artifactType = 'hex';
  let intelHex = '';
  let uf2 = '';

  if (cfg.family === 'avr') {
    const packaged = result.packaged;
    const bytes = asBytes(packaged);
    if (packaged?.kind !== 'hex' || !bytes.length) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the AVR packager produced no Intel HEX artifact');
    }
    primaryData = new TextDecoder().decode(bytes);
    if (!primaryData.startsWith(':')) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the AVR packager produced a malformed Intel HEX file');
    }
    legacyHex = primaryData;
    intelHex = primaryData;
    primaryFileName = packaged.name || 'firmware.hex';
  } else if (cfg.family === 'rp2040') {
    const packaged = result.packaged;
    const bytes = asBytes(packaged);
    if (packaged?.kind !== 'uf2' || !bytes.length) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the RP2040 packager produced no UF2 artifact');
    }
    if (!hasMagic(bytes, [0x55, 0x46, 0x32, 0x0a])) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the RP2040 artifact has no UF2 magic block');
    }
    primaryName = 'uf2';
    artifactType = 'uf2';
    primaryEncoding = 'base64';
    primaryData = toBase64(bytes);
    legacyHex = `UF2BASE64:${primaryData}`;
    uf2 = legacyHex;
    primaryFileName = packaged.name || 'firmware.uf2';
  } else if (cfg.family === 'stm32') {
    const packaged = result.packaged;
    const bytes = asBytes(packaged);
    if (packaged?.kind !== 'bin' || !bytes.length) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the STM32 packager produced no binary flash image');
    }
    primaryName = 'bin';
    artifactType = 'bin';
    primaryEncoding = 'base64';
    primaryData = toBase64(bytes);
    legacyHex = primaryData;
    primaryFileName = packaged.name || 'firmware.bin';
  } else if (cfg.family === 'esp32') {
    const bytes = asBytes(result.merged);
    // ESP32 classic/S3 merged images put the bootloader at 0x1000, so byte
    // 0 is 0xFF flash padding; C3/C6 put it at 0x0. The worker validated
    // the app image before merging and reports its magic — check that,
    // never the merged file's first byte.
    const appMagic = String(result.merged?.appBinMagic || '');
    const hasAppHeader = /^e9/i.test(appMagic)
      || (appMagic === '' && bytes.length > 0 && bytes[0] === 0xe9);
    if (!bytes.length || !hasAppHeader) {
      throw new BrowserCompileError('E_BROWSER_COMPILE', 'the ESP32 image merger produced no 0xE9 merged flash image');
    }
    primaryName = 'bin';
    artifactType = 'bin';
    primaryEncoding = 'base64';
    primaryData = toBase64(bytes);
    legacyHex = primaryData;
    primaryFileName = result.merged?.name || 'firmware.bin';
  } else {
    throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', `${cfg.fqbn} family "${cfg.family}" has no artifact adapter`);
  }

  artifacts[primaryName] = { fileName: primaryFileName, encoding: primaryEncoding, data: primaryData };

  const steps = (result.steps || []).map((step) => ({
    name: step.name,
    tool: step.tool,
    exit: step.exit,
    ms: step.ms,
    bytes: step.bytes,
    fatal: !!step.fatal,
    // Tier evidence (Tier 1 per-TU object cache): was dropped here, making
    // cached-vs-fresh steps indistinguishable to callers/audits.
    cached: !!step.cached,
    sha256: step.sha256 || null,
  }));
  const fatal = firstFatalStep(result.steps);
  const diagnostics = fatal
    ? {
      stage: 'browser',
      category: 'compile',
      highlights: [String(fatal.stderr || fatal.thrown || `${fatal.name} exited ${fatal.exit}`).slice(0, 4000)],
      hint: 'The in-browser compiler failed; the backend compiler will be tried automatically.',
    }
    : null;

  return {
    // Legacy primary contract (same fields the backend returns).
    hex: legacyHex,
    artifactType,
    artifactPayload: primaryData,
    uf2,
    intelHex,
    artifactName: primaryFileName,
    artifactOutputNames: Object.keys(artifacts),
    outputFiles: Object.values(artifacts).map((entry) => entry.fileName),
    success: true,
    elf: `ELFBASE64:${elfBase64}`,
    elfName,
    gdb: null,
    stdout: buildStdout(result.steps),
    diagnostics,
    // New contract.
    artifacts,
    requestedArtifacts: Object.keys(artifacts),
    cache: 'browser',
    compileSource: 'browser',
    compiler: 'wasm-clang',
    buildId: `browser-${String(result.totalMs ?? 0).toString(36)}-${elfBase64.slice(0, 12)}`,
    totalMs: result.totalMs ?? null,
    browserCompile: {
      family: cfg.family,
      mode: cfg.mode,
      board: cfg.board,
      packs: (result.packs || []).map((pack) => pack.name || pack.key || null).filter(Boolean),
      // Tier 0 evidence: {source:'unchanged', reused:true, compileSteps:0} on a whole-result hit.
      cache: result.cache || null,
      steps,
      targetNote: result.targetNote || null,
    },
  };
}

export async function compileInBrowser(payload, { onProgress = null, timeoutMs } = {}) {
  const support = checkBrowserSupport(payload?.fqbn);
  if (!support.ok) {
    throw new BrowserCompileError('E_BROWSER_UNSUPPORTED_FQBN', support.reason);
  }

  let registry;
  let cfg;
  try {
    registry = await loadCompilerRegistry();
    const board = registry.boards.get(String(payload?.fqbn || '').trim());
    const storedUploads = await listBrowserLibraryZips();
    const inlineUploads = Array.isArray(payload?.uploads) ? payload.uploads : [];
    let mergedUploads = [...storedUploads, ...inlineUploads];

    // Resolve `#include <...>` and transitive `depends=` (e.g. Adafruit GFX -> Adafruit BusIO)
    // before checking packed manifests or fetching backend ZIPs.
    const libIndex = await fetchLibraryIndex().catch(() => null);
    const codeSources = [
      String(payload?.code || ''),
      ...(Array.isArray(payload?.files) ? payload.files.map((f) => String(f?.content ?? '')) : []),
    ];
    const autofilled = computeLibraryAutofill(payload?.libraries_txt || '', codeSources, libIndex);
    const userPinnedNames = new Set(
      parseLibrariesTxt(payload?.libraries_txt || '')
        .filter((e) => e.version)
        .map((e) => e.name.toLowerCase()),
    );
    let effectiveLibrariesTxt = autofilled.nextContent;

    // If any requested library in library.txt is not packed for this board and
    // not yet in IndexedDB, try fetching its .zip from the backend so it can
    // still compile in-browser and be cached for future builds.
    const requested = parseLibrariesTxt(effectiveLibrariesTxt);
    if (board && requested.length) {
      const manifest = await loadLibraryManifest(board).catch(() => null);
      // Rows + family extensions (canonical merge, owner web/full-ui.js):
      // core-bundled packs (RP2040 WiFi 6.0.0/Keyboard, ESP32 WiFi, ...)
      // live in `extensions`, not the 100-row catalog.
      const rows = [
        ...(manifest?.libraries || manifest?.rows || []),
        ...(manifest?.extensions || []),
      ];
      const haveNames = new Set(mergedUploads.map((u) => String(u?.name || '').toLowerCase()).filter(Boolean));
      const txtNames = new Set(requested.map((e) => e.name.toLowerCase()));
      for (const entry of requested) {
        const lower = entry.name.toLowerCase();
        // If autofill pinned a backend version (e.g. @1.12.6) that differs from
        // the board's packed version (e.g. @2.0.0), prefer the packed version.
        if (entry.version && !userPinnedNames.has(lower)) {
          const hasAnyPacked = rows.some(
            (r) => String(r.name).toLowerCase() === lower && r.status === 'packed' && r.pack,
          );
          if (hasAnyPacked) {
            effectiveLibrariesTxt = effectiveLibrariesTxt
              .split(/\r?\n/)
              .map((line) => (line.trim().toLowerCase().startsWith(`${lower}@`) ? entry.name : line))
              .join('\n');
            // Core-bundled names (esp32/rp2040) must STILL go through the
            // core-ZIP preference below: their packed rows are source-only
            // or impostors (WiFiNINA), and `continue` here skipped the
            // sibling fetches (NetworkClientSecure for HTTPClient).
            const CORE_BUNDLED_EARLY = new Set(['wifi', 'ble', 'httpclient', 'preferences', 'fs', 'spiffs', 'sd', 'usb', 'usbserial', 'usbhid', 'webserver', 'update', 'esp8266wifi']);
            if (!((board.family === 'esp32' || board.family === 'rp2040') && CORE_BUNDLED_EARLY.has(lower))) continue;
          }
        }
        if (haveNames.has(lower)) continue;
        // A packed EXTENSION row is the real core-bundled pack (RP2040
        // WiFi 6.0.0, Keyboard 6.0.0; ESP32 WiFi 3.3.10): self-contained
        // plan (SDK include dirs + dep objects bundled). Prefer it over
        // the backend core ZIP below — ZIP sources lack those include
        // dirs (lwIP_CYW43.h / tusb-hid.h not found). The anti-impostor
        // ZIP preference still applies when no packed extension exists
        // (the 100-row WiFi 1.2.7 row is the WiFiNINA shield driver).
        const hasPackedExtension = rows.some(
          (r) => r.extension === true
            && String(r.name).toLowerCase() === lower
            && r.status === 'packed' && r.pack
            // Respect a USER @pin; an autofill pin (e.g. WiFi@1.2.7
            // WiFiNINA) must not veto the packed core extension (6.0.0) —
            // the pin-rewrite branch above already unpins those.
            && (!userPinnedNames.has(lower)
              || !entry.version || String(r.pack.version ?? '') === entry.version),
        );
        // ESP32 BLE packed-extension objects currently fail the link
        // (ld.lld R_XTENSA_SLOT0_OP out of range in BLEService.cpp.o,
        // esp32s3): keep BLE on the core-ZIP TU path until the pack is
        // regenerated. A/B-verified in compile-audit-esp32 BLE cell.
        // SPIFFS/SD packed packs likewise fail in-browser: their headers
        // include <FS.h>, which the pack does not mount (clang: FS.h not
        // found) — keep them on the core-ZIP path too, where the FS
        // sibling fetch below mounts the core FS library alongside.
        const packedExtensionBlocked = board.family === 'esp32' && (lower === 'ble' || lower === 'spiffs' || lower === 'sd' || lower === 'webserver');
        if (hasPackedExtension && !packedExtensionBlocked) {
          // Packed HTTPClient does not bundle its sibling headers
          // (HTTPClient.h includes <NetworkClientSecure.h>); the lib
          // indexes declare depends=[] for both, so autofill never
          // adds it. Append packed siblings (same set the ZIP path
          // fetched) so their packs mount alongside.
          const PACKED_SIBLINGS = { httpclient: ['Network', 'NetworkClientSecure'] };
          for (const sib of PACKED_SIBLINGS[lower] ?? []) {
            const sibLower = sib.toLowerCase();
            if (txtNames.has(sibLower)) continue;
            const sibPacked = rows.some(
              (r) => String(r.name).toLowerCase() === sibLower && r.status === 'packed' && r.pack,
            );
            if (!sibPacked) continue;
            txtNames.add(sibLower);
            effectiveLibrariesTxt = `${effectiveLibrariesTxt.replace(/\s+$/, '')}\n${sib}\n`;
          }
          continue;
        }
        // Core-bundled libraries on ESP32/RP2040 (WiFi, BLE, HTTPClient,
        // Preferences, FS, USB...): the registry 'WiFi 1.2.7' row is the
        // WiFiNINA shield driver, a wrong-library impostor — prefer the
        // backend core ZIP (now served from the real core tree) even when
        // a packed row exists. Uploads shadow packs in resolve.
        const CORE_BUNDLED = new Set(['wifi', 'ble', 'httpclient', 'preferences', 'fs', 'spiffs', 'sd', 'usb', 'usbserial', 'usbhid', 'webserver', 'update', 'esp8266wifi']);
        if ((board.family === 'esp32' || board.family === 'rp2040') && CORE_BUNDLED.has(lower)) {
          const coreFetched = await fetchAndCacheBackendLibraryZip(entry.name, board?.family || payload?.fqbn || '').catch(() => null);
          if (coreFetched) {
            haveNames.add(lower);
            // Core-bundled siblings: ESP32 3.x WiFi includes <Network.h>
            // (WiFiGeneric.h) — the Network library is a separate core dir.
            const SIBLINGS = { wifi: ['Network'], network: [], ble: ['Preferences'], httpclient: ['Network', 'NetworkClientSecure'], spiffs: ['FS'], sd: ['FS', 'SPI'], webserver: ['FS', 'Hash'] };
            for (const sib of SIBLINGS[lower] ?? []) {
              if (!haveNames.has(sib.toLowerCase())) {
                const sibFetched = await fetchAndCacheBackendLibraryZip(sib, board?.family || payload?.fqbn || '').catch(() => null);
                if (sibFetched) haveNames.add(sib.toLowerCase());
              }
            }
            const refreshed2 = await listBrowserLibraryZips();
            mergedUploads = [...refreshed2, ...inlineUploads];
            continue;
          }
        }
        const isPacked = rows.some(
          (r) => String(r.name).toLowerCase() === lower && r.status === 'packed' && r.pack
            && (!entry.version || String(r.pack.version ?? '') === entry.version),
        );
        if (isPacked) continue;
        const fetched = await fetchAndCacheBackendLibraryZip(entry.name, board?.family || payload?.fqbn || '');
        if (fetched) {
          haveNames.add(lower);
          // Same core-sibling rule as the preference branch (WiFi ->
          // Network, HTTPClient -> Network + NetworkClientSecure).
          const SIBLINGS = { wifi: ['Network'], ble: ['Preferences'], httpclient: ['Network', 'NetworkClientSecure'], spiffs: ['FS'], sd: ['FS', 'SPI'], webserver: ['FS', 'Hash'] };
          for (const sib of SIBLINGS[lower] ?? []) {
            if (!haveNames.has(sib.toLowerCase())) {
              const sibFetched = await fetchAndCacheBackendLibraryZip(sib, board?.family || payload?.fqbn || '').catch(() => null);
              if (sibFetched) haveNames.add(sib.toLowerCase());
            }
          }
          const refreshed = await listBrowserLibraryZips();
          mergedUploads = [...refreshed, ...inlineUploads];
        }
      }
    }

    const resolvedZips = mergedUploads.length
      ? await resolveUploadedZipsForBoard(mergedUploads, board?.family || null)
      : [];
    cfg = await buildBrowserConfig({ ...payload, libraries_txt: effectiveLibrariesTxt, uploads: resolvedZips }, registry);
  } catch (err) {
    throw err instanceof BrowserCompileError
      ? err
      : new BrowserCompileError('E_BROWSER_ASSET', `could not prepare the browser compile: ${err.message}`, err);
  }

  let tabs;
  let pre;
  try {
    tabs = buildTabs(payload);
    pre = preprocess(tabs);
  } catch (err) {
    throw new BrowserCompileError('E_BROWSER_COMPILE', `sketch preprocessing failed: ${err.message}`, err);
  }

  const result = await compileInWorker(
    {
      source: pre.source,
      cfg: {
        ...cfg,
        tabs,
        tus: pre.tus,
        preprocessed: { order: pre.order, headers: pre.headers, gaps: pre.gaps },
      },
    },
    { onProgress, timeoutMs },
  );

  return adaptResult(result, cfg);
}

export const __test = {
  adaptResult,
  buildTabs,
  toBase64,
  hasMagic,
  safeSketchName,
};
