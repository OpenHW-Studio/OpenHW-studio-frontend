// Pure library policy for the engine.
//
// This module owns the decisions the UI used to make: which libraries are
// built in, when a built-in pack is materialised, how a manual selection or an
// uploaded ZIP shadows a built-in, and how duplicate versions are refused.
// It has no DOM, fetch, IndexedDB or Node dependency, so the browser, a Node
// adapter and unit tests all run the same code.
//
// The policy is data (`data/core-libraries.json`). DEFAULT_CORE_POLICY below
// is the embedded copy used when a caller does not supply the JSON; a test
// keeps the two identical.

export const DEFAULT_CORE_POLICY = Object.freeze({
  schema: 1,
  builtin: Object.freeze(['EEPROM', 'SPI', 'Wire', 'SoftwareSerial']),
  autoAdd: Object.freeze({
    onInclude: true,
    whenAnyLibrarySelected: Object.freeze(['Wire', 'SPI']),
  }),
  defaultMode: 'auto',
});

function stringList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`core policy ${field} must be an array`);
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new TypeError(`core policy ${field} entries must be non-empty strings`);
    }
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

/** Validate and freeze a policy object. Unknown fields are ignored; the two
 *  modes are explicit so a typo can never silently become "always". */
export function normalizeCorePolicy(policy = DEFAULT_CORE_POLICY) {
  const source = policy ?? DEFAULT_CORE_POLICY;
  const mode = source.defaultMode ?? 'auto';
  if (mode !== 'auto' && mode !== 'always') {
    throw new TypeError(`core policy defaultMode must be "auto" or "always", got ${JSON.stringify(mode)}`);
  }
  const autoAdd = source.autoAdd ?? {};
  return Object.freeze({
    schema: source.schema ?? 1,
    builtin: Object.freeze(stringList(source.builtin ?? DEFAULT_CORE_POLICY.builtin, 'builtin')),
    autoAdd: Object.freeze({
      onInclude: autoAdd.onInclude !== false,
      whenAnyLibrarySelected: Object.freeze(stringList(
        autoAdd.whenAnyLibrarySelected
          ?? DEFAULT_CORE_POLICY.autoAdd.whenAnyLibrarySelected,
        'autoAdd.whenAnyLibrarySelected',
      )),
    }),
    defaultMode: mode,
  });
}

/** Normalise one 100-row manifest entry. A row is built-in only when it is
 *  packed AND the policy names it; a missing pack is never invented. */
export function normalizeLibraryRow(row, policy = DEFAULT_CORE_POLICY) {
  const p = normalizeCorePolicy(policy);
  const pack = row?.pack ?? {};
  const repoPath = row?.repoPath ?? pack.repoPath ?? pack.path ?? null;
  const sha256 = row?.sha256 ?? pack.sha256 ?? null;
  const packed = row?.status === 'packed' && !!repoPath && !!sha256;
  return {
    rank: row?.rank ?? null,
    name: row?.name ?? '',
    version: row?.version ?? pack.version ?? null,
    status: row?.status ?? 'unknown',
    builtin: packed && p.builtin.includes(row?.name),
    sha256,
    bytes: row?.bytes ?? pack.bytes ?? null,
    flagsHash: row?.flagsHash ?? pack.flagsHash ?? null,
    repoPath,
    reason: row?.reason ?? '',
  };
}

export function normalizeLibraryRows(rows, policy = DEFAULT_CORE_POLICY) {
  return (rows ?? []).map((row) => normalizeLibraryRow(row, policy));
}

/** Name-only check used by manifest rendering before a row exists. */
export function isBuiltinLibrary(name, policy = DEFAULT_CORE_POLICY) {
  return normalizeCorePolicy(policy).builtin.includes(name);
}

/** `Name@version` is the UI's stable selection key. */
export function libraryKey(row) {
  return `${row?.name ?? ''}@${row?.version ?? ''}`;
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when any sketch tab includes `<Name.h>` or `"Name.h"`. */
export function usesHeader(sourceText, name) {
  if (!name) return false;
  return new RegExp(`#\\s*include\\s*[<"]${escapeRegex(name)}\\.h[>"]`).test(String(sourceText ?? ''));
}

function duplicateNameError(name, versions) {
  const err = new Error(`library "${name}" is selected in more than one version: ${versions.join(', ')}`);
  err.code = 'E_DUPLICATE_LIBRARY_NAME';
  return err;
}

/**
 * Resolve the effective library set for one build.
 *
 * @param {{
 *   rows: any[],
 *   tabs?: {name?:string, source?:string}[],
 *   selected?: (string|any)[],
 *   uploads?: {name:string, version?:string, sha256?:string}[],
 *   policy?: any,
 * }} opts
 * @returns {ReturnType<typeof normalizeLibraryRow>[]}
 */
export function resolveLibraryRows({
  rows, tabs = [], selected = [], uploads = [], policy = DEFAULT_CORE_POLICY,
}) {
  const p = normalizeCorePolicy(policy);
  const normalized = normalizeLibraryRows(rows, p);
  const byKey = new Map(normalized.map((row) => [libraryKey(row), row]));

  const selectedRows = [];
  for (const entry of selected) {
    const row = typeof entry === 'string' ? byKey.get(entry) : normalizeLibraryRow(entry, p);
    if (row) selectedRows.push(row);
  }
  const selectedUploads = (uploads ?? []).filter(Boolean);

  // A ZIP of a given name replaces the catalog row of that name. Linking both
  // would duplicate symbols; the user-supplied source wins.
  const uploadNames = new Set(selectedUploads.map((u) => u.name).filter(Boolean));
  const overrides = new Set(uploadNames);
  for (const row of selectedRows) overrides.add(row.name);

  const out = [];
  const outKeys = new Set();
  const add = (row) => {
    if (!row || row.status !== 'packed' || !row.repoPath || !row.sha256) return;
    if (uploadNames.has(row.name)) return;
    const key = libraryKey(row);
    if (outKeys.has(key)) return;
    outKeys.add(key);
    out.push(row);
  };

  const sketchText = tabs.map((tab) => String(tab?.source ?? '')).join('\n');
  const hasManualLibs = selectedRows.length > 0 || selectedUploads.length > 0;

  // Core libraries are implicit, exactly like Arduino CLI's installed core
  // libraries. `always` is supported but not the default: linking every core
  // library changes firmware size and hashes even when nothing uses it.
  for (const row of normalized) {
    if (!row.builtin || overrides.has(row.name)) continue;
    const needed = p.defaultMode === 'always'
      || (p.autoAdd.onInclude && usesHeader(sketchText, row.name))
      || (hasManualLibs && p.autoAdd.whenAnyLibrarySelected.includes(row.name));
    if (needed) add(row);
  }
  for (const row of selectedRows) add(row);

  // One version per name. Built-in shadowing above already prevents the common
  // case; this catches two explicit selections of the same name.
  const byName = new Map();
  for (const row of out) {
    const prev = byName.get(row.name);
    if (prev && prev.version !== row.version) {
      throw duplicateNameError(row.name, [prev.version ?? '?', row.version ?? '?']);
    }
    byName.set(row.name, row);
  }
  return out;
}

/** Keys only, for persistence and UI snapshots. */
export function effectiveLibraryKeys(opts) {
  return resolveLibraryRows(opts).map(libraryKey);
}
