/**
 * zipLibraries.js — browser-side ZIP library storage & resolution.
 *
 * Uses wasm-compiler's library-zip.js + full-storage.js (IndexedDB) so a user
 * can upload a library .zip for any non-packed library and compile it directly
 * in the browser worker without falling back to the backend.
 */
import * as fflate from './vendor/fflate.js';
import {
  configureFflate,
  resolveZipLibrary,
} from './runtime/library-zip.js';
import {
  deleteUpload,
  listUploads,
  putUpload,
  sha256Hex,
} from './runtime/full-storage.js';

configureFflate(fflate);

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('ZIP input must be a Uint8Array or ArrayBuffer');
}

/**
 * Parse, verify (CRC-32 + SHA-256 + library.properties), and persist a library
 * .zip in IndexedDB so subsequent browser compiles can link it across reloads.
 */
export async function addBrowserLibraryZip(zipInput) {
  const zipBytes = toUint8Array(zipInput);
  const hash = await sha256Hex(zipBytes);
  const res = await resolveZipLibrary({
    manifest: `zip:sha256:${hash}`,
    zipBytes,
  });
  await putUpload({
    sha256: res.hash,
    name: res.name,
    version: res.version,
    bytes: zipBytes,
    fileCount: res.fileCount,
    architectures: res.architectures,
    addedAt: new Date().toISOString(),
  });
  return {
    name: res.name,
    version: res.version,
    sha256: res.hash,
    fileCount: res.fileCount,
    architectures: res.architectures,
  };
}

export async function listBrowserLibraryZips() {
  try {
    return await listUploads();
  } catch {
    return [];
  }
}

export async function removeBrowserLibraryZip(sha256) {
  return deleteUpload(sha256);
}

/**
 * Fetch an unpacked library's .zip from the backend (`/api/lib-zip?name=...`),
 * validate it, and persist it in IndexedDB so subsequent builds reuse it.
 * Returns null if the backend does not have the library or is unreachable.
 */
export async function fetchAndCacheBackendLibraryZip(name, archHint = '') {
  const clean = String(name || '').trim();
  if (!clean) return null;
  try {
    const qs = new URLSearchParams({ name: clean });
    if (archHint) qs.set('arch', archHint);
    const res = await fetch(`/api/lib-zip?${qs.toString()}`);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (!buf.byteLength) return null;
    return await addBrowserLibraryZip(buf);
  } catch {
    return null;
  }
}

/**
 * Resolve stored/inline ZIP uploads into `{ name, version, sha256, files }`
 * descriptors ready for createEngine().resolve() and full-worker's `cfg.zips`.
 */
export async function resolveUploadedZipsForBoard(uploads = [], arch = null) {
  const out = [];
  for (const item of uploads) {
    if (!item) continue;
    if (Array.isArray(item.files) && item.name && item.sha256) {
      out.push(item);
      continue;
    }
    const raw = item.bytes || item.zipBytes;
    if (!raw) continue;
    const zipBytes = toUint8Array(raw);
    const hash = item.sha256 || (await sha256Hex(zipBytes));
    const res = await resolveZipLibrary({
      manifest: `zip:sha256:${hash}`,
      zipBytes,
      ...(arch ? { arch } : {}),
    });
    out.push({
      name: res.name,
      version: res.version,
      sha256: res.hash,
      files: res.files,
      ...(res.archMismatch ? { archMismatch: res.archMismatch } : {}),
    });
  }
  return out;
}

