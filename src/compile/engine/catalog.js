// Read-only access to the generated library catalog (libraries/index.json).
//
// The catalog is produced by packs/build-library-index.mjs after re-verifying
// every packed pack file. This module validates the catalog's shape and offers
// list/get/rowsFor queries; it never downloads, re-hashes or invents a row.
// Selection policy stays in src/engine/libraries.js.

export class CatalogError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'CatalogError';
    this.code = code;
    this.detail = detail;
  }
}

const SHA_RE = /^[0-9a-f]{64}$/i;

function fail(message) {
  throw new CatalogError('E_CATALOG_INVALID', message);
}

function requireEntry(entry, index) {
  const label = `catalog entry ${index}`;
  if (!entry || typeof entry !== 'object') fail(`${label} must be an object`);
  for (const field of ['id', 'fqbn', 'family', 'name']) {
    if (typeof entry[field] !== 'string' || !entry[field].trim()) {
      fail(`${label}: ${field} must be a non-empty string`);
    }
  }
  if (entry.status !== 'packed') fail(`${label}: status must be "packed"`);
  if (!Number.isInteger(entry.bytes) || entry.bytes < 0) fail(`${label}: bytes must be a non-negative integer`);
  if (typeof entry.sha256 !== 'string' || !SHA_RE.test(entry.sha256)) {
    fail(`${label}: sha256 must be 64 hex characters`);
  }
  if (!entry.repoPath && !entry.path) fail(`${label}: no repoPath/path`);
}

/** Validate the catalog envelope and return its entries in file order. */
export function normalizeCatalog(index) {
  if (!index || typeof index !== 'object') fail('catalog must be an object');
  if (index.schema !== 1) fail(`unsupported catalog schema ${JSON.stringify(index.schema)}`);
  if (!Array.isArray(index.entries)) fail('catalog.entries must be an array');
  const seen = new Set();
  index.entries.forEach((entry, i) => {
    requireEntry(entry, i);
    if (seen.has(entry.id)) fail(`duplicate catalog entry id ${entry.id}`);
    seen.add(entry.id);
  });
  if (index.counts?.entries !== undefined && index.counts.entries !== index.entries.length) {
    fail(`counts.entries ${index.counts.entries} does not match ${index.entries.length} entries`);
  }
  if (!Array.isArray(index.libraries)) fail('catalog.libraries must be an array');
  return index;
}

function matchesQuery(entry, query) {
  if (!query) return true;
  const q = String(query).toLowerCase();
  return entry.name.toLowerCase().includes(q)
    || String(entry.version ?? '').toLowerCase().includes(q)
    || entry.id.toLowerCase().includes(q);
}

/**
 * Wrap a validated catalog. All returned arrays/objects are copies, so a
 * caller cannot mutate the shared catalog.
 */
export function createCatalog(index) {
  const source = normalizeCatalog(index);
  const entries = source.entries.map((entry) => Object.freeze({
    ...entry,
    path: entry.repoPath ?? entry.path,
  }));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const byFqbn = new Map();
  for (const entry of entries) {
    if (!byFqbn.has(entry.fqbn)) byFqbn.set(entry.fqbn, []);
    byFqbn.get(entry.fqbn).push(entry);
  }
  for (const rows of byFqbn.values()) {
    rows.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.name.localeCompare(b.name));
  }

  return Object.freeze({
    schema: source.schema,
    counts: Object.freeze({ ...(source.counts ?? {}) }),
    libraries: Object.freeze(source.libraries.map((lib) => Object.freeze({ ...lib }))),

    /** Filtered, paginated catalog entries. */
    list({ fqbn, family, builtin, status = 'packed', query, offset = 0, limit = Infinity } = {}) {
      if (status !== undefined && status !== null && status !== 'packed') return [];
      let rows = fqbn ? (byFqbn.get(fqbn) ?? []) : entries;
      if (family) rows = rows.filter((e) => e.family === family);
      if (builtin !== undefined) rows = rows.filter((e) => !!e.builtin === !!builtin);
      if (query) rows = rows.filter((e) => matchesQuery(e, query));
      const start = Math.max(0, Number(offset) || 0);
      const end = Number.isFinite(limit) ? start + Math.max(0, Number(limit)) : undefined;
      return rows.slice(start, end).map((entry) => ({ ...entry }));
    },

    get(id) {
      const entry = byId.get(id);
      return entry ? { ...entry } : null;
    },

    /** Look up one row by board and name; an optional version disambiguates. */
    find({ fqbn, name, version } = {}) {
      const rows = byFqbn.get(fqbn) ?? [];
      const entry = rows.find((e) => e.name === name && (version === undefined || e.version === version));
      return entry ? { ...entry } : null;
    },

    /** The 100-row manifest projection for one board, rank order. */
    rowsFor(fqbn) {
      return (byFqbn.get(fqbn) ?? []).map((entry) => ({ ...entry }));
    },

    /** Counts derived from the entries themselves, not trusted from the file. */
    stats(fqbn) {
      const rows = fqbn ? (byFqbn.get(fqbn) ?? []) : entries;
      const byFamily = {};
      for (const entry of rows) byFamily[entry.family] = (byFamily[entry.family] ?? 0) + 1;
      return { entries: rows.length, byFamily };
    },
  });
}
