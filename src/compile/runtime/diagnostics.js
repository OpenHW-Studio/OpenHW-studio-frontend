/**
 * Parse clang / ld.lld / asm-check stderr lines into structured diagnostics.
 * Maps guest paths (`/build/<tab>`, `/project/<tab>`, or bare `<tab>`) back
 * to editor tab names so the UI can jump to the offending line.
 */

const DIAG_RE = /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/;
const TOOL_RE = /^(ld\.lld|clang(?:\+\+)?|llvm-objcopy):\s*(fatal error|error|warning|note):\s*(.*)$/;

export function mapDiagPath(filePath, tabNames = []) {
  if (!filePath) return { kind: 'other', tab: null };
  const clean = String(filePath).replace(/^\.\//, '');
  if (clean.startsWith('/build/')) {
    const rest = clean.slice('/build/'.length);
    return { kind: 'project', tab: rest };
  }
  if (clean.startsWith('/project/')) {
    const rest = clean.slice('/project/'.length);
    return { kind: 'project', tab: rest };
  }
  if (tabNames.includes(clean)) {
    return { kind: 'project', tab: clean };
  }
  const base = clean.split('/').pop();
  if (base && tabNames.includes(base)) {
    return { kind: 'project', tab: base };
  }
  if (clean.startsWith('/include/') || clean.startsWith('/lib/')) {
    return { kind: 'lib', tab: null };
  }
  return { kind: 'other', tab: null };
}

export function parseDiagnostics(stderr, tabNames = []) {
  const out = [];
  for (const rawLine of String(stderr ?? '').split(/\r?\n/)) {
    const m = rawLine.match(DIAG_RE);
    if (m) {
      const file = m[1];
      const mapped = mapDiagPath(file, tabNames);
      out.push({
        file,
        line: Number(m[2]),
        col: m[3] ? Number(m[3]) : 1,
        severity: m[4],
        message: m[5].trim(),
        pathKind: mapped.kind,
        tab: mapped.tab,
      });
      continue;
    }
    const tm = rawLine.match(TOOL_RE);
    if (tm) {
      out.push({
        file: null,
        line: null,
        col: null,
        severity: tm[2],
        message: `${tm[1]}: ${tm[3].trim()}`,
        pathKind: 'other',
        tab: null,
      });
    }
  }
  return out;
}

