// Pure board registry normalisation for the engine.
//
// `data/fqbns.json` is the evaluation registry; `web/board-runtime.json` is the
// UI overlay that adds the runtime mode/demo/pruned packs/limits. This module
// merges them without inventing a pack, a URL or a status. A board is `pack`
// only when the registry carries a real core pack (repoPath + sha256 + bytes);
// otherwise it is `firmware-only` and a compile must be refused by the host.
//
// URL policy stays at the edge: pass `urlFor(pack)` when a host needs a URL.
// The engine itself never knows whether it runs from `/` or a Pages subpath.

export class BoardError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'BoardError';
    this.code = code;
    this.detail = detail;
  }
}

function requireString(value, field, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BoardError('E_BOARD_INVALID', `${label}: ${field} must be a non-empty string`);
  }
  return value;
}

function sha256OrNull(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value)) {
    throw new BoardError('E_BOARD_INVALID', `${label}: sha256 must be 64 hex characters`);
  }
  return value.toLowerCase();
}

function bytesOrNull(value, label) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new BoardError('E_BOARD_INVALID', `${label}: bytes must be a non-negative integer`);
  }
  return value;
}

function normaliseLayers(raw, label) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BoardError('E_BOARD_INVALID', `${label}: layers must be an array`);
  return raw.map((l, i) => ({
    role: l.role ?? 'family',
    key: l.key ?? null,
    repoPath: l.repoPath ?? l.path ?? null,
    bytes: bytesOrNull(l.bytes, `${label} layers[${i}].bytes`),
    sha256: sha256OrNull(l.sha256, `${label} layers[${i}].sha256`),
  }));
}

function normaliseCorePack(entry, label) {
  const core = entry.corePack;
  if (!core) return null;
  const repoPath = core.repoPath ?? core.path;
  if (!repoPath) {
    throw new BoardError('E_BOARD_INVALID', `${label}: corePack has no repoPath`);
  }
  return {
    kind: 'core',
    key: entry.slug,
    name: entry.fqbn,
    path: repoPath,
    repoPath,
    bytes: bytesOrNull(core.bytes, `${label} corePack.bytes`),
    sha256: sha256OrNull(core.sha256, `${label} corePack.sha256`),
    flagsHash: core.flagsHash ?? entry.libraryFlagsHash ?? null,
    coreVersion: core.coreVersion ?? entry.coreVersion ?? null,
    // Family-header dedup: shared layers this delta mounts beneath itself.
    // Absent/empty on unlayered packs; toolchain.getPack merges when present.
    layers: normaliseLayers(core.layers, label),
  };
}

function normalisePrunedPacks(overlay, label) {
  const out = [];
  for (const pack of overlay.packs ?? []) {
    if (pack?.kind !== 'pruned') continue;
    const path = pack.path ?? pack.repoPath;
    if (!path) throw new BoardError('E_BOARD_INVALID', `${label}: pruned pack ${pack.key ?? '?'} has no path`);
    out.push({
      ...pack,
      kind: 'pruned',
      path,
      repoPath: pack.repoPath ?? path,
      bytes: bytesOrNull(pack.bytes, `${label} pruned ${pack.key}.bytes`),
      sha256: sha256OrNull(pack.sha256, `${label} pruned ${pack.key}.sha256`),
      layers: normaliseLayers(pack.layers, `${label} pruned ${pack.key}`),
    });
  }
  return out;
}

/**
 * Merge one registry entry with its optional runtime overlay.
 *
 * @param {any} entry registry row from data/fqbns.json
 * @param {any} [overlay] matching row from web/board-runtime.json
 * @param {{urlFor?: (pack:any, board:any) => string}} [opts]
 */
export function normalizeBoard(entry, overlay = {}, opts = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new BoardError('E_BOARD_INVALID', 'registry entry must be an object');
  }
  const fqbn = requireString(entry.fqbn, 'fqbn', 'board');
  const label = `board ${fqbn}`;
  const family = requireString(entry.family, 'family', label);
  const board = requireString(entry.board, 'board', label);
  const slug = entry.slug ?? null;
  if (entry.corePack && !slug) {
    throw new BoardError('E_BOARD_INVALID', `${label}: a core pack requires a registry slug`);
  }
  if (overlay?.fqbn && overlay.fqbn !== fqbn) {
    throw new BoardError('E_BOARD_INVALID', `${label}: overlay fqbn ${overlay.fqbn} does not match`);
  }
  if (overlay?.family && overlay.family !== family) {
    throw new BoardError('E_BOARD_INVALID', `${label}: overlay family ${overlay.family} does not match ${family}`);
  }

  const core = normaliseCorePack(entry, label);
  const pruned = normalisePrunedPacks(overlay ?? {}, label);
  const packs = [...(core ? [core] : []), ...pruned];
  const boardId = overlay?.board ?? board;

  const descriptor = {
    fqbn,
    slug,
    family,
    board,
    boardId,
    label: overlay?.label ?? board,
    coreVersion: entry.coreVersion ?? null,
    corePack: core,
    status: packs.length ? 'pack' : 'firmware-only',
    mode: overlay?.mode ?? 'firmware-only',
    demo: overlay?.demo ?? 'custom',
    packs,
    auxPacks: (overlay?.auxPacks ?? []).map((p) => ({ ...p })),
    flagsHash: core?.flagsHash ?? overlay?.flagsHash ?? null,
    libraryManifest: entry.libraryManifest ?? null,
    libraryManifestCounts: entry.libraryManifestCounts ?? null,
    libraryFlagsHash: entry.libraryFlagsHash ?? null,
    limits: overlay?.limits ?? null,
    evidence: overlay?.evidence ?? (entry.libraryManifest ? [entry.libraryManifest] : []),
    support: entry.support ?? null,
    note: entry.noCorePackReason ?? overlay?.note
      ?? (core
        ? 'Real immutable CI core pack; compile artifact only — no engine run, no L2, no ready claim.'
        : 'Firmware-supported board with no immutable core pack here; compile is refused, no artifact.'),
  };

  if (typeof opts.urlFor === 'function') {
    descriptor.packs = descriptor.packs.map((pack) => ({
      ...pack, url: opts.urlFor(pack, descriptor),
    }));
  }
  return descriptor;
}

/**
 * Normalise every board in registry order. Overlays that name an unknown FQBN
 * are a drift error, not silently ignored; that would hide a real mismatch
 * between the registry and the runtime overlay.
 *
 * @param {any} registry data/fqbns.json
 * @param {any} [overlay] web/board-runtime.json
 * @param {{urlFor?: (pack:any, board:any) => string}} [opts]
 */
export function listBoards(registry, overlay = {}, opts = {}) {
  if (!registry || !Array.isArray(registry.fqbns)) {
    throw new BoardError('E_BOARD_INVALID', 'registry must contain a fqbns array');
  }
  const overlays = new Map();
  for (const row of overlay?.boards ?? []) {
    if (!row?.fqbn) throw new BoardError('E_BOARD_INVALID', 'overlay board has no fqbn');
    if (overlays.has(row.fqbn)) {
      throw new BoardError('E_BOARD_INVALID', `overlay lists ${row.fqbn} more than once`);
    }
    overlays.set(row.fqbn, row);
  }
  const seen = new Set();
  const boards = registry.fqbns.map((entry) => {
    if (seen.has(entry.fqbn)) {
      throw new BoardError('E_BOARD_INVALID', `registry lists ${entry.fqbn} more than once`);
    }
    seen.add(entry.fqbn);
    return normalizeBoard(entry, overlays.get(entry.fqbn) ?? {}, opts);
  });
  for (const fqbn of overlays.keys()) {
    if (!seen.has(fqbn)) {
      throw new BoardError('E_BOARD_INVALID', `overlay names unknown board ${fqbn}`);
    }
  }
  return boards;
}

export function findBoard(boards, fqbn) {
  return (boards ?? []).find((b) => b.fqbn === fqbn) ?? null;
}
