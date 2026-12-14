// Turn raw caller intent into one resolved build request.
//
// The caller supplies the board, sketch tabs, selected library keys and
// uploaded ZIPs. This module looks rows up in the catalog, applies the core
// policy (src/engine/libraries.js), and reports what could not be resolved.
// It never patches source, invents a row or substitutes a different version.

import {
  libraryKey, normalizeCorePolicy, resolveLibraryRows,
} from './libraries.js';

export class RequestError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'RequestError';
    this.code = code;
    this.detail = detail;
  }
}

const SHA_RE = /^[0-9a-f]{64}$/i;

function duplicateNameError(name, versions) {
  const err = new RequestError(
    'E_DUPLICATE_LIBRARY_NAME',
    `library "${name}" is selected in more than one version: ${versions.join(', ')}`,
  );
  return err;
}

/** Validate uploaded ZIP descriptors. Bytes are not read here; a host owns
 *  them. A name may appear only once because one version per name is linked. */
export function normalizeUploads(uploads = []) {
  const out = [];
  const byName = new Map();
  for (const upload of uploads) {
    if (!upload || typeof upload !== 'object') {
      throw new RequestError('E_UPLOAD_INVALID', 'upload must be an object');
    }
    if (typeof upload.name !== 'string' || !upload.name.trim()) {
      throw new RequestError('E_UPLOAD_INVALID', 'upload.name must be a non-empty string');
    }
    if (upload.sha256 !== undefined && (typeof upload.sha256 !== 'string' || !SHA_RE.test(upload.sha256))) {
      throw new RequestError('E_UPLOAD_INVALID', `upload ${upload.name}: sha256 must be 64 hex characters`);
    }
    const previous = byName.get(upload.name);
    if (previous && previous.version !== upload.version) {
      throw duplicateNameError(upload.name, [previous.version ?? '?', upload.version ?? '?']);
    }
    if (previous) continue;
    const entry = {
      ...upload,
      key: upload.sha256 ? `zip:sha256:${upload.sha256.toLowerCase()}` : null,
    };
    byName.set(upload.name, entry);
    out.push(entry);
  }
  return out;
}

function asLibrary(row) {
  return {
    key: libraryKey(row),
    name: row.name,
    version: row.version ?? null,
    status: row.status,
    builtin: !!row.builtin,
    sha256: row.sha256 ?? null,
    bytes: row.bytes ?? null,
    flagsHash: row.flagsHash ?? null,
    repoPath: row.repoPath ?? null,
  };
}

/**
 * @param {{
 *   board: any,
 *   catalog?: any,
 *   rows?: any[],
 *   tabs?: {name?:string, source?:string}[],
 *   selected?: (string|any)[],
 *   uploads?: any[],
 *   policy?: any,
 * }} input
 */
export function resolveRequest({
  board, catalog = null, rows, tabs = [], selected = [], uploads = [], policy,
}) {
  if (!board || typeof board.fqbn !== 'string' || !board.fqbn) {
    throw new RequestError('E_BOARD_REQUIRED', 'resolveRequest needs a board with an fqbn');
  }
  const p = normalizeCorePolicy(policy);
  const catalogRows = rows ?? (catalog ? catalog.rowsFor(board.fqbn) : []);
  const selectedUploads = normalizeUploads(uploads);

  const byKey = new Map(catalogRows.map((row) => [libraryKey(row), row]));
  const uploadKeys = new Set(selectedUploads.map((u) => libraryKey(u)));
  const missing = [];
  for (const entry of selected) {
    if (typeof entry !== 'string') continue;
    if (!byKey.has(entry) && !uploadKeys.has(entry)) {
      missing.push({ key: entry, reason: `not in the packed catalog for ${board.fqbn}` });
    }
  }

  const libraries = resolveLibraryRows({
    rows: catalogRows, tabs, selected, uploads: selectedUploads, policy: p,
  });

  return {
    fqbn: board.fqbn,
    family: board.family,
    board,
    policy: p,
    libraries: libraries.map(asLibrary),
    uploads: selectedUploads.map((u) => ({
      name: u.name, version: u.version ?? null, key: u.key, sha256: u.sha256 ?? null,
      zipBytes: u.zipBytes ?? null, files: u.files ?? [],
    })),
    missing,
  };
}
